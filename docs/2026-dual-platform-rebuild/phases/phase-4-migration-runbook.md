# Phase 4 测试库迁移执行说明

## 录音来源扩展（2026-12-05）

- 增量迁移：`code/supabase/migrations/20261205000000_recording_voice_source.sql`。
  新增四参数接收函数，在原文与操作创建的同一事务保存 from_voice；保留三参数
  wrapper 显式传 false；重放同时核验原文与来源，保留删除凭证与操作锁。
- 不新增表或音频上传接口，不修改历史笔记。新应用显式调用四参数函数，须先
  完成迁移再部署，不能在尚无四参数函数的数据库上发布这个应用改动。
- `python scripts/verify-recording-local.py` 使用既有镜像和 schema-only 基线，
  在无网络无端口临时 PostgreSQL 重放历史及本迁移，验证权限、跨账号、删除、
  原文精确保存、来源冲突、旧客户端及双连接幂等，最后只删除其自身容器。
- `python scripts/prepare-recording-migration.py` 固定检查 hunter-preview 项目，
  对 public 与 supabase_migrations 备份并核验 dump，要求 dry-run 仅列本迁移。
  证据位于 `code/.local/recording-backups/`，不得输出私有文件。已有备份禁止覆盖。
- 备份/dry-run 成功且收到负责人确认后，才运行既有
  `npm run db:preview:apply` 并使用交互确认值 `APPLY-preview`。不运行生产命令。
- 回退优先关录音入口并核对待同步语音队列，保留数据库兼容扩展及语音笔记，
  不直接 drop 重载或用旧函数覆盖来源；参见对应 rollback 说明。

关联 [开发规划](phase-4-desktop-editing-navigation.md) 与 [人工验收](phase-4-manual-acceptance.md)。前几节保留 2026-11-25 首轮迁移步骤；当前追加迁移按末尾补丁节执行，实际结果见 devlog。

## 固定范围

- 仅共用测试项目 hunter-preview：`uexltlhwawgeywrcqrjf`。Local/Preview 共用该库，迁移只执行一次；不执行生产命令、不 reset。
- 首轮迁移为 `code/supabase/migrations/20261125000000_phase_4_canvas_editing.sql`；节点版本和详情排序的后续修复迁移见本文末尾。
- 新增删除凭证表、两个服务端修改 RPC 及删除来源保护触发器；不删除用户笔记字段或改变已有节点归属。
- 在 `code/` 执行命令。不得输出 `.env.local`、私有备份计划、会话、连接密码或备份正文。

## 迁移前

1. 首轮应用时核对 `supabase/.temp/project-ref` 等于上述测试项目，`supabase migration list --linked` 确认 Phase 3 版本一致、Phase 4 尚未执行。
2. 运行 `python scripts/verify-phase4-local.py`：使用现有 PostgreSQL 17.6 镜像、结构备份、无网络无端口临时容器，验证迁移 SQL 和双连接竞争。此脚本现已扩展为连同 2026-11-26 补丁一起重放；结果文件 `code/.local/phase-4-verification/result.json` 必须为 `passed=true`、`cleanup=true`。
3. 运行 `python scripts/prepare-phase4-migration.py`：固定检查测试项目，导出 public 与 supabase_migrations 的结构/数据，检查 dump 完成标记、字节数及 SHA-256，随后运行 push dry-run。备份目录为 `code/.local/phase-4-backups/`，凭据计划执行后移除，不输出凭据。复用的备份工具沿用 `pre-phase3-20261125-*` 文件名前缀，所属阶段由目录及清单界定。
4. 检查 manifest、dry-run 日志与实际 schema 范围。备份不包括 Storage、其他 schema 或完整账号平台，不称为整个项目全量备份。若文件已存在，脚本拒绝覆盖，先检查既有证据。
5. 仅当 dry-run 只有本迁移，备份完成且无未解决风险时，进入应用步骤。出现其他迁移、锁超时、版本漂移或不完整备份即暂停，不自动重试或终止远端会话。

## 应用与核验

- 使用既有 `npm run db:preview:apply` 执行确认流程；其交互确认值为 `APPLY-preview`。应用前仍需复核目标，不能绕过项目检查。若 CLI 输出后未及时退出，先只读检查迁移历史及函数是否已提交，禁止直接重复应用。
- 在全部迁移已应用的隔离库运行 `supabase/verification/phase-4-canvas-editing.sql`；该验证现按节点版本号提交期望，事务以 ROLLBACK 结束，不留下合成数据。
- 核对迁移登记仅一条、服务角色具有 RPC 权限、浏览器角色不能调用或读取删除凭证；用两个独立测试身份完成 HTTP 隔离验证。
- 启动本地最新应用，按人工验收表检查保存、刷新与失败恢复。记录数据库核验、API 与浏览器结果的实际证据，不能互相替代。

## 兼容回退

先回退前端新入口，再按需要执行同名兼容回退脚本，撤销服务角色对新修改 RPC 的执行权。保留删除凭证及来源保护触发器，避免旧应用复活用户删除的节点；保留已保存坐标、归属、名称与摘要，不执行整库恢复覆盖新数据。

删除保护触发器仍拒绝重建已删除来源，这是兼容回退后的有意保留行为。重新启用新版本时，按迁移中的精确 GRANT 恢复 RPC 权限并复验；不要重放 CREATE TABLE 迁移。

## 节点版本与详情排序补丁（2026-11-26）

- 迁移文件：`code/supabase/migrations/20261126000000_node_versions_and_detail_order.sql`。给现有节点提供默认版本 `1` 和默认列表顺序 `0`，不逐行改写旧节点；新节点及跨主题移动时追加到目标列表。手动排序只修改 `list_order`，不改画布坐标或节点版本。
- 在固定测试项目运行 `python scripts/prepare-node-version-migration.py`，备份 public 与 supabase_migrations 并做 dry-run；证据在 `code/.local/node-version-backups/`。只允许本迁移列为待执行项。隔离容器回归增加 `phase-5-node-versions-order.sql`，覆盖高精度坐标、版本冲突、排序、跨主题追加及删除。
- 使用既有 `npm run db:preview:apply` 交互确认，只在测试库执行。若 CLI 应用后卡在收尾阶段，先只读检查新增字段及再次 dry-run 的 `upToDate`，确认已登记后结束本地等待，切勿重放。
- 应用后用真实双账号接口验证移动、删除、重排、越权拒绝及合成数据清理。生产库未执行此补丁；未来生产发布须单独复核备份、锁等待和迁移窗口。
