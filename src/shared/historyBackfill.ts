import { placeCircle, type Circle } from './automaticLayout';
import type { KeyPoint, MindNode, Theme } from './domain';

export interface HistoricalNote { id: string; contentVersion: number; keyPoints: KeyPoint[]; operationId: string }
export function planHistoryNodes(notes: HistoricalNote[], existing: MindNode[], themes: Theme[]) {
  const noteIds = new Set(notes.map(note => note.id));
  const occupied: Circle[] = existing.filter(node => !noteIds.has(node.noteId)).map(node => ({ id: node.id, x: node.canvasX, y: node.canvasY, radius: 111 }));
  for (const theme of themes) occupied.push({ id: theme.id, x: theme.canvasX, y: theme.canvasY,
    radius: Math.max(180, ...existing.filter(node => node.themeId === theme.id).map(node => Math.hypot(node.canvasX-theme.canvasX,node.canvasY-theme.canvasY)+111)) });
  const seen = new Set<string>();
  return [...notes].sort((a,b) => a.id.localeCompare(b.id)).flatMap(note => note.keyPoints.map((point,index) => {
    if (!point.id || seen.has(point.id) || !point.summary.trim() || !point.detail.trim()) throw new Error('INVALID_HISTORY_POINT');
    seen.add(point.id);
    const prior = existing.find(node => node.sourceItemId === point.id);
    if (prior && (prior.noteId !== note.id || prior.themeId !== null)) throw new Error('HISTORY_NODE_CHANGED');
    const id = prior?.id ?? `${note.operationId}:node:${index}`;
    const position = placeCircle(id,65,{x:320,y:160},occupied);
    occupied.push(position);
    return { id,noteId:note.id,sourceItemId:point.id,x:position.x,y:position.y };
  }));
}
