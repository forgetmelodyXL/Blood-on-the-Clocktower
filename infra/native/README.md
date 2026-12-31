# R1 原生部署（systemd + 本机 PostgreSQL，IP+端口测试模式）

适用：Ubuntu 22.04 amd64 / Node 22 LTS / 本机 PostgreSQL 16–18（**优先 18.7**）/ 2C4G 起步。
当前形态是 **IP+端口测试**：API 直接监听 `HOST:PORT`，浏览器用 `http://<服务器IP>:<端口>` 访问，
不依赖任何面板、域名或证书。安装**不建库、不问域名**：数据库与首个管理员由首次网页 `/setup` 完成。

```text
浏览器 ──http://<服务器IP>:<端口>──► systemd: botc-api（Node 22，HOST:PORT）
                                        ├─ /            静态：/opt/botc/web（构建产物同步目标）
                                        ├─ /api、/socket.io
                                        └─ /setup       一次性口令初始化数据库与首个管理员
                                        │
                                        └──► 本机 PostgreSQL 18.7（或 16–17，见 §9）
```

| 项         | 值                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------- |
| 代码/构建  | `/opt/botc/releases/<version>`，`current` / `previous` 软链                                     |
| 依赖复用   | `/opt/botc/.pnpm-store`（与 releases 同分区，硬链接）                                           |
| 环境变量   | `/opt/botc/.env`（`600 root:root`，systemd `EnvironmentFile`）                                  |
| 实例数据   | `/opt/botc/data/`（`700 botc`）：`instance.json`（0600）、`setup-token`（0600，setup 未完成时） |
| 静态资源   | `/opt/botc/web`（`644/755`，由 API 同端口托管，见 §14 已知限制）                                |
| 数据库配置 | `/setup` 写入 `instance.json`，**不写 `.env`**                                                  |
| 备份       | `/var/backups/botc`（`700`，dump + sha256 + globals）                                           |
| 服务       | `botc-api.service`，`Restart=always`，监听 `HOST:PORT`（`.env` 里配置）                         |

| 文件                      | 作用                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `bootstrap.sh`            | 引导：环境检查 → 选端口/监听地址 → 调 `install.sh`（支持 `--from-github REF`）           |
| `install.sh`              | 首装：Node/pnpm → 用户 → release 构建 → systemd → setup 模式启动 → 打印 token → 同步静态 |
| `upgrade.sh`              | 更新/回滚：`--check --list --version --web-only --dry-run --rollback [--to]`             |
| `rollback.sh`             | 兼容入口（新布局下转调 `upgrade.sh --rollback`）                                         |
| `migrate.sh`              | 迁移/`--check` 体检/`--verify` 独立库验证/`--dry-run`                                    |
| `backup.sh`               | `pg_dump -Fc` + sha256 + globals + 保留清理 + `--drill` 演练                             |
| `healthcheck.sh`          | systemd/healthz/端口/静态/磁盘内存/备份时效（cron 友好）                                 |
| `botc-api.service`        | 单元模板（`EnvironmentFile=/opt/botc/.env`，cgroup 限额）                                |
| `.env.production.example` | 环境变量模板（`DATABASE_URL` 默认注释）                                                  |
| `lib.sh`                  | 公共函数（release 路径、切链、端口校验、healthz 判定、静态同步、PG 版本检查）            |

## 1. 前置检查

```bash
nproc; free -m; df -h /opt; swapon --show
ss -ltn | grep -E ':(8080|18080)\b'        # 候选端口不应被占用（bootstrap 也会校验）
```

- 内存 <1.6GB 且无 swap：先加 2GB swap（`fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile`，写入 `/etc/fstab`）。
- 磁盘：release 构建 + pnpm store 需要 ≥3GB 余量（`upgrade.sh` 以 3GB 为硬闸门）。
- 时区：`timedatectl set-timezone Asia/Shanghai`。

## 2. 安装

### 2.1 一条命令（公开仓库）

```bash
# 先下载再执行：管道 curl | bash 会吞掉交互输入（bootstrap 从 /dev/tty 读）
curl -fsSL -o /tmp/bootstrap.sh \
  https://raw.githubusercontent.com/forgetmelodyXL/Blood-on-the-Clocktower/main/infra/native/bootstrap.sh
sudo bash /tmp/bootstrap.sh --from-github main
```

交互只问一项：**服务端口**（提示 `[8080]`；只接受 1024–65535 的整数，`ss` 检测到占用会提示重输；
重装时默认取 `.env` 里已有的 `PORT`）。

非交互：

