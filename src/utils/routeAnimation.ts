import { Coordinate } from './utils';

// Haversine distance calculation in meters
export const haversine = (a: Coordinate, b: Coordinate): number => {
  const toRad = (x: number) => (x * Math.PI) / 180;
  const R = 6371000; // meters
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const v =
    sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const c = 2 * Math.atan2(Math.sqrt(v), Math.sqrt(1 - v));
  return R * c;
};

// Simplify route points to reduce computation for long routes
export const simplifyRoute = (
  points: Coordinate[],
  minDistance = 5
): Coordinate[] => {
  if (points.length <= 100) {
    return points;
  }

  const simplified = [points[0]];
  let lastIncluded = 0;

  for (let i = 1; i < points.length - 1; i++) {
    const d = haversine(points[lastIncluded], points[i]);
    if (d > minDistance) {
      simplified.push(points[i]);
      lastIncluded = i;
    }
  }

  // Ensure the last point is included
  simplified.push(points[points.length - 1]);
  return simplified;
};

// Calculate segment lengths and cumulative distances
export const calculateSegmentLengths = (
  points: Coordinate[]
): {
  total: number;
  cum: number[];
} => {
  const cum = [0];
  let total = 0;

  for (let i = 1; i < points.length; i++) {
    total += haversine(points[i - 1], points[i]);
    cum.push(total);
  }

  return { total, cum };
};

// Binary search to find segment index for target distance
export const findSegmentIdx = (cum: number[], targetDist: number): number => {
  let left = 0;
  let right = cum.length - 2;

  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    if (cum[mid] <= targetDist && targetDist < cum[mid + 1]) {
      return mid;
    } else if (cum[mid] > targetDist) {
      right = mid - 1;
    } else {
      left = mid + 1;
    }
  }

  return Math.max(0, Math.min(cum.length - 2, left));
};

export interface RouteAnimationConfig {
  speedMps?: number;
  minDuration?: number;
  maxDuration?: number;
  targetFps?: number;
  updateThreshold?: number;
  minDistance?: number;
}

export interface RouteAnimationState {
  lastUpTo: number;
  lastT: number;
  frameCount: number;
  lastFrameTime: number;
}

export class RouteAnimator {
  private total: number;
  private cum: number[];
  private duration: number;
  private startTime: number;
  private state: RouteAnimationState;
  private config: Required<RouteAnimationConfig>;
  private animationFrameId: number | null = null;

  constructor(
    points: Coordinate[],
    private onUpdate: (progress: number) => void,
    private onComplete?: () => void,
    config: RouteAnimationConfig = {}
  ) {
    this.config = {
      speedMps: 4000,
      minDuration: 2500,
      maxDuration: 8000,
      targetFps: 60,
      updateThreshold: 0.01,
      minDistance: 5,
      ...config,
    };

    const simplified = simplifyRoute(points, this.config.minDistance);
    const { total, cum } = calculateSegmentLengths(simplified);
    this.total = total;
    this.cum = cum;

    // Calculate animation duration
    let duration = (this.total / this.config.speedMps) * 1000;
    this.duration = Math.max(
      this.config.minDuration,
      Math.min(this.config.maxDuration, duration)
    );

    this.state = {
      lastUpTo: -1,
      lastT: 0,
      frameCount: 0,
      lastFrameTime: 0,
    };

    this.startTime = performance.now();
  }

  start(): void {
    if (this.total <= 0) {
      this.onUpdate(0);
      this.onComplete?.();
      return;
    }

    // Start with first point
    this.onUpdate(0);
    this.animationFrameId = requestAnimationFrame(this.step);
  }

  stop(): void {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  private step = (t: number): void => {
    const frameInterval = 1000 / this.config.targetFps;

    // WebKit can round 60 Hz frame timestamps to whole milliseconds (16 or 17 ms).
    if (
      t - this.state.lastFrameTime < frameInterval - 1 &&
      this.state.frameCount > 0
    ) {
      this.animationFrameId = requestAnimationFrame(this.step);
      return;
    }

    this.state.lastFrameTime = t;
    this.state.frameCount++;

    const elapsed = Math.max(0, t - this.startTime);
    const p = Math.min(1, elapsed / this.duration);

    // Animation complete
    if (p >= 1) {
      this.onUpdate(1);
      this.animationFrameId = null;
      this.onComplete?.();
      return;
    }

    const targetDist = p * this.total;
    const upTo = findSegmentIdx(this.cum, targetDist);

    // Skip update if minimal change
    if (
      upTo === this.state.lastUpTo &&
      Math.abs(p - this.state.lastT) < this.config.updateThreshold &&
      p < 0.98
    ) {
      this.animationFrameId = requestAnimationFrame(this.step);
      return;
    }

    this.state.lastUpTo = upTo;
    this.state.lastT = p;

    this.onUpdate(p);
    this.animationFrameId = requestAnimationFrame(this.step);
  };
}
