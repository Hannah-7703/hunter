// TEST-only real authenticated HTTP verification. No AI call or user data fixture.
import { createClient } from '@supabase/supabase-js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { openSync, closeSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(root, '.env.local'));
assert.equal(new URL(process.env.SUPABASE_URL).hostname, 'uexltlhwawgeywrcqrjf.supabase.co', 'TEST_TARGET_REQUIRED');
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const out = path.join(root, '.local/phase-4-http'); mkdirSync(out, { recursive: true });
const log = openSync(path.join(out, 'server.log'), 'w');
const users = [0, 1].map(() => { const id = randomUUID(); return { id, marker: `phase4-http:${id}`, code: `P4${randomBytes(20).toString('hex').toUpperCase()}` }; });
const result = { target: 'uexltlhwawgeywrcqrjf', checks: [], cleanup: false, passed: false };
let server, origin, failure;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function query(builder) { const { data, error } = await builder; if (error) throw new Error(`TEST_DATABASE_${error.code}`); return data; }
async function http(url, user, cookie, method = 'GET', body) {
  const response = await fetch(origin + url, { method, signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', ...(user ? { 'X-Workspace-User': user } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json(), response };
}
try {
  const probe = createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port), '--hostname', '127.0.0.1'],
    { cwd: root, env: process.env, windowsHide: true, stdio: ['ignore', log, log] });
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error('LOCAL_SERVER_EXITED');
    try { if ((await http('/api/auth/me')).status === 200) { ready = true; break; } } catch { /* Startup readiness only. */ }
    await sleep(250);
  }
  assert(ready, 'SERVER_NOT_READY');
  const cookies = [];
  for (const user of users) {
    await query(db.from('invite_codes').insert({ code: user.code, code_hash: createHash('sha256').update(user.code).digest('hex'), user_uuid: user.id, user_id: user.marker, status: 'active' }));
    const login = await http('/api/invite/verify', null, null, 'POST', { code: user.code });
    assert.equal(login.status, 200, 'FIXTURE_LOGIN');
    const cookie = login.response.headers.get('set-cookie')?.split(';')[0]; assert(cookie); cookies.push(cookie);
  }
  result.checks.push('two_real_authenticated_sessions');
  const user = users[0].id, foreign = users[1].id;
  const noteId = randomUUID(), themeId = randomUUID(), targetId = randomUUID(), nodeId = randomUUID(), secondNodeId = randomUUID(), pointId = randomUUID(), secondPointId = randomUUID();
  await query(db.from('notes').insert({ id: noteId, user_id: user, title: 'Phase 4 synthetic note', original: 'synthetic raw', cleaned_original: 'synthetic cleaned',
    key_points: [{ id: pointId, summary: 'synthetic point', detail: 'synthetic detail' }, { id: secondPointId, summary: 'second point', detail: 'second detail' }], emotion_insight: null, from_voice: false }));
  await query(db.from('note_operations').insert({ user_id: user, operation_id: randomUUID(), note_id: noteId, stage: 'completed' }));
  await query(db.from('themes').insert([{ id: themeId, user_id: user, title: 'source', semantic_summary: 'source meaning', color_key: 'sprout', title_source: 'ai', canvas_x: 0, canvas_y: 0 },
    { id: targetId, user_id: user, title: 'target', semantic_summary: 'target meaning', color_key: 'tide', title_source: 'ai', canvas_x: 1000, canvas_y: 0 }]));
  await query(db.from('mind_nodes').insert([{ id: nodeId, user_id: user, note_id: noteId, item_id: pointId, source_item_id: pointId, source_type: 'note_key_point',
    theme_id: themeId, label: 'synthetic point', detail: 'synthetic detail', canvas_x: 123.1234567890123, canvas_y: 20 },
    { id: secondNodeId, user_id: user, note_id: noteId, item_id: secondPointId, source_item_id: secondPointId, source_type: 'note_key_point',
      theme_id: themeId, label: 'second point', detail: 'second detail', canvas_x: 30, canvas_y: 40 }]));
  const themeUrl = `/api/themes/${themeId}`, nodeUrl = `/api/nodes/${nodeId}`;
  const summaryEdit = { semanticSummary: 'updated meaning', expectedSemanticSummary: 'source meaning' };
  assert.equal((await http(themeUrl, foreign, cookies[1], 'PATCH', summaryEdit)).status, 404);
  const saved = await http(themeUrl, user, cookies[0], 'PATCH', summaryEdit); assert.equal(saved.status, 200); assert.equal(saved.data.semanticSummary, 'updated meaning'); assert.equal(saved.data.titleSource, 'ai');
  assert.equal((await http(themeUrl, user, cookies[0], 'PATCH', { ...summaryEdit, semanticSummary: 'stale meaning' })).status, 409);
  assert.equal((await http(themeUrl, user, cookies[0], 'PATCH', { semanticSummary: ' ', expectedSemanticSummary: 'updated meaning' })).status, 400);
  const rename = { title: 'renamed', expectedTitle: 'source' };
  assert.equal((await http(themeUrl, user, cookies[0], 'PATCH', rename)).status, 200);
  assert.equal((await http(themeUrl, user, cookies[0], 'PATCH', rename)).status, 200);
  result.checks.push('semantic_edit_preserves_title_source', 'semantic_conflict_and_empty_rejection', 'rename_idempotence', 'foreign_theme_rejected');
  let view = await http('/api/workspace?collection=nodes', user, cookies[0]); assert.equal(view.status, 200);
  let node = view.data.items.find(node => node.id === nodeId); assert(node);
  const expectNode = node => ({ version: node.version });
  const originalX = node.canvasX;
  const orderUrl = '/api/node-order';
  const expectedIds = view.data.items.filter(item => item.themeId === themeId).sort((a, b) => a.listOrder - b.listOrder).map(item => item.id);
  const orderedIds = [...expectedIds].reverse();
  assert.equal((await http(orderUrl, user, cookies[0], 'PATCH', { themeId, expectedIds, orderedIds })).status, 200);
  view = await http('/api/workspace?collection=nodes', user, cookies[0]);
  const themeNodes = view.data.items.filter(item => item.themeId === themeId).sort((a, b) => a.listOrder - b.listOrder);
  assert.deepEqual(themeNodes.map(item => item.id), orderedIds);
  node = themeNodes.find(item => item.id === nodeId); assert.equal(node.canvasX, originalX); assert.equal(node.version, '1');
  result.checks.push('detail_order_persists_without_canvas_or_node_version_change');
  const move = { themeId: targetId, canvasX: 1001.1234567890123, canvasY: 22, expected: expectNode(node) };
  assert.equal((await http(nodeUrl, foreign, cookies[1], 'PATCH', move)).status, 404);
  assert.equal((await http(nodeUrl, foreign, cookies[0], 'PATCH', move)).status, 401);
  assert.equal((await http(nodeUrl, user, cookies[0], 'PATCH', move)).status, 200);
  assert.equal((await http(nodeUrl, user, cookies[0], 'PATCH', move)).status, 409);
  view = await http('/api/workspace?collection=nodes', user, cookies[0]); node = view.data.items.find(node => node.id === nodeId);
  assert.equal(node.themeId, targetId); assert(Math.abs(node.canvasX - 1001.1234567890123) < 1e-8); assert.equal(node.canvasY, 22); assert.equal(node.version, '2');
  const deletion = { expected: expectNode(node), requestId: randomUUID() };
  assert.equal((await http(nodeUrl, user, cookies[0], 'DELETE', deletion)).status, 200);
  assert.equal((await http(nodeUrl, user, cookies[0], 'DELETE', deletion)).status, 200);
  const note = await http(`/api/notes/${noteId}`, user, cookies[0]); assert.equal(note.status, 200); assert.equal(note.data.keyPoints[0].id, pointId); assert.equal(note.data.canEdit, true);
  const after = await http('/api/workspace?collection=nodes', user, cookies[0]); assert(!after.data.items.some(node => node.id === nodeId));
  const events = await query(db.from('activity_events').select('event_name').eq('user_id', user));
  for (const event of ['theme_renamed', 'mindmap_node_theme_changed', 'mindmap_node_deleted']) assert.equal(events.filter(item => item.event_name === event).length, 1);
  const receipts = await query(db.from('node_deletion_receipts').select('node_id').eq('user_id', user)); assert.equal(receipts.length, 1);
  result.checks.push('foreign_node_rejected', 'account_switch_rejected', 'move_roundtrip_and_stale_rejection', 'delete_idempotence', 'note_points_retained_and_editable', 'mutation_events_once');
  result.passed = true;
} catch (error) { failure = error; }
finally {
  try {
    for (const user of users) {
      for (const table of ['node_deletion_receipts', 'scatter_cluster_attempts', 'mind_nodes', 'note_operations', 'scatter_cluster_checkpoints', 'themes', 'activity_events', 'notes'])
        await query(db.from(table).delete().eq('user_id', user.id));
      await query(db.from('sessions').delete().eq('user_uuid', user.id));
      await query(db.from('invite_codes').delete().eq('user_uuid', user.id).eq('user_id', user.marker));
    }
    result.cleanup = true;
  } catch (error) { failure ??= error; }
  if (server && server.exitCode === null) { server.kill(); await new Promise(resolve => server.once('exit', resolve)); }
  closeSync(log);
  if (failure) result.passed = false;
  writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
}
console.log(JSON.stringify(result, null, 2));
if (failure) throw failure;
