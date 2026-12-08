import { createClient } from '@supabase/supabase-js';
import type { NoteOperationStatus, OperationStage, OrganizedResult, ProcessingStage, SubmitNoteInput } from '@/shared/noteOperation';
import { isOperationId } from '@/shared/noteOperation';

export class NoteOperationError extends Error {
  constructor(readonly code: 'OPERATION_CONFLICT' | 'OPERATION_DELETED' | 'OPERATION_UNAVAILABLE', readonly databaseCode?: string) { super(code); }
}
function database() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new NoteOperationError('OPERATION_UNAVAILABLE');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
// Shared server-only connection factory; no client import or key exposure.
export function operationDatabaseForUser(userId: string) {
  requireUser(userId);
  return database();
}
function requireUser(userId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) throw new NoteOperationError('OPERATION_UNAVAILABLE');
}
export function publicOperationStatus(row: Record<string, unknown>): NoteOperationStatus {
  return {
    operationId: row.operation_id as string, noteId: row.note_id as string,
    stage: row.stage as OperationStage, version: Number(row.version),
    failedStage: row.failed_stage as ProcessingStage | null, errorCode: row.error_code as string | null,
    retryCount: Number(row.retry_count), nextRetryAt: row.next_retry_at as string | null,
    clusterOutcome: row.cluster_outcome as NoteOperationStatus['clusterOutcome'] ?? null,
  };
}
export async function acceptNote(userId: string, input: SubmitNoteInput): Promise<NoteOperationStatus> {
  requireUser(userId);
  const { data, error } = await database().rpc('phase_3_accept_note', {
    p_user_id: userId, p_operation_id: input.operationId, p_content: input.content, p_from_voice: input.fromVoice,
  });
  if (error?.message === 'OPERATION_CONFLICT' || error?.message === 'OPERATION_DELETED') throw new NoteOperationError(error.message);
  if (error || !data) throw new NoteOperationError('OPERATION_UNAVAILABLE');
  return publicOperationStatus(data as Record<string, unknown>);
}
export async function readNoteOperation(userId: string, operationId: string): Promise<NoteOperationStatus | null> {
  requireUser(userId);
  if (!isOperationId(operationId)) return null;
  const { data, error } = await database().from('note_operations')
    .select('operation_id,note_id,stage,version,failed_stage,error_code,retry_count,next_retry_at,cluster_outcome')
    .eq('user_id', userId).eq('operation_id', operationId).maybeSingle();
  if (error) throw new NoteOperationError('OPERATION_UNAVAILABLE');
  return data ? publicOperationStatus(data) : null;
}

export type OrganizationClaim = { claimed: false } | { claimed: true; leaseToken: string; version: number; original: string; cachedResult: unknown };
async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await database().rpc(name, args);
  if (error) throw new NoteOperationError('OPERATION_UNAVAILABLE', error.code);
  return data;
}
export async function claimOrganization(userId: string, operationId: string): Promise<OrganizationClaim | null> {
  requireUser(userId);
  if (!isOperationId(operationId)) return null;
  const data = await rpc('phase_3_claim_organization', { p_user_id: userId, p_operation_id: operationId });
  if (data === null) return null;
  if (typeof data !== 'object' || !data) throw new NoteOperationError('OPERATION_UNAVAILABLE');
  const row = data as Record<string, unknown>;
  if (row.claimed === false) return { claimed: false };
  if (row.claimed !== true || typeof row.leaseToken !== 'string' || !Number.isSafeInteger(row.version) || typeof row.original !== 'string') throw new NoteOperationError('OPERATION_UNAVAILABLE');
  return { claimed: true, leaseToken: row.leaseToken, version: row.version as number, original: row.original, cachedResult: row.cachedResult };
}
type Lease = Extract<OrganizationClaim, { claimed: true }>;
function leaseArgs(userId: string, operationId: string, lease: Lease) {
  requireUser(userId);
  return { p_user_id: userId, p_operation_id: operationId, p_token: lease.leaseToken, p_version: lease.version };
}
export async function cacheOrganization(userId: string, operationId: string, lease: Lease, result: OrganizedResult): Promise<boolean> {
  return await rpc('phase_3_cache_organization', { ...leaseArgs(userId, operationId, lease), p_result: result }) === true;
}
export async function commitOrganization(userId: string, operationId: string, lease: Lease): Promise<boolean> {
  return await rpc('phase_3_commit_organization', leaseArgs(userId, operationId, lease)) === true;
}
export async function failOrganization(userId: string, operationId: string, lease: Lease, code: string): Promise<void> {
  await rpc('phase_3_fail_organization', { ...leaseArgs(userId, operationId, lease), p_code: code });
}
