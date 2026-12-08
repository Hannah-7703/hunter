import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ session: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/auth', () => ({ validateSession: mocks.session }));
vi.mock('@/lib/noteOperations', () => ({ operationDatabaseForUser: () => ({ rpc: mocks.rpc }) }));
import { PATCH } from '@/app/api/node-order/route';

const request = (body: unknown, user = 'user') => new Request('http://localhost/api/node-order', {
  method: 'PATCH', headers: { 'X-Workspace-User': user }, body: JSON.stringify(body),
});
describe('detail list ordering boundary', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue({ userId: 'user' }); mocks.rpc.mockResolvedValue({ data: { status: 'saved' }, error: null }); });
  it('sends a complete owned order to one database transaction', async () => {
    const body = { themeId: null, expectedIds: ['a', 'b'], orderedIds: ['b', 'a'] };
    expect((await PATCH(request(body))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('phase_5_reorder_nodes', {
      p_user_id: 'user', p_theme_id: null, p_expected_ids: ['a', 'b'], p_ordered_ids: ['b', 'a'],
    });
  });
  it('rejects forged identity and extra fields', async () => {
    const body = { themeId: 'theme', expectedIds: ['a'], orderedIds: ['a'] };
    expect((await PATCH(request(body, 'other'))).status).toBe(401);
    expect((await PATCH(request({ ...body, userId: 'other' }))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
