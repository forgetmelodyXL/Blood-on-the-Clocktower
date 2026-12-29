# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# web 镜像：构建前端 → nginx 提供静态资源 + /api、/socket.io 反代到 api 容器
# 这是唯一对外入口容器，只监听容器内 8080；公网 80/443 与 TLS 由 1Panel 反代负责
# 构建上下文必须是仓库根
# TODO(M0)：apps/web、packages/* 的包名与构建脚本以实际仓库为准
# ---------------------------------------------------------------------------

# ---- 阶段 1：构建静态资源 ----
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
ARG PNPM_VERSION=9.15.4
ARG NPM_REGISTRY=https://registry.npmmirror.com
RUN corepack enable && corepack prepare "pnpm@${PNPM_VERSION}" --activate

WORKDIR /repo
# 全量上下文（.dockerignore 已排除 node_modules/.env 等），保证 frozen-lockfile 与工作区一致
COPY . .

# 境内 2C4G：限并发，避免解包阶段吃满内存
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm config set registry "${NPM_REGISTRY}" && \
    pnpm install --frozen-lockfile --child-concurrency=1 --network-concurrency=4

# 备案号由 API 运行时经 /api/config 下发，前端构建不注入
ENV NODE_OPTIONS=--max-old-space-size=1536
RUN pnpm --filter @botc/web build

# ---- 阶段 2：nginx 运行时（容器内 8080）----
FROM nginx:1.27-alpine

# nginx 官方镜像启动时用 envsubst 渲染 templates/*.template → conf.d/*.conf
# 只放行 CSP_IMG_SRC 一个变量（compose 里用 NGINX_ENVSUBST_FILTER 限制）
COPY infra/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html

EXPOSE 8080
STOPSIGNAL SIGQUIT
