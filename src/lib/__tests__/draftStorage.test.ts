import { describe, expect, it } from 'vitest';
import { clearAcceptedDraft, restoreDraft, restorePendingDrafts, storeDraft, type DraftStorage } from '@/lib/draftStorage';
class MemoryStorage implements DraftStorage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
  removeItem(key: string) { this.data.delete(key); }
}
const first = { operationId: '734cc890-1b04-4f37-b057-37900e7fac35', text: '第一篇原文', submitted: false };
const second = { operationId: '734cc890-1b04-4f37-b057-37900e7fac36', text: '第二篇草稿', submitted: false };
describe('user-scoped durable local drafts', () => {
  it('restores repeatedly without deleting content and never exposes another account', () => {
    const storage = new MemoryStorage(); storeDraft(storage, 'user-a', first);
    expect(restoreDraft(storage, 'user-a')).toEqual(first);
    expect(restoreDraft(storage, 'user-a')).toEqual(first);
    expect(restoreDraft(storage, 'user-b')).toBeNull();
    expect(restorePendingDrafts(storage, 'user-a')).toEqual([]);
  });
  it('recovers all submitted operations independently of the active draft pointer', () => {
    const storage = new MemoryStorage();
    storeDraft(storage, 'a', { ...first, submitted: true });
    storeDraft(storage, 'a', { ...second, submitted: true });
    expect(restorePendingDrafts(storage, 'a')).toHaveLength(2);
    expect(restorePendingDrafts(storage, 'b')).toEqual([]);
  });
  it('clears only the accepted operation and keeps a newer active draft', () => {
    const storage = new MemoryStorage();
    storeDraft(storage, 'a', { ...first, submitted: true }); storeDraft(storage, 'a', second);
    expect(clearAcceptedDraft(storage, 'a', first.operationId)).toBe(true);
    expect(restoreDraft(storage, 'a')).toEqual(second);
    expect(restorePendingDrafts(storage, 'a')).toEqual([]);
  });
  it('reports local failure and does not mark a draft submitted when pointer storage fails', () => {
    const storage = new MemoryStorage(); storeDraft(storage, 'a', first);
    storage.setItem = () => { throw new Error('quota'); };
    expect(storeDraft(storage, 'a', { ...first, submitted: true })).toBe(false);
    expect(restoreDraft(storage, 'a')).toEqual(first);
    expect(restorePendingDrafts(storage, 'a')).toEqual([]);
  });
  it('reports corrupted data rather than silently claiming a successful recovery', () => {
    const storage = new MemoryStorage(); storeDraft(storage, 'a', first);
    storage.data.set(`aha-v3:a:draft:${first.operationId}`, '{');
    expect(() => restoreDraft(storage, 'a')).toThrow();
  });
});
