import type { MindNode, Theme } from '@/shared/domain';
import { nodeDiameter } from '@/shared/canvasPacking';
import { scaleToZoomPercent } from '@/lib/canvasMath';

export const THEME_LABEL_WIDTH = 160;
export type ThemeLabelLayout = { id: string; x: number; y: number; width: number; placement: 'center' | 'above' };

/** Keep labels local: centered below 90%, otherwise use the center gap or the group's top edge. */
export function layoutThemeLabels(themes: readonly Pick<Theme, 'id' | 'title' | 'canvasX' | 'canvasY'>[], nodes: readonly Pick<MindNode, 'id' | 'themeId' | 'canvasX' | 'canvasY'>[], scale: number): ThemeLabelLayout[] {
  const balls = nodes.map(node => {
    const radius = nodeDiameter(node.id, node.themeId !== null) / 2 * scale;
    return { themeId: node.themeId, left: node.canvasX * scale - radius, right: node.canvasX * scale + radius, top: node.canvasY * scale - radius, bottom: node.canvasY * scale + radius };
  });
  return themes.map(theme => {
    const members = balls.filter(ball => ball.themeId === theme.id);
    const x = members.length ? (Math.min(...members.map(ball => ball.left)) + Math.max(...members.map(ball => ball.right))) / 2 : theme.canvasX * scale;
    const y = members.length ? (Math.min(...members.map(ball => ball.top)) + Math.max(...members.map(ball => ball.bottom))) / 2 : theme.canvasY * scale;
    if (members.length && scaleToZoomPercent(scale) >= 90) {
      // Reserve a conservative text rectangle; the above position uses the actual CSS bottom edge.
      const lines = theme.title.split(/\r?\n/).reduce((sum, line) => sum + Math.max(1, Math.ceil([...line].length / 9)), 0);
      const halfHeight = (lines * 18 + 12) / 2;
      const occupied = balls.some(ball => {
        const radius = (ball.right - ball.left) / 2;
        const dx = Math.max(0, Math.abs((ball.left + ball.right) / 2 - x) - THEME_LABEL_WIDTH / 2 - 8);
        const dy = Math.max(0, Math.abs((ball.top + ball.bottom) / 2 - y) - halfHeight - 8);
        return dx * dx + dy * dy < radius * radius;
      });
      if (occupied) return { id: theme.id, x, y: Math.min(...members.map(ball => ball.top)) - 8, width: THEME_LABEL_WIDTH, placement: 'above' };
    }
    return { id: theme.id, x, y, width: THEME_LABEL_WIDTH, placement: 'center' };
  });
}