```bash
sudo bash /tmp/bootstrap.sh --from-github main --port 8080 --yes     # 默认端口
sudo bash /tmp/bootstrap.sh --from-github main --port 18080 --yes    # 自定义端口
sudo bash /tmp/bootstrap.sh --from-github main --port 18080 --host 127.0.0.1 --yes   # 仅本机可访问
```

端口口径：`--port` > `.env` 已存在的合法 `PORT`（重装沿用）> 交互默认 8080；`--yes` 且未给 `--port` 时取 8080。
监听地址口径：`--host` > `.env` 的 `HOST` > `0.0.0.0`（测试模式）；`--test-mode` 等价于 `--host 0.0.0.0`。

### 2.2 上传包后安装（私有/内网、或需要固定版本）

```bash
scp botc-native-*.tar.gz root@<服务器>:/tmp/
sudo mkdir -p /opt/botc-src && sudo tar xzf /tmp/botc-native-*.tar.gz -C /opt/botc-src
cd /opt/botc-src
sudo bash infra/native/bootstrap.sh --port 18080
# 等价手动：
sudo bash infra/native/install.sh --port 18080 --version r1.24.0 --yes
```

`install.sh` 做的事：装 Node 22 LTS + pnpm → 建系统用户 `botc` → 在 `releases/<version>` 内以 `botc` 构建
（`pnpm install --frozen-lockfile --store-dir /opt/botc/.pnpm-store`）→ 写 `.env`（`600`，含 `HOST`/`PORT`/`WEB_ROOT`）
→ 装/启用 systemd → 切 `current` → 启动 → 以 **setup 模式** 等 `/healthz` → 读 `data/setup-token` 打印
→ 以 root 同步静态到 `WEB_ROOT`（644/755）。

`install.sh` **不做**：建库、动 80/443、装 Docker、配域名与证书。

### 2.3 测试模式安全提示

- **没有 HTTPS**：流量明文，只适合自测，不要放真实账号口令。
- 云安全组/本机防火墙**只放行你自己的 IP** 访问该端口，不要对 `0.0.0.0/0` 开放。
- 一次性 setup token 仍然生效；`/setup` 完成后入口自动关闭。
- 测完收回：把 `.env` 的 `HOST=127.0.0.1` 后 `sudo systemctl restart botc-api`。

## 3. 首次初始化（网页 `/setup`）

1. 浏览器打开 `http://<服务器IP>:<端口>/setup`。
2. 输入安装口令（install 结尾打印，或 `sudo cat /opt/botc/data/setup-token`）。
3. 依次：测试数据库连接 → 建库/迁移 → 创建首个管理员 → 完成。
   - 建库需要数据库账号有 `CREATEDB`（`ALTER ROLE <user> CREATEDB;`，完成后可收回）；
   - 也可填一个已存在的空库，`db/init` 只跑迁移。
4. `finish` 后：写 `/opt/botc/data/instance.json`（0600）、删除 `setup-token`、进程退出，`Restart=always` 拉起进入**正常模式**。
5. 验收（`<端口>` 换成安装时选的端口）：

```bash
curl -fsS http://127.0.0.1:<端口>/healthz            # {"ok":true,"db":"up",...}
curl -fsS http://127.0.0.1:<端口>/api/config
sudo ss -ltn | grep '<端口>'                        # 127.0.0.1:<端口> 或 0.0.0.0:<端口>
sudo -u botc test -r /opt/botc/data/instance.json && echo readable
```

口令约束（后端契约）：52 字符 base32、只认 `X-Setup-Token` 头、累计 3 次错误进程退出（重启后生成新口令）、
每个 setup 进程只保留最新口令。

## 4. `.env`（安装时自动生成，`600 root:root`）

| 键               | 说明                                                                      |
| ---------------- | ------------------------------------------------------------------------- |
| `SESSION_SECRET` | 安装时自动 `openssl rand -hex 32`，勿手改（改后所有会话失效）             |
| `HOST`           | `0.0.0.0`（测试模式）或 `127.0.0.1`（仅回环）；由 `--host` 决定           |
| `PORT`           | 安装时自选（默认 `8080`，1024–65535）；systemd 经 `EnvironmentFile` 沿用  |
| `SETUP_PORT`     | setup 阶段端口，安装脚本自动与 `PORT` 对齐（后端 setup 分支只读这个键）   |
| `WEB_ROOT`       | 静态资源目录，默认 `/opt/botc/web`（构建产物同步目标，由 API 同端口托管） |
| `NODE_ENV`       | `production`（决定无 `instance.json` 时进入 setup 模式）                  |
| `BOTC_DATA_DIR`  | `/opt/botc/data`，必须与后端一致                                          |
| `PUBLIC_ORIGIN`  | 可空；填则带协议、不带结尾斜杠（如 `http://1.2.3.4:8080`）                |
| `DATABASE_URL`   | **默认不要填**；仅排障时覆盖 `instance.json` 的连接串                     |

