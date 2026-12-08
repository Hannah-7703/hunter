# Phase 1：数据库与领域契约迁移规划

状态：开发规划。仅覆盖新版数据库 schema、约束、RLS、共享领域类型、事件字段、测试数据和 Local/Preview 迁移演练；不实现任何 AI、自动节点、自动聚合、页面或画布功能。

开发记录：[Phase 1 devlog](../../../devlog/2026-dual-platform-rebuild/phase-1.md)。本文档是本阶段唯一的实现契约。

## 1. 阶段目标

为后续桌面端与 AI 自动化流程建立可迁移、可回滚、可隔离的数据地基。Phase 1 完成后，Local 与 Preview 都具备新版数据结构和稳定的共享类型，但应用不依赖、也不展示这些新版数据。

## 2. 本阶段实现

1. 新增或调整新版 schema：`notes.emotion_insight`、`themes`、`mind_nodes`、`activity_events.properties`。
2. 建立数据库约束、索引、外键与 RLS，保证用户隔离和节点唯一性。
3. 定义共享 TypeScript 领域类型与 DTO：`Note`、`EmotionInsight`、`KeyPoint`、`Theme`、`MindNode`、`ActivityEvent`。
4. 定义事件名称、允许的 `properties` 字段与校验器；本阶段只建立契约，不在产品流程中写入事件。
5. 提供符合新版类型的测试数据/fixtures，供后续桌面端使用；fixtures 不调用 AI，不写入生产或 Preview 用户数据。
6. 在 Local 与 Preview 执行可重复的迁移和回滚演练，并记录版本、结果与证据。

## 3. 本阶段不做

- 不实现 Phase A、语音转写、AI 自动保存、主题分类或散点聚类。
- 不创建或更新真实脑图节点，不创建真实主题，不调用任何 AI 服务。
- 不实现核心观点编辑与节点文案同步。
- 不实现浏览器验证页、桌面端、移动端、画布、节点球、拖拽、吸附、删除或主题改名 UI。
- 不执行生产数据导出、生产 schema 迁移、生产流量切换或域名切换。
- 不物理删除旧 `deep_thinking`、旧关系图字段、旧节点或旧数据；本阶段只标记其为弃用目标。
- 不引入新的数据库、框架、第三方服务、SDK 或分析专用表。

## 4. 目标数据契约

### 4.1 `notes`

保留既有 `id`、`user_id`、`title`、`from_voice`、`audio_duration`、`original`、`key_points`、时间戳。新增：

```text
emotion_insight jsonb nullable
{ id, present, valence, summary, detail }
```

`key_points` 的目标结构至少支持：

```text
[{ id, summary, detail, ... }]
```

- `key_points[].id` 是未来观点与节点关联的稳定键；迁移和类型定义不得在读取或写入中重生成该 ID。
- 新版类型不包含 `deep_thinking`；旧字段在 Phase 1 保留但标记弃用，不得新增依赖。

### 4.2 `themes`

```text
id, user_id, title, semantic_summary
title_source: ai | user
color_key, canvas_x, canvas_y
created_at, updated_at
```

- 所有记录必须归属唯一用户。
- `title_source` 仅允许 `ai` 或 `user`。
- `color_key` 是有限素材池键；数据库不存贴图 URL、变体编号或任意颜色值。
- 本阶段不得自动生成或迁移推断主题数据。

### 4.3 `mind_nodes`

```text
id, user_id, note_id
source_item_id                -- 对应 key_points[].id
source_type: note_key_point
theme_id nullable             -- null 表示未来的未归类散点
label, detail
canvas_x, canvas_y
created_at, updated_at
```

必须保证：

- 同一用户的同一 `source_item_id` 最多存在一个活动节点。
- `note_id` 与非空 `theme_id` 不得跨用户引用。
- `theme_id = null` 为合法状态；不得用伪主题 ID 表示散点。
- 删除节点未来只删除节点，不级联删除笔记或核心观点；本阶段仅建立该约束，不实现删除接口。

### 4.4 `activity_events`

保留 `id`、`user_id`、`event_name`、`created_at`；新增：

```text
properties jsonb not null default '{}'
```

事件契约允许的名称为：

```text
ai_result_completed
ai_result_feedback
mindmap_node_auto_added
mindmap_node_content_edited
mindmap_node_theme_changed
mindmap_node_deleted
theme_auto_created
theme_renamed
```

