import { isOperationId } from '@/shared/noteOperation';
export interface LocalDraft { operationId: string; text: string; submitted: boolean; fromVoice?: boolean }
export interface DraftStorage { readonly length: number; key(index: number): string | null; getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
const prefix = (userId: string) => `aha-v3:${userId}:`;
const validSource = (draft: LocalDraft) => draft.fromVoice === undefined || typeof draft.fromVoice === 'boolean';
// Voice submission must never replace the active text editor pointer.
export function enqueueSubmittedDraft(storage: DraftStorage, userId: string, draft: LocalDraft): boolean {
  if (!draft.submitted || !isOperationId(draft.operationId) || !validSource(draft)) return false;
  try {
    const key = `${prefix(userId)}draft:${draft.operationId}`;
    const raw = storage.getItem(key);
    if (raw) {
      const existing = JSON.parse(raw) as LocalDraft;
      if (existing.operationId !== draft.operationId || existing.text !== draft.text ||
        (existing.fromVoice ?? false) !== (draft.fromVoice ?? false) || !existing.submitted) return false;
    }
    storage.setItem(key, JSON.stringify(draft));
    return true;
  } catch { return false; }
}
export function storeDraft(storage: DraftStorage, userId: string, draft: LocalDraft): boolean {
  try {
    storage.setItem(`${prefix(userId)}active`, draft.operationId);
    // Write the submitted flag last; a failed pointer write must not enqueue work.
    storage.setItem(`${prefix(userId)}draft:${draft.operationId}`, JSON.stringify(draft));
    return true;
  } catch { return false; }
}
export function restoreDraft(storage: DraftStorage, userId: string): LocalDraft | null {
  const id = storage.getItem(`${prefix(userId)}active`);
  if (!isOperationId(id)) return null;
  const raw = storage.getItem(`${prefix(userId)}draft:${id}`);
  if (!raw) return null;
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object') throw new Error('INVALID_LOCAL_DRAFT');
  const draft = value as LocalDraft;
  if (draft.operationId !== id || typeof draft.text !== 'string' || typeof draft.submitted !== 'boolean' || !validSource(draft)) throw new Error('INVALID_LOCAL_DRAFT');
  // Restoration does not delete data; only confirmed acceptance may do so.
  return draft;
}
export function clearAcceptedDraft(storage: DraftStorage, userId: string, operationId: string): boolean {
  try {
    storage.removeItem(`${prefix(userId)}draft:${operationId}`);
    if (storage.getItem(`${prefix(userId)}active`) === operationId) storage.removeItem(`${prefix(userId)}active`);
    return true;
  } catch { return false; }
}
export function restorePendingDrafts(storage: DraftStorage, userId: string): LocalDraft[] {
  const drafts: LocalDraft[] = [];
  // One key per operation avoids a shared queue index being overwritten by another tab.
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) {
    if (!key?.startsWith(`${prefix(userId)}draft:`)) continue;
    const value = JSON.parse(storage.getItem(key) ?? 'null') as LocalDraft | null;
    if (!value || !isOperationId(value.operationId) || key !== `${prefix(userId)}draft:${value.operationId}` || typeof value.text !== 'string' || typeof value.submitted !== 'boolean') throw new Error('INVALID_LOCAL_DRAFT');
    if (!validSource(value)) throw new Error('INVALID_LOCAL_DRAFT');
    if (value.submitted) drafts.push(value);
  }
  return drafts;
}
