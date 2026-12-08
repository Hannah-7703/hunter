// Opt-in live comparison. Uses synthetic held-out points and never accesses the database.
// Run: node scripts/benchmark-graph-examples.cjs --rounds=3
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
process.loadEnvFile(path.join(root, '.env.local'));
const rounds = Number(process.argv.find(arg => arg.startsWith('--rounds='))?.split('=')[1] ?? 3);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5) throw new Error('rounds must be 1..5');
if (!process.env.DEEPSEEK_API_KEY) throw new Error('Missing API key');

const pointRows = [
  ['p1', '个人档案支持生活建议', '把个人睡眠、运动和情绪变化连续记录下来，让AI基于自己的变化提供生活建议。', 'personal'],
  ['p2', '长期保存个人经历', '个人经历、偏好和学习收获值得留存，让AI更了解自己，辅助个人生活选择。', 'personal'],
  ['p3', '团队交接知识需要沉淀', '将部门交接经验、业务文档整理为组织资料，AI才能帮助新员工了解业务。', 'company'],
  ['p4', '组织流程标准化支持自动执行', '企业把共同工作流程整理成可执行SOP，才便于让AI接手重复工作。', 'company'],
  ['p5', 'AI改界面后要核查失效代码', '使用AI反复修改界面时，旧实现容易被覆盖但没删除，完成后要检查并清理，降低维护负担。', 'experience'],
  ['p6', '部署验证不能被本机验收替代', 'AI协作开发也不能只看本机正常，上线前仍需在预发布环境做冒烟测试，避免遗漏环境差异。', 'experience'],
  ['p7', '灯塔项目本周完成按钮重绘', '灯塔项目本周把按钮改为圆角，并完成深色模式的视觉调整。', 'project'],
  ['p8', '灯塔项目第二次预发布', '灯塔项目已经部署第二版预发布环境，目前还需修复页面溢出后再上线。', 'project'],
  ['p9', '准备另做宠物喂养记录工具', '下个月想单独做一个宠物喂养记录工具，目前只记下这个计划。', 'scatter'],
];
const candidates = pointRows.map(([id, summary, detail, category]) => ({
  id, summary, detail, noteId: ['p1', 'p3', 'p5', 'p7', 'p9'].includes(id) ? 'holdout-a' : 'holdout-b',
  nodeId: `node-${id}`, isNew: true,
  type: ['experience', 'project'].includes(category) ? '工作总结/复盘' : '知识观点/概念理解',
}));
const baseTheme = { userId: 'benchmark', titleSource: 'ai', colorKey: 'sprout', canvasX: 0, canvasY: 0, createdAt: '', updatedAt: '' };
const themes = [
  { ...baseTheme, id: 't-personal', title: '个人资料积累与AI生活助手', semanticSummary: '个人经历、偏好和生活数据的长期留存及AI辅助个人决策，不收纳组织业务知识。' },
  { ...baseTheme, id: 't-company', title: '组织知识与AI业务流程', semanticSummary: '企业业务资料、团队经验和SOP沉淀及AI工作流，不收纳个人生活档案。' },
  { ...baseTheme, id: 't-project', title: '灯塔项目迭代与开发经验', semanticSummary: '主要记录灯塔项目的界面修改、预发布进度、本轮问题和修复经过，回顾本次开发实施。' },
];
const expectedMatch = Object.fromEntries(pointRows.map(([id, , , category]) => [id, { personal: 't-personal', company: 't-company', project: 't-project' }[category] ?? null]));
const expectedGroups = ['personal', 'company', 'experience', 'project'].map(category => pointRows.filter(row => row[3] === category).map(row => row[0]));
let captured;
let captureResult;
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const module = { exports: {} };
  modules.set(filename, module);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const localRequire = name => {
    if (name === '@/lib/deepseekClient') return { deepseekChat: async (messages, options) => { captured = { messages, options }; return { content: JSON.stringify(captureResult) }; } };
    if (name === '@/lib/logger') return { logError() {}, logInfo() {} };
    if (name.startsWith('@/')) return loadTs(path.join(root, 'src', name.slice(2) + '.ts'));
    return require(name);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename })(localRequire, module, module.exports);
  return module.exports;
}
const graph = loadTs(path.join(root, 'src/lib/analyzeGraph.ts'));
const parsers = loadTs(path.join(root, 'src/shared/graphAnalysis.ts'));
function grade(task, output) {
  if (task === 'match') {
    const matches = parsers.parseThemeMatches(output, candidates, themes);
    return { correct: matches.filter(match => match.themeId === expectedMatch[match.pointId]).length, total: candidates.length, exact: matches.every(match => match.themeId === expectedMatch[match.pointId]) };
  }
  const result = parsers.parseClusters(output, candidates);
  const actual = result.groups.map(group => [...group.candidateIds].sort().join('|')).sort();
  const expected = expectedGroups.map(group => [...group].sort().join('|')).sort();
  const correct = actual.filter(group => expected.includes(group)).length;
  return { correct, total: expected.length, exact: JSON.stringify(actual) === JSON.stringify(expected) && JSON.stringify([...result.ungroupedIds].sort()) === JSON.stringify(['p9']) };
}
const records = [];
const reportFile = path.join(root, '.local', `graph-examples-benchmark-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
function save() { fs.mkdirSync(path.dirname(reportFile), { recursive: true }); fs.writeFileSync(reportFile, JSON.stringify({ rounds, note: 'Synthetic near-domain holdout; title wording not graded. No database writes. Latency includes transport and full response, excludes extraction. Usage is provider-reported, not billing.', records }, null, 2)); }
async function main() {
  for (let round = 1; round <= rounds; round++) {
    for (const task of ['cluster', 'match']) {
      captureResult = task === 'cluster' ? { groups: [], ungroupedIds: candidates.map(point => point.id) } : { matches: candidates.map(point => ({ pointId: point.id, themeId: null })) };
      if (task === 'cluster') await graph.clusterScatters(candidates); else await graph.matchThemes(candidates, themes);
      const request = captured;
      // Alternate order to reduce warm-cache/order bias; still only a small experiment.
      for (const variant of round % 2 ? ['baseline', 'examples'] : ['examples', 'baseline']) {
        const messages = variant === 'examples' ? request.messages : [
          { ...request.messages[0], content: request.messages[0].content.split('【示例使用原则】')[0] + '请严格输出 JSON，不输出 Markdown 或其他文本。' },
          request.messages.at(-1),
        ];
        const { timeout, ...options } = request.options;
        const start = performance.now();
        let response;
        try {
          response = await fetch('https://api.deepseek.com/v1/chat/completions', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
            body: JSON.stringify({ model: 'deepseek-chat', messages, ...options }), signal: AbortSignal.timeout(timeout),
          });
        } catch (error) {
          const record = { round, task, variant, durationMs: Math.round(performance.now() - start), error: error.cause?.code ?? error.name };
          records.push(record); save(); console.log(JSON.stringify(record)); throw new Error('Live benchmark transport failed');
        }
        const durationMs = Math.round(performance.now() - start);
        if (!response.ok) { records.push({ round, task, variant, durationMs, status: response.status }); save(); throw new Error(`API HTTP ${response.status}`); }
        const data = await response.json();
        const record = { round, task, variant, durationMs: Math.round(performance.now() - start), model: data.model, usage: data.usage, finishReason: data.choices?.[0]?.finish_reason };
        try {
          record.output = JSON.parse(data.choices[0].message.content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
          record.grade = grade(task, record.output);
        } catch (error) { record.validationError = error.validationRule ?? error.message; }
        records.push(record); save();
        console.log(JSON.stringify({ ...record, output: undefined }));
      }
    }
  }
  console.log(`Report: ${reportFile}`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
