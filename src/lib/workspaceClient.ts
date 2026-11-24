import type { MindNode, Theme } from '@/shared/domain';
import type { NoteOperationStatus } from '@/shared/noteOperation';
import type { WorkspaceCollection, WorkspaceItems, WorkspaceNote, WorkspacePage } from '@/shared/workspace';

export class WorkspaceApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
export async function workspaceRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store', headers: { 'Content-Type': 'application/json', ...init?.headers } });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { code?: string };
    throw new WorkspaceApiError(response.status, body.code ?? 'REQUEST_FAILED');
  }
  return response.json() as Promise<T>;
}
export interface WorkspaceData { notes: WorkspaceNote[]; themes: Theme[]; nodes: MindNode[]; operations: NoteOperationStatus[] }
export async function loadCollection<K extends WorkspaceCollection>(collection: K, signal?: AbortSignal, expectedUserId?: string): Promise<WorkspaceItems[K][]> {
  let offset: number | null = 0;
  const items: WorkspaceItems[K][] = [];
  while (offset !== null) {
    const page: WorkspacePage<K> = await workspaceRequest(`/api/workspace?collection=${collection}&offset=${offset}&limit=100`, { signal, headers: expectedUserId ? { 'X-Workspace-User': expectedUserId } : undefined });
    if (!Array.isArray(page.items) || (page.nextOffset !== null && (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset))) throw new Error('INVALID_PAGINATION');
    items.push(...page.items);
    offset = page.nextOffset;
  }
  return items;
}
export async function loadWorkspace(signal?: AbortSignal, expectedUserId?: string): Promise<WorkspaceData> {
  const [notes, themes, nodes, operations] = await Promise.all([
    loadCollection('notes', signal, expectedUserId), loadCollection('themes', signal, expectedUserId), loadCollection('nodes', signal, expectedUserId), loadCollection('operations', signal, expectedUserId),
  ]);
  return { notes, themes, nodes, operations };
}
export function shouldAdvanceOrganization(operation: NoteOperationStatus, now = Date.now()): boolean {
  if (operation.stage !== 'pending') return false;
  if (!operation.errorCode) return true;
  return operation.retryCount < 3 && operation.nextRetryAt !== null && new Date(operation.nextRetryAt).getTime() <= now;
}
export function shouldAdvanceOperation(operation: NoteOperationStatus, now = Date.now()): boolean {
  if (!['pending', 'organized', 'classified', 'nodes_saved'].includes(operation.stage)) return false;
  return !operation.errorCode || (operation.retryCount < 3 && operation.nextRetryAt !== null && new Date(operation.nextRetryAt).getTime() <= now);
}
