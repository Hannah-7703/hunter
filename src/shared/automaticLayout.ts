import { THEME_COLOR_KEYS, type ThemeColorKey } from './domain';

export interface Circle { id: string; x: number; y: number; radius: number }
export interface ColoredCenter { id: string; x: number; y: number; colorKey: ThemeColorKey }
export function stableHash(id: string): number {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** World-space placement. Existing circles are read-only; caller persists returned position. */
export function placeCircle(id: string, radius: number, center: { x: number; y: number }, occupied: readonly Circle[], gap = 32): Circle {
  if (!Number.isFinite(radius) || radius <= 0 || !Number.isFinite(gap) || gap < 0 ||
    !Number.isFinite(center.x) || !Number.isFinite(center.y) || occupied.some(c => !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.radius) || c.radius <= 0)) {
    throw new Error('INVALID_LAYOUT_INPUT');
  }
  const startAngle = (stableHash(id) / 0x100000000) * Math.PI * 2;
  const stride = 2 * radius + gap;
  const available = (candidate: Circle) => occupied.every(c => distance(candidate, c) >= candidate.radius + c.radius + gap);
  const origin = { id, radius, ...center };
  if (available(origin)) return origin;
  // Search is bounded. Explicit failure must never silently place overlapping circles.
  for (let ring = 1; ring <= 256; ring++) {
    const count = Math.max(8, Math.ceil(2 * Math.PI * ring));
    for (let index = 0; index < count; index++) {
      const angle = startAngle + index * Math.PI * 2 / count;
      const candidate = { id, radius, x: center.x + Math.cos(angle) * ring * stride, y: center.y + Math.sin(angle) * ring * stride };
      if (available(candidate)) return candidate;
    }
  }
  throw new Error('LAYOUT_CAPACITY_EXCEEDED');
}

/** Call sequentially with this round's already-assigned centers included. */
export function chooseThemeColor(id: string, position: { x: number; y: number }, themes: readonly ColoredCenter[]): ThemeColorKey {
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || themes.some(t => !Number.isFinite(t.x) || !Number.isFinite(t.y) || !THEME_COLOR_KEYS.includes(t.colorKey))) throw new Error('INVALID_LAYOUT_INPUT');
  const nearby = [...themes].sort((a, b) => distance(position, a) - distance(position, b) || a.id.localeCompare(b.id, 'en')).slice(0, 8);
  const unused = THEME_COLOR_KEYS.filter(color => !nearby.some(t => t.colorKey === color));
  let candidates: readonly ThemeColorKey[] = unused.length ? unused : THEME_COLOR_KEYS;
  if (!unused.length) {
    const nearest = (color: ThemeColorKey) => Math.min(...themes.filter(t => t.colorKey === color).map(t => distance(position, t)));
    const farthest = Math.max(...candidates.map(nearest));
    candidates = candidates.filter(color => nearest(color) === farthest);
  }
  const count = (color: ThemeColorKey) => themes.filter(t => t.colorKey === color).length;
  const least = Math.min(...candidates.map(count));
  candidates = candidates.filter(color => count(color) === least);
  return candidates[stableHash(id) % candidates.length];
}
