import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { getNodeAsset, getNodeFlowColor, scatterAsset, themeAssetManifest } from '@/lib/assetManifest';
import { clampScale, DEFAULT_VIEWPORT, fitViewport, getBounds, getDensestScatterCenter, getNodeContentLevel, hasDragged, hasVisibleBall, MAX_SCALE, MIN_SCALE, scaleToZoomPercent, zoomPercentToScale } from '@/lib/canvasMath';
import { THEME_COLOR_KEYS } from '@/shared/domain';

describe('Phase 2 canvas contract', () => {
  it('clamps scale and switches content exactly at the approved thresholds', () => {
    expect(clampScale(0.1)).toBe(MIN_SCALE);
    expect(clampScale(4)).toBe(MAX_SCALE);
    expect(getNodeContentLevel(1, 88)).toBe('material');
    expect(getNodeContentLevel(1, 104)).toBe('title');
    expect(getNodeContentLevel(1, 90)).toBe('title');
    expect(getNodeContentLevel(1.6, 104)).toBe('title');
    expect(getNodeContentLevel(1.15, 148)).toBe('title');
    expect(getNodeContentLevel(zoomPercentToScale(300), 198)).toBe('title');
  });
  it('keeps 10 percent unchanged and maps the previous 50 percent size to 100 percent', () => {
    expect(zoomPercentToScale(10)).toBeCloseTo(0.1);
    expect(zoomPercentToScale(100)).toBeCloseTo(0.5);
    expect(zoomPercentToScale(30) / zoomPercentToScale(10)).toBeLessThan(2);
    expect(scaleToZoomPercent(0.5)).toBe(100);
    expect(zoomPercentToScale(300)).toBe(MAX_SCALE);
  });

  it('fits content with padding and resets an empty canvas', () => {
    expect(fitViewport(null, 900, 600)).toEqual(DEFAULT_VIEWPORT);
    const fitted = fitViewport(getBounds([{ x: 0, y: 0 }, { x: 100, y: 100 }]), 400, 300);
    expect(fitted.scale).toBeGreaterThanOrEqual(MIN_SCALE);
    expect(fitted.scale).toBeLessThanOrEqual(MAX_SCALE);
  });

  it('uses the strict six-pixel click and drag boundary', () => {
    expect(hasDragged({ x: 0, y: 0 }, { x: 6, y: 0 })).toBe(false);
    expect(hasDragged({ x: 0, y: 0 }, { x: 6.1, y: 0 })).toBe(true);
  });

  it('counts the one visible ball, including a scatter clipped at the canvas edge', () => {
    const viewport = { panX: 0, panY: 0, scale: 0.5 };
    const offscreen = { x: -1000, y: -1000, radius: 74 };
    expect(hasVisibleBall([offscreen, { x: -40, y: 200, radius: 53 }], viewport, 400, 300)).toBe(true);
    expect(hasVisibleBall([offscreen, { x: 900, y: 200, radius: 53 }], viewport, 400, 300)).toBe(false);
    expect(hasVisibleBall([{ x: -40, y: -40, radius: 53 }], viewport, 400, 300)).toBe(false);
  });

  it('centers the larger scatter group across grid boundaries rather than the gap between groups', () => {
    expect(getDensestScatterCenter([ { x: 1000, y: 0 }, { x: 1140, y: 0 },
      { x: -140, y: 0 }, { x: 0, y: 0 }, { x: 140, y: 0 }, { x: 0, y: 140 } ])).toEqual({ x: 0, y: 35 });
    expect(getDensestScatterCenter([{ x: -648, y: 701 }])).toEqual({ x: -648, y: 701 });
    expect(getDensestScatterCenter([])).toBeNull();
  });

  it('maps every approved key to a stable image and preserves the white scatter image', () => {
    expect(Object.keys(themeAssetManifest)).toEqual(THEME_COLOR_KEYS);
    expect(THEME_COLOR_KEYS.every(key => themeAssetManifest[key].length > 0)).toBe(true);
    expect(getNodeAsset('same-id', 'breeze')).toBe(getNodeAsset('same-id', 'breeze'));
    expect(getNodeAsset('scatter-id', null)).toBe(scatterAsset);
    expect(getNodeFlowColor(scatterAsset)).toBe('#ffffff');
    expect(Object.values(themeAssetManifest).flat().every(asset => /^#[0-9a-f]{6}$/.test(getNodeFlowColor(asset)) && getNodeFlowColor(asset) !== '#ffffff')).toBe(true);
    const publicDirectory = path.resolve(import.meta.dirname, '../../../public');
    expect([...Object.values(themeAssetManifest).flat(), scatterAsset].every(asset => existsSync(path.join(publicDirectory, asset.replace('/assets/', 'assets/'))))).toBe(true);
  });
});
