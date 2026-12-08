// Disposable UI fixture, pinned to TEST. Never selects real user records.
import { createClient } from '@supabase/supabase-js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(root, '.env.local'));
assert.equal(new URL(process.env.SUPABASE_URL).hostname, 'uexltlhwawgeywrcqrjf.supabase.co');
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const dir = path.join(root, '.local/phase-4-ui'); mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'private-fixture.json');
const query = async builder => { const { data, error } = await builder; if (error) throw new Error(`UI_FIXTURE_${error.code}`); return data; };
if (process.argv[2] === 'cleanup') {
  assert(existsSync(file), 'No owned fixture to clean');
  const fixture = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(fixture.marker, `phase4-ui:${fixture.userId}`);
  for (const table of ['node_deletion_receipts', 'scatter_cluster_attempts', 'mind_nodes', 'note_operations', 'scatter_cluster_checkpoints', 'themes', 'activity_events', 'notes'])
    await query(db.from(table).delete().eq('user_id', fixture.userId));
  await query(db.from('sessions').delete().eq('user_uuid', fixture.userId));
  await query(db.from('invite_codes').delete().eq('user_uuid', fixture.userId).eq('user_id', fixture.marker));
  unlinkSync(file); writeFileSync(path.join(dir, 'cleanup.json'), JSON.stringify({ cleanup: true }));
  console.log('PHASE_4_UI_FIXTURE_CLEANED');
} else {
  assert.equal(process.argv[2], 'create'); assert(!existsSync(file), 'Preserve existing owned fixture');
  const userId = randomUUID(), noteId = randomUUID(), operationId = randomUUID(), themeIds = [randomUUID(), randomUUID()];
  const code = `P4UI${randomBytes(16).toString('hex').toUpperCase()}`;
  const specs = [
    ['界定问题，再选择工具', '这篇笔记提到：先说明目标和边界，才能选到适合的方法。', 0, -180, -100],
    ['用小样本验证假设', '先用少量真实场景检查预期，减少无效投入。', 0, 180, 60],
    ['保留尚未归类的观察', '这条观察暂不对应已有主题，保留为散点。', null, 1100, 500],
    ['用反馈调整表达', '根据读者的理解反馈调整叙述顺序和例子。', 1, 5800, -100],
    ['回顾方法的适用边界', '总结方法在哪些情况下有效，不扩大解释范围。', 0, 0, 220],
    ['让案例支撑观点', '使用具体案例帮助读者理解抽象观点。', 1, 6200, 130],
    ['记录新的独立线索', '一条暂时没有足够关联内容的独立想法。', null, 1500, 800],
  ];
  const points = specs.map(([summary, detail]) => ({ id: randomUUID(), summary, detail }));
  const nodeIds = points.map(() => randomUUID());
  const fixture = { userId, noteId, operationId, themeIds, nodeIds, code, marker: `phase4-ui:${userId}` };
  writeFileSync(file, JSON.stringify(fixture)); // Persist exact cleanup identity before writes.
  await query(db.from('invite_codes').insert({ code, code_hash: createHash('sha256').update(code).digest('hex'), user_uuid: userId, user_id: fixture.marker, status: 'active' }));
  await query(db.from('notes').insert({ id: noteId, user_id: userId, title: 'Phase 4 交互验证笔记', original: '仅用于验证界面的合成内容。',
    cleaned_original: '这是一篇用于验证主题编辑、节点定位和导出的合成笔记。', key_points: points, emotion_insight: null, from_voice: false }));
  await query(db.from('note_operations').insert({ user_id: userId, operation_id: operationId, note_id: noteId, stage: 'completed' }));
  await query(db.from('themes').insert(themeIds.map((id, i) => ({ id, user_id: userId, title: i ? '表达与反馈' : '问题与验证',
    semantic_summary: i ? '围绕案例、读者反馈与表达顺序，回顾如何让观点容易理解。' : '围绕问题边界、假设验证及方法适用条件，回顾降低试错成本的做法。',
    title_source: 'ai', color_key: i ? 'tide' : 'sprout', canvas_x: i ? 6000 : 0, canvas_y: 0 }))));
  await query(db.from('mind_nodes').insert(points.map((point, i) => ({ id: nodeIds[i], user_id: userId, note_id: noteId, item_id: point.id, source_item_id: point.id,
    source_type: 'note_key_point', label: point.summary, detail: point.detail, theme_id: specs[i][2] === null ? null : themeIds[specs[i][2]], canvas_x: specs[i][3], canvas_y: specs[i][4] }))));
  console.log(JSON.stringify({ created: true, loginCode: code }));
}