升级/迁移不覆盖 `.env`；新版本新增键缺失时 `upgrade.sh` 预检会拒绝并给出示例行。

## 5. 验收

```bash
curl -fsS http://127.0.0.1:<端口>/healthz && echo
curl -fsS http://127.0.0.1:<端口>/api/config
curl -fsS -o /dev/null -w '%{http_code}\n' http://<服务器IP>:<端口>/          # 200
sudo systemctl status botc-api --no-pager
sudo bash infra/native/healthcheck.sh
sudo bash infra/native/migrate.sh --check          # 版本/已应用/待应用
```

浏览器：注册/登录 → 建房 → 加入 → 公聊/私聊 → 刷新保持会话；移动端窄屏布局正常。

## 6. 日志

```bash
journalctl -u botc-api -f                 # 实时
journalctl -u botc-api --since '1 hour ago' -p warning
```

- 单元已设 `StandardOutput=journal`；日志轮转由 journald 统一管理：
  `/etc/systemd/journald.conf` 设 `SystemMaxUse=500M`、`MaxRetentionSec=14day`，`systemctl restart systemd-journald`。
- `.env` 里的连接串、token **不会**打进 journal（后端仅打印脱敏信息）；`setup-token` 只在启动横幅出现一次。

## 7. 升级、回滚、迁移

```bash
sudo bash infra/native/upgrade.sh --check            # 0=已最新，1=有新版/无 tag
sudo bash infra/native/upgrade.sh --list             # current / previous / 全部 release
sudo bash infra/native/upgrade.sh                    # 更新到最新 tag（备份→迁移→切链→重启→healthz→静态）
sudo bash infra/native/upgrade.sh --version r1.24.0  # 指定 tag/commit
sudo bash infra/native/upgrade.sh --web-only         # 只同步静态，不重启 API（纯前端改动）
sudo bash infra/native/upgrade.sh --dry-run          # 打印计划，不写
sudo bash infra/native/upgrade.sh --rollback         # 回滚到 previous（库不回滚）
sudo bash infra/native/upgrade.sh --rollback --to r1.23.0
```

- 前置：`data/instance.json` 必须存在（setup 未完成 → 退出 2）。
- 流程：预检（磁盘 ≥3GB、连接串可解析、PG 版本检查）→ `backup.sh` → 构建 `releases/<新版本>` →
  迁移 → `current` 原子切换 → 重启 → `/healthz`+`/api/config` → 静态同步 → 清理旧 release（保留 3 个）。
- 失败：未切链则旧版本继续服务；已切链则自动切回 `previous` 并重启校验（退出 8/9）。**数据库不回滚**。
- 破坏性迁移：脚本检测 `DROP/RENAME/TRUNCATE` 等，默认拒绝，要求拆成两版（先 expand 后 contract）；
  确需本次执行：`--allow-destructive --yes`（先确认备份可用）。
- 单实例重启窗口 2–10 秒；`--web-only` 不重启。
- 迁移：`migrate.sh`（`--check` / `--dry-run` / `--verify`）以 `current` 为基准执行。

## 8. 数据库版本

- **支持范围：PostgreSQL 16–18，优先 18.x（现网 18.7）**；低于 16 或高于 18 会被迁移前的版本检查拒绝。
- PG16 是最低兼容版本/备选（CI 与本地便携库即为 16）；16/17/18 均不需要额外"放行记录"。
- 升级/换库前建议跑一次独立库验证（不动生产库）：

```bash
sudo bash infra/native/migrate.sh --verify   # 临时库全量迁移 + 临时 API 冒烟 + 自动清理
```

- 连接串来自 `instance.json`；`migrate.sh`/`upgrade.sh` 会自动解析，口令不会打印（日志中为 `***`）。
- 数据库跑在容器里时用 `PG_CONTAINER` 指定容器名；本机原生 PostgreSQL 留空即可。

## 9. 备份与恢复

```bash
sudo bash infra/native/backup.sh                 # 手动
sudo bash infra/native/backup.sh --drill         # 恢复演练（临时库，自动清理）
sudo bash infra/native/healthcheck.sh            # 检查备份时效
```

- 位置 `/var/backups/botc`（`700`），`dump + sha256 + globals`，`--keep <天>` 默认 14 天。
- 恢复：停服 → `pg_restore` 到空库 → 确认 `instance.json` 指向该库 → 启动 → `healthcheck.sh`。
- 建议 cron：每日 `backup.sh`、每小时 `healthcheck.sh --quiet`。

