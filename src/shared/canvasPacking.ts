import { placeCircle, type Circle } from './automaticLayout';
import type { MindNode, Theme } from './domain';

const diameters = [136, 150, 170, 198] as const;
export const THEME_GAP = 360;
export const NODE_GAP = 24;

export function nodeDiameter(id: string, themed: boolean): number {
  return themed ? diameters[id.charCodeAt(id.length - 1) % diameters.length] : 106;
}

export function nodeRadius(id: string, themed: boolean): number {
  return nodeDiameter(id, themed) / 2 + 8;
}

export function packTheme(nodeIds: readonly string[]) {
  const occupied: Circle[] = [{ id: 'theme-label', x: 0, y: 0, radius: 40 }];
  const ordered = [...nodeIds].sort((a, b) => nodeRadius(b, true) - nodeRadius(a, true) || a.localeCompare(b, 'en'));
  const nodes = ordered.map(id => {
    const position = placeCircle(id, nodeRadius(id, true), { x: 0, y: 0 }, occupied, NODE_GAP);
    occupied.push(position);
    return position;
  });
  return { nodes, radius: Math.max(40, ...nodes.map(node => Math.hypot(node.x, node.y) + node.radius)) };
}

export function repackCanvas(themes: readonly Theme[], nodes: readonly MindNode[]) {
  const footprints: Circle[] = [];
  const positions: { id: string; x: number; y: number }[] = [];
  const orderedThemes = [...themes].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  for (const theme of orderedThemes) {
    const members = nodes.filter(node => node.themeId === theme.id);
    if (!members.length) continue;
    const packed = packTheme(members.map(node => node.id));
    const center = placeCircle(theme.id, packed.radius, { x: 0, y: 0 }, footprints, THEME_GAP);
    footprints.push(center);
    for (const node of packed.nodes) positions.push({ id: node.id, x: center.x + node.x, y: center.y + node.y });
  }
  const occupied = [...footprints];
  const scatterCenter = { x: Math.max(0, ...footprints.map(theme => theme.x + theme.radius)) + 220, y: 0 };
  for (const node of [...nodes].filter(node => node.themeId === null).sort((a, b) => a.id.localeCompare(b.id, 'en'))) {
    const position = placeCircle(node.id, nodeRadius(node.id, false), scatterCenter, occupied, NODE_GAP);
    occupied.push(position);
    positions.push({ id: node.id, x: position.x, y: position.y });
  }
  return { themes: footprints.map(({ id, x, y }) => ({ id, x, y })), nodes: positions };
}
