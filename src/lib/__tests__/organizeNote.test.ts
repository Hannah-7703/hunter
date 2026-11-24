import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ chat: vi.fn() }));
vi.mock('@/lib/deepseekClient', () => ({ deepseekChat: mocks.chat }));
import { organizeNote } from '@/lib/organizeNote';
const operationId = '734cc890-1b04-4f37-b057-37900e7fac35';
const output = { hasSubstance: true, title: '一次复盘', cleanedOriginal: '整理文本', keyPoints: [{ summary: '方法', detail: '保留方法', type: '工作总结/复盘' }], emotionInsight: { present: false, valence: 'neutral' } };
describe('new organization transport', () => {
  beforeEach(() => vi.resetAllMocks());
  it('accepts one point with a stable identity and preserves original request text', async () => {
    mocks.chat.mockResolvedValue({ content: JSON.stringify(output) });
    const result = await organizeNote(operationId, '  原始输入\n');
    expect(result.hasSubstance && result.keyPoints[0].id).toBe(`${operationId}:kp:0`);
    expect(result.hasSubstance && result.keyPoints[0].type).toBe('工作总结/复盘');
    expect(mocks.chat.mock.calls[0][0][1].content).toBe('  原始输入\n');
  });
  it('does not retry transport failures outside the persisted retry budget', async () => {
    mocks.chat.mockResolvedValue({ error: { code: 'AI_TIMEOUT' } });
    await expect(organizeNote(operationId, '有效输入')).rejects.toMatchObject({ code: 'AI_TIMEOUT' });
    expect(mocks.chat).toHaveBeenCalledTimes(1);
  });
  it('treats zero points and invalid JSON as failures rather than success', async () => {
    mocks.chat.mockResolvedValue({ content: JSON.stringify({ ...output, keyPoints: [] }) });
    await expect(organizeNote(operationId, '有效输入')).rejects.toMatchObject({ code: 'AI_INVALID_RESPONSE' });
    mocks.chat.mockResolvedValue({ content: '{' });
    await expect(organizeNote(operationId, '有效输入')).rejects.toMatchObject({ code: 'AI_INVALID_RESPONSE' });
  });
  it('rejects invalid input before spending an AI request', async () => {
    await expect(organizeNote(operationId, '！？')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(mocks.chat).not.toHaveBeenCalled();
  });
  it.each([undefined, '自造类型'])('rejects fresh model results with type %s', async type => {
    mocks.chat.mockResolvedValue({ content: JSON.stringify({ ...output, keyPoints: [{ ...output.keyPoints[0], type }] }) });
    await expect(organizeNote(operationId, '有效输入')).rejects.toMatchObject({ code: 'AI_INVALID_RESPONSE' });
  });
});
