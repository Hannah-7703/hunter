// Real TEST-only HTTP/AI verification. No credentials, cookies, prompts or model output in logs.
import { createClient } from '@supabase/supabase-js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { openSync, closeSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(root, '.env.local'));
assert.equal(new URL(process.env.SUPABASE_URL).hostname, 'uexltlhwawgeywrcqrjf.supabase.co', 'Expected TEST Supabase target');
const database = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const artifactDir = path.join(root, '.local/phase-3-graph');
mkdirSync(artifactDir, { recursive: true });
const serverLog = openSync(path.join(artifactDir, 'http-server.log'), 'w');
const port = 3107;
const origin = `http://127.0.0.1:${port}`;
const identities = [0, 1].map(() => {
  const id = randomUUID();
  return { id, marker: `phase3-http-verification:${id}`, code: `PHASE3${randomBytes(16).toString('hex').toUpperCase()}` };
});
let server;
let failure;
const result = { target: 'uexltlhwawgeywrcqrjf', verified: [], cleanup: false };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function checkedQuery(query) { const response = await query; if (response.error) throw new Error(`TEST_DATABASE_${response.error.code}`); return response.data; }
async function request(url, cookie, method = 'GET', body, userId) {
  const response = await fetch(origin + url, { method, signal: AbortSignal.timeout(90000),
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(userId ? { 'X-Workspace-User': userId } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json();
  return { response, data };
}
try {
  // Refuse an already-used port rather than exercising an unrelated local application.
  const { createServer } = await import('node:net');
  const probe = createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve); });
  await new Promise(resolve => probe.close(resolve));
  server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port), '--hostname', '127.0.0.1'],
    { cwd: root, env: process.env, windowsHide: true, stdio: ['ignore', serverLog, serverLog] });
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (server.exitCode !== null) throw new Error('LOCAL_SERVER_EXITED');
    try { const response = await request('/api/auth/me'); if (response.response.status === 200) { ready = true; break; } }
    catch { /* Only startup connection refusal is expected here. */ }
    await pause(500);
  }
  assert(ready, 'LOCAL_SERVER_NOT_READY');
  for (const identity of identities) await checkedQuery(database.from('invite_codes').insert({ code: identity.code,
    code_hash: createHash('sha256').update(identity.code).digest('hex'), user_uuid: identity.id, status: 'active', user_id: identity.marker }));
  const cookies = [];
  for (const identity of identities) {
    const login = await request('/api/invite/verify', null, 'POST', { code: identity.code });
    assert.equal(login.response.status, 200, 'TEST_LOGIN_FAILED');
    const cookie = login.response.headers.get('set-cookie')?.split(';')[0]; assert(cookie, 'MISSING_SESSION_COOKIE'); cookies.push(cookie);
    const session = await request('/api/auth/me', cookie); assert.equal(session.data.userId, identity.id, 'WRONG_SESSION_IDENTITY');
  }
  result.verified.push('two_authenticated_test_identities');
  const operationId = randomUUID();
  const content = '  我准备把每次项目复盘写成可复用的检查清单。遇到构建失败时，先保留日志，再核对环境和版本。以后新项目也沿用这套排查步骤。\n';
  const accepted = await request('/api/operations', cookies[0], 'POST', { operationId, content }, identities[0].id);
  assert.equal(accepted.response.status, 202, 'SUBMISSION_FAILED');
  const duplicate = await request('/api/operations', cookies[0], 'POST', { operationId, content }, identities[0].id);
  assert.equal(duplicate.data.noteId, accepted.data.noteId, 'DUPLICATE_NOTE');
  assert.equal((await request('/api/operations', cookies[0], 'POST', { operationId, content: content + 'changed' }, identities[0].id)).response.status, 409);
  assert.equal((await request(`/api/operations/${operationId}`, cookies[1])).response.status, 404);
  assert.equal((await request(`/api/operations/${operationId}/graph`, cookies[1], 'POST', undefined, identities[1].id)).response.status, 404);
  assert.equal((await request('/api/workspace', cookies[0], 'GET', undefined, identities[1].id)).response.status, 401);
  result.verified.push('idempotent_submission', 'conflicting_submission_rejected', 'cross_user_read_write_rejected', 'account_switch_fence');
  const organized = await request(`/api/operations/${operationId}/advance`, cookies[0], 'POST', undefined, identities[0].id);
  assert.equal(organized.response.status, 200, 'ORGANIZATION_HTTP_FAILED');
  assert.equal(organized.data.stage, 'organized', `ORGANIZATION_STAGE_${organized.data.errorCode ?? organized.data.stage}`);
  const persisted = await checkedQuery(database.from('notes').select('original,cleaned_original,key_points').eq('user_id', identities[0].id).eq('id', accepted.data.noteId).single());
  assert.equal(persisted.original, content, 'ORIGINAL_CHANGED'); assert(persisted.cleaned_original); assert(persisted.key_points.length >= 1);
  result.verified.push('real_ai_organization', 'raw_and_cleaned_text_separate');
  let status = organized.data;
  for (let attempt = 0; attempt < 3 && status.stage !== 'completed'; attempt++) {
    const advanced = await request(`/api/operations/${operationId}/graph`, cookies[0], 'POST', undefined, identities[0].id);
    assert.equal(advanced.response.status, 200, 'GRAPH_HTTP_FAILED');
    assert(!advanced.data.errorCode, `GRAPH_STAGE_${advanced.data.errorCode}`); status = advanced.data;
  }
  assert.equal(status.stage, 'completed', 'GRAPH_INCOMPLETE');
  const nodes = await request('/api/workspace?collection=nodes', cookies[0], 'GET', undefined, identities[0].id);
  assert.equal(nodes.response.status, 200); assert.equal(nodes.data.items.length, persisted.key_points.length);
  assert(nodes.data.items.every(node => node.noteId === accepted.data.noteId && Number.isFinite(node.canvasX) && Number.isFinite(node.canvasY)));
  const otherNodes = await request('/api/workspace?collection=nodes', cookies[1], 'GET', undefined, identities[1].id);
  assert.equal(otherNodes.data.items.length, 0);
  const view = await request('/api/workspace?collection=notes', cookies[0], 'GET', undefined, identities[0].id);
  assert(!('original' in view.data.items[0]), 'RAW_INPUT_EXPOSED'); assert(view.data.items[0].cleanedOriginal);
  const repeat = await request(`/api/operations/${operationId}/graph`, cookies[0], 'POST', undefined, identities[0].id);
  assert.equal(repeat.data.stage, 'completed');
  const events = await checkedQuery(database.from('activity_events').select('event_name').eq('user_id', identities[0].id));
  assert.equal(events.filter(event => event.event_name === 'ai_result_completed').length, 1);
  assert.equal(events.filter(event => event.event_name === 'mindmap_node_auto_added').length, persisted.key_points.length);
  result.verified.push('real_ai_graph_completion', 'stable_node_coordinates', 'no_raw_input_in_ui_response', 'success_events_exactly_once');
  result.nodeCount = nodes.data.items.length; result.clusterOutcome = status.clusterOutcome;
  const note = view.data.items[0]; assert.equal(note.canEdit, true);
  const edit = { expectedVersion: note.contentVersion, title: '已编辑的检查清单',
    keyPoints: note.keyPoints.map((point, index) => index ? point : { ...point, summary: '编辑后的检查步骤', detail: '先保存日志，再核对版本与环境。' }),
    emotionInsight: note.emotionInsight?.present ? { summary: note.emotionInsight.summary, detail: note.emotionInsight.detail } : null };
  const noteUrl = `/api/notes/${note.id}`;
  assert.equal((await request(noteUrl, cookies[1], 'PATCH', edit, identities[1].id)).response.status, 404);
  const saved = await request(noteUrl, cookies[0], 'PATCH', edit, identities[0].id);
  assert.equal(saved.response.status, 200); assert.equal(saved.data.contentVersion, note.contentVersion + 1);
  assert.equal((await request(noteUrl, cookies[0], 'PATCH', edit, identities[0].id)).response.status, 409);
  const reloaded = await request(noteUrl, cookies[0], 'GET', undefined, identities[0].id);
  assert.equal(reloaded.data.title, edit.title); assert.equal(reloaded.data.cleanedOriginal, note.cleanedOriginal); assert(!('original' in reloaded.data));
  const editedNodes = await request('/api/workspace?collection=nodes', cookies[0], 'GET', undefined, identities[0].id);
  for (const before of nodes.data.items) {
    const after = editedNodes.data.items.find(node => node.id === before.id); assert(after);
    assert.equal(after.canvasX, before.canvasX); assert.equal(after.canvasY, before.canvasY); assert.equal(after.themeId, before.themeId);
    const point = edit.keyPoints.find(point => point.id === after.sourceItemId);
    assert.equal(after.label, point.summary); assert.equal(after.detail, point.detail);
  }
  assert.equal((await request(noteUrl, cookies[0], 'PATCH', { ...edit, expectedVersion: saved.data.contentVersion }, identities[0].id)).response.status, 200);
  const editEvents = await checkedQuery(database.from('activity_events').select('event_name').eq('user_id', identities[0].id).eq('event_name', 'mindmap_node_content_edited'));
  assert.equal(editEvents.length, 1);
  const retryId = randomUUID();
  const retryAccepted = await request('/api/operations', cookies[0], 'POST', { operationId: retryId, content: '仅用于验证失败任务的恢复身份。' }, identities[0].id);
  assert.equal(retryAccepted.response.status, 202);
  await checkedQuery(database.from('note_operations').update({ error_code: 'AI_TIMEOUT', failed_stage: 'pending', retry_count: 3 }).eq('user_id', identities[0].id).eq('operation_id', retryId));
  const retryBody = { expectedVersion: retryAccepted.data.version };
  assert.equal((await request(`/api/operations/${retryId}/retry`, cookies[1], 'POST', retryBody, identities[1].id)).response.status, 404);
  const retried = await request(`/api/operations/${retryId}/retry`, cookies[0], 'POST', retryBody, identities[0].id);
  assert.equal(retried.response.status, 200); assert.equal(retried.data.noteId, retryAccepted.data.noteId);
  assert.equal(retried.data.retryCount, 0); assert.equal(retried.data.errorCode, null);
  assert.equal((await request(`/api/operations/${retryId}/retry`, cookies[0], 'POST', retryBody, identities[0].id)).response.status, 409);
  result.verified.push('editable_note_after_nodes', 'edit_version_conflict', 'atomic_node_text_sync_with_stable_layout', 'no_op_edit_event_deduplication', 'manual_retry_preserves_note_identity', 'cross_user_edit_retry_rejected');
} catch (error) { failure = error; }
finally {
  try {
    for (const identity of identities) {
      for (const table of ['scatter_cluster_attempts', 'mind_nodes', 'note_operations', 'scatter_cluster_checkpoints', 'themes', 'activity_events', 'notes'])
        await checkedQuery(database.from(table).delete().eq('user_id', identity.id));
      await checkedQuery(database.from('sessions').delete().eq('user_uuid', identity.id));
      await checkedQuery(database.from('invite_codes').delete().eq('user_uuid', identity.id).eq('user_id', identity.marker));
    }
    result.cleanup = true;
  } catch (cleanupError) { failure ??= cleanupError; }
  if (server && server.exitCode === null) { server.kill(); await new Promise(resolve => server.once('exit', resolve)); }
  closeSync(serverLog);
  result.graphDiagnostics = readFileSync(path.join(artifactDir, 'http-server.log'), 'utf8').split(/\r?\n/).flatMap(line => {
    try {
      const entry = JSON.parse(line);
      return ['GRAPH_AI_REQUEST_FAILED', 'GRAPH_AI_RESPONSE_INVALID'].includes(entry.event)
        ? [{ event: entry.event, code: entry.failureCode, upstreamStatus: entry.upstreamStatus, durationMs: entry.durationMs }] : [];
    } catch { return []; }
  });
  writeFileSync(path.join(artifactDir, 'http-verification.json'), JSON.stringify(result, null, 2));
}
if (failure) { console.error(JSON.stringify({ cleanup: result.cleanup, graphDiagnostics: result.graphDiagnostics })); throw failure; }
console.log(JSON.stringify(result, null, 2));
