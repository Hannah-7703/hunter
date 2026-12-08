import { NoteOperationError, operationDatabaseForUser } from './noteOperations';
import type { GraphCandidate, GraphSnapshot } from '@/shared/graphAnalysis';
import type { KeyPoint, MindNode, Theme } from '@/shared/domain';
import { isKeyPointType, type KeyPointType } from '@/shared/keyPointTypes';

export async function withScatterTypes(userId: string, candidates: readonly GraphCandidate[]): Promise<GraphCandidate[]> {
  const noteIds = [...new Set(candidates.filter(point => !point.isNew && point.type === undefined).map(point => point.noteId))];
  if (!noteIds.length) return [...candidates];
  const db = operationDatabaseForUser(userId);
  const typesByNote = new Map<string, Map<string, KeyPointType>>();
  for (let offset = 0; offset < noteIds.length; offset += 100) {
    const { data, error } = await db.from('notes').select('id,key_points').eq('user_id', userId)
      .in('id', noteIds.slice(offset, offset + 100));
    if (error) throw new NoteOperationError('OPERATION_UNAVAILABLE', error.code);
    for (const note of data ?? []) {
      if (!Array.isArray(note.key_points)) continue;
      const types = new Map<string, KeyPointType>();
      for (const point of note.key_points) {
        if (typeof point?.id === 'string' && isKeyPointType(point.type)) types.set(point.id, point.type);
      }
      typesByNote.set(note.id, types);
    }
  }
  return candidates.map(point => {
    const type = !point.isNew && point.type === undefined ? typesByNote.get(point.noteId)?.get(point.id) : undefined;
    return type === undefined ? point : { ...point, type };
  });
}

export function decodeGraphSnapshot(value: unknown): GraphSnapshot {
  const raw = value as { operationId: string; noteId: string; keyPoints: KeyPoint[]; themes: Record<string, unknown>[]; nodes: Record<string, unknown>[] };
  const common = (row: Record<string, unknown>) => ({ id: row.id as string, userId: row.user_id as string, createdAt: row.created_at as string, updatedAt: row.updated_at as string });
  const themes: Theme[] = raw.themes.map(row => ({ ...common(row), title: row.title as string, semanticSummary: row.semantic_summary as string,
    titleSource: row.title_source as Theme['titleSource'], colorKey: row.color_key as Theme['colorKey'], canvasX: Number(row.canvas_x), canvasY: Number(row.canvas_y) }));
  const nodes: MindNode[] = raw.nodes.map(row => ({ ...common(row), noteId: row.note_id as string, sourceItemId: row.source_item_id as string,
    sourceType: 'note_key_point', themeId: row.theme_id as string | null, label: row.label as string, detail: row.detail as string, canvasX: Number(row.canvas_x), canvasY: Number(row.canvas_y),
    version: String(row.node_version ?? 1), listOrder: Number(row.list_order ?? 0) }));
  return { operationId: raw.operationId, noteId: raw.noteId, keyPoints: raw.keyPoints, themes, nodes };
}
export interface GraphLease {
  claimed: true; leaseToken: string; version: number; graphVersion: number; phase: 'initial' | 'cluster';
  snapshot: unknown; cachedMatches: unknown; cachedPlan: unknown;
  attempt: { id: string; captured: { phase: 'initial' | 'cluster'; snapshot: unknown }; result: unknown; previousErrorCode?: string | null } | null;
}
async function rpc(userId: string, name: string, values: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await operationDatabaseForUser(userId).rpc(name, { p_user_id: userId, ...values });
  if (error) throw new NoteOperationError('OPERATION_UNAVAILABLE', error.code);
  return data;
}
function args(operationId: string, lease: GraphLease) { return { p_operation_id: operationId, p_token: lease.leaseToken, p_version: lease.version }; }
export async function claimGraph(userId: string, operationId: string): Promise<GraphLease | { claimed: false } | null> {
  return await rpc(userId, 'phase_3_claim_graph', { p_operation_id: operationId }) as GraphLease | { claimed: false } | null;
}
export async function cacheGraph(userId: string, operationId: string, lease: GraphLease, kind: 'matches' | 'cluster' | 'plan', result: unknown): Promise<boolean> {
  return await rpc(userId, 'phase_3_cache_graph', { ...args(operationId, lease), p_kind: kind, p_result: result }) === true;
}
export async function refreshGraphSnapshot(userId: string, operationId: string, lease: GraphLease): Promise<unknown | null> {
  return await rpc(userId, 'phase_3_refresh_graph_snapshot', args(operationId, lease));
}
const graphCommitResults = ['COMMITTED', 'OPERATION_MISSING', 'STAGE_CHANGED', 'TASK_VERSION_CHANGED', 'LEASE_CHANGED', 'LEASE_EXPIRED',
  'PLAN_MISSING', 'PLAN_PHASE_CHANGED', 'GRAPH_VERSION_CHANGED', 'RELOCATION_CHANGED', 'COMMIT_REJECTED'] as const;
type GraphCommitResult = typeof graphCommitResults[number];
export async function commitGraph(userId: string, operationId: string, lease: GraphLease): Promise<GraphCommitResult> {
  const result = await rpc(userId, 'phase_3_commit_graph_detailed', args(operationId, lease));
  const status = graphCommitResults.find(value => value === result);
  if (!status) throw new NoteOperationError('OPERATION_UNAVAILABLE');
  return status;
}
export async function failGraph(userId: string, operationId: string, lease: GraphLease, code: string): Promise<void> {
  await rpc(userId, 'phase_3_fail_graph', { ...args(operationId, lease), p_code: code });
}
export async function cleanupGraph(userId: string, operationId: string): Promise<void> {
  await rpc(userId, 'phase_3_cleanup_graph', { p_operation_id: operationId });
}
