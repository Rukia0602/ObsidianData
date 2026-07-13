# ObsidianData（黑曜数据）

基于 Vite、React、TypeScript 与 FastAPI 的 CSV/Excel 数据分析应用。ObsidianData 使用规则引擎生成数据洞察和行动计划，交互图表及打印报告统一由 ECharts 渲染。

## 主要能力

- 上传 CSV、XLSX、XLS 文件，单文件最大 10 MB。
- 数据筛选、透视、计算列、图表序列和最多 6 个数据集的精确聚合对比。
- 规则分析、行动计划进度及仪表盘布局持久化。
- Clerk 邀请制登录和严格的用户数据隔离。
- 私有文件存入 Vercel Blob，业务数据存入 Neon Postgres。
- 浏览器刷新后从服务端恢复数据集、分析结果和布局。

## 架构

生产环境使用一个 Vercel 项目的正式 `services` 模型：

```text
浏览器
  ├─ /api/blob-upload ─> frontend service / Node Function ─> Vercel Blob
  ├─ /api/*           ─> backend service / FastAPI        ─> Neon + Blob
  └─ /*               ─> frontend service / Vite SPA
```

- `frontend/`：React 18、Vite 6、TypeScript、ECharts、Clerk。
- `backend/`：Python 3.12、FastAPI、SQLAlchemy、Alembic、Pandas、NumPy。
- Blob 只保存私有原始文件；Neon 保存数据集元数据、分析结果、行动计划和布局。
- Vercel Cron 每日清理超过 24 小时仍未完成的上传。

## 本地开发

需要 Bun 1.x 和 Python 3.12。先创建 `.env.local`，按 [`.env.example`](.env.example) 配置本地开发资源；不要复用 Production 的 Clerk、Neon 或 Blob 凭据。

```bash
bun install
python -m venv backend/.venv

# 激活虚拟环境后
python -m pip install -e "./backend[dev]"
bun run dev
```

前端默认运行在 `http://localhost:5173`，后端默认运行在 `http://localhost:8000`。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `bun run dev` | 同时启动 Vite 与 FastAPI 开发服务 |
| `bun run check` | TypeScript 类型检查 |
| `bun run lint` | ESLint 检查 |
| `bun run test:frontend` | 运行 Vitest |
| `bun run test:backend` | 运行 pytest，单测超时 60 秒 |
| `bun run build` | 构建 Vite 前端 |
| `bun run migrate:backend` | 将目标数据库迁移到 Alembic head |
| `bun run vercel:dev` | 使用固定的 Vercel CLI 55.0.0 启动 Services |
| `bun run vercel:build` | 使用固定 CLI 执行 Vercel 本地构建 |

`migrate:backend` 会修改目标数据库。执行前必须确认当前 `DATABASE_URL` 指向预期的 Preview 或 Production Neon 分支。

## 环境变量

项目需要以下键，模板只保留空值：

```text
VITE_CLERK_PUBLISHABLE_KEY
CLERK_SECRET_KEY
CLERK_ISSUER_URL
CLERK_JWKS_URL
CLERK_AUTHORIZED_PARTIES
CLERK_WEBHOOK_SIGNING_SECRET
DATABASE_URL
BLOB_READ_WRITE_TOKEN
CRON_SECRET
```

`CLERK_AUTHORIZED_PARTIES` 使用逗号分隔的完整 origin（本地开发例如 `http://localhost:5173`），并显式列出稳定 Preview/Production 别名；Vercel 自动注入的当前 `VERCEL_URL` 会同时加入精确白名单。除 `VITE_CLERK_PUBLISHABLE_KEY` 外均按服务端机密管理。Preview 与 Production 必须使用不同的 Clerk 实例、Neon 分支和 Blob Store。

## 部署

部署前确认 Vercel 账户拥有 Services 权限，并在项目设置中选择 **Services** Framework Preset。完整的资源配置、数据库迁移、Preview 验证和 Production 重建顺序见 [Vercel 部署手册](docs/deployment.md)。

Production 必须使用 Production 环境变量重新构建。由于 Clerk 公钥会嵌入 Vite 产物，不得把 Preview 构建直接 promote 到 Production。
