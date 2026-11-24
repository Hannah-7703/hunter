import type { ThemeColorKey } from '@/shared/domain';

const themeAssets = {
  sprout: ['/assets/nodes/sprout/2.png', '/assets/nodes/sprout/4.png'],
  breeze: ['/assets/nodes/breeze/1.png', '/assets/nodes/breeze/2.png', '/assets/nodes/breeze/3.png', '/assets/nodes/breeze/4.png'],
  ember: ['/assets/nodes/ember/2.png', '/assets/nodes/ember/4.png', '/assets/nodes/ember/pink-3.png', '/assets/nodes/ember/pink-5.png'],
  cocoa: ['/assets/nodes/cocoa/1.png', '/assets/nodes/cocoa/2.png', '/assets/nodes/cocoa/3.png', '/assets/nodes/cocoa/4.png'],
  citrus: ['/assets/nodes/citrus/1.png', '/assets/nodes/citrus/2.png', '/assets/nodes/citrus/3.png', '/assets/nodes/citrus/4.png'],
  violet: ['/assets/nodes/violet/2.png', '/assets/nodes/violet/3.png', '/assets/nodes/violet/4.png'],
  tide: ['/assets/nodes/tide/2.png', '/assets/nodes/tide/3.png', '/assets/nodes/tide/4.png'],
  mocha: ['/assets/nodes/mocha/1.png', '/assets/nodes/mocha/2.png', '/assets/nodes/mocha/4.png'],
} satisfies Record<ThemeColorKey, readonly string[]>;

export const themeAssetManifest: Record<ThemeColorKey, readonly string[]> = themeAssets;
export const scatterAsset = '/assets/nodes/scatter-white.png';

// Chosen from the luminance of each image's central text region.
const whiteTextAssets = new Set([
  '/assets/nodes/cocoa/4.png', '/assets/nodes/ember/2.png', '/assets/nodes/ember/pink-5.png',
  '/assets/nodes/mocha/4.png', '/assets/nodes/tide/4.png', '/assets/nodes/violet/4.png',
]);

export function usesLightNodeText(asset: string): boolean {
  return whiteTextAssets.has(asset);
}

function hash(value: string): number {
  return [...value].reduce((result, character) => ((result * 31) + character.charCodeAt(0)) >>> 0, 0);
}

export function getNodeAsset(nodeId: string, colorKey: ThemeColorKey | null): string {
  if (colorKey === null) return scatterAsset;
  const options = themeAssetManifest[colorKey];
  return options[hash(nodeId) % options.length];
}
