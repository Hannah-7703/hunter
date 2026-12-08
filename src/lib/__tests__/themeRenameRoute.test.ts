import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ session: vi.fn(), database: vi.fn() }));
vi.mock('@/lib/auth', () => ({ validateSession: mocks.session }));
vi.mock('@/lib/noteOperations', () => ({ operationDatabaseForUser: mocks.database }));
import { PATCH } from '@/app/api/themes/[themeId]/route';

const userId = 'current-user';
const themeId = 'theme-1';
const request = (body: unknown, user = userId) => PATCH(new Request('http://localhost/api/themes/theme-1', {
  method: 'PATCH', headers: { 'X-Workspace-User': user }, body: JSON.stringify(body),
}), { params: Promise.resolve({ themeId }) });

function mockThemes(data: unknown) {
  const rpc = vi.fn().mockResolvedValue({ data, error: null });
  mocks.database.mockReturnValue({ rpc });
  return rpc;
}
const saved = { id: themeId, title: '新主题', titleSource: 'user', semanticSummary: '语义摘要' };

describe('theme title editing', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue({ userId }); });

  it('rejects a stale session header and invalid title before any database access', async () => {
    expect((await request({ title: '新主题', expectedTitle: '原主题' }, 'other-user')).status).toBe(401);
    expect((await request({ title: '  ', expectedTitle: '原主题' })).status).toBe(400);
    expect(mocks.database).not.toHaveBeenCalled();
  });

  it('updates the owned theme and records the successful rename', async () => {
    const rpc = mockThemes({ status: 'saved', theme: saved });
    const response = await request({ title: ' 新主题 ', expectedTitle: '原主题' });
    expect(await response.json()).toEqual(saved);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('phase_4_edit_theme', { p_user_id: userId, p_theme_id: themeId, p_edit: { title: '新主题', expectedTitle: '原主题' } });
  });

  it('does not record unchanged titles or successful retries of a completed rename', async () => {
    mockThemes({ status: 'saved', theme: saved });
    expect((await request({ title: ' 新主题 ', expectedTitle: '新主题' })).status).toBe(200);
    mockThemes({ status: 'saved', theme: saved });
    expect((await request({ title: '新主题', expectedTitle: '原主题' })).status).toBe(200);
  });

  it('does not report success when the mutation transaction fails', async () => {
    const rpc = mockThemes(null);
    rpc.mockResolvedValue({ data: null, error: { code: 'TEST_ERROR' } });
    expect((await request({ title: '新主题', expectedTitle: '原主题' })).status).toBe(503);
  });

  it('distinguishes a competing rename from a missing or foreign theme', async () => {
    mockThemes({ status: 'conflict' });
    expect((await request({ title: '新主题', expectedTitle: '原主题' })).status).toBe(409);
    mockThemes(null);
    expect((await request({ title: '新主题', expectedTitle: '原主题' })).status).toBe(404);
  });
  it('sends only the edited semantic field with its expected value', async () => {
    const rpc = mockThemes({ status: 'saved', theme: saved });
    expect((await request({ semanticSummary: ' 新摘要 ', expectedSemanticSummary: '旧摘要' })).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('phase_4_edit_theme', { p_user_id: userId, p_theme_id: themeId, p_edit: { semanticSummary: '新摘要', expectedSemanticSummary: '旧摘要' } });
    expect((await request({ semanticSummary: ' ', expectedSemanticSummary: '旧摘要' })).status).toBe(400);
  });
});
