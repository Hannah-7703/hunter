import type { KeyPoint, MindNode, Theme } from './domain';

export interface GraphCandidate extends KeyPoint { nodeId: string; noteId: string; isNew: boolean }
export interface ThemeMatch { pointId: string; themeId: string | null }
export interface ClusterGroup { title: string; semanticSummary: string; candidateIds: string[] }
export interface ClusterResult { groups: ClusterGroup[]; ungroupedIds: string[] }
export interface GraphSnapshot {
  noteId: string; operationId: string; keyPoints: KeyPoint[]; themes: Theme[]; nodes: MindNode[];
}
export class GraphResponseError extends Error { constructor() { super('GRAPH_INVALID_RESPONSE'); } }
export type ClusterValidationRule = 'invalid_output_shape' | 'invalid_group_shape' | 'invalid_candidate_id'
  | 'unknown_candidate_id' | 'duplicate_candidate_id' | 'missing_candidate_ids'
  | 'group_too_small' | 'invalid_title' | 'invalid_semantic_summary';
export class ClusterValidationError extends GraphResponseError {
  constructor(readonly validationRule: ClusterValidationRule, readonly candidateCount: number, readonly affectedCount?: number) { super(); }
}
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function exactKeys(value: Record<string, unknown>, keys: string[]) { return Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key)); }
function fail(): never { throw new GraphResponseError(); }

export function newCandidates(snapshot: GraphSnapshot): GraphCandidate[] {
  return snapshot.keyPoints.map((point, index) => ({ ...point, nodeId: `${snapshot.operationId}:node:${index}`, noteId: snapshot.noteId, isNew: true }));
}
export function scatterCandidates(snapshot: GraphSnapshot): GraphCandidate[] {
  return snapshot.nodes.filter(node => node.themeId === null).map(node => ({ id: node.sourceItemId, nodeId: node.id, noteId: node.noteId, summary: node.label, detail: node.detail, isNew: false }));
}
export function parseThemeMatches(value: unknown, points: readonly KeyPoint[], themes: readonly Theme[]): ThemeMatch[] {
  if (!record(value) || !exactKeys(value, ['matches']) || !Array.isArray(value.matches) || value.matches.length !== points.length) return fail();
  const pointIds = new Set(points.map(point => point.id)), themeIds = new Set(themes.map(theme => theme.id)), seen = new Set<string>();
  const matches = value.matches.map(item => {
    if (!record(item) || !exactKeys(item, ['pointId', 'themeId']) || typeof item.pointId !== 'string' || !pointIds.has(item.pointId) || seen.has(item.pointId) || (item.themeId !== null && (typeof item.themeId !== 'string' || !themeIds.has(item.themeId)))) return fail();
    seen.add(item.pointId);
    return { pointId: item.pointId, themeId: item.themeId as string | null };
  });
  return points.map(point => matches.find(match => match.pointId === point.id)!);
}
export function parseClusters(value: unknown, candidates: readonly GraphCandidate[]): ClusterResult {
  function reject(rule: ClusterValidationRule, affectedCount?: number): never {
    throw new ClusterValidationError(rule, candidates.length, affectedCount);
  }
  function text(value: unknown, max: number, rule: 'invalid_title' | 'invalid_semantic_summary'): string {
    if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > max) return reject(rule);
    return value.trim();
  }
  if (!record(value) || !exactKeys(value, ['groups', 'ungroupedIds']) || !Array.isArray(value.groups) || !Array.isArray(value.ungroupedIds)) return reject('invalid_output_shape');
  const allowed = new Set(candidates.map(item => item.id)), seen = new Set<string>();
  const take = (id: unknown): string => {
    if (typeof id !== 'string') return reject('invalid_candidate_id');
    if (!allowed.has(id)) return reject('unknown_candidate_id');
    if (seen.has(id)) return reject('duplicate_candidate_id');
    seen.add(id); return id;
  };
  const groups = value.groups.map(item => {
    if (!record(item) || !exactKeys(item, ['title', 'semanticSummary', 'candidateIds']) || !Array.isArray(item.candidateIds)) return reject('invalid_group_shape');
    if (item.candidateIds.length === 0) return reject('group_too_small', 0);
    return { title: text(item.title, 80, 'invalid_title'), semanticSummary: text(item.semanticSummary, 2000, 'invalid_semantic_summary'), candidateIds: item.candidateIds.map(take) };
  });
  const ungroupedIds = value.ungroupedIds.map(take);
  if (seen.size !== allowed.size) return reject('missing_candidate_ids', allowed.size - seen.size);
  // Validate the entire assignment before recovering singleton groups. This must
  // never hide duplicate, foreign or missing IDs in a discarded theme.
  return {
    groups: groups.filter(group => group.candidateIds.length >= 2),
    ungroupedIds: [...ungroupedIds, ...groups.filter(group => group.candidateIds.length === 1).flatMap(group => group.candidateIds)],
  };
}
export function shouldCluster(hasThemes: boolean, newScatterCount: number, totalScatterCount: number): boolean {
  return newScatterCount > 0 && (!hasThemes || totalScatterCount >= 5);
}
