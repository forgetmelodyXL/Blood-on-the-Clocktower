# Blood on the Clocktower 网页版魔典

把桌游 **Blood on the Clocktower（染·钟楼谜团）** 搬进浏览器的**数字魔典 + 通讯层**：负责座位、发牌、夜晚顺序、投票、频道隔离与状态同步，**不做自动裁判**——中毒/醉酒、疯狂、间谍与陌客的虚假注册等仍由说书人判定，系统只负责顺序、记录、投递与隔离。

路线：R1 文字版（当前主体）→ R1.5 移动端 → R2 语音。

## 当前能力（R1）

- **账号**：用户名 + 密码注册与登录（登录名注册后不可改，密码有强度校验）；邮箱可选，登录后在个人主页绑定，也可用已绑定邮箱登录；支持会话管理、找回码重置口令。**没有访客模式**——建房、入座、旁观都必须登录。
- **大厅与房间**：房间列表（等待中/游戏中/已结束、口令筛选、最近/人数排序、游标分页）、房间码深链、创建房间、入座与离座；人数上限 5–15，可在大厅下调但不能低于已入座人数。
- **房间口令**：说书人可设置或清除 4–32 位口令；口令哈希存储，对外只下发"是否设了口令"；输错按 IP + 房间限频。
- **剧本**：内置 TB 剧本；大厅内可换剧本，开局后锁定；支持导入官方格式 JSON 剧本（一次返回全部校验问题），导入后默认私有，管理员开启全局共享后可由导入者共享/收回。
- **魔典 / 角色**：说书人座位环、真实角色与展示角色、标记（中毒、醉酒、疯狂、保护、自定义）、夜序与夜间记录、角色确认。
- **公聊 / 私聊**：公聊、与说书人私聊、玩家间耳语（邀请、接受、拒绝、结束）；同一时刻只能进行一条耳语，占线期间其它私聊只读；夜间可按设置锁定公聊。
- **投票与处决**：每人每天一次提名、三态投票（赞成/反对/幽灵票）、过半数阈值结算、处决与公告；说书人可设置讨论/投票/夜晚计时器。
- **对局日志**：事件与聊天合并的只读日志，按查看者投影（说书人全量、玩家脱敏），支持按日/频道筛选与分页。
- **结束对局与复盘**：说书人结束对局并记录胜负原因；复盘导出默认脱敏，仅说书人可看未脱敏版本。
- **响应式**：已覆盖 R1 P0 断点（1024/768/640 等），窄屏可完成建房、入座、聊天与投票。
- **管理端**：用户列表、禁用/启用、强制下线、审计查询。

## 权限与信息隔离

| 身份   | 能看到                                                       | 能做什么                                                       |
| ------ | ------------------------------------------------------------ | -------------------------------------------------------------- |
| 说书人 | 全部真实信息：真实角色、阵营、标记、夜序、夜间记录、所有频道 | 发牌、推进阶段与夜序、计时、设置口令与规则、结束对局、导出复盘 |
| 玩家   | 自己的展示角色、公开状态（存活、票型、公告）、自己参与的私聊 | 就座与角色确认、公聊、耳语、提名与投票（死者仅剩一次幽灵票）   |
| 旁观   | 按房间设置两档：玩家视野 / 说书人视野（只读）                | 在旁观频道聊天，随时可以就座；不能提名、投票或执行任何对局操作 |

- **真实角色与展示角色分离**：酒鬼、间谍等被看到的角色由说书人指定，玩家只拿到"展示角色"。
- **后端持有真相，对外只发投影**：玩家与玩家视野的旁观者，视图里不存在真实角色、标记、夜序等字段（不是置空，而是键根本不存在）。
- **日志与复盘按查看者投影**：玩家看不到他人私聊与夜间细节；旁观者的"说书人视野"只扩大可见投影，不提升任何权限。

## 技术栈与目录

- **运行时**：Node 22 + pnpm 10 工作区（monorepo）
- **后端**：Fastify 5 + Socket.IO 4（HTTP 接口 + 实时同步）
- **数据库**：PostgreSQL 18.7（最低兼容 16），SQL 迁移在 `apps/api/migrations`
- **前端**：React 18 + Vite 6 + TypeScript
- **测试**：Vitest（引擎 / 投影 / API / 账号 / 管理端）+ Playwright（e2e）

| 路径                 | 说明                                                        |
| -------------------- | ----------------------------------------------------------- |
| `apps/api`           | API 服务：认证、房间、对局状态、Socket.IO、迁移与 setup     |
| `apps/web`           | 前端：大厅、房间、魔典、聊天、日志、个人主页与 setup 向导   |
| `packages/contracts` | 契约：领域模型、命令、事件、投影 DTO（前后端共用）          |
| `packages/engine`    | 纯函数引擎：命令校验、状态变更、频道规划、投影与回放        |
| `packages/content`   | 剧本内容：内置 TB 角色、schema 与 JSON 导入适配             |
| `e2e`                | Playwright 冒烟与场景用例                                   |
| `infra/native`       | Linux 原生安装：bootstrap / install / upgrade / 备份 / 体检 |
| `infra/scripts`      | 本地开发脚本：`dev.mjs`、便携 PostgreSQL（`dev-db.mjs`）    |
| `scripts/windows`    | Windows 一键启动 / 停止脚本                                 |
| `docs`               | 开发环境、部署约定与更新回滚文档                            |

