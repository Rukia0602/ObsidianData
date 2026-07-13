# Vercel 部署手册

ObsidianData 使用 Vercel 正式版 `services` 模型，在一个项目中部署 Vite 前端和 FastAPI 后端。本文基于 2026-06-30 发布的 Services 配置；不要改回旧的 `experimentalServices`。

## 架构和路由

项目必须在 Vercel Dashboard 的 **Project Settings → Build & Deployment → Framework Preset** 中选择 **Services**，并确认当前账户拥有 `Services` 权限。权限不可用时停止部署，不要拆成多个项目规避检查。

根 `vercel.json` 定义两个 service：

- `frontend`：根目录 `frontend/`，Vite 构建输出 `dist/`，同时承载 `/api/blob-upload` Node Function。
- `backend`：根目录 `backend/`，FastAPI 入口 `app.main:app`，函数最长运行 300 秒。

公共路由按声明顺序匹配：

1. `/api/blob-upload` 进入 frontend，避免被通用 API 路由截获。
2. `/api/*` 进入 backend；FastAPI 看到的仍是完整原始路径。
3. 其他请求进入 frontend；service 内部的 SPA fallback 回退到 `index.html`，并明确排除 `/api/`，不会吞掉上传函数。

生产环境每天 UTC 00:00 请求 `/api/internal/cleanup-uploads`。Vercel 会发送 `Authorization: Bearer <CRON_SECRET>`，后端必须严格验证；Cron 只在 Production 运行。

## 环境和资源隔离

先分别创建 Preview 与 Production 资源，二者不得共享 Clerk 实例、Neon 数据库分支或 Blob Store。`.env.example` 只记录键名，所有值通过 Vercel Dashboard 或 CLI 设置。

| 变量 | 用途 | 可见范围 |
| --- | --- | --- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk 浏览器公钥 | 构建时公开 |
| `CLERK_SECRET_KEY` | Clerk 服务端 API | 服务端机密 |
| `CLERK_ISSUER_URL` | JWT issuer | 服务端配置 |
| `CLERK_JWKS_URL` | JWT 公钥地址 | 服务端配置 |
| `CLERK_AUTHORIZED_PARTIES` | 逗号分隔的 Clerk JWT `azp` 精确 origin 白名单，包含稳定部署别名 | 服务端配置 |
| `CLERK_WEBHOOK_SIGNING_SECRET` | `user.deleted` webhook 验签 | 服务端机密 |
| `DATABASE_URL` | Neon Postgres 连接串 | 服务端机密 |
| `BLOB_READ_WRITE_TOKEN` | 私有 Blob 读写 | 服务端机密 |
| `CRON_SECRET` | 清理端点鉴权 | 服务端机密 |

推荐配置顺序：

```bash
bun run vercel -- link
bun run vercel -- env add VITE_CLERK_PUBLISHABLE_KEY preview
# 依次添加其余 Preview 值，再为 production 添加完全独立的值
bun run vercel -- env pull .env.local --environment=preview --yes
```

`.env.local` 和 `.vercel/` 均被 Git 忽略。不要把 Vercel Token、Clerk 密钥、数据库 URL 或 Blob Token 写入仓库、工作流文件或日志。

后端还会把 Vercel 自动注入的当前 `VERCEL_URL` 规范为 `https://<deployment-host>` 并加入 JWT 授权方白名单。稳定 Preview 别名和 Production 自定义域名不会从宽泛域名规则推导，必须逐一写入对应环境的 `CLERK_AUTHORIZED_PARTIES`；不允许 `*` 通配符。

## 验证和发布

CLI 固定为 `55.0.0`，通过根脚本调用，避免全局版本漂移。

Preview 发布顺序：

1. `bun run vercel -- whoami`，确认登录账号和 Services 权限。
2. 关联项目并选择 Services preset。
3. 安装/关联 Preview 的 Clerk、Neon 和 Blob 资源，配置 Preview 环境变量。
4. `bun run vercel -- env run --environment=preview -- bun run migrate:backend`。
5. 运行 `bun run check`、`bun run lint`、`bun run test:frontend`、`bun run test:backend` 和 `bun run build`。
6. `bun run vercel:build`，确认 FastAPI 解压后函数包小于 500 MB。
7. 推送分支，由 Vercel Git Integration 创建 Preview；在 Preview 上完成登录、上传、刷新恢复、隔离、打印和深链 E2E。

Production 发布顺序：

1. 确认 Production Clerk、Neon 分支、Blob Store 和全部环境变量独立且完整。
2. `bun run vercel -- env run --environment=production -- bun run migrate:backend`。
3. 重新执行源码检查、测试和 `bun run vercel -- build --prod`。
4. 合并到生产分支，或执行 `bun run vercel -- deploy --prod` 触发生产环境重新构建。
5. 检查 `/api/health`、Vercel Function 日志、Cron 调用和未处理异常。

`VITE_CLERK_PUBLISHABLE_KEY` 会嵌入前端产物，因此 Preview 产物绝不能通过 `vercel promote` 提升到 Production。Production 必须使用 Production 环境变量重新构建。

GitHub Actions 仅执行静态检查、测试和前端构建，不登录 Vercel、不拉取线上环境变量，也不部署。
