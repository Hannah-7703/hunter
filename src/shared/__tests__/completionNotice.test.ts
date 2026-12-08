import { describe, expect, it } from 'vitest';
import { completionNotifications, nodeMoveNotice } from '../completionNotice';
import { phase1FixtureMindNodes } from '../fixtures/phase1';
import type { NoteOperationStatus } from '../noteOperation';
const nodes = phase1FixtureMindNodes.slice(0, 2);
const operation: NoteOperationStatus = { operationId: 'operation', noteId: nodes[0].noteId, stage: 'completed', version: 1, failedStage: null, errorCode: null, retryCount: 0, nextRetryAt: null, clusterOutcome: 'grouped' };
describe('successful node move notices', () => {
  it('announces every holding-to-theme drop, including return to the original theme', () => {
    for (const original of ['target', 'other', null]) expect(nodeMoveNotice(original, 'target', 'holding', '目标主题')).toBe('节点已移至「目标主题」');
  });
  it('announces ordinary cross-theme moves and preserves scatter confirmation', () => {
    expect(nodeMoveNotice('first', 'second', 'canvas', '第二主题')).toBe('节点已移至「第二主题」');
    expect(nodeMoveNotice(null, 'second', 'canvas', '第二主题')).toBe('节点已移至「第二主题」');
    expect(nodeMoveNotice('first', null, 'canvas')).toBe('节点已移至尚未归类');
  });
  it('keeps ordinary movement within a theme or scatters silent', () => {
    expect(nodeMoveNotice('same', 'same', 'canvas', '原主题')).toBeNull();
    expect(nodeMoveNotice(null, null, 'canvas')).toBeNull();
  });
});
describe('completion presentation eligibility', () => {
  it('keeps added and classified notices when both commit together', () => {
    expect(completionNotifications(operation, nodes, undefined, false, 'operation').map(notice => notice.kind)).toEqual(['added', 'classified']);
  });
  it('does not announce a commit before its nodes have arrived', () => {
    expect(completionNotifications(operation, [], undefined, false, 'operation')).toEqual([]);
    expect(completionNotifications(operation, nodes, undefined, false, 'operation')).toHaveLength(2);
  });
  it('keeps an old operation silent after the user starts another record', () => {
    expect(completionNotifications(operation, nodes, undefined, false, 'new-operation')).toEqual([]);
    expect(completionNotifications(operation, nodes, undefined, false, null)).toEqual([]);
  });
  it('does not repeat completed or unchanged classifications', () => {
    const seen = new Set(nodes.map(node => node.id));
    expect(completionNotifications(operation, nodes, seen, true, 'operation')).toEqual([]);
    expect(completionNotifications(operation, nodes, seen, false, 'operation')).toEqual([]);
  });
  it('announces scatter arrival and later classification separately', () => {
    const scatters = nodes.map(node => ({ ...node, themeId: null }));
    expect(completionNotifications({ ...operation, stage: 'nodes_saved' }, scatters, undefined, false, 'operation').map(notice => notice.kind)).toEqual(['added']);
    expect(completionNotifications(operation, nodes, new Set(), false, 'operation').map(notice => notice.kind)).toEqual(['classified']);
  });
  it('ignores another note and a task with only organization saved', () => {
    expect(completionNotifications({ ...operation, noteId: 'other-note' }, nodes, undefined, false, 'operation')).toEqual([]);
    expect(completionNotifications({ ...operation, stage: 'organized' }, nodes, undefined, false, 'operation')).toEqual([]);
  });
});
