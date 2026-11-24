import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ session: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/auth', () => ({ validateSession: mocks.session }));
vi.mock('@/lib/readWorkspace', () => ({ readWorkspacePage: mocks.read }));
import { GET } from '@/app/api/workspace/route';
describe('workspace reads', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue({ userId: 'session-user' }); });
  it('rejects a stale account page before querying the database', async () => {
    const response = await GET(new Request('http://localhost/api/workspace', { headers: { 'X-Workspace-User': 'previous-user' } }));
    expect(response.status).toBe(401); expect(mocks.read).not.toHaveBeenCalled();
  });
  it('returns real empty data with explicit pagination and session-scoped reads', async () => {
    mocks.read.mockResolvedValue({ items: [], total: 0, offset: 0, nextOffset: null });
    const response = await GET(new Request('http://localhost/api/workspace?collection=nodes'));
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect((await response.json()).items).toEqual([]);
    expect(mocks.read).toHaveBeenCalledWith('session-user', 'nodes', 0, 100);
  });
  it.each(['userId=other', 'limit=101', 'offset=-1', 'collection=secret', 'limit=NaN'])('rejects %s', query => {
    return GET(new Request(`http://localhost/api/workspace?${query}`)).then(response => {
      expect(response.status).toBe(400); expect(mocks.read).not.toHaveBeenCalled();
    });
  });
  it('refuses anonymous reads and does not replace failures with fixtures', async () => {
    mocks.session.mockResolvedValue(null);
    expect((await GET(new Request('http://localhost'))).status).toBe(401);
    mocks.session.mockResolvedValue({ userId: 'session-user' }); mocks.read.mockRejectedValue(new Error('private'));
    const response = await GET(new Request('http://localhost'));
    expect(response.status).toBe(503); expect(await response.text()).not.toContain('private');
  });
});
