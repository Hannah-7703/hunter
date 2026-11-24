// Explicit test-only coordinate repair for accounts that received a historical import.
import { createClient } from '@supabase/supabase-js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(root, '.env.local'));
assert.equal(new URL(process.env.SUPABASE_URL).hostname, 'uexltlhwawgeywrcqrjf.supabase.co');
const options = process.argv.slice(2);
assert(options.length === 0 || (options.length === 1 && options[0] === '--apply'));
const apply = options.length === 1;
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const output = path.join(root, '.local/phase-3-relayout');
mkdirSync(output, { recursive: true });
writeFileSync(path.join(output, '.gitignore'), '*\n');
for (const name of ['domain', 'automaticLayout', 'canvasPacking']) {
  const input = readFileSync(path.join(root, 'src/shared', `${name}.ts`), 'utf8');
  const compiled = ts.transpileModule(input, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
  writeFileSync(path.join(output, `${name}.js`), compiled.outputText);
}
const { repackCanvas, nodeRadius, THEME_GAP } = createRequire(import.meta.url)(path.join(output, 'canvasPacking.js'));
async function checked(query) {
  const result = await query;
  if (result.error) throw new Error(`RELAYOUT_DATABASE_${result.error.code}`);
  return result.data;
}
async function all(query, order) {
  const items = [];
  for (let start = 0; ; start += 500) {
    const page = await checked(query.order(order).range(start, start + 499));
    items.push(...page);
    if (page.length < 500) return items;
  }
}
const operations = await all(db.from('note_operations').select('user_id').eq('origin', 'historical_backfill'), 'operation_id');
const report = [];
for (const userId of new Set(operations.map(row => row.user_id))) {
  const checkpoint = await checked(db.from('scatter_cluster_checkpoints').select('version').eq('user_id', userId).maybeSingle());
  const themes = await all(db.from('themes').select('id').eq('user_id', userId), 'id');
  const rows = await all(db.from('mind_nodes').select('id,theme_id,canvas_x,canvas_y').eq('user_id', userId)
    .eq('source_type', 'note_key_point').not('source_item_id', 'is', null).not('note_id', 'is', null), 'id');
  const nodes = rows.map(node => ({ id: node.id, themeId: node.theme_id, canvasX: node.canvas_x, canvasY: node.canvas_y }));
  const plan = repackCanvas(themes, nodes);
  assert.equal(plan.nodes.length, nodes.length);
  const byId = new Map(nodes.map(node => [node.id, node]));
  let closestCrossThemeGap = Infinity;
  for (let i = 0; i < plan.nodes.length; i++) {
    const a = plan.nodes[i];
    for (const b of plan.nodes.slice(i + 1)) {
      const themeA = byId.get(a.id).themeId;
      const themeB = byId.get(b.id).themeId;
      const gap = Math.hypot(a.x - b.x, a.y - b.y) - nodeRadius(a.id, !!themeA) - nodeRadius(b.id, !!themeB);
      if (themeA && themeB && themeA !== themeB) closestCrossThemeGap = Math.min(closestCrossThemeGap, gap);
      assert(gap >= -1e-6, 'NODE_OVERLAP');
    }
  }
  assert(closestCrossThemeGap >= THEME_GAP - 1e-6, 'THEME_CLEARANCE_NOT_MET');
  if (apply && plan.nodes.length) {
    assert.equal(await checked(db.rpc('phase_3_relayout_canvas', {
      p_user_id: userId, p_graph_version: checkpoint?.version ?? 0, p_themes: plan.themes, p_nodes: plan.nodes,
    })), true);
  }
  report.push({ nodes: plan.nodes.length, themes: plan.themes.length, closestCrossThemeGap: Number.isFinite(closestCrossThemeGap) ? Math.round(closestCrossThemeGap) : null, applied: apply });
}
console.log(JSON.stringify({ accounts: report }, null, 2));
