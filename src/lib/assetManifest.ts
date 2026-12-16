import type { ThemeColorKey } from '@/shared/domain';
import optimizedMaterialAssets from './optimizedMaterialAssets.json';

// Keep material identities stable for color, text contrast and deterministic selection.
// Only the network URL changes; unknown assets continue to use their original URL.
export function getMaterialSrc(asset: string): string {
  return (optimizedMaterialAssets as Record<string, string>)[asset] ?? asset;
}

export const holdingJarAsset = getMaterialSrc('/assets/holding/candy-jar.png');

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

// Representative inner colors sampled from the displayed node assets.
const nodeFlowColors: Record<string, string> = {
  [scatterAsset]: '#ffffff',
  '/assets/nodes/breeze/1.png': '#e7c4d5',
  '/assets/nodes/breeze/2.png': '#e2b4c8',
  '/assets/nodes/breeze/3.png': '#f1ebc8',
  '/assets/nodes/breeze/4.png': '#9ed9df',
  '/assets/nodes/citrus/1.png': '#fc9e7c',
  '/assets/nodes/citrus/2.png': '#fae6a2',
  '/assets/nodes/citrus/3.png': '#fc9202',
  '/assets/nodes/citrus/4.png': '#fdb56a',
  '/assets/nodes/cocoa/1.png': '#e2d5be',
  '/assets/nodes/cocoa/2.png': '#f0e8c0',
  '/assets/nodes/cocoa/3.png': '#f5dda3',
  '/assets/nodes/cocoa/4.png': '#954925',
  '/assets/nodes/ember/2.png': '#5b0303',
  '/assets/nodes/ember/4.png': '#9f8481',
  '/assets/nodes/ember/pink-3.png': '#cd9793',
  '/assets/nodes/ember/pink-5.png': '#9e4652',
  '/assets/nodes/mocha/1.png': '#f1e4d1',
  '/assets/nodes/mocha/2.png': '#b19781',
  '/assets/nodes/mocha/4.png': '#653820',
  '/assets/nodes/sprout/2.png': '#d2ecb0',
  '/assets/nodes/sprout/4.png': '#becfb3',
  '/assets/nodes/tide/2.png': '#abbdce',
  '/assets/nodes/tide/3.png': '#799cb5',
  '/assets/nodes/tide/4.png': '#3e5673',
  '/assets/nodes/violet/2.png': '#cdc0f7',
  '/assets/nodes/violet/3.png': '#e6e2bc',
  '/assets/nodes/violet/4.png': '#4b0e56',
};

export function getNodeFlowColor(asset: string): string {
  return nodeFlowColors[asset] ?? '#ffffff';
}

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
