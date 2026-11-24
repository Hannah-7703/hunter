import type { KeyPoint } from './domain';
export interface EditableNoteFields { title: string; keyPoints: KeyPoint[]; emotionInsight: { summary: string; detail: string } | null }
export interface NoteEditInput extends EditableNoteFields { expectedVersion: number }
export class NoteEditInputError extends Error { constructor() { super('INVALID_EDIT_INPUT'); } }
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function exact(value: Record<string, unknown>, keys: string[]) { return Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key)); }
const fail = (): never => { throw new NoteEditInputError(); };
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > max) return fail();
  return value.trim();
}
export function parseNoteEdit(value: unknown): NoteEditInput {
  if (!record(value) || !exact(value, ['expectedVersion', 'title', 'keyPoints', 'emotionInsight']) ||
    !Number.isSafeInteger(value.expectedVersion) || Number(value.expectedVersion) < 0 || !Array.isArray(value.keyPoints) || value.keyPoints.length < 1 || value.keyPoints.length > 20) return fail();
  const seen = new Set<string>();
  const keyPoints = value.keyPoints.map(item => {
    if (!record(item) || !exact(item, ['id', 'summary', 'detail']) || typeof item.id !== 'string' || !item.id || item.id.length > 200 || seen.has(item.id)) return fail();
    seen.add(item.id); return { id: item.id, summary: text(item.summary, 120), detail: text(item.detail, 4000) };
  });
  let emotionInsight: EditableNoteFields['emotionInsight'] = null;
  if (value.emotionInsight !== null) {
    if (!record(value.emotionInsight) || !exact(value.emotionInsight, ['summary', 'detail'])) return fail();
    emotionInsight = { summary: text(value.emotionInsight.summary, 120), detail: text(value.emotionInsight.detail, 4000) };
  }
  return { expectedVersion: value.expectedVersion as number, title: text(value.title, 80), keyPoints, emotionInsight };
}
export function parseRetryVersion(value: unknown): number {
  if (!record(value) || !exact(value, ['expectedVersion']) || !Number.isSafeInteger(value.expectedVersion) || Number(value.expectedVersion) < 0) return fail();
  return value.expectedVersion as number;
}

// A local draft may contain temporarily empty fields while the user is typing.
// Validate its structure without treating it as a valid server mutation.
export function parseNoteEditDraft(value: unknown): NoteEditInput {
  if (!record(value) || !Array.isArray(value.keyPoints)) return fail();
  const placeholder = (item: unknown): unknown => {
    if (!record(item)) return item;
    return { ...item, summary: typeof item.summary === 'string' && !item.summary.trim() ? '草稿' : item.summary, detail: typeof item.detail === 'string' && !item.detail.trim() ? '草稿' : item.detail };
  };
  parseNoteEdit({ ...value, title: typeof value.title === 'string' && !value.title.trim() ? '草稿' : value.title,
    keyPoints: value.keyPoints.map(placeholder), emotionInsight: value.emotionInsight === null ? null : placeholder(value.emotionInsight) });
  return value as unknown as NoteEditInput;
}
