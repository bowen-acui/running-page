import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import useActivities from '@/hooks/useActivities';
import { DIST_UNIT, isRunActivity, M_TO_DIST } from '@/utils/utils';

interface MonthPoint {
  month: number;
  current: number | null;
  previous: number | null;
}

const CHART_HEIGHT = 170;
const DEFAULT_WIDTH = 600;
const PADDING = { top: 10, right: 12, bottom: 24, left: 42 };

const cumulativeByMonth = (
  activities: ReturnType<typeof useActivities>['activities'],
  targetYear: string
) => {
  const sums = Array<number>(12).fill(0);
  for (const run of activities) {
    if (!isRunActivity(run)) continue;
    if (run.start_date_local.slice(0, 4) !== targetYear) continue;
    const monthIndex = parseInt(run.start_date_local.slice(5, 7), 10) - 1;
    if (monthIndex >= 0 && monthIndex < 12) {
      sums[monthIndex] += run.distance / M_TO_DIST;
    }
  }
  let total = 0;
  return sums.map((distance) => {
    total += distance;
    return Math.round(total * 10) / 10;
  });
};

const buildNiceTicks = (maxValue: number): { max: number; ticks: number[] } => {
  if (maxValue <= 0) return { max: 10, ticks: [0, 5, 10] };
  const rawStep = maxValue / 4;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const residual = rawStep / magnitude;
  const niceStep =
    residual <= 1
      ? magnitude
      : residual <= 2
        ? 2 * magnitude
        : residual <= 5
          ? 5 * magnitude
          : 10 * magnitude;
  const max = Math.ceil(maxValue / niceStep) * niceStep;
  const ticks: number[] = [];
  for (let v = 0; v <= max + niceStep * 0.001; v += niceStep) {
    ticks.push(Math.round(v * 100) / 100);
  }
  return { max, ticks };
};

