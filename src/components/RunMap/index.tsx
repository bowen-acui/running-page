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
import { useInterval } from '@/hooks/useInterval';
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
import type { FeatureCollection } from 'geojson';
import type { RPGeometry } from '@/static/run_countries';
import './mapbox.css';
import LightsControl from '@/components/RunMap/LightsControl';
import { useMapTheme, useThemeChangeCounter } from '@/hooks/useTheme';

const KEEP_WHEN_LIGHTS_OFF = ['runs2', 'runs2-indoor', 'animated-run'];

interface IRunMapProps {
  title: string;
  viewState: IViewState;
  setViewState: (_viewState: IViewState) => void;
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

// Keep continuous camera updates local. The page only needs the zoom
// category during a gesture and the final camera for subsequent filters.
const MapViewport = ({
  camera,
  setViewState,
  ...props
}: React.ComponentProps<typeof Map> & {
  camera: IViewState;
  setViewState: IRunMapProps['setViewState'];
}) => {
  const [motion, setMotion] = useState({ origin: camera, current: camera });
  const current = motion.origin === camera ? motion.current : camera;

  return (
    <Map
      {...props}
      {...current}
      onMove={({ viewState }) => {
        const wasBigMap = (camera.zoom ?? 0) <= 3;
        const isBigMap = viewState.zoom <= 3;
        if (isBigMap !== wasBigMap) {
          setViewState(viewState);
        } else {
          setMotion({ origin: camera, current: viewState });
        }
      }}
      onMoveEnd={({ viewState }) => setViewState(viewState)}
    />
  );
};

// Only the animated source needs to render on each playback frame.
const AnimatedRoute = ({
  points,
  isIndoorRun,
  singleRunColor,
  replay,
}: {
  points: Coordinate[];
  isIndoorRun: boolean;
  singleRunColor: string;
  replay: number;
}) => {
  const [progress, setProgress] = useState(0);
  const data = useMemo<FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { color: singleRunColor },
          geometry: { type: 'LineString', coordinates: points },
        },
      ],
    }),
    [points, singleRunColor]
  );

  useEffect(() => {
    if (points.length < 2) return;
    const animator = new RouteAnimator(points, setProgress);
    animator.start();
    return () => animator.stop();
  }, [points, replay]);

  if (points.length < 2) return null;
  return (
    <Source id="animated-run" type="geojson" lineMetrics data={data}>
      <Layer
        id="animated-run"
        type="line"
        paint={{
          'line-color': ['get', 'color'],
          'line-trim-offset': progress === 1 ? [0, 0] : [progress, 1],
          'line-width': isIndoorRun ? 2 : 3,
          'line-opacity': 1,
          'line-dasharray': isIndoorRun ? [4, 3] : [2, 0],
        }}
        layout={{
          'line-join': 'round',
          'line-cap': 'round',
        }}
      />
    </Source>
  );
};

