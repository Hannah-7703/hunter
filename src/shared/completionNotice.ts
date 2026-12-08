import type { MindNode } from './domain';
import type { NoteOperationStatus } from './noteOperation';
import type { NodeMoveSource } from './nodeEditing';

export function nodeMoveNotice(previousThemeId: string | null, nextThemeId: string | null, source: NodeMoveSource, themeTitle?: string): string | null {
  if (source !== 'holding' && previousThemeId === nextThemeId) return null;
  if (nextThemeId === null) return previousThemeId === null ? null : '节点已移至尚未归类';
  return themeTitle ? `节点已移至「${themeTitle}」` : '节点已移至其他主题';
}

export const COMPLETION_NOTICE_DURATION_MS = 3000;
export type CompletionNotice = { text: string; noteId: string; operationId: string; kind: 'added' | 'classified' };

export function completionNotifications(operation: NoteOperationStatus, nodes: readonly MindNode[], previousThemed: ReadonlySet<string> | undefined,
  classificationAnnounced: boolean, foregroundOperationId: string | null): CompletionNotice[] {
  if (operation.operationId !== foregroundOperationId || !['nodes_saved', 'completed'].includes(operation.stage)) return [];
  const noteNodes = nodes.filter(node => node.noteId === operation.noteId);
  if (!noteNodes.length) return [];
  const notices: CompletionNotice[] = [];
  const base = { noteId: operation.noteId, operationId: operation.operationId };
  if (previousThemed === undefined) notices.push({ ...base, kind: 'added', text: '笔记已整理，节点已加入脑图' });
  if (operation.stage === 'completed' && operation.clusterOutcome === 'grouped' && !classificationAnnounced
    && noteNodes.some(node => node.themeId !== null && !previousThemed?.has(node.id))) {
    notices.push({ ...base, kind: 'classified', text: '新创建的节点已完成分类' });
  }
  return notices;
}