/** Fritsch-Carlson monotone cubic spline SVG path to match monotonic cumulative curves. */
const buildMonotonePath = (points: Array<{ x: number; y: number }>): string => {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) return `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;

  const dx: number[] = [];
  const dy: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1].x - points[i].x);
    dy.push(points[i + 1].y - points[i].y);
    m.push(dx[i] !== 0 ? dy[i] / dx[i] : 0);
  }

  const tangents: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) {
      tangents.push(0);
    } else {
      tangents.push((m[i - 1] + m[i]) / 2);
    }
  }
  tangents.push(m[n - 2]);

  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / m[i];
      const b = tangents[i + 1] / m[i];
      const s = a * a + b * b;
      if (s > 9) {
        const tau = 3 / Math.sqrt(s);
        tangents[i] = tau * a * m[i];
        tangents[i + 1] = tau * b * m[i];
      }
    }
  }

  let d = `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const step = dx[i] / 3;
    const cp1x = points[i].x + step;
    const cp1y = points[i].y + tangents[i] * step;
    const cp2x = points[i + 1].x - step;
    const cp2y = points[i + 1].y - tangents[i + 1] * step;
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${points[i + 1].x.toFixed(1)},${points[i + 1].y.toFixed(1)}`;
  }
  return d;
};

const YearCompareChart = memo(({ year }: { year: string }) => {
  const { activities, years } = useActivities();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const prevYear = String(Number(year) - 1);
  const hasPrevYear = years.includes(prevYear);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const updateWidth = () => {
      const next = Math.round(node.getBoundingClientRect().width);
      if (next > 0) setWidth(next);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const data = useMemo<MonthPoint[]>(() => {
    const current = cumulativeByMonth(activities, year);
    const previous = hasPrevYear
      ? cumulativeByMonth(activities, prevYear)
      : null;
    const now = new Date();
    const isOngoingYear = String(now.getFullYear()) === year;

    return Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      current: isOngoingYear && i > now.getMonth() ? null : current[i],
      previous: previous ? previous[i] : null,
    }));
  }, [activities, year, prevYear, hasPrevYear]);

  const plotWidth = Math.max(120, width - PADDING.left - PADDING.right);
  const plotHeight = CHART_HEIGHT - PADDING.top - PADDING.bottom;

  const {
    maxVal,
    yTicks,
    xCoords,
    currentCoords,
    prevCoords,
    currentPath,
    prevPath,
  } = useMemo(() => {
    let maxFound = 0;
    for (const pt of data) {
      if (pt.current !== null && pt.current > maxFound) maxFound = pt.current;
      if (pt.previous !== null && pt.previous > maxFound) {
        maxFound = pt.previous;
      }
    }
    const { max, ticks } = buildNiceTicks(maxFound);
    const getX = (index: number) => PADDING.left + (index / 11) * plotWidth;
    const getY = (val: number) =>
      PADDING.top + plotHeight - (val / max) * plotHeight;

    const xs = data.map((_, i) => getX(i));
    const curPts: Array<{ x: number; y: number; index: number }> = [];
    const prevPts: Array<{ x: number; y: number; index: number }> = [];
    data.forEach((pt, i) => {
      if (pt.current !== null) {
        curPts.push({ x: xs[i], y: getY(pt.current), index: i });
      }
      if (pt.previous !== null) {
        prevPts.push({ x: xs[i], y: getY(pt.previous), index: i });
      }
    });

    return {
      maxVal: max,
      yTicks: ticks,
      xCoords: xs,
      currentCoords: curPts,
      prevCoords: prevPts,
      currentPath: buildMonotonePath(curPts),
      prevPath: buildMonotonePath(prevPts),
    };
  }, [data, plotWidth, plotHeight]);

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const relX = event.clientX - rect.left - PADDING.left;
      const ratio = Math.max(0, Math.min(1, relX / plotWidth));
      setHoverIndex(Math.round(ratio * 11));
    },
    [plotWidth]
  );

  const handlePointerLeave = useCallback(() => {
    setHoverIndex(null);
  }, []);

  if (!/^\d{4}$/.test(year)) return null;
  const hasData = data.some((point) => (point.current ?? 0) > 0);
  if (!hasData) return null;

  const activePoint = hoverIndex !== null ? data[hoverIndex] : null;
  const activeX = hoverIndex !== null ? xCoords[hoverIndex] : 0;
  const activeCurCoord =
    hoverIndex !== null
      ? currentCoords.find((p) => p.index === hoverIndex)
      : undefined;
  const activePrevCoord =
    hoverIndex !== null
      ? prevCoords.find((p) => p.index === hoverIndex)
      : undefined;
  const tooltipOnLeft = hoverIndex !== null && hoverIndex >= 7;

  return (
    <section className="mb-5 border-b border-[color:var(--color-hr-primary)]/70 px-1 pb-4 sm:mb-6 sm:px-2">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-[color:var(--color-text-primary)]">
          累计距离
          <span className="ml-1.5 text-xs font-medium text-[color:var(--color-run-date)]/72">
            {DIST_UNIT}
          </span>
        </span>
        <span className="flex items-center gap-3 text-xs font-medium text-[color:var(--color-run-date)]/78">
          <span className="flex items-center gap-1">
            <i className="inline-block h-[2px] w-4 bg-[color:var(--color-primary)]" />
            {year}
          </span>
          {hasPrevYear && (
            <span className="flex items-center gap-1">
              <i className="inline-block h-[2px] w-4 border-t-2 border-dashed border-[color:var(--color-run-date)]/55" />
              {prevYear}
            </span>
          )}
        </span>
      </div>
      <div
        ref={containerRef}
        className="relative w-full select-none"
        style={{ height: CHART_HEIGHT }}
      >
        <svg
          width={width}
          height={CHART_HEIGHT}
          viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
          className="block h-full w-full overflow-visible outline-none"
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          aria-label={`${year} 累计距离对比图`}
        >
          {yTicks.map((tick) => {
            const y = PADDING.top + plotHeight - (tick / maxVal) * plotHeight;
            return (
              <g key={tick}>
                <line
                  x1={PADDING.left}
                  x2={width - PADDING.right}
                  y1={y}
                  y2={y}
                  stroke="var(--color-hr-primary)"
                  strokeOpacity={0.32}
                  strokeWidth={1}
                />
                <text
                  x={PADDING.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="var(--color-run-date)"
                  fontSize={12}
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {data.map((pt, i) =>
            i % 2 === 0 ? (
              <text
                key={pt.month}
                x={xCoords[i]}
                y={CHART_HEIGHT - 6}
                textAnchor="middle"
                fill="var(--color-run-date)"
                fontSize={12}
              >
                {pt.month}月
              </text>
            ) : null
          )}

          {hasPrevYear && prevPath && (
            <path
              d={prevPath}
              fill="none"
              stroke="var(--color-run-date)"
              strokeOpacity={0.55}
              strokeWidth={1.5}
              strokeDasharray="4 4"
            />
          )}

          {currentPath && (
            <path
              d={currentPath}
              fill="none"
              stroke="var(--color-primary)"
              strokeWidth={2}
            />
          )}

          {hoverIndex !== null && (
            <g pointerEvents="none">
              <line
                x1={activeX}
                x2={activeX}
                y1={PADDING.top}
                y2={PADDING.top + plotHeight}
                stroke="var(--color-hr-primary)"
                strokeOpacity={0.65}
                strokeDasharray="2 2"
                strokeWidth={1}
              />
              {activePrevCoord && (
                <circle
                  cx={activePrevCoord.x}
                  cy={activePrevCoord.y}
                  r={3.5}
                  fill="var(--color-background)"
                  stroke="var(--color-run-date)"
                  strokeWidth={1.5}
                />
              )}
              {activeCurCoord && (
                <circle
                  cx={activeCurCoord.x}
                  cy={activeCurCoord.y}
                  r={4}
                  fill="var(--color-primary)"
                  stroke="var(--color-background)"
                  strokeWidth={1.5}
                />
              )}
            </g>
          )}
        </svg>

        {activePoint && (
          <div
            className="pointer-events-none absolute top-2 z-10 rounded-[0.7rem] px-2.5 py-1.5 text-[0.72rem] leading-snug shadow-sm"
            style={{
              background: 'var(--color-background)',
              border:
                '1px solid color-mix(in srgb, var(--color-primary) 14%, transparent)',
              color: 'var(--color-text-primary)',
              left: tooltipOnLeft
                ? undefined
                : `${Math.min(activeX + 12, width - 130)}px`,
              right: tooltipOnLeft
                ? `${Math.max(width - activeX + 12, 8)}px`
                : undefined,
            }}
          >
            <div className="mb-0.5 font-semibold">
              1 - {activePoint.month} 月
            </div>
            {activePoint.current !== null && (
              <div className="flex items-center justify-between gap-3 tabular-nums">
                <span className="text-[color:var(--color-primary)]">
                  {year}
                </span>
                <span>
                  {activePoint.current} {DIST_UNIT}
                </span>
              </div>
            )}
            {hasPrevYear && activePoint.previous !== null && (
              <div className="flex items-center justify-between gap-3 text-[color:var(--color-run-date)]/80 tabular-nums">
                <span>{prevYear}</span>
                <span>
                  {activePoint.previous} {DIST_UNIT}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
});

YearCompareChart.displayName = 'YearCompareChart';

export default YearCompareChart;