## 本地开发

Windows 上**不装 Docker、不装 PostgreSQL**，一条命令即可起完整环境：

```bash
corepack enable
pnpm install
pnpm dev
```

- 首次 `pnpm dev` 会由 `infra/scripts/dev-db.mjs` 自动下载便携版 PostgreSQL 16 到 `.dev/`（数据目录 `.dev/pgdata`，端口固定 `55432`），不需要本机安装数据库。
- 启动后：前端 <http://localhost:5173>，API <http://localhost:3000>。
- 配置来自仓库根 `.env.development`（模板见 `.env.development.example`），其中 `DATABASE_URL` 由脚本维护。
- Windows 也可以直接双击 `scripts/windows/start.bat` / `stop.bat` 启停。

**测试房间与机器人**：设置 `ENABLE_TEST_BOTS=true`（写进 `.env.development` 或直接给环境变量）后，建房页可勾选"测试房间"，说书人能在座位环上补机器人，人数不足 5 人也能发牌；`BOT_LATENCY` 控制机器人响应延迟。e2e 运行时由 Playwright 自动打开该开关。

常用命令：

```bash
pnpm dev          # 起本地数据库 + API + 前端
pnpm typecheck    # 类型检查
pnpm lint         # ESLint + Prettier（含 Markdown / JSON）
pnpm test         # 引擎 / 投影 / 内容 / API 单测
pnpm build        # 构建 web 与 api
pnpm e2e:smoke    # Playwright 冒烟（自行构建并起 API + Web）
```

细分单测：`pnpm test:engine`、`pnpm test:projection`、`pnpm test:content`、`pnpm lint:content`、`pnpm test:api`、`pnpm test:auth`、`pnpm test:admin`。首次跑 e2e 需安装浏览器：`pnpm --filter @botc/e2e exec playwright install chromium`；本地数据库需先可用（`pnpm dev:db start`）。

## 生产安装

Linux + systemd + 目标环境已有的 PostgreSQL（优先 18.7，最低 16），不使用 Docker。公开仓库一行安装：

```bash
curl -fsSL -o /tmp/bootstrap.sh \
  https://raw.githubusercontent.com/forgetmelodyXL/Blood-on-the-Clocktower/main/infra/native/bootstrap.sh
sudo bash /tmp/bootstrap.sh --from-github main
```

1. 交互只问一项：**服务端口**（默认 8080，范围 1024–65535）；非交互用 `--port` / `--yes` / `--host`。
2. 安装脚本构建 release、写入 systemd 单元 `botc-api`、以 setup 模式启动，并在结束时打印**一次性 setup token**（同时写入 `/opt/botc/data/setup-token`）。
3. 浏览器访问 `/setup`：输入 token → 校验数据库连接 → 建库 / 迁移 → 创建首个管理员 → 完成；之后 token 失效，服务转为正常模式。
4. 实例数据在 `/opt/botc/data`（`instance.json` 权限 0600），页面与 API 由同一端口提供。

升级、回滚、备份、迁移体检的完整命令与已知限制见 [infra/native/README.md](infra/native/README.md)。

## 质量门

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm e2e:smoke
```

本地全绿只是前提，**CI 是唯一裁判**（见 `.github/workflows/ci.yml`：类型检查、lint、引擎/投影/内容/API/账号/管理端单测，以及构建 + Playwright 冒烟）。内容改动另跑 `pnpm lint:content` 与 `pnpm test:content`（已包含在 `pnpm test` 内）。

## 项目状态与路线

**已完成**：R1 主体——账号、大厅与房间、房间口令、剧本选择与 JSON 导入、说书人魔典与夜序、公聊/私聊/耳语、投票与处决、对局日志、结束对局与复盘导出、`/setup` 首次初始化与原生安装脚本。

**未完成 / 未验收**：

- R1.5 响应式 P1 与移动端细化：目前只到 P0 断点，触屏交互、横竖屏与极窄屏尚未细化。
- R2 语音：只有语音 provider 接口与空实现，没有可用的语音通道。
- 旅行者与流亡流程：契约里保留了旅行者阵营与流亡提名类型，实际流程未实现。
- 更多剧本：目前只有内置 TB 与 JSON 导入，未内置其它官方剧本。
- 真实服务器安装验收：systemd 真机启动、PostgreSQL 18.7 备份/恢复、升级回滚演练尚未在真实环境完成。

## 文档索引

| 文档                                              | 内容                                             |
| ------------------------------------------------- | ------------------------------------------------ |
| [R1 环境与部署约定](docs/R1-环境与部署约定.md)    | 跨平台开发与运维约定（脚本语言、路径、环境变量） |
| [R1 Windows 本地环境](docs/R1-Windows本地环境.md) | Windows 原生启动与便携 PostgreSQL 说明           |
| [本地测试-Windows](docs/本地测试-Windows.md)      | 本地测试包用法、首次下载、常见问题、测试房间     |
| [R1 更新与回滚方案](docs/R1-更新与回滚方案.md)    | native 更新/回滚设计（release 目录、磁盘闸门）   |
| [infra/native/README](infra/native/README.md)     | 生产安装、`/setup` 初始化、升级、备份与已知限制  |
