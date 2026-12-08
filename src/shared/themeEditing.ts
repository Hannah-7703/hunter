import { normalizeThemeTitle } from './themeTitle';
import type { Theme } from './domain';

export type ThemeEdit = { title?: string; expectedTitle?: string; semanticSummary?: string; expectedSemanticSummary?: string };
export type SavedTheme = Pick<Theme, 'id' | 'title' | 'titleSource' | 'semanticSummary'>;
export function normalizeSemanticSummary(value: unknown): string | null {
  return typeof value === 'string' && value.trim() && Array.from(value.trim()).length <= 2000 ? value.trim() : null;
}
export function parseThemeEdit(value: unknown): ThemeEdit {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_THEME_INPUT');
  const raw = value as Record<string, unknown>;
  if (!Object.keys(raw).every(key => ['title', 'expectedTitle', 'semanticSummary', 'expectedSemanticSummary'].includes(key))) throw new Error('INVALID_THEME_INPUT');
  const edit: ThemeEdit = {};
  if ('title' in raw || 'expectedTitle' in raw) {
    const title = typeof raw.title === 'string' ? normalizeThemeTitle(raw.title) : null;
    if (!title || typeof raw.expectedTitle !== 'string' || raw.expectedTitle.length > 2000) throw new Error('INVALID_THEME_INPUT');
    edit.title = title; edit.expectedTitle = raw.expectedTitle;
  }
  if ('semanticSummary' in raw || 'expectedSemanticSummary' in raw) {
    const summary = normalizeSemanticSummary(raw.semanticSummary);
    if (!summary || typeof raw.expectedSemanticSummary !== 'string' || Array.from(raw.expectedSemanticSummary).length > 2000) throw new Error('INVALID_THEME_INPUT');
    edit.semanticSummary = summary; edit.expectedSemanticSummary = raw.expectedSemanticSummary;
  }
  if (!('title' in edit) && !('semanticSummary' in edit)) throw new Error('INVALID_THEME_INPUT');
  return edit;
}
