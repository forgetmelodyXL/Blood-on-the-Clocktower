# R1 原生部署（systemd + 1Panel OpenResty + 复用 PostgreSQL 18.7）

适用：Ubuntu 22.04 amd64 / 1Panel v2 / OpenResty 占用 80·443 / API 只监听 `127.0.0.1:<端口>`（安装时自选，默认 8080）/ 可选 2C4G（1.1GB 可用内存）。
安装**不建库、不问域名**：数据库与首个管理员由首次网页 `/setup` 完成。

```text
Internet ──80/443(TLS)──► 1Panel OpenResty（站点静态根 + /api + /socket.io）
                                   │
                                   ├─ /                → /opt/1panel/www/sites/<域名>/index（root 同步，644/755）
                                   └─ /api、/socket.io → 127.0.0.1:<端口>  systemd: botc-api（Node 22）
                                                                  └──► 127.0.0.1:5432  PostgreSQL 18.7（复用，非基准版本见 §9）
```

| 项          | 值                                                                                              |
| ----------- | ----------------------------------------------------------------------------------------------- |
| 代码/构建   | `/opt/botc/releases/<version>`，`current` / `previous` 软链                                     |
| 依赖复用    | `/opt/botc/.pnpm-store`（与 releases 同分区，硬链接）                                           |
| 环境变量    | `/opt/botc/.env`（`600 root:root`，systemd `EnvironmentFile`）                                  |
| 实例数据    | `/opt/botc/data/`（`700 botc`）：`instance.json`（0600）、`setup-token`（0600，setup 未完成时） |
| 数据库配置  | `/setup` 写入 `instance.json`，**不再写 `.env`**                                                |
| DB 版本放行 | `/opt/botc/.pg-baseline-exception`（`migrate.sh --verify` 通过后写入）                          |
| 备份        | `/var/backups/botc`（`700`，dump + sha256 + globals）                                           |
| 服务        | `botc-api.service`，`Restart=always`，仅 `127.0.0.1:<端口>`（`.env` 的 `PORT`）                 |

| 文件                      | 作用                                                                                                        |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `bootstrap.sh`            | 引导：环境检查 → 选站点根 + API 端口 → 调 `install.sh`（支持 `--from-github REF`）                          |
| `install.sh`              | 首装：Node/pnpm → 用户 → release 构建 → systemd → setup 模式启动 → 打印 token → 同步静态 + 生成 1Panel 配置 |
| `upgrade.sh`              | 更新/回滚：`--check --list --version --web-only --dry-run --rollback [--to]`                                |
| `rollback.sh`             | 兼容入口（新布局下转调 `upgrade.sh --rollback`）                                                            |
| `migrate.sh`              | 迁移/`--check` 体检/`--verify` 非基准版本验证/`--dry-run`                                                   |
| `backup.sh`               | `pg_dump -Fc` + sha256 + globals + 保留清理 + `--drill` 演练                                                |
| `healthcheck.sh`          | systemd/healthz/端口暴露/静态/磁盘内存/备份时效（cron 友好）                                                |
| `botc-api.service`        | 单元模板（`EnvironmentFile=/opt/botc/.env`，cgroup 限额）                                                   |
| `1panel-site.conf`        | 1Panel 站点片段**模板**（`@API_PORT@` / `@WEB_ROOT@` 占位，安装后渲染到 `/opt/botc/1panel-site.conf`）      |
| `.env.production.example` | 环境变量模板（`DATABASE_URL` 默认注释）                                                                     |
| `lib.sh`                  | 公共函数（release 路径、切链、healthz 判定、静态同步、版本闸门）                                            |

## 1. 前置检查

```bash
nproc; free -m; df -h /opt; swapon --show
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' | grep -i postgres   # 确认现有 PG 容器
ss -ltn | grep -E ':(80|443)\b'                                              # 80/443 属于 1Panel
ss -ltn | grep -E ':(8080|18080)\b'                                          # 候选端口不应被占用（bootstrap 也会校验）
```

