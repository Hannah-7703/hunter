// Read only the exact disposable UI identity; never print credentials or text.
import { createClient } from '@supabase/supabase-js';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(root, '.env.local'));
assert.equal(new URL(process.env.SUPABASE_URL).hostname, 'uexltlhwawgeywrcqrjf.supabase.co');
const file = path.join(root, '.local/phase-4-ui/private-fixture.json');
const fixture = JSON.parse(readFileSync(file, 'utf8'));
assert.equal(fixture.marker, `phase4-ui:${fixture.userId}`);
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const note = await db.from('notes').select('key_points,content_version').eq('user_id', fixture.userId).eq('id', fixture.noteId).single();
const nodes = await db.from('mind_nodes').select('id,detail,canvas_x,canvas_y,theme_id').eq('user_id', fixture.userId).eq('note_id', fixture.noteId);
if (note.error || nodes.error) throw new Error('UI_FIXTURE_READ_UNAVAILABLE');
const expected = '这篇笔记用于验证先说明目标和边界，才能选到适合的方法。';
const result = {
  target: 'uexltlhwawgeywrcqrjf', readOnly: true,
  noteSaved: note.data.key_points[0]?.detail === expected,
  nodeSynced: nodes.data.find(node => node.id === fixture.nodeIds[0])?.detail === expected,
  contentVersion: note.data.content_version,
  nodeCount: nodes.data.length,
  firstNodePosition: (() => { const node = nodes.data.find(item => item.id === fixture.nodeIds[0]); return node ? { x: node.canvas_x, y: node.canvas_y, sameTheme: node.theme_id === fixture.themeIds[0] } : null; })(),
};
writeFileSync(path.join(root, '.local/phase-4-ui/save-readback.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
