import { describe,it,expect } from 'vitest';
import { planHistoryNodes } from '../historyBackfill';
import type { MindNode } from '../domain';
const notes=[{id:'note',contentVersion:1,operationId:'op',keyPoints:[{id:'a',summary:'a',detail:'a'},{id:'b',summary:'b',detail:'b'}]}];
describe('historical point import',()=>{
  it('keeps prior identity and gives every point a distinct stable position',()=>{
    const old={id:'legacy-node',noteId:'note',sourceItemId:'a',themeId:null,canvasX:0,canvasY:0} as MindNode;
    const nodes=planHistoryNodes(notes,[old],[]);
    expect(nodes[0].id).toBe('legacy-node');expect(nodes[1].id).toBe('op:node:1');
    expect(Math.hypot(nodes[0].x-nodes[1].x,nodes[0].y-nodes[1].y)).toBeGreaterThanOrEqual(162);
    expect(planHistoryNodes(notes,[old],[])).toEqual(nodes);
  });
  it('rejects duplicate source identity and existing ownership changes',()=>{
    expect(()=>planHistoryNodes([...notes,...notes],[],[])).toThrow('INVALID_HISTORY_POINT');
    expect(()=>planHistoryNodes(notes,[{sourceItemId:'a',noteId:'other',themeId:null} as MindNode],[])).toThrow('HISTORY_NODE_CHANGED');
  });
});