- 内存 <1.6GB 且无 swap：先加 2GB swap（`fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile`，写入 `/etc/fstab`）。
- 磁盘：release 构建 + pnpm store 需要 ≥3GB 余量（`upgrade.sh` 以 3GB 为硬闸门）。
- 时区：`timedatectl set-timezone Asia/Shanghai`（与 1Panel 日志对齐）。

## 2. 安装

### 2.1 一条命令（公开仓库）

```bash
# 先下载再执行：管道 curl | bash 会吞掉交互输入（bootstrap 从 /dev/tty 读）
curl -fsSL -o /tmp/bootstrap.sh \
  https://raw.githubusercontent.com/forgetmelodyXL/Blood-on-the-Clocktower/main/infra/native/bootstrap.sh
sudo bash /tmp/bootstrap.sh --from-github main
```

`--from-github main` 会把源码包（`codeload.github.com/<repo>/tar.gz/<ref>`，失败回退 `github.com/.../archive`）下载到 `/tmp` 后调用 `install.sh`。
单文件模式下（`/tmp` 里只有 `bootstrap.sh`、没有 `lib.sh`）脚本会先下载源码，再用仓库内的完整脚本继续，因此 `curl -o /tmp/bootstrap.sh` 直接执行是支持的。
交互只问两项：

1. **1Panel 静态站点根**（默认探测唯一站点，建议 `/opt/1panel/www/sites/<域名>/index`）；
2. **API 端口**（提示 `[8080]`；只接受 1024–65535 的整数，`ss` 检测到占用会提示重输；重装时默认取 `.env` 里已有的 `PORT`）。

全自动（端口默认 8080）：

```bash
sudo bash /tmp/bootstrap.sh --from-github main --web-root /opt/1panel/www/sites/botc.example.com/index --yes
```

指定端口（非交互）：

```bash
sudo bash /tmp/bootstrap.sh --from-github main \
  --web-root /opt/1panel/www/sites/botc.example.com/index --port 18080 --yes
```

端口口径：`--port` > `.env` 已存在的合法 `PORT`（重装沿用）> 交互默认 8080；`--yes` 且未给 `--port` 时取 8080。
端口始终只绑 `127.0.0.1`，不对外开放；公网入口仍是 80/443。

### 2.2 上传包后安装（私有/内网、或需要固定版本）

```bash
scp botc-native-*.tar.gz root@<服务器>:/tmp/
sudo mkdir -p /opt/botc-src && sudo tar xzf /tmp/botc-native-*.tar.gz -C /opt/botc-src
cd /opt/botc-src
sudo bash infra/native/bootstrap.sh --web-root /opt/1panel/www/sites/<域名>/index --port 18080
# 等价手动：
sudo bash infra/native/install.sh --web-root /opt/1panel/www/sites/<域名>/index --port 18080 --version r1.23.0 --yes
```

`install.sh` 做的事：装 Node 22 LTS + pnpm → 建系统用户 `botc` → 在 `releases/<version>` 内以 `botc` 构建
（`pnpm install --frozen-lockfile --store-dir /opt/botc/.pnpm-store`）→ 写 `.env`（`600`，含所选 `PORT`）→ 装/启用 systemd →
切 `current` → 启动 → 以 **setup 模式** 等 `/healthz` → 读 `data/setup-token` 打印 → 以 root 同步静态（644/755）→
按所选端口渲染 `/opt/botc/1panel-site.conf` 并打印全文。

`install.sh` **不做**：建库、建 1Panel 站点、配 HTTPS、动 80/443、装 Docker。

## 3. 首次初始化（网页 `/setup`）

1. 1Panel 建静态站点（根目录 = 上面 `--web-root`），配 `/api`、`/socket.io` 反代（§4），申请 HTTPS。
2. 打开 `https://<域名>/setup`，输入安装口令（install 结尾打印，或 `sudo cat /opt/botc/data/setup-token`）。
3. 依次：测试数据库连接 → 建库/迁移 → 创建首个管理员 → 完成。
   - 建库需要数据库账号有 `CREATEDB`（`ALTER ROLE <user> CREATEDB;`，完成后可收回）；
   - 也可填一个已存在的空库，`db/init` 只跑迁移。
