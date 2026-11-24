import type { MindNode } from '@/shared/domain';

type NodeContentProps = {
  level: 'material' | 'title' | 'detail';
  node: MindNode;
  isScatter: boolean;
};

export function NodeContent({ level, node, isScatter }: NodeContentProps) {
  if (level === 'material') return <span className="sr-only">{isScatter ? `散点：${node.label}` : node.label}</span>;

  return (
    <span className="node-content" aria-hidden="true">
      <strong>{node.label}</strong>
      {level === 'detail' && <small>{node.detail}</small>}
    </span>
  );
}
