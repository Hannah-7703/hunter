import { operationDatabaseForUser } from './noteOperations';
import type { NodeExpectation, NodeMove } from '@/shared/nodeEditing';
import type { SavedTheme, ThemeEdit } from '@/shared/themeEditing';
export class CanvasMutationError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}
async function mutate(userId: string, name: string, args: Record<string, unknown>) {
  const { data, error } = await operationDatabaseForUser(userId).rpc(name, { p_user_id: userId, ...args });
  if (error) throw new CanvasMutationError(error.code === '22023' ? 'INVALID_CANVAS_INPUT' : 'CANVAS_UNAVAILABLE', error.code === '22023' ? 400 : 503);
  if (data === null) return null;
  if (data?.status === 'conflict') throw new CanvasMutationError('CANVAS_VERSION_CONFLICT', 409);
  if (data?.status !== 'saved') throw new CanvasMutationError('CANVAS_UNAVAILABLE', 503);
  return data;
}
export async function editTheme(userId: string, themeId: string, edit: ThemeEdit): Promise<SavedTheme | null> {
  const result = await mutate(userId, 'phase_4_edit_theme', { p_theme_id: themeId, p_edit: edit });
  return result?.theme ?? null;
}
export async function moveNode(userId: string, nodeId: string, input: NodeMove) {
  return mutate(userId, 'phase_4_mutate_node', { p_node_id: nodeId, p_expected: input.expected,
    p_position: { themeId: input.themeId, canvasX: input.canvasX, canvasY: input.canvasY }, p_request_id: null });
}
export async function removeNode(userId: string, nodeId: string, expected: NodeExpectation, requestId: string) {
  return mutate(userId, 'phase_4_mutate_node', { p_node_id: nodeId, p_expected: expected, p_position: null, p_request_id: requestId });
}
export async function reorderNodes(userId: string, themeId: string | null, expectedIds: string[], orderedIds: string[]) {
  return mutate(userId, 'phase_5_reorder_nodes', { p_theme_id: themeId, p_expected_ids: expectedIds, p_ordered_ids: orderedIds });
}
