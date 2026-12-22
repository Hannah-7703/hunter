import type { WorkspaceData } from './workspaceClient';

function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b)
    && a.length === b.length && a.every((value, index) => equal(value, b[index]));
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]));
}

function reconcile<T>(previous: T[], incoming: T[], key: (value: T) => string): T[] {
  const byId = new Map(previous.map(value => [key(value), value]));
  const items = incoming.map(value => {
    const old = byId.get(key(value));
    return old && equal(old, value) ? old : value;
  });
  return items.length === previous.length && items.every((value, index) => value === previous[index]) ? previous : items;
}

/** Apply only after account fences, deleted-item filtering and optimistic overlays. */
export function reconcileWorkspace(previous: WorkspaceData, incoming: WorkspaceData): WorkspaceData {
  const notes = reconcile(previous.notes, incoming.notes, value => `${value.userId}:${value.id}`);
  const themes = reconcile(previous.themes, incoming.themes, value => `${value.userId}:${value.id}`);
  const nodes = reconcile(previous.nodes, incoming.nodes, value => `${value.userId}:${value.id}`);
  const operations = reconcile(previous.operations, incoming.operations, value => value.operationId);
  return notes === previous.notes && themes === previous.themes && nodes === previous.nodes && operations === previous.operations
    ? previous : { notes, themes, nodes, operations };
}
