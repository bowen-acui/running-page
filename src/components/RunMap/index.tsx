import MapboxLanguage from '@mapbox/mapbox-gl-language';
import React, {
  useRef,
  useCallback,
  useState,
  useEffect,
  useMemo,
} from 'react';
import Map, {
  Layer,
  Source,
  FullscreenControl,
  NavigationControl,
  MapRef,
  MapInstance,
  MapMouseEvent,
} from 'react-map-gl/mapbox';
import useActivities from '@/hooks/useActivities';
import {
  IS_CHINESE,
  ROAD_LABEL_DISPLAY,
  MAPBOX_TOKEN,
  PROVINCE_FILL_COLOR,
  COUNTRY_FILL_COLOR,
  USE_DASH_LINE,
  LINE_OPACITY,
  MAP_HEIGHT,
  PRIVACY_MODE,
  LIGHTS_ON,
  MAP_TILE_VENDOR,
  MAP_TILE_ACCESS_TOKEN,
  getRuntimeSingleRunColor,
} from '@/utils/const';
import { geoJsonForMap, getMapStyle, isTouchDevice } from '@/utils/geoUtils';
import type { Coordinate, IViewState } from '@/utils/mapTypes';
import { prefersReducedMotion, RunIds } from '@/utils/utils';
import { RouteAnimator } from '@/utils/routeAnimation';
import RunMarker from './RunMarker';
import RunMapButtons from './RunMapButtons';
import styles from './style.module.css';
import type { FeatureCollection, LineString } from 'geojson';
import type {
  FillLayerSpecification,
  FilterSpecification,
  LineLayerSpecification,
} from 'mapbox-gl';
import type { RPGeometry } from '@/static/run_countries';
import './mapbox.css';
import LightsControl from '@/components/RunMap/LightsControl';
import { useMapTheme, useThemeChangeCounter } from '@/hooks/useTheme';

const KEEP_WHEN_LIGHTS_OFF = ['runs2', 'runs2-indoor', 'animated-run'];
const INTERACTIVE_LAYER_IDS = ['runs2', 'runs2-indoor'];
const LINE_LAYOUT = {
  'line-join': 'round' as const,
  'line-cap': 'round' as const,
};
const OUTDOOR_FILTER: FilterSpecification = ['!=', ['get', 'indoor'], true];
const INDOOR_FILTER: FilterSpecification = ['==', ['get', 'indoor'], true];
const PROVINCE_PAINT: FillLayerSpecification['paint'] = {
  'fill-color': PROVINCE_FILL_COLOR,
};
const COUNTRY_PAINT: FillLayerSpecification['paint'] = {
  'fill-color': COUNTRY_FILL_COLOR,
  // in China, fill a bit lighter while already filled provinces
  'fill-opacity': ['case', ['==', ['get', 'name'], '中国'], 0.1, 0.5],
};
const NAV_CONTROL_STYLE: React.CSSProperties = { opacity: 0.3 };
const EMPTY_ANIMATED_GEOJSON: FeatureCollection<LineString> = {
  type: 'FeatureCollection',
  features: [],
};

interface IRunMapProps {
  title: string;
  viewState: IViewState;
  onBigMapChange?: (_isBigMap: boolean) => void;
  changeYear: (_year: string) => void;
  geoData: FeatureCollection<RPGeometry>;
  thisYear: string;
  animationTrigger?: number; // Optional trigger to force animation replay
  locateActivity?: (_runIds: RunIds) => void;
}

type MapStyleLayer = {
  id: string;
  type?: string;
  layout?: Record<string, unknown>;
};

type GeoJsonSourceLike = {
  setData?: (_data: FeatureCollection<LineString>) => void;
};