4. `finish` 后：写 `/opt/botc/data/instance.json`（0600）、删除 `setup-token`、进程退出，`Restart=always` 拉起进入**正常模式**。
5. 验收（`<端口>` 换成安装时选的端口，默认 8080）：

```bash
curl -fsS http://127.0.0.1:<端口>/healthz            # {"ok":true,"db":"up",...}
curl -fsS http://127.0.0.1:<端口>/api/config
sudo ss -ltn | grep '<端口>'                        # 只应是 127.0.0.1:<端口>
sudo -u botc test -r /opt/botc/data/instance.json && echo readable
```

口令约束（后端契约）：52 字符 base32、只认 `X-Setup-Token` 头、累计 3 次错误进程退出（重启后生成新口令）、每个 setup 进程只保留最新口令。

## 4. 1Panel 站点配置

- 网站 → 静态站点 → 根目录填 `--web-root` 指定的目录（`index.html` 所在层）。
- 配置文件：`install.sh` 结束时已按所选端口渲染 `/opt/botc/1panel-site.conf`（模板见 [1panel-site.conf](1panel-site.conf)），
  直接整段粘贴到「网站 → 配置文件」即可；`proxy_pass` 已指向 `127.0.0.1:<端口>`，`root` 已换成你的站点根。
  仍需手工替换 `server_name botc.example.com` → 你的域名。
  改端口后重新生成：`sudo bash infra/native/install.sh --port <新端口> --yes` 会刷新 `.env` 与这份配置（并重启 API）。
- 缓存：`/assets/` → `max-age=31536000, immutable`；`index.html` → `no-cache`。
- HTTPS：1Panel 申请证书并开启强制跳转；`PUBLIC_ORIGIN` 可留空（按 Host 推导）或填 `https://<域名>`。
- 验证 WebSocket：浏览器 DevTools → Network → WS → 101 Switching Protocols；`journalctl -u botc-api -f` 观察连接日志。

## 5. `.env`（安装时自动生成，`600 root:root`）

| 键               | 说明                                                                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `SESSION_SECRET` | 安装时自动 `openssl rand -hex 32`，勿手改（改后所有会话失效）                                                                                 |
| `HOST` / `PORT`  | `127.0.0.1` / 安装时自选（默认 `8080`，1024–65535）；`PORT` 由 `--port` 决定，systemd 经 `EnvironmentFile` 沿用，改后须同步 1Panel 反代并重启 |
| `NODE_ENV`       | `production`（决定无 `instance.json` 时进入 setup 模式）                                                                                      |
| `BOTC_DATA_DIR`  | `/opt/botc/data`，必须与后端一致                                                                                                              |
| `WEB_ROOT`       | 1Panel 站点根（静态同步目标）                                                                                                                 |
| `PUBLIC_ORIGIN`  | 可空；填则带协议、不带结尾斜杠                                                                                                                |
| `DATABASE_URL`   | **默认不要填**；仅排障时覆盖 `instance.json` 的连接串                                                                                         |

升级/迁移不覆盖 `.env`；新版本新增键缺失时 `upgrade.sh` 预检会拒绝并给出示例行。

## 6. 验收

```bash
curl -fsS http://127.0.0.1:<端口>/healthz && echo
curl -fsS http://127.0.0.1:<端口>/api/config
curl -fsS -o /dev/null -w '%{http_code}\n' https://<域名>/            # 200
curl -fsS -o /dev/null -w '%{http_code}\n' https://<域名>/api/config   # 200（反代）
sudo systemctl status botc-api --no-pager
sudo bash infra/native/healthcheck.sh
sudo bash infra/native/migrate.sh --check          # 已应用/待应用/版本口径
```

浏览器：注册/登录 → 建房 → 加入 → 公聊/私聊 → 刷新保持会话；移动端窄屏布局正常。

## 7. 日志

```bash
journalctl -u botc-api -f                 # 实时
journalctl -u botc-api --since '1 hour ago' -p warning
```

- 单元已设 `StandardOutput=journal`；日志轮转由 journald 统一管理：
  `/etc/systemd/journald.conf` 设 `SystemMaxUse=500M`、`MaxRetentionSec=14day`，`systemctl restart systemd-journald`。
