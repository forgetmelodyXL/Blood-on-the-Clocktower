# Windows 本地测试包（v1）

> 面向：拿到 `botc-local-win-v1.zip` 的同事。**不装 Docker、不装 PostgreSQL**，解压后双击一次就能把整站跑起来。
> 基线：仓库 `main` 的 `976af28`（含等待厅公聊、响应式 P0、对局日志、邮箱账号、大厅、密码房、旁观视野、私聊占线）。本包新增 `scripts/windows/start.bat`、`scripts/windows/stop.bat`、本文件与 `.env.development.example`；并修了两处只在本地开发链路里出现的问题：便携 PG 的解压路径兼容（官方 PG zip 解压后自带 `pgsql\` 一层）、`dev-db.mjs` 重写 `.env.development` 时冲掉 `ENABLE_TEST_BOTS` 导致「测试房间勾选框灰着 / 补不了机器人」。**玩法与规则逻辑未改动。**
> 机制与 [R1 Windows 本地环境](R1-Windows本地环境.md) 相同（便携 PG + `pnpm dev`）；本文件覆盖「测试包」视角：一键脚本、首次下载、账号与大厅、口令房、旁观、测试房间与机器人、常见问题。
> 部署到服务器见 [Linux 生产部署](R1-Linux生产部署.md)，跨平台约定见 [R1 环境与部署约定](R1-环境与部署约定.md)。

---

## 1. 包里有什么

| 路径                        | 说明                                             |
| --------------------------- | ------------------------------------------------ |
| `scripts\windows\start.bat` | 一键启动：环境检查 → pnpm → 装依赖 → `pnpm dev`  |
| `scripts\windows\stop.bat`  | 一键停止：放端口 → 结束 node → 停便携 PostgreSQL |
| `.env.development.example`  | 本地默认值（含测试机器人开关）                   |
| `docs\本地测试-Windows.md`  | 本文件                                           |
| 其余目录                    | 仓库源码（`apps/` `packages/` `infra/` `e2e/`）  |

包内**不含** `node_modules`、`.dev`、`dist`、`coverage`、`.git`、pnpm 缓存：这些都在首次运行时由脚本本机生成。

`start.bat` / `stop.bat` 自 v2 起**全文纯 ASCII（英文提示）**：脚本不再依赖控制台代码页，也不会出现中文被 cmd 当成命令执行的问题；提示前缀固定为 `[OK]` `[INFO]` `[WARN]` `[ERROR]` `[SKIP]`，对照第 9 节排查即可。

---

## 2. 前置条件

| 项       | 要求                                                    | 检查命令  |
| -------- | ------------------------------------------------------- | --------- |
| 系统     | Windows 10 21H2+ / Windows 11，64 位                    | `winver`  |
| Node.js  | **≥ 20**（`start.bat` 会拦低于 20 的版本）；推荐 22 LTS | `node -v` |
| 磁盘     | ≥ 4GB 可用（依赖约 300MB + PG 约 300MB + 数据）         | `dir C:\` |
| 网络     | 首次要联网（下载 pnpm、依赖、便携 PostgreSQL）          | —         |
| 仓库位置 | **纯 ASCII、无空格、短路径**，推荐 `C:\dev\botc`        | —         |
| 权限     | 普通用户即可；corepack 写入失败时才需要管理员一次       | —         |

> 项目 `package.json` 的 `engines` 写的是 `node >= 22`：脚本按 ≥20 放行（满足测试包要求），但**建议直接装 22 LTS**，与 CI 保持一致。下载地址：<https://nodejs.org/zh-cn/download>。

`start.bat` 会自己完成这些事，不需要手工 `corepack enable` / `pnpm install`：

1. 检查 Node.js ≥ 20（不满足时给出下载地址）；
2. 从 `package.json` 的 `packageManager` 读取版本（当前 `pnpm@10.12.4`），用 corepack 启用；
3. 首次运行（没有 `node_modules`）自动 `pnpm install`；
4. 检查 3000 / 5173 / 55432 是否被占用；
5. 注入 `ENABLE_TEST_BOTS=true`、`BOT_LATENCY=300`，然后 `pnpm dev`（内部会下载并启动便携 PostgreSQL 16）。

`pnpm dev` 起 api 时会**自动执行数据库迁移**（`apps/api/migrations/*.sql`，当前 0001–0006，含 `0004_whisper_system_text.sql`、`0005_accounts_email.sql`、`0006_room_password.sql`）：已执行的版本记在 `schema_migrations`，重复启动不会重跑；迁移只做向后兼容变更，不需要手工建表。

---

## 3. 一键启动（3 步）

1. **解压** zip 到纯 ASCII 目录，例如 `C:\dev\botc`。
   解压后该目录里应直接看到 `package.json`、`apps`、`scripts\windows\start.bat`。
2. **双击** `scripts\windows\start.bat`（或在 cmd 里执行 `scripts\windows\start.bat`）。
   建议首次用 cmd 窗口运行，方便看日志。
3. 等首次下载完成后，浏览器打开 **<http://localhost:5173>**。

启动成功的标志：

- 窗口里先出现 `[INFO] pnpm reports version 10.12.4`、`[INFO] Starting pnpm dev ...`（脚本提示为英文 ASCII）；
- `[dev-db] 数据库已就绪`，随后 `[dev-db] 就绪：postgresql://postgres:dev@localhost:55432/botc`；
- `[dev] ENABLE_TEST_BOTS=true（来源：环境变量）→ 测试房间可用`（`dev.mjs` 打的实际生效值）；
- api 启动后打印 `[config] testBots=true (...)`,与上面一致才说明测试房间真的开了；
- `api` 与 `web` 两行日志交替输出，浏览器能打开首页并建房。

> 启动脚本会 `cd` 到仓库根目录，双击即可，不需要手动切目录。
> 端口被占用时脚本会直接告诉你占用 PID 与 `taskkill` 命令，不会抛 `EADDRINUSE` 堆栈。
> 数据库启动有 60 秒上限（`set DEV_PG_START_TIMEOUT=120` 可放宽）：超时会自动打印 `.dev\pg.log` 末 30 行并退出，自查见第 6 节。

---

## 4. 首次运行要下载多少（约 600MB，只下一次）

| 内容               | 落盘位置                                        | 体积     | 说明                                           |
| ------------------ | ----------------------------------------------- | -------- | ---------------------------------------------- |
| pnpm 本体          | corepack 缓存（`%LOCALAPPDATA%\node\corepack`） | 几 MB    | `corepack prepare pnpm@10.12.4`                |
| 项目依赖           | 仓库 `node_modules\`                            | 约 300MB | `pnpm install`，版本由 `pnpm-lock.yaml` 锁定   |
| 便携 PostgreSQL 16 | `.dev\pg\`                                      | 约 300MB | 首次 `pnpm dev` 自动下载 + 解压（校验 sha256） |
| 数据库数据目录     | `.dev\pgdata\`                                  | 约 50MB  | `initdb` 生成，测试对局数据都在这里            |

- 只下载一次：之后启动直接复用；删掉 `.dev\` 会重新下载 PG，删掉 `node_modules\` 会重新装依赖。
- 官方二进制 zip 解压后二进制在 `.dev\pg\pgsql\bin\`（`psql.exe`、`pg_ctl.exe` 都在这里；`dev-db.mjs` 已兼容该布局）。
- 下载慢是正常的（境外站点）。公司网络需要代理时，先在同一个窗口设置 `HTTP_PROXY` / `HTTPS_PROXY` 再运行脚本。
- `.dev\`、`node_modules\` 都在 `.gitignore` 里，不会污染仓库。

---

## 5. 停止

**双击 `scripts\windows\stop.bat`**，它按顺序做三件事：

1. 结束监听 3000 / 5173 的进程（api、Vite）；
2. 清理命令行里包含本仓库路径的 `node.exe`（pnpm、tsx、concurrently 等残留）；
3. 执行 `pnpm dev:db stop` 正常关停便携 PostgreSQL（`pg_ctl stop -m fast`）。

最后会打印 3000 / 5173 / 55432 三个端口的占用状态，方便确认是否退干净。

也可以直接在启动窗口按 `Ctrl+C`：cmd 可能问「终止批处理操作吗(Y/N)」，选 `N` 让脚本收尾；若数据库仍在跑，再执行一次 `stop.bat`。

---

## 6. 卡在 `[dev-db] 启动 PostgreSQL` 怎么自查

从 v2 起 `dev-db.mjs` 的启动等待是**有上限**的（默认 60 秒，可用环境变量 `DEV_PG_START_TIMEOUT` 按秒覆盖），超时会自动打印 `.dev\pg.log` 最后 30 行并以非零码退出，不会再无限卡住。仍然看到卡住时按下面顺序判断：

1. **先看日志是否已就绪**

   ```powershell
   Get-Content .\.dev\pg.log -Tail 30
   ```

   看到 `database system is ready to accept connections` 和 `listening on 127.0.0.1:55432` 就说明**数据库本身已经起来了**。

2. **再看端口是否在听**

   ```powershell
   netstat -ano | findstr :55432
   ```

   出现 `LISTENING`（带 PID）即为正常。

3. **日志就绪 + 端口在听，但脚本还停在「启动 PostgreSQL」** → 不是数据库问题，是**脚本在等 `pg_ctl` 子进程的管道关闭**（postgres 继承了 stdout/stderr，数据库不退管道就不关）。这正是 v2 修掉的 bug：现在 `pg_ctl` 的输出直接写 `.dev\pg.log`、只监听 `exit`，并用 TCP 探测就绪。**升级到本包 v2 即可**；旧包请直接关窗口，再执行 `stop.bat` 清掉后台 postgres。

4. **日志里没有 ready** → 按日志关键字处理：
   - `could not create shared memory` / `Permission denied` / 进程被杀 → 杀软拦截，把 `.dev\pg` 加白名单（见第 9 节常见问题）；
   - `database files are incompatible` / `could not locate ... PG_VERSION` → 数据目录损坏，执行 `pnpm dev:db reset`（会清空本地测试数据）；
   - `address already in use` → 55432 被别的进程占用，`stop.bat` 或结束占用进程；也可 `set DEV_DB_PORT=55433` 换端口后重启；
   - 明确提示 `PostgreSQL 启动失败` / `exit N` → 把日志末 30 行贴给开发。

5. 慢盘、杀软实时扫描、首次初始化时可放宽超时：`set DEV_PG_START_TIMEOUT=120` 后再运行 `start.bat`（单位秒）。

> 卡住时直接关窗口会留下后台 `postgres.exe`，务必再跑一次 `stop.bat`，或用 `taskkill /IM postgres.exe /F` 清理后重试。

---

## 7. 测试房间与机器人

测试包默认**已开启**测试机器人（`start.bat` 注入环境变量）：

```bat
ENABLE_TEST_BOTS=true
BOT_LATENCY=300
```

用法：

1. 打开 <http://localhost:5173>，用账号登录后在首页建房；
2. 勾选 **「测试房间（可补机器人）」** —— 该勾选框只有在 `ENABLE_TEST_BOTS=true` 时才可点（未开启时是灰的，且服务端会把 `isTest` 强制为 false）；
3. 进房成为说书人（ST），在座位环上点 **「补机器人」** 把空位填上，点 **「撤机器人」** 移除；测试房间 2 人即可开局（正式房间至少 5 人）。

调整方式：

| 需求             | 做法                                                                  |
| ---------------- | --------------------------------------------------------------------- |
| 观察节奏再慢一点 | 启动前 `set BOT_LATENCY=800` 再运行 `start.bat`（脚本不覆盖已有变量） |
| 压测/满速        | `set BOT_LATENCY=0`（`infra/scripts/loadtest.mjs` 也要求 0）          |
| 关掉测试机器人   | `set ENABLE_TEST_BOTS=false` 后运行 `start.bat`                       |
| 改完想恢复默认   | 关掉窗口重开（`set` 只对当前窗口有效），或删掉该环境变量              |

> 开关生效的判定：`pnpm dev` 会先打印 `[dev] ENABLE_TEST_BOTS=...（来源：环境变量 / .env.development）`，api 启动后再打印 `[config] testBots=true|false`。两处一致且为 `true` 才说明真的开了；改了开关必须重启（api 进程只在启动时读一次）。
>
> `.env.development` 里除 `DATABASE_URL` 外的键会被保留（`dev-db.mjs` 只更新 `DATABASE_URL` 一行），所以写文件里也有效；但**环境变量优先级更高**，`start.bat` 注入的 `ENABLE_TEST_BOTS=true` 会盖掉文件里的同名值。

---

## 8. 这一版能玩什么（账号 / 大厅 / 口令房 / 旁观 / 结束 / 日志）

### 8.1 注册与登录（邮箱账号）

- 首页右上「注册」：昵称 + 邮箱 + 密码（**至少 10 位**，两次一致）。提交成功后**只显示一次恢复码**，请自己保存——本地包不发邮件，丢了无法找回。
- 「登录」用**邮箱 + 密码**；同一页有「恢复访问」：邮箱 + 恢复码 + 新密码，用于忘记密码。
- 游客仍可直接逛大厅、加入房间、就座打完一整局；**建房、私有剧本、跨设备回座需要账号**。
- `/me`（右上头像 / 「我的」）可绑定邮箱、修改密码、查看并撤销登录设备。
- 邮箱目前只作为登录名：本地包**不发验证邮件，也没有邮件找回**。

### 8.2 大厅（首页 = `/hall`）

- 首页就是大厅：卡片按「全部 / 等待中 / 游戏中」筛选，显示房间码、剧本、人数、是否需要口令、能否旁观（满员/进行中/已结束都还能旁观）。
- 点卡片进**房间详情**：看完剧本与设置，再从详情底部点「加入」或「旁观」；口令房会弹口令输入框，口令不对会提示重输。
- 深链 `http://localhost:5173/g/房间码`（等价 `?room=房间码`）直接打开该房间详情；**已不再有「输入房间码直接入房」的入口**，加入动作只发生在详情里。

### 8.3 房间口令（密码房）

- 说书人在房内「设置」抽屉里设置「房间口令」：**4–32 位、可纯数字**，也能随时清除；**发牌后锁定**，不能再改。
- 设了口令后：大厅卡片标「需口令」，新玩家加入必须输入；已就座的玩家不受影响。
- 忘记口令只能由说书人清除或重设；说书人自己离开房间前记得先清掉。

### 8.4 旁观与旁观视野

- 对局进行中、满员、已结束的房间都可以旁观，加入时选「旁观」即可。
- 旁观视野由说书人在设置抽屉里选：
  - **玩家视野**（默认）：只看到公开信息，和普通玩家一样；
  - **说书人视野**：能看到全部身份与夜间行动，**会剧透**，仅用于自己复盘/带教。
- 旁观者只能看不能动：提名、投票、夜间行动、发牌一律被拒；房间里会显示「说书人视野旁观」警示条。

### 8.5 结束对局

- 说书人在设置抽屉底部点「结束对局」→ 二次确认；结束后房间状态变为「已结束」，大厅卡片标「仅回看」，仍可进去看板子与日志。
- 结束不可撤销；想彻底重来用 `pnpm dev:db reset`（会清空本地所有房间与账号）。

### 8.6 对局日志

- 房内顶栏「日志」进入 `/g/房间码/log`：按时间正序列出事件（发牌、夜晚行动、提名、投票、处决、聊天系统消息等），可「加载更早」。
- 日志只对同房成员开放；非本房成员会看到不可见提示。复盘导出仍在房内（说书人可导出 review JSON）。

---

## 9. 常见问题

| 症状                                                                | 原因                                                    | 处理                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres.exe` 启动失败 / 进程刚起来就被杀 / 报权限错误             | 杀软、EDR、公司管控软件拦截陌生二进制监听端口           | 把 `<仓库>\.dev\pg` 加入杀软信任目录/排除项，再运行 `start.bat`；仍不行时把 `.dev\pg` 整个删掉重下                                                                                                                                                       |
| 提示找不到 `VCRUNTIME140.dll`、`MSVCP140.dll`，或 0xc000007b        | 系统缺 VC++ 运行库（PG 官方二进制依赖）                 | 安装 **Microsoft Visual C++ 2015-2022 Redistributable (x64)**：<https://aka.ms/vs/17/release/vc_redist.x64.exe>，装完重启终端                                                                                                                            |
| `initdb` 报路径无效 / 实例起不来 / `pnpm install` 报 `ENAMETOOLONG` | 仓库路径含中文、空格，或路径过长                        | 解压到 `C:\dev\botc` 这类纯 ASCII 短路径；`git config --global core.longpaths true`；不要放在 OneDrive/坚果云同步目录                                                                                                                                    |
| 端口 3000 / 5173 被占用                                             | 上次的进程没退干净，或本机别的服务占着                  | 先运行 `stop.bat`；或用脚本提示的命令：`netstat -ano \| findstr :3000` → `taskkill /PID <PID> /F`                                                                                                                                                        |
| 端口 55432 被占用                                                   | 上次 PG 没正常退出，或本机已有 PostgreSQL 实例          | `stop.bat`；`Get-NetTCPConnection -LocalPort 55432 -State Listen` 找占用者；确认无用后结束进程                                                                                                                                                           |
| 脚本提示乱码 / 中文被当成命令执行                                   | 旧版 .bat 含中文，控制台代码页不匹配                    | v2 起 `start.bat`/`stop.bat` 全文 ASCII、英文提示，不再触发；`pnpm`/`dev-db` 的中文日志若乱码，用 Windows Terminal 或先 `chcp 65001`，不影响功能                                                                                                         |
| `corepack enable` 报 EPERM / 拒绝访问                               | Node 装在 `C:\Program Files`，当前用户无写权限          | 以管理员身份打开一次终端执行 `corepack enable`，之后普通权限即可运行                                                                                                                                                                                     |
| 出现 `[WARN] pnpm version differs`                                  | 机器上有别的 pnpm，或 corepack 尚未生效                 | 只是警告，脚本会继续；仍失败时执行 `corepack prepare pnpm@10.12.4 --activate`，并删掉 `npm i -g pnpm` 装的版本                                                                                                                                           |
| 首次下载卡住 / 下载失败                                             | 代理、公司防火墙拦 `get.enterprisedb.com`               | 设置 `HTTP_PROXY` / `HTTPS_PROXY` 后重试；删除 `.dev\pg` 重下；不要把来源不明的 PG 二进制塞进 `.dev\pg`（有 sha256 校验）                                                                                                                                |
| 页面能开但接口 500 / 数据库连不上                                   | PG 没起来，或 `.env.development` 被改坏                 | `pnpm dev:db status` 看状态；`pnpm dev:db reset` 重建本地库（会清空测试数据）                                                                                                                                                                            |
| 测试房间勾选框是灰的 / 房内看不到「补机器人」                       | 服务端 `testBots=false`，即 `ENABLE_TEST_BOTS` 没到 api | 对照启动日志：`[dev] ENABLE_TEST_BOTS=...（来源：...）` 与 `[config] testBots=...`。没有就 `set ENABLE_TEST_BOTS=true` 重开 `start.bat`，或在 `.env.development` 写 `ENABLE_TEST_BOTS=true` 后**重启**（api 只在启动时读一次）；勾选框下方会直接显示原因 |
| 注册提示「该邮箱已注册」                                            | 邮箱就是登录名，已被占用                                | 直接去登录；忘记密码走「恢复访问」（邮箱 + 恢复码）                                                                                                                                                                                                      |
| 忘记密码 / 恢复码没保存                                             | 恢复码只在注册时显示一次，本地包不发邮件                | 用注册时保存的恢复码重置；确实丢了只能新建账号，或 `pnpm dev:db reset` 清库重来（会清空所有数据）                                                                                                                                                        |
| 加入房间提示「口令不正确」                                          | 口令区分大小写，或说书人刚改过                          | 找说书人要最新口令；说书人在「设置」抽屉里重设（发牌后锁定，改不了）                                                                                                                                                                                     |
| 旁观能看到身份与夜间行动                                            | 该房旁观视野设成了「说书人视野」                        | 属功能设计（会剧透）；发牌前让说书人改成「玩家视野」                                                                                                                                                                                                     |
| api 启动报表/关系不存在，或迁移失败                                 | 数据库半初始化、迁移目录缺失、手动改过库结构            | 看 api 启动日志里的 migration 行；`pnpm dev:db reset` 重建本地库（清空数据）后重启                                                                                                                                                                       |
| 浏览器跳到 5174                                                     | 5173 被占，Vite 自动换端口（手工 `pnpm dev` 时）        | 用 `stop.bat` 清掉旧进程；坚持换端口时同步改 `.env.development` 的 `WEB_ORIGIN`                                                                                                                                                                          |

更多细节（数据目录、验收清单、本地与生产的差异）见 [R1 Windows 本地环境](R1-Windows本地环境.md)。

---

## 10. 验收与已知限制

拿到包后建议按这个顺序验一遍：

| #   | 检查                                             | 期望                                           |
| --- | ------------------------------------------------ | ---------------------------------------------- |
| 1   | 删掉 `node_modules`、`.dev` 后双击 `start.bat`   | 自动装依赖、下载 PG，最后起 3000 / 5173        |
| 2   | <http://localhost:5173>                          | 首页（大厅）可打开，能建房 → 就座 → 发牌       |
| 3   | 勾「测试房间（可补机器人）」→ 说书人「补机器人」 | 机器人入座，2 人即可开局                       |
| 4   | 占用 5173 后再次运行 `start.bat`                 | 打印占用端口与 PID，不抛堆栈                   |
| 5   | 双击 `stop.bat`                                  | node 进程退出、`pg_ctl` 停止、端口自检显示空闲 |
| 6   | 注册 → 保存恢复码 → 退出 → 邮箱 + 密码登录       | 能登录并显示账号昵称；恢复码只出现一次         |
| 7   | 大厅列表 → 卡片详情 → 加入；再试口令房           | 无口令被拒并弹输入框，输对后入座               |
| 8   | 说书人设置「说书人视野」→ 另开窗口旁观           | 旁观可看全部身份，且有剧透警示；旁观不能行动   |
| 9   | 说书人「结束对局」→ 房内顶栏「日志」             | 房间变「已结束」，日志页能按时间回看事件流     |

已知限制：

- 本包在无 Windows 的 Linux 环境产出，`.bat` 只做了静态自检（CRLF、标签、路径引用、编码），**尚未在真机 Windows 上跑过**；首次实测请留意第 9 节的杀软与 VC++ 两条。
- `dev-db.mjs` 的 `pgsql\` 兼容是按官方 EDB zip 布局补的（原实现只认 `.dev\pg\bin`，首次运行会报「解压后找不到」），同样需要真机确认；若仍报找不到 `pg_ctl`，请把 `.dev\pg` 的目录结构反馈给开发。
- 便携 PostgreSQL 只在 Windows 自动下载；macOS/Linux 本地开发请按 [R1 Windows 本地环境](R1-Windows本地环境.md) 的 `DEV_PG_BIN` 方式自备 PG 16。
- 邮箱只作登录名：本地包**不发送验证邮件、也没有邮件找回**，忘记密码只能靠注册时的一次性恢复码。
- 数据库迁移由 api 启动时自动执行（0001–0006，含耳语文案、邮箱账号、房间口令）；本地库与生产同构，改动迁移后建议 `pnpm dev:db reset` 重建，不要手工改表。
- 「说书人视野」旁观会看到全部身份与夜间行动，属于带教/复盘功能，不是越权 bug；正式对局请保持「玩家视野」。
- 日志页、复盘导出都只读本机数据库；换机器测试请重新建房，不要指望同步。
- 本地是 `http://localhost:5173` 明文直连，无 HTTPS、无反向代理；上线前必须走 [Linux 生产部署](R1-Linux生产部署.md)。
