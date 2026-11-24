import { operationDatabaseForUser, readNoteOperation } from './noteOperations';
import type { NoteEditInput } from '@/shared/noteEditing';
export class NoteMutationError extends Error {
  constructor(readonly code: 'EDIT_VERSION_CONFLICT' | 'NODE_NOT_READY' | 'OPERATION_BUSY' | 'NOT_RETRYABLE' | 'INVALID_EDIT_INPUT' | 'MUTATION_UNAVAILABLE', readonly status: number) { super(code); }
}
async function call(userId: string, name: string, args: Record<string, unknown>) {
  const { data, error } = await operationDatabaseForUser(userId).rpc(name, { p_user_id: userId, ...args });
  if (error) throw new NoteMutationError(error.code === '22023' ? 'INVALID_EDIT_INPUT' : 'MUTATION_UNAVAILABLE', error.code === '22023' ? 400 : 503);
  if (data === null) return null;
  const result = data as { status: string; contentVersion?: number };
  if (result.status === 'version_conflict') throw new NoteMutationError('EDIT_VERSION_CONFLICT', 409);
  if (result.status === 'not_ready') throw new NoteMutationError('NODE_NOT_READY', 409);
  if (result.status === 'busy') throw new NoteMutationError('OPERATION_BUSY', 409);
  if (result.status === 'not_retryable') throw new NoteMutationError('NOT_RETRYABLE', 409);
  return result;
}
export async function editNote(userId: string, noteId: string, input: NoteEditInput) {
  const { expectedVersion, ...edit } = input;
  const result = await call(userId, 'phase_3_edit_note', { p_note_id: noteId, p_expected_version: expectedVersion, p_edit: edit });
  if (!result) return null;
  if (result.status !== 'saved' || !Number.isSafeInteger(result.contentVersion)) throw new NoteMutationError('MUTATION_UNAVAILABLE', 503);
  return { contentVersion: result.contentVersion as number };
}
export async function retryOperation(userId: string, operationId: string, expectedVersion: number) {
  const result = await call(userId, 'phase_3_retry_operation', { p_operation_id: operationId, p_expected_version: expectedVersion });
  if (!result) return null;
  if (result.status !== 'ready') throw new NoteMutationError('MUTATION_UNAVAILABLE', 503);
  return readNoteOperation(userId, operationId);
}
