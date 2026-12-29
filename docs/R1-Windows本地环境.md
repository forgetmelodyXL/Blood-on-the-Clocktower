# Windows 本地开发环境启动（不装 Docker / 不装 PostgreSQL）

> 依据：《BOTC 架构与实施方案 v1.15》§3.8「本地开发环境（Windows，不用 Docker）」。
> 形态：**Windows 原生跑 Node**，数据库由项目脚本 `infra/scripts/dev-db.mjs` 拉起的**便携版 PostgreSQL 16**（`.dev/pg` + `.dev/pgdata`，端口 `55432`）。本机不需要 Docker Desktop、WSL2、也不需要安装 PostgreSQL。
> 跨平台约定（换行/路径/脚本语言/scripts 规则）见 [R1 环境与部署约定](computer:///workspace/docs/R1-环境与部署约定.md)；生产见 [Linux 生产部署](computer:///workspace/docs/R1-Linux生产部署.md)。
> `infra/compose.dev.yml` 已按 §3.8 删除：**本地不维护第二套编排**。

---

## 1. 形态与拓扑

```
Windows 宿主（无容器）
┌────────────────────────────────────────────────┐
│  pnpm dev                                      │
│   ├─ dev-db.mjs ──► .dev/pg/bin/postgres       │
│   │                 .dev/pgdata  (127.0.0.1:55432)
│   ├─ api  (tsx watch)        :3000             │
│   └─ web  (Vite)             :5173             │
└────────────────────────────────────────────────┘
        ↑ 浏览器访问 http://localhost:5173
```

| 项       | 本地                                             | 生产                                       |
| -------- | ------------------------------------------------ | ------------------------------------------ |
| 数据库   | 便携 PG 16 二进制，`.dev/` 内，端口 55432        | `postgres:16-alpine` 容器，内网 5432       |
| 连接串   | `postgresql://postgres:dev@localhost:55432/botc` | `postgres://botc:<hex>@postgres:5432/botc` |
| 进程管理 | `pnpm dev` / `pnpm dev:db`                       | Docker Compose                             |
| HTTPS    | 无（Vite dev server）                            | 1Panel 反代 + 面板申请证书                 |

本地与生产**只有"数据库怎么起"不同**：Node 版本、迁移脚本（`pnpm db:migrate`）、构建产物一致。

---

## 2. 一次性准备

| #   | 项              | 要求                                                 | 检查命令           |
| --- | --------------- | ---------------------------------------------------- | ------------------ |
| 1   | Windows         | 10 21H2+ / 11，64 位                                 | `winver`           |
| 2   | Node            | 22 LTS                                               | `node -v`（v22.x） |
| 3   | pnpm            | 9.x，由 corepack 激活                                | `pnpm -v`          |
| 4   | Git for Windows | 2.40+                                                | `git --version`    |
| 5   | 磁盘            | ≥3GB 可用（PG 二进制约 300MB + 数据 + node_modules） | `Get-PSDrive C`    |
| 6   | 仓库位置        | **纯 ASCII、无空格、短路径**，如 `C:\dev\botc`       | —                  |

不需要：Docker Desktop、WSL2、PostgreSQL 安装包、虚拟机。

### 2.1 Git 设置（必须）

```powershell
git config --global core.autocrlf false
git config --global core.longpaths true
git config --global init.defaultBranch main
```

`core.autocrlf=false` 不能省：`.sh`/`.mjs` 被检出成 CRLF 后，进 Linux CI 或容器会报 `bad interpreter: /bin/bash^M`，而本地完全看不出来。

### 2.2 Node 与 pnpm

```powershell
winget install Schniz.fnm
fnm install 22
fnm use 22
node -v

corepack enable
corepack prepare pnpm@9.15.4 --activate
pnpm -v
```

不要用 `npm i -g pnpm`：会绕过 `package.json` 的 `packageManager` 锁定。

### 2.3 仓库

```powershell
mkdir C:\dev
cd C:\dev
git clone <仓库地址> botc
cd C:\dev\botc
pnpm install
```

> 不要把仓库放在 OneDrive/坚果云同步目录，也不要放在含中文或空格的路径：PG 的数据目录路径会写进配置文件，中途改名会导致实例起不来。

---

## 3. 启动（两条命令）

```powershell
cd C:\dev\botc
pnpm dev
```

首次运行 `pnpm dev` 会自动完成数据库准备，然后同时起 api 与 web：

1. 下载官方 PostgreSQL 16 **zip 版二进制**到 `.dev/pg/`（约 300MB，只下一次，校验 sha256）；
2. `initdb` 到 `.dev/pgdata/`；
3. 启动实例（只监听 `127.0.0.1:55432`）并建库 `botc`；
4. 把 `DATABASE_URL` 写入 `.env.development`；
5. 起 `api`（:3000）与 `web`（:5173）。

需要手动控制数据库时：

```powershell
pnpm dev:db start     # 启动（未初始化则先 initdb + 建库 botc）
pnpm dev:db status    # 运行状态 / 端口 / 数据目录
pnpm dev:db stop      # 正常关停（pg_ctl stop -m fast）
pnpm dev:db reset     # 停实例 → 删 .dev/pgdata → 重建（本地数据清空）
```

### 3.1 目录与连接信息（固定契约）

```
仓库根/
├─ .dev/                 # git 忽略
│  ├─ pg/                # PG16 便携二进制（约 300MB，首次下载）
│  └─ pgdata/            # initdb 产物（数据、日志、pg_hba.conf）
└─ .env.development      # 本地变量（git 忽略），DATABASE_URL 由 dev-db.mjs 写入
```

| 项              | 值                                               |
| --------------- | ------------------------------------------------ |
| 端口            | `55432`（避开本机 5432；只监听 127.0.0.1）       |
| 超级用户 / 口令 | `postgres` / `dev`（仅本地，勿复用到生产）       |
| 数据库名        | `botc`                                           |
| 连接串          | `postgresql://postgres:dev@localhost:55432/botc` |
| API             | http://localhost:3000                            |
| Web             | http://localhost:5173                            |

`.env.development` 的其余变量从模板起步：

```powershell
Copy-Item infra\.env.development.example .env.development
```

`DATABASE_URL` 这一行由 `dev-db.mjs` 负责写入，**不要手改端口**（改了脚本会按 55432 覆盖）。模板里已写好同一连接串，先复制模板或先跑 `pnpm dev` 都可以，脚本启动时会校正。

---

## 4. 验收

| 检查                                                                      | 期望                                                         |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `pnpm dev:db status`                                                      | 显示运行中、端口 55432、数据目录 `.dev\pgdata`               |
| http://localhost:3000/healthz                                             | 200（body 含 `"ok":true`，字段以实际实现为准）               |
| http://localhost:5173                                                     | 首页可打开，能建房 → 就座 → 发牌                             |
| `.dev\pg\bin\psql.exe -h 127.0.0.1 -p 55432 -U postgres -d botc -c "\dt"` | 列出 `users` `games` `seats` `events` `chats` `scripts` 等表 |
| 刷新页面                                                                  | 回到原座位（重连回座）                                       |

`psql` 可直接用便携版自带的可执行文件，路径固定 `.dev\pg\bin\psql.exe`，无需安装完整 PG。

---

## 5. 日常命令

```powershell
pnpm dev                 # 起全栈（含数据库）
pnpm dev:db status       # 看数据库状态
pnpm dev:db stop         # 只停数据库（api/web 会报连接失败，属正常）
pnpm dev:db reset        # 重置本地库（破坏性：清空 .dev/pgdata）

# 进 psql
.\.dev\pg\bin\psql.exe -h 127.0.0.1 -p 55432 -U postgres -d botc

# 看 PG 日志：默认跟随启动终端输出（initdb 默认不开 logging_collector）
# 若启用了 logging_collector，日志在 .dev\pgdata\log\
Get-Content .\.dev\pgdata\log\*.log -Tail 50 -Wait
```

`pnpm dev:db reset` 属于破坏性操作：只影响本机 `.dev/pgdata`，不影响任何服务器；执行前确认没有需要留存的测试对局。

---

## 6. 故障排查

| 症状                                                 | 原因                                     | 处理                                                                                                               |
| ---------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 55432 端口被占用（脚本报占用提示而非堆栈）           | 上次实例未正常退出，或别的进程占用       | `pnpm dev:db status`；查找占用：`Get-NetTCPConnection -LocalPort 55432 -State Listen`；确认无用后结束进程并重试    |
| 首次启动卡在下载                                     | 公司代理/防火墙拦 GitHub 或官方站        | 配置 `HTTP_PROXY`/`HTTPS_PROXY` 后用国内镜像重试；下载失败时脚本会明确报错（离线放置方式以 `dev-db.mjs` 实现为准） |
| 下载完成但 sha256 校验失败                           | 代理劫持、下载被截断                     | 删除 `.dev/pg` 重下；不要把来源不明的二进制放进去                                                                  |
| `initdb` 失败，提示路径无效                          | 仓库路径含中文/空格/过长                 | 换到纯 ASCII 短路径（如 `C:\dev\botc`）；确认已开 `core.longpaths`                                                 |
| `postgres.exe` 被杀软/EDR 拦截                       | 安全软件阻止陌生二进制监听端口           | 给 `.dev\pg\bin` 加信任目录（本地开发机常见）                                                                      |
| 提示缺少运行库（VCRUNTIME140.dll 等）                | 系统缺少 VC++ 运行库                     | 安装 Microsoft Visual C++ 2015-2022 Redistributable（x64）                                                         |
| `password authentication failed for user "postgres"` | 改过 `.env.development` 或直接改过库口令 | `pnpm dev:db reset` 重建（本地数据可丢）                                                                           |
| 数据目录损坏、实例起不来                             | 强制关机、磁盘满、手工改过 `pgdata`      | 备份需要的数据后 `pnpm dev:db reset`                                                                               |
| `pnpm install` 报 `EPERM` / `ENAMETOOLONG`           | 长路径未开、杀软锁文件、路径过深         | `git config --system core.longpaths true`；仓库移出同步盘                                                          |
| 改代码不热更新                                       | 用了轮询/被同步盘干扰，或 Vite 监听失效  | 确认没开 `usePolling`；仓库不在 OneDrive；重启 `pnpm dev`                                                          |
| 5173 被占用，Vite 自动换端口                         | 上一个进程未退出                         | 关掉旧终端；换了端口后 `.env.development` 的 `WEB_ORIGIN` 要同步                                                   |
| 页面时间差 8 小时                                    | Node 进程时区                            | `.env.development` 设 `TZ=Asia/Shanghai`；**代码里不要依赖系统时区**，日期计算显式指定时区                         |
| `psql: FATAL: role "root" does not exist`            | 漏了 `-U postgres`                       | 补上 `-U postgres`                                                                                                 |
| 迁移报 `relation already exists`                     | 迁移状态与库不一致（手工改过库）         | `pnpm dev:db reset` 后重跑迁移；不要在生产上这么干                                                                 |

---

## 7. 与生产环境的差异（本地通过 ≠ 上线可用）

| 项       | 本地                                                         | 生产                                           | 影响                                               |
| -------- | ------------------------------------------------------------ | ---------------------------------------------- | -------------------------------------------------- |
| 运行方式 | Windows 原生进程                                             | Docker 容器                                    | 环境变量注入、文件权限、只读根文件系统本地覆盖不到 |
| 反向代理 | 无（Vite 直连）                                              | 1Panel 反代 → 容器 nginx(127.0.0.1:8080) → api | 代理层缓冲/超时与 WebSocket 升级问题本地看不出     |
| PG 参数  | initdb 默认（`max_connections=100`、`shared_buffers=128MB`） | 调优（50 连接、256MB）                         | 本地性能/连接行为不能直接外推到生产                |
| 资源上限 | 无                                                           | `mem_limit` 768m/1200m                         | 内存泄漏本地不易暴露                               |
| 日志     | 控制台 + `.dev/pgdata/log`                                   | json-file 轮转                                 | 轮转策略本地不验证                                 |
| 文件系统 | NTFS，大小写不敏感                                           | ext4，敏感                                     | 见「文件名全小写」约定                             |
| 时区     | 宿主时区                                                     | 容器 `TZ`                                      | 依赖日期边界的逻辑需单测覆盖                       |

**CI（Linux + `services: postgres:16`）是唯一裁判**：本地跑不过就用 `pnpm dev:db reset` 重来，本地通过但 CI 失败，说明是代码问题（大小写、行尾、时区），不能以"环境不同"免责。

---

## 8. 本文未验证项

本节由无 Windows、无 Docker 的沙箱产出，文档按 v1.15 §3.8 的脚本契约编写，以下需在真实 Windows 机器上验证：

1. `pnpm dev` 首次运行能自动完成"下载 → initdb → 建库 → 写 `.env.development`"，且**不需要任何手工步骤**；
2. 300MB 二进制下载在公司网络下可完成，sha256 校验通过；
3. `pnpm dev:db start/stop/status/reset` 四个子命令行为与上表一致；
4. 端口 55432 被占用时给出明确提示（不是 `EADDRINUSE` 堆栈）；
5. `127.0.0.1:55432` 只本机可达，不监听 0.0.0.0、不触发防火墙弹窗；
6. PowerShell 7 与 cmd 下 `pnpm dev` 输出中文不乱码；
7. `pnpm dev:db reset` 后迁移可重复执行、建房流程走通。

> 原先基于 Docker Desktop 的验证项（`compose.dev.yml` 拉起、`down -v` 重置、WSL2 端口直通等）已随 §3.8 作废，不再适用。