const RunMap = ({
  title,
  viewState,
  onBigMapChange,
  changeYear,
  geoData,
  thisYear,
  animationTrigger,
  locateActivity,
}: IRunMapProps) => {
  const { countries, provinces } = useActivities();
  const mapRef = useRef<MapRef>(null);
  const initialStyleDataHandlerRef = useRef<
    ((event: { dataType?: string }) => void) | null
  >(null);
  const [isMapReady, setIsMapReady] = useState(false);
  const [localViewState, setLocalViewState] = useState<IViewState>(viewState);
  const [lights, setLights] = useState(PRIVACY_MODE ? false : LIGHTS_ON);
  const lightsRef = useRef(lights);
  const [mapGeoData, setMapGeoData] =
    useState<FeatureCollection<RPGeometry> | null>(null);
  const isLoadingMapDataRef = useRef(false);
  const [mapError, setMapError] = useState<string | null>(null);

  const isBigMap = (localViewState.zoom ?? 0) <= 3;
  const prevIsBigMapRef = useRef(isBigMap);

  useEffect(() => {
    setLocalViewState(viewState);
    const nextIsBigMap = (viewState.zoom ?? 0) <= 3;
    if (nextIsBigMap !== prevIsBigMapRef.current) {
      prevIsBigMapRef.current = nextIsBigMap;
      onBigMapChange?.(nextIsBigMap);
    }
  }, [viewState, onBigMapChange]);

  // Use the map theme hook to get the current map theme
  const currentMapTheme = useMapTheme();
  // Listen for theme changes to update single run color
  useThemeChangeCounter();

  // Get theme-aware single run color that updates when theme changes
  const singleRunColor = getRuntimeSingleRunColor();
  const singleRunColorRef = useRef(singleRunColor);
  useEffect(() => {
    singleRunColorRef.current = singleRunColor;
  }, [singleRunColor]);

  // Generate map style based on current theme
  const mapStyle = useMemo(
    () => getMapStyle(MAP_TILE_VENDOR, currentMapTheme, MAP_TILE_ACCESS_TOKEN),
    [currentMapTheme]
  );
  const prevMapStyleRef = useRef(mapStyle);
  // Mapbox GL JS requires a token even when using other vendors
  // Always use the MAPBOX_TOKEN from const.ts (user may have set their own token)
  const mapboxAccessToken = MAPBOX_TOKEN;
  const cooperativeGestures = useMemo(() => isTouchDevice(), []);

  useEffect(() => {
    lightsRef.current = lights;
  }, [lights]);

  /**
   * Toggle visibility of map layers based on lights setting
   * @param map - The Mapbox map instance
   * @param nextLights - Whether lights are on or off
   */
  const switchLayerVisibility = useCallback(
    (map: MapInstance, nextLights: boolean) => {
      const styleJson = map.getStyle();
      if (!styleJson?.layers) return;
      styleJson.layers.forEach((it: { id: string }) => {
        if (!KEEP_WHEN_LIGHTS_OFF.includes(it.id)) {
          if (nextLights) map.setLayoutProperty(it.id, 'visibility', 'visible');
          else map.setLayoutProperty(it.id, 'visibility', 'none');
        }
      });
    },
    []
  );

  // Reapply layer visibility after react-map-gl finishes applying a new mapStyle
  useEffect(() => {
    if (prevMapStyleRef.current === mapStyle) {
      return;
    }
    prevMapStyleRef.current = mapStyle;
    const map = mapRef.current?.getMap();
    if (!map) return;

    let restoreStyleTimer: ReturnType<typeof setTimeout> | undefined;
    const handleStyleLoad = () => {
      restoreStyleTimer = setTimeout(() => {
        try {
          switchLayerVisibility(map, lightsRef.current);
        } catch (error) {
          console.warn('Error applying map style changes:', error);
        }
      }, 100);
    };

    map.once('style.load', handleStyleLoad);
    return () => {
      map.off('style.load', handleStyleLoad);
      if (restoreStyleTimer) {
        clearTimeout(restoreStyleTimer);
      }
    };
  }, [mapStyle, switchLayerVisibility]);

  useEffect(() => {
    if (!isMapReady || !mapRef.current) return;
    const map = mapRef.current.getMap();

    // Track tile loading errors
    let tileErrorCount = 0;
    const MAX_TILE_ERRORS = 10;

    const handleStyleError = (e: unknown) => {
      console.error('❌ Map style failed to load:', e);
      setMapError(
        'Map tiles failed to load. Please check your internet connection.'
      );

      if (MAP_TILE_VENDOR === 'mapcn') {
        console.warn('⚠️ Carto Basemaps (MapCN) failed to load.');
        console.info('💡 Possible solutions:');
        console.info('   1. Check your internet connection');
        console.info('   2. If in China, Carto may be blocked.  Try fallback:');
        console.info('      - Change MAP_TILE_VENDOR to "mapcn_openfreemap"');
        console.info(
          '      - Or use MAP_TILE_VENDOR = "maptiler" with free token'
        );
      }
    };

    const handleTileError = () => {
      tileErrorCount++;

      if (tileErrorCount === MAX_TILE_ERRORS) {
        console.error(`❌ ${MAX_TILE_ERRORS}+ tile loading errors detected`);
        console.warn('⚠️ Map tiles are not loading properly.');
        console.info(
          '💡 Try switching to a different provider in src/utils/const.ts'
        );
      }
    };

    map.on('error', handleStyleError);
    map.on('tileerror', handleTileError);

    return () => {
      map.off('error', handleStyleError);
      map.off('tileerror', handleTileError);
    };
  }, [isMapReady]);

  const routeAnimatorRef = useRef<RouteAnimator | null>(null);
  const lastRouteKeyRef = useRef<string | null>(null);

  // Memoize filter arrays to prevent recreating them on every render
  const filterProvinces = useMemo(() => {
    const filtered = provinces.slice();
    filtered.unshift('in', 'name');
    return filtered;
  }, [provinces]);

  const filterCountries = useMemo(() => {
    const filtered = countries.slice();
    filtered.unshift('in', 'name');
    return filtered;
  }, [countries]);

  // Apply layer visibility when lights setting changes
  useEffect(() => {
    if (mapRef.current) {
      const map = mapRef.current.getMap();
      // Add a small delay to ensure map is ready
      const visibilityTimer = setTimeout(() => {
        try {
          switchLayerVisibility(map, lights);
        } catch (error) {
          console.warn('Error switching layer visibility:', error);
        }
      }, 50);
      return () => clearTimeout(visibilityTimer);
    }
  }, [lights, switchLayerVisibility]);

  const mapRefCallback = useCallback(
    (ref: MapRef) => {
      if (ref !== null) {
        const map = ref.getMap();
        if (map && IS_CHINESE && !mapRef.current) {
          map.addControl(new MapboxLanguage({ defaultLanguage: 'zh-Hans' }));
        }
        // all style resources have been downloaded
        // and the first visually complete rendering of the base style has occurred.
        // it's odd. when use style other than mapbox, the style.load event is not triggered.
        // so I use data event instead of style.load event and make sure we handle it only once.
        const handleInitialStyleData = (event: { dataType?: string }) => {
          if (event.dataType !== 'style' || mapRef.current) {
            return;
          }
          if (!ROAD_LABEL_DISPLAY) {
            const layers = (map.getStyle().layers ?? []) as MapStyleLayer[];
            const labelLayerNames = layers
              .filter(
                (layer) =>
                  (layer.type === 'symbol' || layer.type === 'composite') &&
                  (layer.layout?.['text-field'] !== undefined ||
                    layer.layout?.text_field !== undefined)
              )
              .map((layer) => layer.id);
            labelLayerNames.forEach((layerId) => {
              map.removeLayer(layerId);
            });
          }
          mapRef.current = ref;
          setIsMapReady(true);
          switchLayerVisibility(map, lightsRef.current);
          map.off('data', handleInitialStyleData);
          initialStyleDataHandlerRef.current = null;
        };

        if (!initialStyleDataHandlerRef.current) {
          initialStyleDataHandlerRef.current = handleInitialStyleData;
          map.on('data', handleInitialStyleData);
        }
      }
      if (mapRef.current) {
        const map = mapRef.current.getMap();
        switchLayerVisibility(map, lightsRef.current);
      }
    },
    [switchLayerVisibility]
  );

  useEffect(() => {
    return () => {
      const map = mapRef.current?.getMap();
      const handler = initialStyleDataHandlerRef.current;
      if (map && handler) {
        map.off('data', handler);
      }
      initialStyleDataHandlerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (isBigMap && IS_CHINESE && !mapGeoData && !isLoadingMapDataRef.current) {
      isLoadingMapDataRef.current = true;
      geoJsonForMap()
        .then((data) => {
          setMapGeoData(data);
        })
        .catch(() => {
          // Keep map behavior unchanged; tile errors are reported separately.
        })
        .finally(() => {
          isLoadingMapDataRef.current = false;
        });
    }
  }, [isBigMap, mapGeoData]);

  // Memoize expensive calculations
  const { isSingleRun, startLon, startLat, endLon, endLat, isIndoorRun } =
    useMemo(() => {
      const isSingle =
        geoData.features.length === 1 &&
        geoData.features[0].geometry.coordinates.length;

      let startLon = 0;
      let startLat = 0;
      let endLon = 0;
      let endLat = 0;
      let isIndoor = false;

      if (isSingle) {
        const points = geoData.features[0].geometry.coordinates as Coordinate[];
        [startLon, startLat] = points[0];
        [endLon, endLat] = points[points.length - 1];
        isIndoor = geoData.features[0].properties?.indoor === true;
      }

      return {
        isSingleRun: isSingle,
        startLon,
        startLat,
        endLon,
        endLat,
        isIndoorRun: isIndoor,
      };
    }, [geoData]);

  const dash = useMemo(() => {
    return USE_DASH_LINE && !isSingleRun && !isBigMap ? [2, 2] : [2, 0];
  }, [isSingleRun, isBigMap]);

  const runsPaint = useMemo<LineLayerSpecification['paint']>(
    () => ({
      'line-color': ['get', 'color'],
      'line-width': isBigMap && lights ? 1 : 2,
      'line-dasharray': dash,
      'line-opacity': isSingleRun || isBigMap || !lights ? 1 : LINE_OPACITY,
      'line-blur': 1,
    }),
    [isBigMap, lights, dash, isSingleRun]
  );

  const runsIndoorPaint = useMemo<LineLayerSpecification['paint']>(
    () => ({
      'line-color': ['get', 'color'],
      'line-width': isBigMap && lights ? 1 : 2,
      'line-dasharray': [4, 3],
      'line-opacity':
        isSingleRun || isBigMap || !lights ? 0.6 : LINE_OPACITY * 0.6,
      'line-blur': 1,
    }),
    [isBigMap, lights, isSingleRun]
  );

  const animatedRunPaint = useMemo<LineLayerSpecification['paint']>(
    () => ({
      'line-color': ['get', 'color'],
      'line-width': isIndoorRun ? 2 : 3,
      'line-opacity': 1,
      'line-dasharray': isIndoorRun ? [4, 3] : [2, 0],
    }),
    [isIndoorRun]
  );

  const onMove = useCallback(
    ({ viewState: nextViewState }: { viewState: IViewState }) => {
      setLocalViewState(nextViewState);
      const nextIsBigMap = (nextViewState.zoom ?? 0) <= 3;
      if (nextIsBigMap !== prevIsBigMapRef.current) {
        prevIsBigMapRef.current = nextIsBigMap;
        onBigMapChange?.(nextIsBigMap);
      }
    },
    [onBigMapChange]
  );

  const style: React.CSSProperties = useMemo(
    () => ({
      width: '100%',
      height: `var(--map-height, ${MAP_HEIGHT}px)`,
      maxWidth: '100%', // Prevent overflow on mobile
    }),
    []
  );

  const fullscreenButton: React.CSSProperties = useMemo(
    () => ({
      position: 'absolute',
      marginTop: '29.2px',
      right: '0px',
      opacity: 0.3,
    }),
    []
  );

  useEffect(() => {
    const handleFullscreenChange = () => {
      if (mapRef.current) {
        mapRef.current.getMap().resize();
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  // Push animated polyline frames straight to Mapbox to avoid 60fps React re-renders
  const updateAnimatedSource = useCallback((points: Coordinate[]) => {
    const map = mapRef.current?.getMap();
    const source = map?.getSource('animated-run') as
      | GeoJsonSourceLike
      | undefined;
    if (!source?.setData) return;
    if (points.length === 0) {
      source.setData(EMPTY_ANIMATED_GEOJSON);
      return;
    }
    source.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { color: singleRunColorRef.current },
          geometry: {
            type: 'LineString',
            coordinates: points,
          },
        },
      ],
    });
  }, []);

  // start route animation using RouteAnimator
  const startRouteAnimation = useCallback(() => {
    if (!isSingleRun) return;
    const points = geoData.features[0].geometry.coordinates as Coordinate[];
    if (!points || points.length < 2) return;

    // Respect the user's reduced-motion preference: the static route layer
    // already shows the full track, so skip the draw animation entirely.
    if (prefersReducedMotion()) return;

    // Stop any existing animation
    if (routeAnimatorRef.current) {
      routeAnimatorRef.current.stop();
    }

    // Create new animator
    routeAnimatorRef.current = new RouteAnimator(
      points,
      updateAnimatedSource,
      () => {
        routeAnimatorRef.current = null;
      }
    );

    // Start animation
    routeAnimatorRef.current.start();
  }, [geoData, isSingleRun, updateAnimatedSource]);

  // autoplay once when single run changes
  useEffect(() => {
    if (!isSingleRun) {
      lastRouteKeyRef.current = null;
      if (routeAnimatorRef.current) {
        routeAnimatorRef.current.stop();
        routeAnimatorRef.current = null;
      }
      updateAnimatedSource([]);
      return;
    }
    const pts = geoData.features[0].geometry.coordinates as Coordinate[];
    const key = `${pts.length}-${pts[0]?.join(',')}-${pts[pts.length - 1]?.join(',')}`;
    if (key && key !== lastRouteKeyRef.current) {
      lastRouteKeyRef.current = key;
      startRouteAnimation();
    }
    // cleanup on unmount
    return () => {
      if (routeAnimatorRef.current) {
        routeAnimatorRef.current.stop();
      }
    };
  }, [geoData, isSingleRun, startRouteAnimation, updateAnimatedSource]);

  // Force animation when animationTrigger changes (for table clicks)
  useEffect(() => {
    if (animationTrigger && animationTrigger > 0 && isSingleRun) {
      startRouteAnimation();
    }
  }, [animationTrigger, isSingleRun, startRouteAnimation]);

  const handleMapClick = useCallback(
    (event: MapMouseEvent) => {
      // Clicking a route selects that run (same as clicking its table row)
      const clickedRunId = event.features?.[0]?.properties?.run_id as
        | number
        | undefined;
      if (clickedRunId !== undefined && locateActivity && !isSingleRun) {
        locateActivity([clickedRunId]);
        return;
      }
      if (!isSingleRun) return;
      startRouteAnimation();
    },
    [isSingleRun, startRouteAnimation, locateActivity]
  );

  return (
    <Map
      {...localViewState}
      onMove={onMove}
      onClick={handleMapClick}
      interactiveLayerIds={INTERACTIVE_LAYER_IDS}
      style={style}
      mapStyle={mapStyle}
      ref={mapRefCallback}
      cooperativeGestures={cooperativeGestures}
      mapboxAccessToken={mapboxAccessToken}
    >
      {mapError && (
        <div className={styles.mapErrorNotification}>
          <span>⚠️ {mapError}</span>
          <button onClick={() => window.location.reload()}>Reload Page</button>
          <a
            href="https://github.com/bowen-acui/running-page/blob/main/README-CN.md#地图瓦片自定义"
            target="_blank"
            rel="noopener noreferrer"
          >
            Troubleshooting Guide
          </a>
        </div>
      )}
      <RunMapButtons changeYear={changeYear} thisYear={thisYear} />
      {isBigMap && IS_CHINESE && mapGeoData && (
        <Source id="boundaries" type="geojson" data={mapGeoData}>
          <Layer
            id="province"
            type="fill"
            paint={PROVINCE_PAINT}
            filter={filterProvinces}
          />
          <Layer
            id="countries"
            type="fill"
            paint={COUNTRY_PAINT}
            filter={filterCountries}
          />
        </Source>
      )}
      <Source id="data" type="geojson" data={geoData}>
        <Layer
          id="runs2"
          type="line"
          paint={runsPaint}
          layout={LINE_LAYOUT}
          filter={OUTDOOR_FILTER}
        />
        <Layer
          id="runs2-indoor"
          type="line"
          paint={runsIndoorPaint}
          layout={LINE_LAYOUT}
          filter={INDOOR_FILTER}
        />
      </Source>
      <Source id="animated-run" type="geojson" data={EMPTY_ANIMATED_GEOJSON}>
        <Layer
          id="animated-run"
          type="line"
          paint={animatedRunPaint}
          layout={LINE_LAYOUT}
        />
      </Source>
      {isSingleRun && (
        <RunMarker
          startLat={startLat}
          startLon={startLon}
          endLat={endLat}
          endLon={endLon}
        />
      )}
      {!isSingleRun && title && (
        <span className={styles.runTitle}>{title}</span>
      )}
      <FullscreenControl style={fullscreenButton} />
      {!PRIVACY_MODE && <LightsControl setLights={setLights} lights={lights} />}
      <NavigationControl
        showCompass={false}
        position={'bottom-right'}
        style={NAV_CONTROL_STYLE}
      />
    </Map>
  );
};

export default RunMap;
