# Phase 3 验收覆盖核对

日期：2026-11-05。本表记录证据层级，不代表阶段整体通过。Preview 按产品要求等待本地人工验收后部署；浏览器交互由产品负责人验收。

| 验收范围 | 自动证据 | 当前结论与边界 |
| --- | --- | --- |
| 输入身份、原始/整理文本分存、至少一个要点、零要点拒绝 | noteOperation/organizeNote 单测；acceptance/organization SQL；真实 HTTP | 服务端基础链路通过；页面展示待人工 |
| 原始输入先保存、整理结果与成功事件原子提交、有效缓存复用 | advanceOrganization 单测；organization SQL；真实 HTTP | 通过，浏览器断网、关闭重开待人工 |
| 分类顺序、未知 ID/遗漏/重复拒绝、单节点组转散点、情绪不入图 | graphAnalysis/graphPlan/advanceGraph 单测；graph SQL；真实 HTTP 节点数量核对 | 2026-12-14 更新：先完整校验归属，再将单节点组转散点，合法主题照常提交；空组仍拒绝。真实语义质量由人工评估 |
| 无主题首次成组、已有主题下散点 4/5 阈值、同轮多组 | graph SQL；graphAnalysis/graphPlan 单测 | 通过；多组已补真实 SQL 事务验证 |
| 正常无分组不重复分析、保留 6 散点后仅新增 1 条即可再触发 | graph SQL 新增边界用例 | 通过，不存在等新增 3 条的条件 |
| 候选删除后不足两个不成主题 | graph SQL；graphPlan 单测 | 通过；用户拖拽属于 Phase 4 |
| 分类/聚类失败保留整理结果、保存失败复用缓存 | advanceGraph 单测；graph SQL | 通过；新增中途失败事务验证确认已插入的节点和事件整体回滚，已整理笔记仍在 |
| 领取、重复提交、同用户两操作图互斥、重复提交结果 | 六组真实连接并发脚本 | 通过；不是所有网络/故障组合的穷举证明 |
| 租约过期接管、旧令牌拒绝 | organization SQL；graph SQL 新增过期接管用例 | 通过 |
| 分析时收到新记录、不吞掉下一批水位 | graph SQL 新增用例 | 通过：可接收新记录，图租约互斥，下一批领取后 eligible 水位大于 completed 水位 |
| 编辑范围、节点完成后开放、版本冲突、节点同步不移动、手动重试 | noteEditing 单测；note-editing-retry SQL；真实 HTTP；真实连接并发 | 服务端通过；输入、空草稿恢复、冲突提示与多标签交互待人工 |
| 编辑与图计划交错 | graph SQL 新增用例 | 通过：编辑成功，旧计划被拒绝，节点编辑保留；不推进聚类输入水位 |
| 大字段精简、重复清理、未完成数据保留、清理后旧提交拒绝 | advanceGraph 单测；graph SQL 新增用例 | 通过；单测模拟清理异常不改成功状态，SQL 验证可重复清理、不清未完成操作、不改变幂等版本 |
| 稳定增量布局、最近 8 主题避色、八色兜底、同轮选色 | automaticLayout/graphPlan 单测；HTTP 对照编辑前后坐标 | 算法层通过；密集布局、刷新视觉与颜色观感待人工 |
| 用户隔离、账号切换保护、权限与隐私 | 路由/草稿单测；acceptance SQL；两个账户真实 HTTP | 本机接口通过；Preview 同库联调暂缓，页面账号切换待人工 |
| 分页、真实空状态、失败不回退 fixtures、本机草稿 | workspaceClient/workspaceRoute/draftStorage 单测 | 模块层通过；完整页面过程待人工 |
| 连续输入乱序、前台资格、焦点、Toast 时机、滚动返回、关闭/最小化恢复 | 当前源码及局部模块测试，尚无完整浏览器验收 | 待人工；源码实现不能代替行为通过证据，空间过渡与视觉仍需复核 |
| 类型、全量单测与生产构建 | 最近 151 项测试、两套 tsc、桌面生产构建 | 已通过；本轮仅修改验证脚本/SQL/文档，未重复应用运行时测试 |
| 备份可恢复性 | verify-phase3-restore.py，result.json | 本轮通过：12 张表逐表行数/内容摘要一致，6 条 NOT VALID 状态保持，新写入约束有效，恢复后四组 SQL 通过；不覆盖 auth/Storage/平台配置 |
| Preview、Local/Preview 同时运行、部署配置 | 尚无新版部署证据 | 等本地人工通过后再部署验收，不以本地测试替代 |

## 本轮新增证据

- code/.local/phase-3-restore/result.json：passed=true、cleanup=true。
- code/.local/phase-3-graph/recovery-edges-verification.log：PHASE_3_GRAPH_LOCAL_VERIFICATION_PASSED。
- 新增 SQL 用例使用随机身份并 ROLLBACK；隔离数据库无网络、无端口、结束移除。无远端迁移或数据修改。

本轮已完成覆盖核对并补测列明的服务端恢复边界；仍待人工的页面项目、人工发现问题的修复/回归、Preview 部署联调与最终阶段确认保留为未完成。可靠后台执行、真实录音转写、拖拽不属于本轮验收范围。