const RunMap = ({
  title,
  viewState,
  setViewState,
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
  const [lights, setLights] = useState(PRIVACY_MODE ? false : LIGHTS_ON);
  const lightsRef = useRef(lights);
  const [mapGeoData, setMapGeoData] =
    useState<FeatureCollection<RPGeometry> | null>(null);
  const isLoadingMapDataRef = useRef(false);
  const [mapError, setMapError] = useState<string | null>(null);

  // Use the map theme hook to get the current map theme
  const currentMapTheme = useMapTheme();
  // Listen for theme changes to update single run color
  const theme = useThemeChangeCounter();

  // Get theme-aware single run color that updates when theme changes
  const singleRunColor = useMemo(() => {
    void theme;
    return getRuntimeSingleRunColor();
  }, [theme]);

  // Generate map style based on current theme
  const mapStyle = useMemo(
    () => getMapStyle(MAP_TILE_VENDOR, currentMapTheme, MAP_TILE_ACCESS_TOKEN),
    [currentMapTheme]
  );
  // Mapbox GL JS requires a token even when using other vendors
  // Always use the MAPBOX_TOKEN from const.ts (user may have set their own token)
  const mapboxAccessToken = MAPBOX_TOKEN;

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
      styleJson.layers.forEach((it: { id: string }) => {
        if (!KEEP_WHEN_LIGHTS_OFF.includes(it.id)) {
          if (nextLights) map.setLayoutProperty(it.id, 'visibility', 'visible');
          else map.setLayoutProperty(it.id, 'visibility', 'none');
        }
      });
    },
    []
  );

  // react-map-gl applies mapStyle. Wait for the initial load or a new style's
  // first idle event before advancing the route animation.
  const [loadedStyle, setLoadedStyle] = useState<string | null>(null);
  const ready = loadedStyle === mapStyle;
  const markReady = useCallback(() => setLoadedStyle(mapStyle), [mapStyle]);

  useEffect(() => {
    if (mapRef.current) {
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
          console.info(
            '   2. If in China, Carto may be blocked.  Try fallback:'
          );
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

      // Cleanup
      return () => {
        map.off('error', handleStyleError);
        map.off('tileerror', handleTileError);
      };
    }
  }, [mapRef]);

  const [mapReplay, setMapReplay] = useState(0);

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
  }, [lights, loadedStyle, switchLayerVisibility]);

  const mapRefCallback = useCallback(
    (ref: MapRef) => {
      if (ref !== null) {
        const map = ref.getMap();
        if (map && IS_CHINESE && !mapRef.current) {
          map.addControl(
            new MapboxLanguage({
              defaultLanguage: 'zh-Hans',
              ...(MAP_TILE_VENDOR === 'mapcn' && {
                languageSource: 'protomaps',
                languageField: /^name:/,
                getLanguageField: () => 'name:zh',
              }),
            })
          );
        }
        // all style resources have been downloaded
        // and the first visually complete rendering of the base style has occurred.
        // it's odd. when use style other than mapbox, the style.load event is not triggered.Add commentMore actions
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

  const isBigMap = (viewState.zoom ?? 0) <= 3;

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
      setMapReplay((value) => value + 1);
    },
    [isSingleRun, locateActivity]
  );

  const count = geoData.features.length;
  const step = Math.ceil(count / 8);
  const [batch, setBatch] = useState({ data: geoData, end: step });
  const end = batch.data === geoData ? batch.end : step;
  const reduceMotion = prefersReducedMotion();
  const animate = count > 2 && !reduceMotion && end < count;
  useInterval(
    () => setBatch({ data: geoData, end: end + step }),
    ready && animate ? 300 : null
  );

  // Keep the source stable while batches change so the worker indexes routes once.
  const combinedGeoData = useMemo<FeatureCollection<RPGeometry>>(
    () =>
      isBigMap && IS_CHINESE && mapGeoData
        ? {
            type: 'FeatureCollection',
            features: geoData.features.concat(mapGeoData.features),
          }
        : geoData,
    [geoData, isBigMap, mapGeoData]
  );

  const routeLayers = useMemo(() => {
    // generateId follows feature order. Region features follow all routes.
    const limit = animate ? end : combinedGeoData.features.length;
    return (
      <Source id="data" type="geojson" generateId data={combinedGeoData}>
        <Layer
          id="province"
          type="fill"
          paint={{
            'fill-color': PROVINCE_FILL_COLOR,
          }}
          filter={filterProvinces}
        />
        <Layer
          id="countries"
          type="fill"
          paint={{
            'fill-color': COUNTRY_FILL_COLOR,
            // in China, fill a bit lighter while already filled provinces
            'fill-opacity': ['case', ['==', ['get', 'name'], '中国'], 0.1, 0.5],
          }}
          filter={filterCountries}
        />
        <Layer
          id="runs2"
          type="line"
          paint={{
            'line-color': ['get', 'color'],
            'line-width': isBigMap && lights ? 1 : 2,
            'line-dasharray': dash,
            'line-opacity':
              isSingleRun || isBigMap || !lights ? 1 : LINE_OPACITY,
            'line-blur': 1,
          }}
          layout={{
            'line-join': 'round',
            'line-cap': 'round',
          }}
          filter={[
            'all',
            ['!=', ['get', 'indoor'], true],
            ['<', ['id'], limit],
          ]}
        />
        <Layer
          id="runs2-indoor"
          type="line"
          paint={{
            'line-color': ['get', 'color'],
            'line-width': isBigMap && lights ? 1 : 2,
            'line-dasharray': [4, 3],
            'line-opacity':
              isSingleRun || isBigMap || !lights ? 0.6 : LINE_OPACITY * 0.6,
            'line-blur': 1,
          }}
          layout={{
            'line-join': 'round',
            'line-cap': 'round',
          }}
          filter={[
            'all',
            ['==', ['get', 'indoor'], true],
            ['<', ['id'], limit],
          ]}
        />
      </Source>
    );
  }, [
    combinedGeoData,
    animate,
    end,
    isBigMap,
    filterProvinces,
    filterCountries,
    lights,
    dash,
    isSingleRun,
  ]);

  return (
    <MapViewport
      camera={viewState}
      setViewState={setViewState}
      onClick={handleMapClick}
      interactiveLayerIds={['runs2', 'runs2-indoor']}
      style={style}
      mapStyle={mapStyle}
      styleDiffing={MAP_TILE_VENDOR !== 'mapcn'}
      onLoad={markReady}
      onIdle={ready ? undefined : markReady}
      ref={mapRefCallback}
      cooperativeGestures={isTouchDevice()}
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
      {routeLayers}
      {ready && isSingleRun && !reduceMotion && (
        <AnimatedRoute
          key={geoData.features[0].properties?.run_id}
          points={geoData.features[0].geometry.coordinates as Coordinate[]}
          isIndoorRun={isIndoorRun}
          singleRunColor={singleRunColor}
          replay={(animationTrigger ?? 0) + mapReplay}
        />
      )}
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
        style={{ opacity: 0.3 }}
      />
    </MapViewport>
  );
};

export default RunMap;
