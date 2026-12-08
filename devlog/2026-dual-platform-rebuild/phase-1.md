# Phase 1 — 数据与领域重建

关联规划：[Phase 1：数据与领域重建](../../docs/2026-dual-platform-rebuild/phases/phase-1-data-domain-rebuild.md)

状态：已完成。

## 实际完成内容

- 新增迁移 [`20261020000000_phase_1_data_domain_rebuild.sql`](../../supabase/migrations/20261020000000_phase_1_data_domain_rebuild.sql)：
  - 新增 `notes.emotion_insight`，仅从结构合法的旧 `deep_thinking.emotionInsight` 投影「看见自己」数据；未删除 `deep_thinking`。
  - 新增 `themes`，以 `sprout`、`breeze`、`ember`、`cocoa`、`citrus`、`violet`、`tide`、`mocha` 八个受控 `color_key` 建立约束。
  - 增量扩展 `mind_nodes` 为 `source_item_id`、`source_type`、`theme_id`、坐标与时间戳契约；仅将仍能匹配同用户 `key_points[].id` 的最新旧节点升级。其余旧节点保留原始行与旧字段，不进入新版节点契约。
  - 新增跨用户复合外键、部分唯一索引、来源校验触发器、索引与 RLS；`theme_id = null` 合法。
  - 新增 `activity_events.properties`、八个受控事件名及隐私字段校验。旧移动端事件名被弃用。
- 新增兼容回滚脚本 [`20261020000000_phase_1_data_domain_rebuild.sql`](../../supabase/rollbacks/20261020000000_phase_1_data_domain_rebuild.sql)，只恢复旧事件写入契约并移除新增约束/触发器；不删除任何用户数据或 Phase 1 字段。
- 新增共享新版领域契约、DTO、事件校验器与 fixtures：[`domain.ts`](../../src/shared/domain.ts)、[`phase1.ts`](../../src/shared/fixtures/phase1.ts)。
- 新增验证资产：Local 验证脚本、可供 Local/Preview 使用的事务化 SQL 验证、迁移演练说明与领域单元测试。

## 迁移与环境变更

| 环境 | 迁移版本 | 执行结果 | 回滚结果 | 备注 |
|---|---|---|---|---|
| Local | `20261020000000` | `supabase db reset` 从空 schema 完成全量迁移；迁移版本已核验 | 执行兼容回滚脚本后，旧 `mindmap_viewed` 事件可在事务中写入；随后重放同一迁移成功 | Local 起始 `notes`、`mind_nodes`、`activity_events` 均为 0 行 |
| Preview | `20261020000000` | `npm run db:preview` dry-run 通过后应用成功；`supabase migration list --linked` 已核验版本 | 通过 `supabase db query --linked` 执行兼容回滚、事务化旧事件写入验证、再重放同一迁移成功 | 迁移前快照：`code/.local/phase-1-backups/preview-pre-20261020.sql`，12,009 bytes，SHA-256 `CDCF27F3BEA6F55599DD918864E7402E24B5823F14781B0D2C06E1B7612D281F` |

## 自动化验证结果

- `npm test`：9 个测试文件、57 个测试全部通过；新增领域契约测试 2 项通过。
- `npx tsc --noEmit`：通过。
- Local：[`verify-phase-1-local.ps1`](../../scripts/verify-phase-1-local.ps1) 通过，验证字段、主题色、散点、唯一节点、跨用户引用拒绝、事件隐私字段，以及 authenticated 角色的读取、创建、更新、删除 RLS 隔离；全部测试行最终 `ROLLBACK`。
- Preview：[`phase-1-contract.sql`](../../supabase/verification/phase-1-contract.sql) 返回 `PHASE_1_DATABASE_CHECKS_PASSED`，覆盖同一套 RLS CRUD 隔离；全部测试行最终 `ROLLBACK`。
- 本阶段未调用 AI，未写入自动节点、自动主题或生产数据库。

## 人工验证结果

产品负责人已完成 Local 与 Preview Supabase Studio 人工抽查，结果通过：

- Local Studio 已核查 `notes`、`themes`、`mind_nodes`、`activity_events` 的字段、可空性、外键、唯一索引与 RLS 策略。
- Preview 已与 Local 对照核查迁移版本和 schema，并确认未混入生产数据。
- 已核查 fixtures：包含一个主题节点和一个 `theme_id = null` 的散点，且来源核心观点与主题色均符合契约。
- 已人工确认 Local 与 Preview 的回滚/重放演练结果，以及旧移动端本地链接停用符合产品决策。

## 已确认的设计偏离

- 原设计：Phase 1 不影响现有移动端本地流程与旧埋点。实际：产品负责人确认旧移动端全面停用重构、旧事件体系取消；本迁移以新八个事件名替换旧事件约束。影响：旧 `mindmap_viewed` / `mindmap_node_opened` 写入不再是有效产品契约；回滚脚本可临时恢复旧写入。
- 原设计：所有 `mind_nodes` 应满足新版来源约束。实际：为不物理删除原用户数据，只有可映射到同用户 `key_points[].id` 的旧节点升级；删除原笔记或 `deep_thinking` 来源的旧节点保留为 legacy 行。影响：它们不出现在新版正式节点集合。
- 原设计：新版领域类型不包含 `deep_thinking`。实际：新增严格新版领域模块，旧运行时继续保留原有 legacy 类型，未在本 Phase 删除旧源码。影响：Phase 2+ 必须只消费 `src/shared/domain.ts`，Phase 7 才能删除 legacy 类型与字段。

## 已知限制与未解决事项

- `notes.deep_thinking`、旧关系图字段、旧节点与旧运行时代码仍保留，等待 Phase 7 在导出核验和新版流程验收后进行破坏性清理。
- `notes.emotion_insight` 仅投影结构合法的旧情绪洞见；不合法旧 JSON 原样保留在 `deep_thinking`，不会被猜测性修复。
- Preview 快照存放于本地受限 `.local` 目录，不纳入版本控制；需按团队备份策略保存。
- 本阶段不提供页面、画布、AI、自动保存、自动创建节点或主题分类。

## 下一阶段注意

- Phase 2 必须从 `src/shared/domain.ts` 和 fixtures 消费新版数据契约，不能新增 `deep_thinking`、旧关系图或旧事件依赖。
- 主题视觉资产仅可使用已确认的八个 `color_key`；新增主题色需通过新迁移扩展约束与 fixtures。
- 新版节点必须拥有同用户 `note_id`、`source_item_id` 与 `source_type = note_key_point`；散点使用 `theme_id = null`。
- Phase 7 才可执行旧字段、旧节点、旧埋点与旧运行时的物理删除，且必须先完成数据导出、生产演练和新流程验收。
