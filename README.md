# Aha Hunter 桌面端

此目录是桌面端唯一工程根目录，也是现有 Git 仓库根目录。旧移动应用已退出源码和路由。

## 本地运行

在此目录使用 Node.js 24.x 运行 `npm ci` 安装锁定依赖。`.nvmrc` 和 `.node-version` 声明相同主版本；本机已验证版本为 24.16.0。
`package.json` 的 engines 与 `.npmrc` 会拒绝使用其他 Node 主版本安装，切换版本后需重新安装依赖，不复用旧版本的 node_modules。
将 `.env.example` 复制为 `.env.local`，填入测试环境的服务端配置。
运行 `npm run dev`，访问 http://localhost:3000 。环境变量由 Next.js 从本目录加载，不再读取父目录配置。

检查命令：`npm test`、`npm run typecheck`、`npm run build`。
安装、开发、构建、测试和启动均在此目录运行，不再进入 `web`。

## 工程结构

- `src/app`：桌面页面与认证、笔记、主题、任务 API。
- `src/components`、`src/styles`：桌面交互和已验收视觉。
- `src/lib`：认证、数据库、AI 编排及客户端辅助模块。
- `src/shared`：领域契约、校验、布局和测试 fixtures，正式页面不以 fixtures 兜底。
- `public`：正式运行素材；`assets`：素材母图和字体许可。
- `supabase`：完整迁移历史与验证资产，保留历史数据库兼容性。
- `scripts`：素材处理与维护验证工具，数据库脚本须先核对目标及副作用，不作为普通单测执行。
- `docs`、`devlog`：工程整合契约与事实记录。

## 部署

部署平台的根目录应指向此 Git 仓库根目录，安装命令为 `npm ci`，构建命令为 `npm run build`。
测试与正式部署平台的 Node.js 版本均设置为 24.x；Docker 三个阶段统一使用 `node:24-bookworm-slim`。
主版本固定为 24，后续安全补丁由版本管理工具或更新基础镜像获取；本项目未因此升级业务依赖。
测试、生产分别配置 `SUPABASE_URL`、`SUPABASE_SERVICE_KEY`、`DEEPSEEK_API_KEY`；密钥不得使用 `NEXT_PUBLIC_` 前缀。
普通 Node 部署使用 `npm start`。容器部署沿用根 `Dockerfile` 和 standalone 输出，包含 public 与静态资源。
控制台配置、运行环境请求时限及真实 AI 链路仍须 Preview 联调，本地构建不能替代。

## 范围与恢复

现有功能为桌面文字闭环；录音适配器保留供后续接入，录音入口尚未接通。拖拽、吸附、转散点及独立节点删除仍待交付。
网页关闭后不保证继续执行，重新打开可恢复未完成任务。
整合前源码与配置保存在忽略目录 `.local/desktop-consolidation-before`，这是本地恢复副本，原 Git 历史保留。
提交前逐项审查文件，勿提交 `.env.local`、`.local`、构建输出及缓存。
