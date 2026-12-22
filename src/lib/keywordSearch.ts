import type { MindNode } from '@/shared/domain';

const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

/** Literal substring search: no semantic inference or mutation of the canvas order. */
export function searchNodes(nodes: readonly MindNode[], query: string): MindNode[] {
  const keyword = normalize(query.trim());
  if (!keyword) return [];
  return nodes.filter(node => normalize(node.label).includes(keyword) || normalize(node.detail).includes(keyword))
    .sort((a, b) => Number(normalize(b.label).includes(keyword)) - Number(normalize(a.label).includes(keyword))
      || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}
