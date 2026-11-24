import { describe, expect, it } from 'vitest';
import { isActivityEventProperties, THEME_COLOR_KEYS } from '@/shared/domain';
import { phase1FixtureMindNodes, phase1FixtureNotes, phase1FixtureThemes } from '@/shared/fixtures/phase1';

describe('Phase 1 domain contract', () => {
  it('has the confirmed finite color palette and a legal themed node plus scatter node', () => {
    expect(THEME_COLOR_KEYS).toEqual(['sprout', 'breeze', 'ember', 'cocoa', 'citrus', 'violet', 'tide', 'mocha']);
    expect(phase1FixtureThemes.map(theme => theme.colorKey)).toEqual(THEME_COLOR_KEYS);
    expect(phase1FixtureMindNodes.filter(node => node.themeId === null)).toHaveLength(2);
    expect(phase1FixtureMindNodes.filter(node => node.themeId !== null)).toHaveLength(16);
    expect(phase1FixtureMindNodes.every(node => phase1FixtureNotes[0].keyPoints.some(point => point.id === node.sourceItemId))).toBe(true);
  });

  it('accepts only privacy-safe event properties', () => {
    expect(isActivityEventProperties('mindmap_node_auto_added', { platform: 'desktop', nodeId: 'node-1', themeId: null, initialState: 'scatter' })).toBe(true);
    expect(isActivityEventProperties('ai_result_feedback', { platform: 'mobile', resultId: 'result-1', rating: 'accurate', original: '禁止保存正文' })).toBe(false);
    expect(isActivityEventProperties('theme_auto_created', { platform: 'desktop', themeId: 'theme-1', source: 'scatter_cluster', nodeCount: 3 })).toBe(true);
  });
});
