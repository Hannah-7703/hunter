import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ session: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/auth', () => ({ validateSession: mocks.session }));
vi.mock('@/lib/noteOperations', () => ({ operationDatabaseForUser: () => ({ rpc: mocks.rpc }) }));
import { DELETE, PATCH } from '@/app/api/nodes/[nodeId]/route';
const expected = { version: '1' };
const params = { params: Promise.resolve({ nodeId: 'node' }) };
const request = (body: unknown, user = 'user') => new Request('http://localhost/api/nodes/node', { method: 'POST', headers: { 'X-Workspace-User': user }, body: JSON.stringify(body) });
describe('node mutation HTTP boundary', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue({ userId: 'user' }); mocks.rpc.mockResolvedValue({ data: { status: 'saved' }, error: null }); });
  it('rejects account changes and forged fields before touching storage', async () => {
    expect((await PATCH(request({ themeId: null, canvasX: 1, canvasY: 2, expected }, 'other'), params)).status).toBe(401);
    expect((await PATCH(request({ themeId: null, canvasX: 1, canvasY: 2, expected, userId: 'other' }), params)).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('passes owned mutation and complete expected state to one transaction', async () => {
    expect((await PATCH(request({ themeId: 'theme', canvasX: 1, canvasY: 2, expected }), params)).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('phase_4_mutate_node', { p_user_id: 'user', p_node_id: 'node', p_expected: expected, p_position: { themeId: 'theme', canvasX: 1, canvasY: 2 }, p_request_id: null });
  });
  it('requires stable deletion identity and preserves it on retries', async () => {
    expect((await DELETE(request({ expected }), params)).status).toBe(400);
    const requestId = '12345678-1234-1234-1234-123456789012';
    expect((await DELETE(request({ expected, requestId }), params)).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith('phase_4_mutate_node', { p_user_id: 'user', p_node_id: 'node', p_expected: expected, p_position: null, p_request_id: requestId });
  });
  it('distinguishes conflicts, absent owned rows and database errors', async () => {
    const body = { themeId: null, canvasX: 1, canvasY: 2, expected };
    mocks.rpc.mockResolvedValueOnce({ data: { status: 'conflict' }, error: null });
    expect((await PATCH(request(body), params)).status).toBe(409);
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
    expect((await PATCH(request(body), params)).status).toBe(404);
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501' } });
    expect((await PATCH(request(body), params)).status).toBe(503);
  });
});
