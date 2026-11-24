import { operationDatabaseForUser } from './noteOperations';
import { logError } from './logger';
import type { ThemeTitle } from '@/shared/themeTitle';

export async function renameTheme(userId: string, id: string, title: string, expectedTitle: string): Promise<ThemeTitle | 'conflict' | null> {
  const db = operationDatabaseForUser(userId);
  const themes = db.from('themes');
  const columns = 'id,title,title_source';
  const updated = await themes.update({ title, title_source: 'user' })
    .eq('user_id', userId).eq('id', id).eq('title', expectedTitle).select(columns).maybeSingle();
  if (updated.error) throw updated.error;
  let saved = updated.data;
  if (!saved) {
    const current = await themes.select(columns).eq('user_id', userId).eq('id', id).maybeSingle();
    if (current.error) throw current.error;
    if (!current.data) return null;
    if (current.data.title !== title || current.data.title_source !== 'user') return 'conflict';
    saved = current.data;
  } else if (saved.title !== expectedTitle) {
    try {
      const { error } = await db.from('activity_events').insert({
        user_id: userId,
        event_name: 'theme_renamed',
        properties: { theme_id: saved.id, platform: 'desktop' },
      });
      if (error) throw error;
    } catch {
      logError('THEME_RENAME_EVENT_FAILED', { route: '/api/themes/:themeId', errorType: 'UNEXPECTED' });
    }
  }
  return { id: saved.id, title: saved.title, titleSource: 'user' };
}
