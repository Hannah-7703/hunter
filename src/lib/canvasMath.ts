export type CanvasPoint = { x: number; y: number };
export type CanvasBall = CanvasPoint & { radius: number };
export type CanvasBounds = { minX: number; minY: number; maxX: number; maxY: number };
export type CanvasViewport = { panX: number; panY: number; scale: number };

export const MIN_SCALE = 0.1;
export const MIN_ZOOM_PERCENT = 10;
export const MAX_ZOOM_PERCENT = 300;
export const MAX_SCALE = 0.1 + (MAX_ZOOM_PERCENT - MIN_ZOOM_PERCENT) * 0.4 / 90;
export const DEFAULT_VIEWPORT: CanvasViewport = { panX: 0, panY: 0, scale: 0.3 };
export const DRAG_THRESHOLD_PX = 6;
export const FIT_PADDING_PX = 64;

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

export function zoomPercentToScale(percent: number): number {
  return clampScale(MIN_SCALE + (percent - MIN_ZOOM_PERCENT) * 0.4 / 90);
}

export function scaleToZoomPercent(scale: number): number {
  return Math.round(MIN_ZOOM_PERCENT + (clampScale(scale) - MIN_SCALE) * 90 / 0.4);
}

export function getNodeContentLevel(scale: number, diameter: number): 'material' | 'title' | 'detail' {
  const renderedDiameter = diameter * scale;
  if (renderedDiameter < 90) return 'material';
  if (renderedDiameter < 128) return 'title';
  return 'detail';
}

export function hasVisibleBall(balls: readonly CanvasBall[], viewport: CanvasViewport, width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  return balls.some(ball => {
    const x = ball.x * viewport.scale + viewport.panX;
    const y = ball.y * viewport.scale + viewport.panY;
    const dx = x - Math.min(Math.max(x, 0), width);
    const dy = y - Math.min(Math.max(y, 0), height);
    return dx * dx + dy * dy < (ball.radius * viewport.scale) ** 2;
  });
}

export function getBounds(points: readonly CanvasPoint[]): CanvasBounds | null {
  if (points.length === 0) return null;
  return points.reduce<CanvasBounds>((bounds, point) => ({
    minX: Math.min(bounds.minX, point.x),
    minY: Math.min(bounds.minY, point.y),
    maxX: Math.max(bounds.maxX, point.x),
    maxY: Math.max(bounds.maxY, point.y),
  }), { minX: points[0].x, minY: points[0].y, maxX: points[0].x, maxY: points[0].y });
}

/** Find the most populated local neighborhood without pulling the center toward distant outliers. */
export function getDensestScatterCenter(points: readonly CanvasPoint[], radius = 400): CanvasPoint | null {
  const cell = (point: CanvasPoint) => ({ x: Math.floor(point.x / radius), y: Math.floor(point.y / radius) });
  const buckets = new Map<string, CanvasPoint[]>();
  for (const point of points) {
    const { x, y } = cell(point), key = `${x}:${y}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(point);
    else buckets.set(key, [point]);
  }

  let best: CanvasPoint | null = null;
  let bestCount = 0, bestSpread = Infinity;
  for (const point of points) {
    const { x, y } = cell(point);
    let count = 0, sumX = 0, sumY = 0, spread = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const neighbor of buckets.get(`${x + dx}:${y + dy}`) ?? []) {
        const distanceSquared = (neighbor.x - point.x) ** 2 + (neighbor.y - point.y) ** 2;
        if (distanceSquared > radius ** 2) continue;
        count++; sumX += neighbor.x; sumY += neighbor.y; spread += distanceSquared;
      }
    }
    if (count > bestCount || (count === bestCount && spread < bestSpread)) {
      best = { x: sumX / count, y: sumY / count }; bestCount = count; bestSpread = spread;
    }
  }
  return best;
}

export function fitViewport(bounds: CanvasBounds | null, viewportWidth: number, viewportHeight: number, padding = FIT_PADDING_PX): CanvasViewport {
  if (!bounds || viewportWidth <= padding * 2 || viewportHeight <= padding * 2) return DEFAULT_VIEWPORT;
  const width = Math.max(bounds.maxX - bounds.minX, 1);
  const height = Math.max(bounds.maxY - bounds.minY, 1);
  const scale = clampScale(Math.min((viewportWidth - padding * 2) / width, (viewportHeight - padding * 2) / height));
  return {
    scale,
    panX: viewportWidth / 2 - ((bounds.minX + bounds.maxX) / 2) * scale,
    panY: viewportHeight / 2 - ((bounds.minY + bounds.maxY) / 2) * scale,
  };
}

export function initialViewport(bounds: CanvasBounds | null, viewportWidth: number, viewportHeight: number): CanvasViewport {
  if (!bounds) return DEFAULT_VIEWPORT;
  const scale = 0.3;
  return { scale, panX: viewportWidth / 2 - (bounds.minX + bounds.maxX) * scale / 2,
    panY: viewportHeight / 2 - (bounds.minY + bounds.maxY) * scale / 2 };
}

export function zoomAt(viewport: CanvasViewport, pointerX: number, pointerY: number, scale: number): CanvasViewport {
  const nextScale = clampScale(scale);
  const ratio = nextScale / viewport.scale;
  return {
    scale: nextScale,
    panX: pointerX - (pointerX - viewport.panX) * ratio,
    panY: pointerY - (pointerY - viewport.panY) * ratio,
  };
}

export function hasDragged(start: CanvasPoint, current: CanvasPoint, threshold = DRAG_THRESHOLD_PX): boolean {
  return Math.hypot(current.x - start.x, current.y - start.y) > threshold;
}
