import { describe, expect, it } from 'vitest';
import { parseNoteEdit, parseNoteEditDraft, parseRetryVersion } from '@/shared/noteEditing';
const edit = { expectedVersion: 1, title: '标题', keyPoints: [{ id: 'point', summary: '摘要', detail: '详情' }], emotionInsight: null };
describe('editable note contract', () => {
  it('recovers an unfinished empty draft without accepting it for server save', () => {
    const draft = { ...edit, title: '', keyPoints: [{ ...edit.keyPoints[0], summary: '  ', detail: '' }] };
    expect(parseNoteEditDraft(draft)).toEqual(draft);
    expect(() => parseNoteEdit(draft)).toThrow();
    expect(() => parseNoteEditDraft({ ...draft, original: 'hidden' })).toThrow();
  });
  it('allows title, point text and existing emotion text with a version', () => {
    expect(parseNoteEdit(edit)).toEqual(edit);
    expect(parseNoteEdit({ ...edit, emotionInsight: { summary: '情绪', detail: '依据' } }).emotionInsight).toEqual({ summary: '情绪', detail: '依据' });
  });
  it.each([
    { ...edit, original: 'overwrite' }, { ...edit, cleanedOriginal: 'overwrite' }, { ...edit, title: '' },
    { ...edit, expectedVersion: -1 }, { ...edit, keyPoints: [] }, { ...edit, keyPoints: [edit.keyPoints[0], edit.keyPoints[0]] },
    { ...edit, emotionInsight: { summary: '情绪', detail: '依据', valence: 'positive' } },
  ])('rejects immutable or malformed fields', input => { expect(() => parseNoteEdit(input)).toThrow('INVALID_EDIT_INPUT'); });
  it('requires only a stable expected version to explicitly retry', () => {
    expect(parseRetryVersion({ expectedVersion: 3 })).toBe(3);
    expect(() => parseRetryVersion({ expectedVersion: 3, userId: 'other' })).toThrow();
  });
});
