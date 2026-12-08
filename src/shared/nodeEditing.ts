import type { MindNode, Theme } from './domain';
import { nodeDiameter } from './canvasPacking';

export type NodePosition = Pick<MindNode, 'themeId' | 'canvasX' | 'canvasY'>;
export type NodeMoveSource = 'canvas' | 'holding';
export type NodeExpectation = Pick<MindNode, 'version'>;
export type NodeMove = NodePosition & { expected: NodeExpectation };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).length === allowed.length && Object.keys(value).every(key => allowed.includes(key));
const position = (value: Record<string, unknown>) => (value.themeId === null || typeof value.themeId === 'string' && value.themeId.length > 0 && value.themeId.length <= 200)
  && typeof value.canvasX === 'number' && Number.isFinite(value.canvasX) && Math.abs(value.canvasX) < 1e12
  && typeof value.canvasY === 'number' && Number.isFinite(value.canvasY) && Math.abs(value.canvasY) < 1e12;
export function parseNodeExpectation(value: unknown): NodeExpectation {
  if (!object(value) || !keys(value, ['version']) || typeof value.version !== 'string'
    || !/^[1-9][0-9]{0,18}$/.test(value.version)
    || value.version.length === 19 && value.version > '9223372036854775807') throw new Error('INVALID_NODE_INPUT');
  return value as NodeExpectation;
}
export function parseNodeMove(value: unknown): NodeMove {
  if (!object(value) || !keys(value, ['themeId', 'canvasX', 'canvasY', 'expected']) || !position(value)) throw new Error('INVALID_NODE_INPUT');
  return { themeId: value.themeId as string | null, canvasX: value.canvasX as number, canvasY: value.canvasY as number, expected: parseNodeExpectation(value.expected) };
}
export const nodeExpectation = (node: MindNode): NodeExpectation => ({ version: node.version });

export function orderedContextNodes(nodes: readonly MindNode[], themeId: string | null): MindNode[] {
  return nodes.filter(node => node.themeId === themeId)
    .sort((a, b) => a.listOrder - b.listOrder || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

export function moveContextNode(ids: readonly string[], sourceId: string, targetId: string): string[] {
  const from = ids.indexOf(sourceId), to = ids.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return [...ids];
  const next = ids.filter(id => id !== sourceId);
  next.splice(next.indexOf(targetId) + (from < to ? 1 : 0), 0, sourceId);
  return next;
}

export type ThemeFootprint = { id: string; x: number; y: number; radius: number };
export function themeFootprints(themes: readonly Theme[], nodes: readonly MindNode[], excludedId: string): ThemeFootprint[] {
  return themes.map(theme => ({ id: theme.id, x: theme.canvasX, y: theme.canvasY,
    radius: Math.max(40, ...nodes.filter(node => node.id !== excludedId && node.themeId === theme.id)
      .map(node => Math.hypot(node.canvasX - theme.canvasX, node.canvasY - theme.canvasY) + nodeDiameter(node.id, true) / 2)) }));
}
export function dropTheme(node: MindNode, x: number, y: number, footprints: readonly ThemeFootprint[]): string | null {
  const diameter = nodeDiameter(node.id, node.themeId !== null);
  const targets = footprints.filter(theme => Math.hypot(x - theme.x, y - theme.y) <= theme.radius + diameter / 2)
    .sort((a, b) => Math.hypot(x - a.x, y - a.y) - Math.hypot(x - b.x, y - b.y) || a.id.localeCompare(b.id, 'en'));
  if (targets.length) return targets[0].id;
  const original = footprints.find(theme => theme.id === node.themeId);
  return original && Math.hypot(x - original.x, y - original.y) <= original.radius + diameter ? node.themeId : null;
}

export function magnetizedPosition(node: MindNode, next: NodePosition, footprints: readonly ThemeFootprint[], scale: number): NodePosition {
  if (next.themeId === null || next.themeId === node.themeId) return next;
  const target = footprints.find(theme => theme.id === next.themeId);
  if (!target) return next;
  const dx = target.x - next.canvasX, dy = target.y - next.canvasY;
  const distance = Math.hypot(dx, dy);
  if (distance === 0) return next;
  const travel = Math.min(12, nodeDiameter(node.id, next.themeId !== null) * scale * .35) / Math.max(scale, .01);
  const boundedTravel = Math.min(travel, distance * .18);
  return { ...next, canvasX: next.canvasX + dx / distance * boundedTravel, canvasY: next.canvasY + dy / distance * boundedTravel };
}

export type LocationTarget = { kind: 'theme' | 'node'; id: string };
export function noteLocations(pointIds: readonly string[], nodes: readonly MindNode[]): LocationTarget[] {
  const bySource = new Map(nodes.map(node => [node.sourceItemId, node]));
  const targets: LocationTarget[] = [];
  for (const id of pointIds) {
    const node = bySource.get(id);
    if (!node) continue;
    const next: LocationTarget = node.themeId ? { kind: 'theme', id: node.themeId } : { kind: 'node', id: node.id };
    const last = targets.at(-1);
    if (!last || next.kind !== 'theme' || last.kind !== 'theme' || next.id !== last.id) targets.push(next);
  }
  return targets;
}