## 10. 资源限额

- systemd：`MemoryMax=768M`、`TasksMax=256`、`LimitNOFILE=8192`；单元内已设 `--max-old-space-size=448`，API 实测空闲约 120–200MB。
- 堆上限 448MB + `MemoryMax=768M`，给 GC 留余量；合计约 1.1GB 可用内存可跑。
- 构建期峰值较高：2C4G 建议开 2GB swap；`pnpm store` 与 releases 同分区以复用硬链接。

## 11. 安全

- 测试模式监听 `0.0.0.0:<端口>`：安全组/防火墙**只放行自己的 IP**，不要长期对公网开放。
- 仅回环模式：`HOST=127.0.0.1`，配合 `ss -ltn` 确认没有对外监听。
- `.env`、`data/` 权限：`600`/`700`，属主 `root`/`botc`；静态目录 `root:root 644/755`，`botc` 不可写。
- `/setup` token 一次性、3 次失败退出；完成后入口自动关闭（无 `instance.json` 才会重新进入）。
- 登录限流在应用层（`AUTH_LOGIN_RATE_LIMIT` 等）。
- 依赖检查：`pnpm audit --prod`；系统补丁用 `unattended-upgrades`。

## 12. 排障

| 现象                           | 排查                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| `systemctl status` 反复重启    | `journalctl -u botc-api -n 100`；多为 `instance.json` 解析失败或 DB 连不上              |
| `/healthz` 返回 `mode:"setup"` | 正常：setup 未完成；完成 `/setup` 后自动转正常                                          |
| 浏览器打不开页面               | `ss -ltn \| grep <端口>` 看监听；安全组是否放行你的 IP；`curl 127.0.0.1:<端口>/healthz` |
| 安装时提示端口被占用           | `ss -ltnp \| grep :<端口>` 找占用进程；换端口重跑 `bootstrap.sh --port <新端口>`        |
| 改了端口后打不开               | 三处一致：`.env` 的 `PORT`、`systemctl restart botc-api` 后的监听、安全组/浏览器地址    |
| 页面 404 / 只有接口可用        | 静态托管未生效：确认 `WEB_ROOT` 有 `index.html`；见 §13 已知限制                        |
| token 看不到                   | `sudo cat /opt/botc/data/setup-token`；每次重启会重新生成                               |
| 升级被拒（退出 4）             | 磁盘 <3GB / 连接串解析失败 / PG 主版本不在 16–18                                        |
| 升级后回滚                     | `upgrade.sh --rollback`；库不回滚，破坏性迁移见 §7                                      |

## 13. 已知限制与未验证项

- **setup 阶段只监听 `127.0.0.1`**：后端 setup 分支把监听地址写死为回环（端口读 `SETUP_PORT`，安装脚本已与 `PORT` 对齐）。
  因此在自定义端口/测试模式下，`/setup` 页面只能从服务器本机访问（例如 `ssh -L 18080:127.0.0.1:18080` 转发后打开），
  完成 setup 重启后正常模式才按 `HOST:PORT` 对外监听。要支持"远程 IP 直连 /setup"，需要全栈改后端 setup 分支的监听地址。
- **API 目前在正常模式不托管 `WEB_ROOT` 静态资源**：安装脚本已按契约写入 `WEB_ROOT` 并把 `apps/web/dist` 同步过去，
  但后端只在内置 setup serve 阶段返回页面；正常模式下 `GET /` 仍是接口 404。**需要全栈补 normal 模式静态服务**，
  本次只改脚本，未改应用代码。setup 阶段的 `/setup` 页面不受影响。
- 端口只允许 1024–65535；冲突检测依赖 `ss`，只认当时已监听中的 TCP 端口。
- 改端口/监听地址需要重启 API（2–10 秒不可用）。
- 单实例：升级有 2–10 秒不可用；无蓝绿/多实例。
- 回滚只回代码；破坏性迁移需人工恢复库（会丢失败版本期间数据）。
- 静态同步非全局原子（先 assets 后 index，顺序已规避白屏）；`--web-only` 期间不重建。
- `backup.sh` 需要 `pg_dump`（本机客户端版本不低于服务端）；沙箱验证用嵌入式 PG，未覆盖容器路径。
- 未在真机验证：systemd 真实启动/`User=botc` 权限与 `ReadWritePaths`、云安全组放行策略、真实 PG18.7 备份路径。
- 更新源仅支持 tag/commit；仓库未打 tag 时 `--check` 返回 1 并提示发版命令。
- 无包签名校验（依赖 HTTPS + tag/commit sha + sha256）。
- 域名/HTTPS 接入暂不在当前范围，组件与配置以后另定。
