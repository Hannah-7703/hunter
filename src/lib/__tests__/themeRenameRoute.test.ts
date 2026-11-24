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

function mockThemes(updated: unknown, current: unknown = null) {
  function query(data: unknown) {
    const filters: unknown[][] = [];
    const builder = { eq: (...filter: unknown[]) => { filters.push(filter); return builder; },
      select: () => builder, maybeSingle: async () => ({ data, error: null }) };
    return { builder, filters };
  }
  const write = query(updated), read = query(current);
  const update = vi.fn(() => write.builder);
  const insertEvent = vi.fn().mockResolvedValue({ error: null });
  mocks.database.mockReturnValue({
    from: vi.fn((table: string) => table === 'activity_events' ? { insert: insertEvent } : { update, select: read.builder.select }),
  });
  return { update, write, read, insertEvent };
}

describe('theme title editing', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue({ userId }); });

  it('rejects a stale session header and invalid title before any database access', async () => {
    expect((await request({ title: '新主题', expectedTitle: '原主题' }, 'other-user')).status).toBe(401);
    expect((await request({ title: '  ', expectedTitle: '原主题' })).status).toBe(400);
    expect(mocks.database).not.toHaveBeenCalled();
  });

  it('updates the owned theme and records the successful rename', async () => {
    const { update, write, insertEvent } = mockThemes({ id: themeId, title: '新主题', title_source: 'user' });
    const response = await request({ title: ' 新主题 ', expectedTitle: '原主题' });
    expect(await response.json()).toEqual({ id: themeId, title: '新主题', titleSource: 'user' });
    expect(update).toHaveBeenCalledWith({ title: '新主题', title_source: 'user' });
    expect(write.filters).toEqual([['user_id', userId], ['id', themeId], ['title', '原主题']]);
    expect(insertEvent).toHaveBeenCalledExactlyOnceWith({
      user_id: userId, event_name: 'theme_renamed', properties: { theme_id: themeId, platform: 'desktop' },
    });
  });

  it('does not record unchanged titles or successful retries of a completed rename', async () => {
    const saved = { id: themeId, title: '新主题', title_source: 'user' };
    const unchanged = mockThemes(saved);
    expect((await request({ title: ' 新主题 ', expectedTitle: '新主题' })).status).toBe(200);
    expect(unchanged.insertEvent).not.toHaveBeenCalled();

    const retry = mockThemes(null, saved);
    expect((await request({ title: '新主题', expectedTitle: '原主题' })).status).toBe(200);
    expect(retry.insertEvent).not.toHaveBeenCalled();
  });

  it('returns the saved title when recording the event fails', async () => {
    const { insertEvent } = mockThemes({ id: themeId, title: '新主题', title_source: 'user' });
    insertEvent.mockResolvedValue({ error: { code: 'TEST_ERROR' } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await request({ title: '新主题', expectedTitle: '原主题' });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: themeId, title: '新主题', titleSource: 'user' });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('THEME_RENAME_EVENT_FAILED'));
    } finally {
      log.mockRestore();
    }
  });

  it('distinguishes a competing rename from a missing or foreign theme', async () => {
    const { read, insertEvent } = mockThemes(null, { id: themeId, title: '其他窗口已修改', title_source: 'user' });
    expect((await request({ title: '新主题', expectedTitle: '原主题' })).status).toBe(409);
    expect(read.filters).toEqual([['user_id', userId], ['id', themeId]]);
    expect(insertEvent).not.toHaveBeenCalled();
    mockThemes(null);
    expect((await request({ title: '新主题', expectedTitle: '原主题' })).status).toBe(404);
  });
});
