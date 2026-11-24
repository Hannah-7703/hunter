import type { MindNode, Note, Theme } from './domain';
import type { NoteOperationStatus } from './noteOperation';

// Raw input deliberately excluded from every UI response.
export type WorkspaceNote = Omit<Note, 'original'> & { contentVersion: number; canEdit: boolean };
export interface WorkspaceItems { notes: WorkspaceNote; themes: Theme; nodes: MindNode; operations: NoteOperationStatus }
export type WorkspaceCollection = keyof WorkspaceItems;
export interface WorkspacePage<K extends WorkspaceCollection> {
  items: WorkspaceItems[K][];
  total: number;
  offset: number;
  nextOffset: number | null;
}