- 1Panel OpenResty 访问/错误日志在面板「网站 → 日志」；排障时同时看两侧（反代 502 通常是 API 未起或端口不对）。
- `.env` 里的连接串、token **不会**打进 journal（后端仅打印脱敏信息）；`setup-token` 只在启动横幅出现一次。

## 8. 升级、回滚、迁移

```bash
sudo bash infra/native/upgrade.sh --check            # 0=已最新，1=有新版/无 tag
sudo bash infra/native/upgrade.sh --list             # current / previous / 全部 release
sudo bash infra/native/upgrade.sh                    # 更新到最新 tag（备份→迁移→切链→重启→healthz→静态）
sudo bash infra/native/upgrade.sh --version r1.23.0  # 指定 tag/commit
sudo bash infra/native/upgrade.sh --web-only         # 只同步静态，不重启 API（纯前端改动）
sudo bash infra/native/upgrade.sh --dry-run          # 打印计划，不写
sudo bash infra/native/upgrade.sh --rollback         # 回滚到 previous（库不回滚）
sudo bash infra/native/upgrade.sh --rollback --to r1.22.0
```

- 前置：`data/instance.json` 必须存在（setup 未完成 → 退出 2）。
- 流程：预检（磁盘 ≥3GB、连接串可解析、PG 版本闸门）→ `backup.sh` → 构建 `releases/<新版本>` →
  迁移 → `current` 原子切换 → 重启 → `/healthz`+`/api/config` → 静态同步 → 清理旧 release（保留 3 个）。
- 失败：未切链则旧版本继续服务；已切链则自动切回 `previous` 并重启校验（退出 8/9）。**数据库不回滚**。
- 破坏性迁移：脚本检测 `DROP/RENAME/TRUNCATE` 等，默认拒绝，要求拆成两版（先 expand 后 contract）；
  确需本次执行：`--allow-destructive --yes`（先确认备份可用）。
- 单实例重启窗口 2–10 秒；`--web-only` 不重启。
- 迁移：`migrate.sh`（`--check` / `--dry-run` / `--verify`）以 `current` 为基准执行；非 16 版本需放行记录。

## 9. 数据库版本与兼容性

- 基准：PostgreSQL 16；当前生产复用 1Panel 的 PostgreSQL 18.7 容器（**非基准**）。
- 安装期不再需要手工建库；`/setup` 建库/迁移。复用 18.7 时，安装后执行一次：

```bash
sudo bash infra/native/migrate.sh --verify   # 独立库全量迁移+冒烟，通过才写放行记录
```

- 未通过或升级 PG 主/次版本：改用 PGDG 原生 PG16（端口 55433，不动 18 实例）或重跑 `--verify`。
- `backup.sh` / `migrate.sh` 优先使用容器内客户端；宿主无 `pg_dump` 时自动走 `docker exec`（需 1Panel PG 容器名，可用 `PG_CONTAINER` 指定）。
- 连接串来自 `instance.json`；`migrate.sh`/`upgrade.sh` 会自动解析，口令不会打印（日志中为 `***`）。

## 10. 备份与恢复

```bash
sudo bash infra/native/backup.sh                 # 手动
sudo bash infra/native/backup.sh --drill         # 恢复演练（临时库，自动清理）
sudo bash infra/native/healthcheck.sh            # 检查备份时效
```

- 位置 `/var/backups/botc`（`700`），`dump + sha256 + globals`，`--keep <天>` 默认 14 天。
- 恢复：停服 → `pg_restore` 到空库 → 确认 `instance.json` 指向该库 → 启动 → `healthcheck.sh`。
- 建议 cron：每日 `backup.sh`、每小时 `healthcheck.sh --quiet`。

## 11. 资源限额

- systemd：`MemoryMax=768M`、`TasksMax=256`、`LimitNOFILE=8192`；单元内已设 `--max-old-space-size=448`，API 实测空闲约 120–200MB。
- 堆上限 448MB + `MemoryMax=768M`，给 GC 留余量；合计约 1.1GB 可用内存可跑（1Panel/PG/OS 另有占用）。
- 构建期峰值较高：2C4G 建议开 2GB swap；`pnpm store` 与 releases 同分区以复用硬链接。