`properties` 只允许保存 `platform`、匿名实体 ID、受控枚举、粗粒度位置桶与节点数量；禁止原始输入、笔记/观点正文、主题名称、情绪内容、模型回复、Prompt 和精确坐标。

## 5. 迁移规则

1. 只允许在 Local 与 Preview 执行迁移。旧生产和未来新生产均不可修改。
2. 所有 Phase 1 迁移必须是新增型、可重复执行、可回滚：新增表/字段/索引/策略可安全重跑；不得删除旧列、旧表或旧数据。
3. 执行顺序：备份或导出环境状态 → 应用 schema 迁移 → 应用 RLS/索引/约束 → 应用测试数据 → 执行自动化验证 → 执行回滚演练。
4. 若现有 `mind_nodes` 的旧 schema 与目标结构不能安全增量扩展，必须暂停并报告冲突、影响和可选迁移方案；不得自行重建或清空表。
5. Preview 演练前必须记录迁移版本和数据快照；回滚优先恢复应用版本和 schema 兼容状态，不得依赖破坏性删除。
6. 生产导出、旧数据清理、旧字段物理删除和生产迁移属于 Phase 7。

## 6. 共享类型与 fixtures

- 共享类型必须与第 4 章字段、可空性和受控枚举一致；不得在桌面组件内另定义主题、节点或事件类型。
- fixtures 可包含主题、主题节点、散点、笔记、核心观点与情绪洞见，供 Phase 2 画布与组件使用。
- fixtures 的 `theme_id`、`source_item_id`、`color_key` 必须满足未来数据库约束，确保 Phase 2 不会依赖非法形状的数据。
- fixtures 仅用于本地开发与测试；不得写入真实用户记录。

## 7. 禁止项

- 不调用 DeepSeek 或任何 AI 服务，不实现分类、聚类、自动保存或自动创建节点。
- 不让现有移动端本地链接依赖新版 schema；本阶段不修改其产品流程。
- 不为测试便利跳过 RLS、唯一约束、外键或事件属性校验。
- 不物理删除 `deep_thinking`、旧关系图逻辑、旧节点或旧字段。
- 不安装第三方依赖；若完成迁移演练确实需要新依赖，必须暂停并请求确认。
- 不将生产数据导入 Local/Preview，也不连接或修改生产数据库。

## 8. 交付物

- Local 与 Preview 可执行的 schema 迁移与回滚说明。
- 更新后的共享领域类型、DTO 与事件属性校验器。
- 符合新版类型的开发 fixtures。
- 迁移演练结果与验证证据，写入 Phase 1 devlog。

## 9. 验收清单

### 9.1 AI 自动验证

- [ ] Local 可从当前 schema 和空 schema 两种起点重复执行迁移，不产生重复表、字段、索引、策略或约束。
- [ ] Preview 可执行同一迁移；迁移版本、执行结果和数据快照被记录。
- [ ] `notes.emotion_insight`、`themes`、新版 `mind_nodes` 字段和 `activity_events.properties` 与第 4 章一致。
- [ ] `themes.title_source`、`mind_nodes.source_type`、事件名称和事件属性均受受控枚举/校验器限制。
- [ ] `mind_nodes.theme_id = null` 可保存；跨用户的 `note_id`、`theme_id` 引用和重复活动 `source_item_id` 被拒绝。
- [ ] RLS 测试证明用户无法读取、创建、更新或删除其他用户的笔记、主题、节点和事件。
- [ ] 共享 TypeScript 类型与 fixtures 可通过类型检查；fixtures 满足数据库约束。
- [ ] 迁移回滚后，Local 与 Preview 均恢复到演练前的可用 schema 状态。
- [ ] 本阶段没有任何 AI 调用、自动节点写入、自动主题写入或生产连接。

### 9.2 需人工手动验证

- [ ] 在 Local 的 Supabase Studio 抽查各表字段、可空性、外键、唯一索引与 RLS 策略。
- [ ] 在 Preview 的 Supabase Studio 抽查迁移后的 schema 与 Local 一致，并确认没有生产数据。
- [ ] 使用两个测试用户抽查用户隔离：用户 A 无法看到或修改用户 B 的主题、节点与事件。
- [ ] 检查 fixtures：至少包含一个主题节点和一个 `theme_id = null` 的散点，且均符合共享类型。
- [ ] 按回滚说明完成一次 Local 和一次 Preview 演练，并将结果记录到 devlog。
- [ ] 检查当前移动端本地链接未被本阶段 schema/类型改动破坏；若发现影响，停止并报告，不自行做兼容改造。
