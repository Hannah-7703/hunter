import { describe, expect, it } from 'vitest';
import { chooseThemeColor, placeCircle, type Circle, type ColoredCenter } from '@/shared/automaticLayout';
import { THEME_COLOR_KEYS } from '@/shared/domain';

describe('incremental world layout and programmatic theme color', () => {
  it('places dense additions without moving prior circles and with reproducible coordinates', () => {
    const run = () => {
      const circles: Circle[] = [{ id: 'existing', x: 0, y: 0, radius: 90 }];
      for (let i = 0; i < 60; i++) circles.push(placeCircle(`node-${i}`, i % 2 ? 75 : 50, { x: 0, y: 0 }, circles));
      return circles;
    };
    const circles = run();
    expect(circles).toEqual(run());
    expect(circles[0]).toEqual({ id: 'existing', x: 0, y: 0, radius: 90 });
    for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++) {
      expect(Math.hypot(circles[i].x - circles[j].x, circles[i].y - circles[j].y)).toBeGreaterThanOrEqual(circles[i].radius + circles[j].radius + 32);
    }
  });
  it('prioritizes nearby avoidance over global usage', () => {
    const themes: ColoredCenter[] = [{ id: 'near', x: 0, y: 0, colorKey: 'sprout' }];
    for (let i = 0; i < 30; i++) themes.push({ id: `far-${i}`, x: 1000 + i, y: 0, colorKey: 'breeze' });
    expect(chooseThemeColor('new', { x: 0, y: 0 }, themes)).not.toBe('sprout');
  });
  it('uses farthest nearest-same-color fallback when the nearest eight cover all colors', () => {
    const themes = THEME_COLOR_KEYS.map((colorKey, index) => ({ id: String(index), x: index + 1, y: 0, colorKey }));
    expect(chooseThemeColor('new', { x: 0, y: 0 }, themes)).toBe('mocha');
  });
  it('includes same-round colors and stays balanced and stable', () => {
    const run = () => {
      const themes: ColoredCenter[] = [];
      for (let i = 0; i < 8; i++) themes.push({ id: `new-${i}`, x: i * 500, y: 0, colorKey: chooseThemeColor(`new-${i}`, { x: i * 500, y: 0 }, themes) });
      return themes;
    };
    expect(new Set(run().map(t => t.colorKey)).size).toBe(8);
    expect(run()).toEqual(run());
  });
  it('rejects non-finite geometry', () => {
    expect(() => placeCircle('bad', 1, { x: NaN, y: 0 }, [])).toThrow('INVALID_LAYOUT_INPUT');
  });
});