## 12. 安全加固

- 只监听 `127.0.0.1:<端口>`（安装时自选）；公网仅 80/443（OpenResty）。`ufw`/安全组不放行该端口与 5432。
- `.env`、`data/` 权限：`600`/`700`，属主 `root`/`botc`；静态目录 `root:root 644/755`，`botc` 不可写。
- `/setup` 仅 HTTPS 使用；token 一次性、3 次失败退出；完成后入口自动关闭（无 `instance.json` 才会重新进入）。
- 登录限流在应用层（`AUTH_LOGIN_RATE_LIMIT` 等）；1Panel 可再加 IP 级限流。
- 依赖检查：`pnpm audit --prod`；镜像/系统补丁由 1Panel 与 `unattended-upgrades` 负责。

## 13. 排障

| 现象                           | 排查                                                                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `systemctl status` 反复重启    | `journalctl -u botc-api -n 100`；多为 `instance.json` 解析失败或 DB 连不上                                                                         |
| `/healthz` 返回 `mode:"setup"` | 正常：setup 未完成；完成 `/setup` 后自动转正常                                                                                                     |
| 502 Bad Gateway                | API 未起或端口不对；`ss -ltn \| grep <端口>`；对比 `.env` 的 `PORT` 与 1Panel `proxy_pass`                                                         |
| 安装时提示端口被占用           | `ss -ltnp \| grep :<端口>` 找占用进程；换端口重跑 `bootstrap.sh --port <新端口>`                                                                   |
| 改了端口后 502                 | 三处要一致：`.env` 的 `PORT`、`systemctl restart botc-api` 后的监听地址、1Panel 反代 `proxy_pass`；`/opt/botc/1panel-site.conf` 会按新端口重新生成 |
| 1Panel 保存配置报 `@API_PORT@` | 贴的是仓库里的**模板**；请贴安装后渲染的 `/opt/botc/1panel-site.conf`                                                                              |
| `/setup` 403/404               | 站点根不是 `apps/web/dist` 同步目标；先跑 `install.sh --static-only`                                                                               |
| WebSocket 连不上               | 反代缺 `Upgrade`/`Connection`；检查 1Panel 站点配置与超时                                                                                          |
| 页面白屏（发版后）             | `index.html` 缓存过长；确认 `no-cache` 头与静态同步顺序（assets 先、index 后）                                                                     |
| token 看不到                   | `sudo cat /opt/botc/data/setup-token`；每次重启会重新生成                                                                                          |
| 升级被拒（退出 4）             | 磁盘 <3GB / 连接串解析失败 / PG 版本闸门未放行                                                                                                     |
| 升级后回滚                     | `upgrade.sh --rollback`；库不回滚，破坏性迁移见 §8                                                                                                 |

## 14. 已知限制与未验证项

- 端口只允许 1024–65535（不占用特权端口）；冲突检测依赖 `ss`，只认监听中的 TCP 端口，不检测后续才启动的进程。
- 改端口需要重启 API（2–10 秒不可用）并同步 1Panel 反代；脚本刷新 `.env` 与 `/opt/botc/1panel-site.conf`，但不会自动改 1Panel 面板里的配置。
- 单实例：升级有 2–10 秒不可用；无蓝绿/多实例。
- 回滚只回代码；破坏性迁移需人工恢复库（会丢失败版本期间数据）。
- 静态同步非全局原子（先 assets 后 index，顺序已规避白屏）；`--web-only` 期间不重建。
- `backup.sh` 依赖容器内 `pg_dump` 或宿主客户端；沙箱验证用嵌入式 PG，未验证 1Panel 容器路径。
- 未在真机验证：systemd 真实启动/`User=botc` 权限、1Panel 反代与证书、PG18.7 容器 `docker exec` 备份路径。
- 更新源仅支持 tag/commit；仓库未打 tag 时 `--check` 返回 1 并提示发版命令。
- 无包签名校验（依赖 HTTPS + tag/commit sha + sha256）。
- 更新方案细节（两类更新、版本保留、缓存与窗口）：见 `docs/R1-更新与回滚方案.md`。
