import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ session: vi.fn(), accept: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/auth', () => ({ validateSession: mocks.session }));
vi.mock('@/lib/noteOperations', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/noteOperations')>(), acceptNote: mocks.accept, readNoteOperation: mocks.read,
}));
import { POST } from '@/app/api/operations/route';
import { GET } from '@/app/api/operations/[operationId]/route';
import { NoteOperationError } from '@/lib/noteOperations';
const operationId = '734cc890-1b04-4f37-b057-37900e7fac35';
const request = (body: unknown) => new Request('http://localhost/api/operations', { method: 'POST', body: JSON.stringify(body) });
describe('desktop operation boundary', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue({ userId: 'session-user' }); });
  it('refuses anonymous requests before persistence', async () => {
    mocks.session.mockResolvedValue(null);
    expect((await POST(request({ operationId, content: '内容' }))).status).toBe(401);
    expect(mocks.accept).not.toHaveBeenCalled();
  });
  it('uses session identity and returns only the saved operation status', async () => {
    mocks.accept.mockResolvedValue({ operationId, noteId: 'note', stage: 'pending' });
    const response = await POST(request({ operationId, content: '  内容\n' }));
    expect(response.status).toBe(202);
    expect(mocks.accept).toHaveBeenCalledWith('session-user', { operationId, content: '  内容\n', fromVoice: false });
  });
  it('passes the confirmed voice source with exact text through the existing endpoint', async () => {
    mocks.accept.mockResolvedValue({ operationId, noteId: 'voice-note', stage: 'pending' });
    expect((await POST(request({ operationId, content: '  录音确认稿\n', fromVoice: true }))).status).toBe(202);
    expect(mocks.accept).toHaveBeenCalledWith('session-user', { operationId, content: '  录音确认稿\n', fromVoice: true });
  });
  it('rejects spoofed user and invalid JSON', async () => {
    expect((await POST(request({ operationId, content: '内容', userId: 'other' }))).status).toBe(400);
    expect((await POST(new Request('http://localhost', { method: 'POST', body: '{' }))).status).toBe(400);
    expect(mocks.accept).not.toHaveBeenCalled();
  });
  it('rejects punctuation and fillers without creating a note', async () => {
    const response = await POST(request({ operationId, content: '嗯……啊？' }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: 'INVALID_INPUT' });
    expect(mocks.accept).not.toHaveBeenCalled();
  });
  it('distinguishes duplicate operation conflicts without exposing database errors', async () => {
    mocks.accept.mockRejectedValue(new NoteOperationError('OPERATION_CONFLICT'));
    expect((await POST(request({ operationId, content: '内容' }))).status).toBe(409);
    mocks.accept.mockRejectedValue(new Error('private input and credentials'));
    const response = await POST(request({ operationId, content: '内容' }));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('private');
  });
  it('scopes status reads to the session user and hides missing/foreign operations', async () => {
    mocks.read.mockResolvedValue(null);
    expect((await GET(new Request('http://localhost'), { params: Promise.resolve({ operationId }) })).status).toBe(404);
    expect(mocks.read).toHaveBeenCalledWith('session-user', operationId);
  });
});
