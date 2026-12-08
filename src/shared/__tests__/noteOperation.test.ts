import { describe, expect, it } from 'vitest';
import { parseOrganizedResult, parseSubmitNote } from '@/shared/noteOperation';

const operationId = '734cc890-1b04-4f37-b057-37900e7fac35';
const validResult = {
  hasSubstance: true, title: '记录复盘', cleanedOriginal: '保留可复用的方法。',
  keyPoints: [{ summary: '沉淀方法', detail: '记录可以再次使用的方法。' }],
  emotionInsight: { present: false, valence: 'neutral' },
};
describe('Phase 3 submission and organized result contract', () => {
  it('preserves exact original input and normalizes only the operation identity', () => {
    expect(parseSubmitNote({ operationId: operationId.toUpperCase(), content: '  原始输入\n ' }))
      .toEqual({ operationId, content: '  原始输入\n ', fromVoice: false });
  });
  it.each(['', '  ', '！？✨', '嗯……', '啊？', '嗯，呃！', 'x'.repeat(12001)])('rejects invalid input without saving or calling AI', content => {
    expect(() => parseSubmitNote({ operationId, content })).toThrow('INVALID_INPUT');
  });
  it.each(['复盘', '用户反馈', '嗯，我想复盘'])('keeps short or substantive input for AI judgment', content => {
    expect(parseSubmitNote({ operationId, content }).content).toBe(content);
  });
  it('rejects spoofed user identity, invalid voice sources, and unstable operation ids', () => {
    expect(() => parseSubmitNote({ operationId, content: '文字', userId: 'another' })).toThrow();
    expect(() => parseSubmitNote({ operationId, content: '文字', fromVoice: 'true' })).toThrow();
    expect(() => parseSubmitNote({ operationId: 'random', content: '文字' })).toThrow();
  });
  it.each([true, false])('accepts boolean voice source %s and preserves exact content', fromVoice => {
    expect(parseSubmitNote({ operationId, content: '  语音原稿\n', fromVoice }))
      .toEqual({ operationId, content: '  语音原稿\n', fromVoice });
  });
  it.each([null, 1, 0, {}, []])('rejects non-boolean source %j', fromVoice => {
    expect(() => parseSubmitNote({ operationId, content: '原稿', fromVoice })).toThrow();
  });
  it('allows exactly one point and derives stable point ids independently of model ids', () => {
    const result = parseOrganizedResult(validResult, operationId);
    expect(result.hasSubstance && result.keyPoints).toEqual([{ id: `${operationId}:kp:0`, ...validResult.keyPoints[0] }]);
    expect(parseOrganizedResult(validResult, operationId)).toEqual(result);
  });
  it.each([
    { scenario: 'zero points', keyPoints: [] },
    { scenario: 'empty summary', keyPoints: [{ summary: '', detail: '详情' }] },
    { scenario: 'non-string detail', keyPoints: [{ summary: '摘要', detail: 123 }] },
  ])('rejects $scenario', ({ keyPoints }) => {
    expect(() => parseOrganizedResult({ ...validResult, keyPoints }, operationId)).toThrow('AI_INVALID_RESPONSE');
  });
  it('requires a boolean substance marker and valid emotion enum', () => {
    expect(() => parseOrganizedResult({ ...validResult, hasSubstance: 'true' }, operationId)).toThrow();
    expect(() => parseOrganizedResult({ ...validResult, emotionInsight: { present: true, valence: 'sad', summary: '摘要', detail: '详情' } }, operationId)).toThrow();
    expect(parseOrganizedResult({ hasSubstance: false }, operationId)).toEqual({ hasSubstance: false });
  });
});
