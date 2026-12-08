import { describe, expect, it } from 'vitest';
import { layoutThemeLabels } from '@/lib/themeLabelLayout';
import { nodeDiameter } from '@/shared/canvasPacking';
import { zoomPercentToScale } from '@/lib/canvasMath';

describe('readable theme label placement', () => {
  it('uses the theme position when it has no nodes', () => {
    expect(layoutThemeLabels([{ id: 't', title: '主题', canvasX: 100, canvasY: 200 }], [], .5)[0]).toMatchObject({ x: 50, y: 100, width: 160 });
  });
  it('pins even long overlapping titles to their own node bounds below 90%', () => {
    const themes = [
      { id: 't', title: '这是需要完整显示并且自动换行的长主题标题'.repeat(3), canvasX: 0, canvasY: 0 },
      { id: 'u', title: '另一个邻近主题', canvasX: 100, canvasY: 50 },
    ];
    const nodes = [
      { id: 'a', themeId: 't', canvasX: 0, canvasY: 0 },
      { id: 'b', themeId: 't', canvasX: 140, canvasY: -120 },
      { id: 'c', themeId: 'u', canvasX: 100, canvasY: 50 },
      { id: 'scatter', themeId: null, canvasX: 0, canvasY: -300 },
    ];
    for (const scale of [.1, .3, zoomPercentToScale(89)]) {
      const labels = layoutThemeLabels(themes, nodes, scale);
      for (const [index, label] of labels.entries()) {
        const members = nodes.filter(node => node.themeId === themes[index].id);
        const radius = (id: string) => nodeDiameter(id, true) / 2;
        const centerX = (Math.min(...members.map(node => node.canvasX - radius(node.id))) + Math.max(...members.map(node => node.canvasX + radius(node.id)))) / 2;
        const centerY = (Math.min(...members.map(node => node.canvasY - radius(node.id))) + Math.max(...members.map(node => node.canvasY + radius(node.id)))) / 2;
        expect(label.x).toBeCloseTo(centerX * scale);
        expect(label.y).toBeCloseTo(centerY * scale);
        expect(layoutThemeLabels([themes[index]], nodes.filter(node => node.themeId === themes[index].id), scale)[0]).toEqual(label);
      }
    }
    expect(nodes[0]).toMatchObject({ canvasX: 0, canvasY: 0 });
  });
  it('switches to an 8px top gap at 90% when the center is occupied, without global displacement', () => {
    const theme = { id: 't', title: '长主题标题'.repeat(10), canvasX: 0, canvasY: 0 };
    const node = { id: 'a', themeId: 't', canvasX: 0, canvasY: 0 };
    expect(layoutThemeLabels([theme], [node], zoomPercentToScale(89))[0]).toMatchObject({ y: 0, placement: 'center' });
    for (const percent of [90, 100, 200, 300]) {
      const scale = zoomPercentToScale(percent);
      const foreign = { id: 'other', themeId: null, canvasX: 0, canvasY: -200 };
      const label = layoutThemeLabels([theme], [node, foreign], scale)[0];
      expect(label.placement).toBe('above');
      expect(label.y).toBeCloseTo(-nodeDiameter(node.id, true) / 2 * scale - 8);
      expect(label.x).toBe(0);
    }
  });
  it('keeps the center at high zoom when the full title fits between nodes', () => {
    const theme = { id: 't', title: '主题', canvasX: 1000, canvasY: 1000 };
    const nodes = [-500, 500].map(x => ({ id: 'a', themeId: 't', canvasX: x, canvasY: 0 }));
    expect(layoutThemeLabels([theme], nodes, zoomPercentToScale(100))[0]).toMatchObject({ x: 0, y: 0, placement: 'center' });
  });
});
