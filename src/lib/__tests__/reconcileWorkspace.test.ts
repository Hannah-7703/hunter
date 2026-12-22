import { describe, expect, it } from 'vitest';
import { reconcileWorkspace } from '@/lib/reconcileWorkspace';
import type { WorkspaceData } from '@/lib/workspaceClient';

function workspace(): WorkspaceData {
  const base = { userId: 'owner', createdAt: '2026-12-21', updatedAt: '2026-12-21' };
  return {
    nodes: ['a', 'b'].map(id => ({ ...base, id, noteId: 'note', sourceItemId: id, sourceType: 'note_key_point',
      themeId: 'theme', label: id, detail: '详情', canvasX: 1, canvasY: 2, listOrder: 1, version: '1' })),
    themes: [{ ...base, id: 'theme', title: '主题', semanticSummary: '含义', titleSource: 'ai', colorKey: 'breeze', canvasX: 0, canvasY: 0 }],
    notes: [{ ...base, id: 'note', title: '笔记', fromVoice: false, audioDuration: null, cleanedOriginal: '原文',
      keyPoints: [{ id: 'a', summary: '摘要', detail: '详情' }], emotionInsight: null, contentVersion: 1, canEdit: true }],
    operations: [{ operationId: 'op', noteId: 'note', stage: 'pending', version: 1, failedStage: null, errorCode: null, retryCount: 0, nextRetryAt: null }],
  };
}

describe('workspace snapshot reconciliation', () => {
  it('returns the existing snapshot after repeated identical refreshes', () => {
    const previous = workspace();
    for (let index = 0; index < 20; index++) expect(reconcileWorkspace(previous, structuredClone(previous))).toBe(previous);
  });
  it('replaces only a changed node while preserving unaffected objects and collections', () => {
    const previous = workspace(), incoming = structuredClone(previous);
    incoming.nodes[0].canvasX = 99; incoming.nodes[0].version = '2';
    const next = reconcileWorkspace(previous, incoming);
    expect(next.nodes).not.toBe(previous.nodes);
    expect(next.nodes[0]).toBe(incoming.nodes[0]);
    expect(next.nodes[1]).toBe(previous.nodes[1]);
    expect(next.notes).toBe(previous.notes);
    expect(next.themes).toBe(previous.themes);
    expect(next.operations).toBe(previous.operations);
  });
  it('preserves real deletions, ordering changes and additions', () => {
    const previous = workspace(), incoming = structuredClone(previous);
    incoming.nodes.reverse();
    const reordered = reconcileWorkspace(previous, incoming);
    expect(reordered.nodes).toEqual(incoming.nodes);
    expect(reordered.nodes[0]).toBe(previous.nodes[1]);
    incoming.nodes = incoming.nodes.slice(0, 1);
    expect(reconcileWorkspace(reordered, incoming).nodes.map(node => node.id)).toEqual(['b']);
    incoming.nodes.push({ ...incoming.nodes[0], id: 'c' });
    expect(reconcileWorkspace(reordered, incoming).nodes.map(node => node.id)).toEqual(['b', 'c']);
  });
  it('detects nested edits, permission changes and operation retries without relying on timestamps', () => {
    const previous = workspace(), incoming = structuredClone(previous);
    incoming.notes[0].keyPoints[0].detail = '新的详情';
    incoming.notes[0].canEdit = false;
    incoming.operations[0].retryCount = 1;
    const next = reconcileWorkspace(previous, incoming);
    expect(next.notes[0]).toBe(incoming.notes[0]);
    expect(next.operations[0]).toBe(incoming.operations[0]);
    expect(next.nodes).toBe(previous.nodes);
  });
  it('never reuses another owner’s nodes even if ids match', () => {
    const previous = workspace(), incoming = structuredClone(previous);
    incoming.nodes.forEach(node => { node.userId = 'another-owner'; });
    const next = reconcileWorkspace(previous, incoming);
    expect(next.nodes[0]).toBe(incoming.nodes[0]);
    expect(next.nodes[0]).not.toBe(previous.nodes[0]);
  });
});
