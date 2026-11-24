import type { Theme } from './domain';

export const MAX_THEME_TITLE_LENGTH = 80;
export type ThemeTitle = Pick<Theme, 'id' | 'title' | 'titleSource'>;

export function normalizeThemeTitle(value: string): string | null {
  const title = value.trim();
  return title && title.length <= MAX_THEME_TITLE_LENGTH && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(title) ? title : null;
}
