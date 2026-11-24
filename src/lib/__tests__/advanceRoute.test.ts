import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ session: vi.fn(), advance: vi.fn() }));
vi.mock('@/lib/auth', () => ({ validateSession: mocks.session }));
vi.mock('@/lib/advanceOrganization', () => ({ advanceOrganization: mocks.advance }));
import { POST } from '@/app/api/operations/[operationId]/advance/route';
const operationId = '734cc890-1b04-4f37-b057-37900e7fac35';
const request = () => new Request('http://localhost/api/operations/advance', { method: 'POST' });
const context = (id = operationId) => ({ params: Promise.resolve({ operationId: id }) });
describe('organization advance route', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue({ userId: 'session-user' }); });
  it('rejects anonymous and malformed requests before work begins', async () => {
    mocks.session.mockResolvedValue(null);
    expect((await POST(request(), context())).status).toBe(401);
    mocks.session.mockResolvedValue({ userId: 'session-user' });
    expect((await POST(request(), context('invalid'))).status).toBe(400);
    expect(mocks.advance).not.toHaveBeenCalled();
  });
  it('uses authenticated identity and disables result caching', async () => {
    mocks.advance.mockResolvedValue({ operationId, stage: 'organized' });
    const response = await POST(request(), context());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.advance).toHaveBeenCalledWith('session-user', operationId);
  });
  it('hides absent/foreign operations and internal failures', async () => {
    mocks.advance.mockResolvedValue(null);
    expect((await POST(request(), context())).status).toBe(404);
    mocks.advance.mockRejectedValue(new Error('private data'));
    const response = await POST(request(), context());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('private data');
  });
});
