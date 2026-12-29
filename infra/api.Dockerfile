# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# api 镜像：Node 22 + Fastify + Socket.IO（pnpm monorepo）
# 构建上下文必须是仓库根：docker build -f infra/api.Dockerfile -t botc-api:<tag> .
# 运行约定（deploy/rollback 脚本依赖，不可随意改）：
#   - 监听 0.0.0.0:3000
#   - GET /healthz 返回 200 表示进程 + 数据库连通
#   - 迁移入口固定为 `node dist/migrate.js`（一次性任务，跑完即退）
#   - 运行时 /app 即 @botc/api 包根，dist/index.js 与 dist/migrate.js 位于 /app/dist
# ---------------------------------------------------------------------------

# ---- 阶段 1：安装依赖 + 编译 ----
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
ARG PNPM_VERSION=9.15.4
RUN corepack enable && corepack prepare "pnpm@${PNPM_VERSION}" --activate
WORKDIR /repo

# 全量上下文（.dockerignore 已排除 node_modules/.env 等），保证 frozen-lockfile 与工作区一致
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile

RUN pnpm --filter @botc/api build

# 只保留生产依赖（pnpm 的 deploy 会解析 workspace 依赖并产出可独立运行的目录）
# 老版本 pnpm 的 deploy 需要 --legacy，失败时自动回退，保证从零构建可用。
RUN pnpm --filter @botc/api --prod deploy /out || \
    (rm -rf /out && pnpm --filter @botc/api --prod --legacy deploy /out)

# pnpm deploy 可能按 .gitignore 排除 dist，显式覆盖一遍，保证入口文件存在
RUN rm -rf /out/dist && cp -r apps/api/dist /out/dist

# ---- 阶段 2：运行时 ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    PORT=3000

WORKDIR /app
# 以非 root 运行（node 用户 uid 1000，debian-slim 镜像自带）
COPY --from=build --chown=node:node /out /app

USER node
EXPOSE 3000

# 优雅退出：SIGTERM 交给 Node 处理（compose stop_grace_period: 20s）
STOPSIGNAL SIGTERM
CMD ["node", "dist/index.js"]
