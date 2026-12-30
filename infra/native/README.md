# 原生部署套件（systemd + 1Panel OpenResty + 现有 PostgreSQL 18.7）

> 适用：Ubuntu 22.04 amd64、1Panel v2（OpenResty 占 80/443）、已有 PostgreSQL 18.7（1Panel 应用容器，`127.0.0.1:5432`）。
> 约束：**不装 Docker 跑应用、不新建数据库容器**；API 只监听 `127.0.0.1:8080`，公网 80/443 永远属于 1Panel。
> **数据库版本口径：基准 PostgreSQL 16；现有 18.7 复用前必须在独立库跑完全部迁移 + 冒烟验证并放行**（§10）。
> 代码版本：仓库 main `976af28`。

## 0. 拓扑与文件

```
Internet ──80/443(TLS)──► 1Panel OpenResty（站点静态根 + /api + /socket.io）
                                   │
                                   ├─ /                → /opt/1panel/www/sites/<域名>/index（= apps/web/dist 同步目标）
                                   └─ /api、/socket.io → 127.0.0.1:8080  systemd: botc-api（Node 22）
                                                                  └──► 127.0.0.1:5432  PostgreSQL 18.7（1Panel 容器，复用；非基准版本，见 §10）
```

| 项              | 值                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------ |
| 代码/构建目录   | `/opt/botc`（系统用户 `botc`）                                                                   |
| 环境变量        | `/opt/botc/.env`（`600 root:root`，systemd `EnvironmentFile`）                                   |
| 构建产物        | `/opt/botc/apps/api/dist`、`/opt/botc/apps/web/dist`                                             |
| 版本快照        | `/opt/botc/.releases/<版本>/`（只存 dist，回滚用）                                               |
| DB 版本放行记录 | `/opt/botc/.pg-baseline-exception`（`migrate.sh --verify` 通过才写；迁移闸门据此放行非 16 版本） |
| 备份            | `/var/backups/botc`（`700`，dump + sha256 + globals）                                            |
| 服务            | `botc-api.service`，`Restart=always`，`127.0.0.1:8080`                                           |

套件文件（本目录）：

| 文件                      | 作用                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------- |
| `bootstrap.sh`            | 一键引导：环境检查 → 交互收集 → 自动建库/账号 → `.env` → 调用 `install.sh`；支持 `--rehearsal` 预演 |
| `install.sh`              | 首装：Node/pnpm → 用户 → 源码 → `.env` → 依赖/构建/**版本闸门+迁移** → systemd → 静态同步           |
| `upgrade.sh`              | 升级：备份 → 快照 → 同步 → 构建 → **版本闸门+迁移** → 重启 → 校验（失败自动回滚构建产物）           |
| `rollback.sh`             | 回滚构建产物；可选 `--db-dump` 连数据库一起回                                                       |
| `migrate.sh`              | 迁移前版本闸门 + 迁移执行 / `--verify` 非基准版本验证 / `--check` 体检 / `--dry-run`                |
| `backup.sh`               | `pg_dump -Fc` + sha256 + globals + 保留清理 + `--drill` 恢复演练                                    |
| `healthcheck.sh`          | systemd / healthz / 端口暴露 / 静态资源 / 磁盘内存 / 备份时效，cron 友好                            |
| `botc-api.service`        | systemd 单元（最小权限 + cgroup 限额）                                                              |
| `1panel-site.conf`        | 1Panel 站点片段（静态 + `/api` + `/socket.io` + WS upgrade）                                        |
| `.env.production.example` | 生产环境变量模板                                                                                    |
| `lib.sh`                  | 公共函数（路径、`.env` 读取、快照、PG 客户端封装、版本闸门）                                        |

## 1. 服务器前置

> ⚠️ **v1.23 布局变更（脚本已改，本文其余章节待重写）**：
>
> - 安装**不再询问域名、不再建库/不问数据库**；`install.sh` 只做代码/依赖/构建/systemd/静态，无 `data/instance.json` 时生成一次性 setup token（`/opt/botc/data/setup-token`，0600，属主 `botc`）并以 **setup 模式**启动 API；数据库与首个管理员由首次网页 `/setup` 完成。
> - 目录改为 `releases/<version>` + `current`/`previous` 软链；`pnpm` store 在 `/opt/botc/.pnpm-store`（与 releases 同分区，硬链接复用）。
> - `upgrade.sh` 新参数：`--check` / `--web-only` / `--version` / `--rollback [--to]` / `--dry-run`；首检 `instance.json`（缺失退出 2），破坏性迁移按"expand/contract 两版"拒绝单版执行。
> - `rollback.sh` 在新布局下转调 `upgrade.sh --rollback`。
> - 下文 §3 的 `--domain`/`--db-url` 用法已废弃，等全栈 setup 模式联调后统一重写。

### 1.1 检查

```bash
nproc; free -m; df -h /; swapon --show
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' | grep -i postgres   # 确认现有 PG 容器与端口
ss -ltn | grep -E ':(80|443|5432|8080)\b'                                    # 80/443=OpenResty，5432 只应 127.0.0.1
timedatectl | head -3
```

### 1.2 swap（2C4G 上构建必需）

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-botc.conf && sudo sysctl --system
```

> `pnpm build`（Vite + tsup）峰值约 0.8–1.2GB 内存，容器化部署时代遗留的 2GB swap 在原生部署同样需要。

### 1.3 时区

```bash
sudo timedatectl set-timezone Asia/Shanghai
```

## 2. 建库与账号（复用现有 PG 18.7，不新建容器）

> 基准是 PostgreSQL 16。18.7 属于**非基准版本**：本节只负责建库/账号，能否作为 R1 生产库取决于 §10.2 的独立库验证；验证不通过改走 §10.3 的原生 PG16（端口 55433），不要另起容器。

需要：库名 `botc`、登录角色 `botc`、强口令（下文 `<DB_PASSWORD>`；含 `@ : / ? # %` 必须百分号编码后再写进 URL）。

### 2.1 方式 A：1Panel 界面（推荐）

1. 1Panel → **数据库 → PostgreSQL**（选中已有的 18.7 实例）→ **创建数据库**；
2. 名称 `botc`、用户 `botc`、密码 `<DB_PASSWORD>`、权限 **本地服务器**；
3. 创建后在列表点「连接信息」，确认**端口**（可能不是 5432）与"只监听 127.0.0.1"。

### 2.2 方式 B：`docker exec`

```bash
PG=$(docker ps --format '{{.Names}}\t{{.Image}}' | awk -F'\t' 'tolower($2) ~ /postgres/ {print $1; exit}')
echo "$PG"

docker exec -i "$PG" psql -U postgres -v ON_ERROR_STOP=1 \
  -c "CREATE ROLE botc LOGIN PASSWORD '<DB_PASSWORD>';" \
  -c "CREATE DATABASE botc OWNER botc ENCODING 'UTF8' TEMPLATE template0;"
```

> 超级用户名不一定是 `postgres`，以 1Panel 应用「参数」页为准（1Panel 的 PostgreSQL 应用默认超级用户是 `postgres`）。

### 2.3 连通性验证（在装完 Node 之后）

```bash
cd /opt/botc/apps/api
DATABASE_URL='postgres://botc:<DB_PASSWORD>@127.0.0.1:5432/botc' \
  node --input-type=module -e 'import pg from "pg"; const c=new pg.Client({connectionString:process.env.DATABASE_URL}); await c.connect(); console.log((await c.query("show server_version")).rows[0].server_version); await c.end();'
```

要点：

- **5432 不要对公网开放**；1Panel 里 PG 的端口映射应为 `127.0.0.1:5432` 或面板内网随机端口（后者请相应改 `DATABASE_URL`）。
- `botc` 角色是库 owner 即可，**不需要超级用户**；只有 `backup.sh --drill` 需要 `CREATEDB`（`ALTER ROLE botc CREATEDB;`，演练后可收回）。

## 3. 安装

### 3.0 一键引导（推荐：交互式，自动建库）

> ⚠️ **口径变更（待改，不作最终交付）**：下一版安装将**不再询问域名、不再建库、不问数据库**——安装只做代码/依赖/构建/systemd/静态，生成一次性 setup token 写入 `/opt/botc/.setup-token`（600）并打印，API 以 setup 模式启动；数据库配置、测试/建库/迁移、首个管理员改由首次网页 `/setup` 完成（具体契约待架构师方案）。
> 因此本节 `--quick` 的「自动建库」与域名交互**仅为临时行为，标记待改**；基础安装（依赖/构建/版本闸门迁移/systemd/静态同步）继续沿用。

> 另：`bootstrap.sh` 的交互已改为统一从 `/dev/tty` 读取，`curl -o /tmp/botc-bootstrap.sh && sudo bash /tmp/botc-bootstrap.sh --from-github main` 这类"先下载再执行"的方式可正常输入（管道 `curl | bash` 会吞掉交互，不推荐）。

```bash
# 私有仓库：先上传源码包（当前仓库为 PRIVATE，匿名拉取不可用）
scp botc-native-976af28.tar.gz root@<服务器>:/tmp/
sudo mkdir -p /opt/botc-src && sudo tar xzf /tmp/botc-native-976af28.tar.gz -C /opt/botc-src
cd /opt/botc-src && sudo bash infra/native/bootstrap.sh
```

`bootstrap.sh` 顺序：Ubuntu/Node/pnpm 检查 → 交互收集（域名、1Panel 站点根、数据库模式、库名/用户/口令）→ **自动建库/账号** → 生成 `/opt/botc/.env`（600，口令 `read -s` 不回显、不落日志）→ 内存检查（<1.5GB 提示建 2G swap，需确认）→ 调 `install.sh` → 建站点根目录并同步静态 → 打印 1Panel 反代/HTTPS/WS 步骤（不假装自动完成）。

自动建库细节：

- 优先检测 1Panel PostgreSQL 容器（`docker ps` 中镜像含 postgres 且映射 5432），`docker exec` 用容器内 `psql`、本地 socket 建角色/库；
- 没有容器则用你提供的超级用户连接（`--super-host/--super-port/--super-user/--super-pass`，宿主 `psql`）；
- 建库时**临时授予 `CREATEDB`**（`migrate.sh --verify` 需要），引导成功后自动收回；以后要跑 `backup.sh --drill` 或 PG 主版本变更后重跑 `--verify` 时，再执行 `ALTER ROLE botc CREATEDB;`；
- 口令只允许 `A-Za-z0-9._~-`（≥12 位），自动生成的是 32 位 hex；含 `@ : / ? # %` 会破坏连接串，脚本直接拒绝；
- 建库/连接失败即停，不会留下半套 `.env`。

非交互（CI/预演）示例：

```bash
sudo bash infra/native/bootstrap.sh --domain https://botc.example.com \
  --db-mode auto --db-name botc --db-user botc --db-pass '<强口令>' \
  --super-host 127.0.0.1 --super-port 5432 --super-user postgres --yes
```

仓库若改为 **PUBLIC**，可直接一键（脚本从 GitHub 拉源码）：

```bash
curl -fsSL https://raw.githubusercontent.com/forgetmelodyXL/Blood-on-the-Clocktower/main/infra/native/bootstrap.sh \
  | sudo bash -s -- --from-github main
```

> 预演模式 `--rehearsal`：不要求 root、不装 systemd、不建系统用户，构建+迁移后临时起 API 验 `/healthz`（沙箱/CI 用，生产不要加）。

### 3.1 上传并解压（手动分步）

```bash
scp botc-native-976af28.tar.gz root@<服务器>:/tmp/
sudo mkdir -p /opt/botc-src && sudo tar xzf /tmp/botc-native-976af28.tar.gz -C /opt/botc-src
ls /opt/botc-src/infra/native/install.sh
```

### 3.2 一条命令安装

```bash
cd /opt/botc-src
sudo bash infra/native/install.sh \
  --domain https://botc.example.com \
  --db-url 'postgres://botc:<DB_PASSWORD>@127.0.0.1:5432/botc' \
  --web-root /opt/1panel/www/sites/botc.example.com/index \
  --version 20261231-976af28 \
  --yes
```

| 参数                               | 说明                                                                                                              |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `--domain`                         | `PUBLIC_ORIGIN`，带协议不带结尾斜杠；决定 Cookie 是否 `Secure` 与 Origin 校验                                     |
| `--db-url`                         | 写入 `DATABASE_URL`；省略则从模板生成后要求你手工填                                                               |
| `--web-root`                       | 1Panel 站点根目录（= `.env` 的 `WEB_ROOT`）；省略则按 `--domain` 推导                                             |
| `--version`                        | 首次版本号，写入 `.releases/CURRENT`                                                                              |
| `--yes`                            | 非交互                                                                                                            |
| `--node-mirror` / `--npm-registry` | 国内网络加速，如 `--node-mirror https://npmmirror.com/mirrors/node --npm-registry https://registry.npmmirror.com` |
| `--skip-build`                     | 只铺文件/`.env`/systemd 单元（`.env` 没填好时先跑这个）                                                           |
| `--static-only`                    | 只把现有 `apps/web/dist` 同步到 `WEB_ROOT`（站点建好后补跑）                                                      |

脚本做的事：装 Node 22 LTS（官方 tar.xz + sha256 校验）与 `pnpm@10.12.4` → 建系统用户 `botc` → 同步源码到 `/opt/botc`（排除 `.env`/`node_modules`/`dist`/`.git`）→ 生成 `.env`（随机 `SESSION_SECRET`，权限 600）→ `pnpm install --frozen-lockfile` → `pnpm build` → **版本闸门**（非 16 且未放行时自动执行 `migrate.sh --verify`，验证不过就停）→ 迁移 → 安装并启动 `botc-api.service` → `curl /healthz` → 同步静态资源。

### 3.3 分步手动（等价，便于排障）

```bash
sudo -u botc env HOME=/opt/botc pnpm install --frozen-lockfile --dir /opt/botc
sudo -u botc env HOME=/opt/botc pnpm --dir /opt/botc build
cd /opt/botc/apps/api && sudo -u botc env DATABASE_URL='postgres://...' node dist/migrate.js
sudo cp /opt/botc/infra/native/botc-api.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now botc-api
sudo bash /opt/botc/infra/native/install.sh --static-only
```

> 构建以 `botc` 用户执行（`root` 构建会留下 root 拥有的 `node_modules`，后续升级会踩权限）。

## 4. `.env` 必填项

| 键                                | 值                                           | 说明                                                 |
| --------------------------------- | -------------------------------------------- | ---------------------------------------------------- |
| `DATABASE_URL`                    | `postgres://botc:<口令>@127.0.0.1:5432/botc` | 口令特殊字符必须百分号编码                           |
| `SESSION_SECRET`                  | `openssl rand -hex 32`                       | 安装时自动生成                                       |
| `PUBLIC_ORIGIN`                   | `https://botc.example.com`                   | 与证书域名、备案一致                                 |
| `HOST` / `PORT`                   | `127.0.0.1` / `8080`                         | 只绑回环                                             |
| `TRUST_PROXY`                     | `true`                                       | 取反代后的真实 IP（限流/审计）；**没有反代时不要开** |
| `ICP_NUMBER`                      | `京ICP备...`                                 | 留空页脚不渲染，境内上线必填                         |
| `WEB_ROOT`                        | `/opt/1panel/www/sites/<域名>/index`         | 静态同步目标                                         |
| `PG_CONTAINER`                    | 空=自动探测                                  | 指定 1Panel PG 容器名可跳过探测                      |
| `BACKUP_DIR` / `BACKUP_KEEP_DAYS` | `/var/backups/botc` / `14`                   | 备份脚本用                                           |

改完 `.env` 后 `sudo systemctl restart botc-api`（应用不热读配置）。

## 5. 1Panel 站点配置

1. **建静态站点**：网站 → 创建网站 → **静态网站**，域名 `botc.example.com`，端口 80。
   站点根目录形如 `/opt/1panel/www/sites/botc.example.com/index`（与 `WEB_ROOT` 一致）。
2. **反代/静态规则**：网站 → 配置 → **配置文件**，把 `infra/native/1panel-site.conf` 整段贴入（先替换域名与 `root`），保存。
   面板的「反向代理」UI 也能加 `/api`、`/socket.io`，但它**默认不写 `Upgrade`/`Connection` 头**，WebSocket 会握手失败——必须照片段补齐。
3. **HTTPS**：网站 → HTTPS → 申请 Let's Encrypt（HTTP 校验）→ 开启**强制 HTTPS**。HSTS 与 443 server 块由面板生成，本套件不碰 80/443。
4. **确认容器能看到站点根**（1Panel 的 OpenResty 在容器里跑）：

   ```bash
   OR=$(docker ps --format '{{.Names}}' | grep -i openresty | head -n1)
   docker exec "$OR" ls /opt/1panel/www/sites/botc.example.com/index/index.html
   ```

   看不到就说明站点目录不在容器挂载内：在面板里改用默认站点目录，或把 `WEB_ROOT` 指到已挂载的目录后再跑 `install.sh --static-only`。

5. **静态资源同步**：`install.sh` / `upgrade.sh` 会把 `apps/web/dist` 同步到 `WEB_ROOT`（带 hash 的 `assets/` 先写、`index.html` 后写，并清理旧 hash 文件）。

## 6. 验收

```bash
# 1) 本机 API（含 DB）
curl -fsS http://127.0.0.1:8080/healthz && echo            # {"ok":true,"db":"up",...}
# 2) 只监听回环
ss -ltn | grep 8080                                        # 只允许 127.0.0.1:8080
# 3) systemd
systemctl status botc-api --no-pager | head -5
# 4) 反代与 TLS
curl -fsS https://botc.example.com/ | head -c 120
curl -fsS https://botc.example.com/api/config
curl -sI https://botc.example.com/assets/$(ls /opt/botc/apps/web/dist/assets | grep '\.js$' | head -1) | grep -i cache
# 5) WebSocket 握手（应为 101 且返回 0{"sid"...}）
curl -i -N --max-time 5 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==' \
  'https://botc.example.com/socket.io/?EIO=4&transport=websocket'
# 6) 巡检（cron 用同一命令）
sudo bash /opt/botc/infra/native/healthcheck.sh --url https://botc.example.com/healthz
```

通过标准：`healthz` 200 且 `db:"up"`；`8080` 只在回环；HTTPS 证书有效且 `http→https` 跳转；静态页正常；WS `101`；`healthcheck.sh` 退出码 0。
业务冒烟：注册/登录 → 建房 → 就座 → 发牌 → 一夜 → 公聊/私聊 → 刷新页面回到原座位。

## 7. 日志与轮转

```bash
journalctl -u botc-api -f                 # 实时
journalctl -u botc-api --since '1 hour ago' -p warning
journalctl -u botc-api -n 200 --no-pager
```

- 应用只写 stdout/stderr，由 journald 收口，**不要自建日志文件**（`ProtectSystem=strict` 下也写不进去）。
- 限制 journald 占用（默认可能吃掉几个 GB）：

  ```bash
  sudo mkdir -p /etc/systemd/journald.conf.d
  printf '[Journal]\nSystemMaxUse=500M\nSystemMaxFileSize=50M\n' | sudo tee /etc/systemd/journald.conf.d/99-botc.conf
  sudo systemctl restart systemd-journald
  ```

- OpenResty 访问/错误日志：`/opt/1panel/apps/openresty/openresty/log/{access,error}/botc.log`，按 1Panel 的日志切割策略轮转。

## 8. 升级、回滚、迁移

### 8.1 升级

```bash
scp botc-new.tar.gz root@<服务器>:/tmp/
sudo mkdir -p /tmp/botc-src-<新版> && sudo tar xzf /tmp/botc-new.tar.gz -C /tmp/botc-src-<新版>
sudo bash /opt/botc/infra/native/upgrade.sh --source /tmp/botc-src-<新版> --version <新版>
```

顺序：**备份数据库 → 快照当前 dist → 同步源码（保留 `.env`）→ `pnpm install --frozen-lockfile` → `pnpm build` → 版本闸门与迁移 → 重启 → `/healthz`**。
数据库非基准版本（如 18.7）且没有放行记录时，会在迁移前自动跑 `migrate.sh --verify`（独立库验证，生产库不动），不通过就中止升级。
任一步失败即中止；重启后健康检查失败会自动把 dist 换回上一份快照并重启。上一版按 5 份保留。

### 8.2 回滚

```bash
sudo bash /opt/botc/infra/native/rollback.sh --list
sudo bash /opt/botc/infra/native/rollback.sh                 # 回上一版（交互确认）
sudo bash /opt/botc/infra/native/rollback.sh --to <版本> --yes
```

- 默认只回代码：迁移是"只扩不缩"，旧代码可以在新库上跑。
- 连数据库一起回：`--db-dump /var/backups/botc/botc-<时间>.dump --yes`（会 `--clean` 覆盖当前数据，**不可撤销**，务必先另存一份当前 dump）。
- 快照只含 dist，**不含源码**；要连源码一起回，用对应版本源码包再跑 `upgrade.sh`。

### 8.3 迁移

```bash
sudo bash /opt/botc/infra/native/migrate.sh --check    # 0=已最新，3=有待应用
sudo bash /opt/botc/infra/native/migrate.sh --verify   # 非基准版本（18.7）独立库验证，通过才放行
sudo bash /opt/botc/infra/native/migrate.sh            # 版本闸门 → 应用迁移（幂等，advisory lock）
```

闸门行为：服务端主版本不是 16 且没有 `/opt/botc/.pg-baseline-exception`（或记录的主版本不匹配）时，**直接失败退出（1），不写库**，并提示先 `--verify`。

## 9. 备份与恢复

```bash
sudo bash /opt/botc/infra/native/backup.sh                     # 手动
sudo bash /opt/botc/infra/native/backup.sh --drill             # + 恢复演练（建临时库、恢复、数表、删库）
sudo bash /opt/botc/infra/native/backup.sh --label pre-change
```

- 自动选择客户端：优先 `docker exec` 进 PG 容器调用 `pg_dump`（版本天然匹配 18.7），没有 docker 才用宿主机客户端（要求主版本 ≥ 服务端）。
- 产物：`botc-<UTC 时间>.dump`（`-Fc -Z6`）、`.sha256`、`globals-<时间>.sql`；默认保留 14 天。
- crontab：

  ```bash
  10 3 * * * /usr/bin/bash /opt/botc/infra/native/backup.sh >> /var/log/botc-backup.log 2>&1
  */5 * * * * /usr/bin/bash /opt/botc/infra/native/healthcheck.sh --quiet >> /var/log/botc-health.log 2>&1
  ```

- 恢复（不经过脚本）：

  ```bash
  sudo systemctl stop botc-api
  docker exec -i <PG容器> pg_restore --clean --if-exists --no-owner --no-privileges -U botc -d botc < /var/backups/botc/botc-xxx.dump
  sudo systemctl start botc-api && curl -fsS http://127.0.0.1:8080/healthz
  ```

- 异地：`rsync -a /var/backups/botc/ <备份机>:/backup/botc/`（dump 里含账号哈希，别放公共目录）。

## 10. 数据库版本与兼容性

### 10.1 版本口径（重要）

- **基准版本 = PostgreSQL 16**：CI、Docker 镜像、本地便携库都是 16，迁移与 SQL 以 16 为准。
- 现有 1Panel **PostgreSQL 18.7 可以复用，但属于"非基准版本"**：必须先在一个**独立库**上跑完全部迁移 + 冒烟验证，通过后才作为 R1 生产库；并在运维记录里标注 **"非基准版本、升级前备份"**（每次升级前 `backup.sh`，PG 小版本变更后重跑验证）。
- 验证不通过 → 走 §10.3 的**原生 PostgreSQL 16**（PGDG apt，端口 **55433**，不动现有 18 实例）；**不要**再起一个 PG 容器，也**不要**默认新建实例。

### 10.2 非基准版本验证（当前 18.7）

```bash
sudo bash /opt/botc/infra/native/migrate.sh --verify
```

脚本做的事（生产库完全不动）：

1. 建临时库 `botc_pgverify_<时间戳>`（用完即删）；
2. 在临时库上执行**全部**迁移（`dist/migrate.js`）；
3. 校验 `schema_migrations` 条数 = SQL 文件数，且 `users/scripts/games/seats/events/chats/commands/sessions/auth_events` 九张表齐全；
4. 在 `127.0.0.1:18091` 起一个**临时 API**（连临时库），验证 `/healthz` 与 `/api/config` 200，然后关掉；
5. 删除临时库，写入放行记录 `/opt/botc/.pg-baseline-exception`（`major=18`、`server=18.7`、`verified_at`、`verified_by`）。

前置/说明：

- 需要 `botc` 角色有 `CREATEDB`（`ALTER ROLE botc CREATEDB;`），验证完可收回；
- 18091 被占用时用 `BOTC_VERIFY_PORT=<空闲端口>` 覆盖；
- 放行记录按**主版本**匹配；PG 18.x 小版本升级後建议重跑一次（记录里的 `server=` 会更新）；
- **迁移闸门**：`migrate.sh`、`install.sh`、`upgrade.sh` 在迁移前检查服务端主版本——非 16 且没有对应主版本的放行记录时**失败即停（退出码 1，不写库）**，提示先跑 `--verify` 或改用 PG16。

> 实测（沙箱，PostgreSQL 18.7 + Node 22）：6 个迁移全部应用，临时 API `/healthz`、`/api/config` 均 200，临时库已自动清理，放行记录写入成功。
> 生产库为 18.7 时，请在发布记录里写明：**R1 生产库 = PostgreSQL 18.7（非基准版本，升级前必须备份 + 重跑 --verify）**。

### 10.3 验证失败时的退路：原生 PostgreSQL 16（端口 55433）

不改动 1Panel 的 18 实例（5432 仍归它），只新增一个 PG16 实例：

```bash
# 1) PGDG 源
sudo install -d /usr/share/postgresql-common/pgdg
sudo curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(lsb_release -cs)-pgdg main" \
  | sudo tee /etc/apt/sources.list.d/pgdg.list
sudo apt-get update && sudo apt-get install -y postgresql-16

# 2) 改端口 55433，只监听回环（不要覆盖 18 实例的 5432）
sudo sed -i "s/^#\?port = .*/port = 55433/; s/^#\?listen_addresses = .*/listen_addresses = '127.0.0.1'/" \
  /etc/postgresql/16/main/postgresql.conf
sudo systemctl enable --now postgresql@16-main
pg_lsclusters      # 16/main 55433 online；1Panel 的 18 仍在 5432

# 3) 建角色与库（用 PG16 的超级用户 postgres）
sudo -u postgres psql -p 55433 -c "CREATE ROLE botc LOGIN PASSWORD '<DB_PASSWORD>';"
sudo -u postgres psql -p 55433 -c "CREATE DATABASE botc OWNER botc ENCODING 'UTF8' TEMPLATE template0;"

# 4) 切换应用连接串（只改端口）
sudo sed -i 's#@127.0.0.1:5432/#@127.0.0.1:55433/#' /opt/botc/.env
sudo systemctl restart botc-api
sudo bash /opt/botc/infra/native/migrate.sh --check   # 应显示 16.x 且"基准版本"
```

要点：宿主机随 `postgresql-16` 会装好 `pg_dump/psql` 16，`backup.sh` 自动走宿主机客户端（版本与服务端一致）；PG16 实例的备份/监控也归本套件脚本管理，1Panel 里不再新增 PG 应用。

### 10.4 兼容性对照

| 检查项     | 结论/做法                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| 基准       | PG 16（CI/镜像/本地）；18.7 复用需 §10.2 验证放行                                                                    |
| 客户端协议 | 应用用 `pg` 8.23（node-postgres），与 16/18 均兼容；无需装 libpq                                                     |
| 迁移脚本   | 只用标准 SQL（`bigserial`、`timestamptz`、`text`、索引、`pg_advisory_lock`），无扩展依赖；已在 18.7 实测建表         |
| 编码/排序  | 库必须 `UTF8`；`ORDER BY` 只用 `text`/`timestamptz`，不受 ICU/glibc 排序规则差异影响                                 |
| 备份工具   | `pg_dump` 主版本必须 ≥ 服务端（低版本会拒绝导出）。套件优先用容器内 18.x 客户端；宿主机客户端由 `backup.sh` 自动校验 |
| 连接数     | API 连接池 `max=10`；1Panel PG 默认 `max_connections=100`，单实例足够                                                |
| 内存参数   | 18.7 建议 `shared_buffers=256MB`、`work_mem=8MB`（1Panel 应用「参数」页可改）；PG16 默认 128MB 也够                  |
| 时区       | 容器与应用 `TZ=Asia/Shanghai`；表内 `timestamptz` 存 UTC，展示按会话时区                                             |
| 升级路径   | 同大版本小版本内可原地升级；跨大版本需 `pg_upgrade`，本套件不代管，先 `backup.sh --drill`                            |

体检：

```bash
sudo bash /opt/botc/infra/native/migrate.sh --check
# 服务端版本: 18.7 / 数据库/用户/编码: botc / botc / UTF8 / 已应用: 6 个；待应用: 0 个
# 版本口径：基准 16 或已有放行记录（放行文件 /opt/botc/.pg-baseline-exception）
```

## 11. 资源限额（约 1.1GB 可用内存）

| 组成                           | 典型值                        | 上限                 | 控制手段                                                     |
| ------------------------------ | ----------------------------- | -------------------- | ------------------------------------------------------------ |
| `botc-api`                     | 250–380MB                     | 768MB（`MemoryMax`） | `botc-api.service` + `NODE_OPTIONS=--max-old-space-size=448` |
| OpenResty                      | 60–120MB                      | 面板管理             | 1Panel                                                       |
| PostgreSQL 18.7（或原生 PG16） | 已占用（含 `shared_buffers`） | 面板管理 / 系统      | 1Panel 应用参数；PG16 用默认配置                             |
| 系统/1Panel                    | 250–400MB                     | —                    | —                                                            |

- 预算不够时按顺序降：`MemoryMax=512M` → `NODE_OPTIONS=--max-old-space-size=320` → PG `shared_buffers=128MB`。
- 查看实际占用：`systemctl show botc-api -p MemoryCurrent -p MemoryMax`、`systemctl status botc-api`。
- 构建期（`pnpm build`）不在 cgroup 限额内，峰值 0.8–1.2GB；**必须**有 §1.2 的 swap，且避免与 PG 备份同时跑。
- 单实例、单 Node 进程，无集群/PM2；进程被 OOM kill 后 `Restart=always` 自动拉起，`journalctl -u botc-api | grep -i oom` 可见。

## 12. 安全加固清单

- **端口**：8080 只回环（`healthcheck.sh` 会核对，出现 `0.0.0.0:8080` 直接判 FAIL）；1Panel 防火墙/云安全组只放 22/80/443；5432 不对公网。
- **密钥**：`.env` 600 root；`SESSION_SECRET` 随机 64 hex；数据库口令不写进脚本、不写进 systemd 单元；换口令后 `systemctl restart botc-api`。
- **反代信任**：`TRUST_PROXY=true` 仅在经 1Panel 反代时开；直接暴露 API 时开它会让客户端伪造 `X-Forwarded-For` 绕过登录限流。
- **限流**：内置登录 20 次/10 分钟/IP、注册 5 次/小时/IP，可用 `AUTH_LOGIN_RATE_LIMIT`/`AUTH_REGISTER_RATE_LIMIT` 收紧；账号连续失败锁定由应用实现。额外建议 1Panel 开 WAF/CC 防护，SSH 用密钥 + fail2ban。
- **依赖与镜像**：`pnpm audit --prod` 定期跑；升级只走 `upgrade.sh`（`--frozen-lockfile` 保证与锁文件一致）；Node 用官方 tar.xz 且校验 sha256。
- **最小权限**：systemd 单元 `ProtectSystem=strict`、`ProtectHome`、`NoNewPrivileges`、空 `CapabilityBoundingSet`、`SystemCallFilter=@system-service`；应用不写磁盘，无需可写路径。
- **数据库**：`botc` 只需库 owner，不给 superuser；演练用的 `CREATEDB` 用完可收回。

## 13. 排障

| 现象                                              | 排查                                                                                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `systemctl start` 失败                            | `journalctl -u botc-api -n 80`；常见：`.env` 缺 `DATABASE_URL`、`ExecStart` 的 node 路径不存在（`command -v node` 后重跑 install 的 systemd 段） |
| `status=203/EXEC`                                 | Node 路径不对或 `/opt/botc/apps/api/dist/index.js` 不存在（没构建）                                                                              |
| `status=226/NAMESPACE` / syscall EPERM            | 宿主机内核较旧时去掉 `SystemCallFilter=`、`ProtectProc=` 两行再 `daemon-reload`                                                                  |
| `healthz` 503 `db:"down"`                         | PG 容器是否运行、`DATABASE_URL` 端口/口令是否正确、1Panel PG 是否只绑 127.0.0.1                                                                  |
| 页面 502/504                                      | `curl 127.0.0.1:8080/healthz` 先判定 API；再看 OpenResty error 日志与 `proxy_pass` 端口                                                          |
| 页面 404（静态）                                  | `WEB_ROOT` 与 1Panel 站点根不一致，或 OpenResty 容器看不到该目录（§5.4），重跑 `--static-only`                                                   |
| WebSocket 握手失败                                | 缺 `Upgrade`/`Connection` 头（§5.2）；`proxy_buffering off`；中间还有 CDN 时也要放行 upgrade                                                     |
| 登录后立刻掉线                                    | `PUBLIC_ORIGIN` 与访问域名不一致 → Cookie `Secure`/Origin 校验失败；改成实际域名                                                                 |
| 登录报"请求来源不被信任"                          | 同上：`PUBLIC_ORIGIN` 必填且与实际访问 Origin 完全一致（含协议）                                                                                 |
| 迁移失败                                          | 报错已回滚到迁移前；修 SQL 后重跑 `migrate.sh`；旧版本 API 仍可服务                                                                              |
| `迁移前检查失败：当前 PostgreSQL 18.x，基准是 16` | 非基准版本未放行：跑 `migrate.sh --verify`（需要 `CREATEDB`），通过后写 `/opt/botc/.pg-baseline-exception`；仍不通过改走 §10.3 的 PG16           |
| `--verify` 建临时库失败                           | `ALTER ROLE botc CREATEDB;` 后重试；或临时用超级用户跑，验证完收回权限                                                                           |
| `--verify` 端口占用                               | `BOTC_VERIFY_PORT=18095 sudo -E bash .../migrate.sh --verify`                                                                                    |
| 磁盘满                                            | `journalctl --vacuum-size=200M`、清理 `/var/backups/botc`、`pnpm store prune`                                                                    |
| 构建 OOM（`Killed`）                              | 加 swap（§1.2）、停掉并发任务、`NODE_OPTIONS=--max-old-space-size=1024 pnpm build`                                                               |
| `bootstrap.sh` 建库失败                           | 容器路径看 `docker ps` 的 PG 容器名与超级用户；TCP 路径确认 `psql` 已装、超级用户有 CREATEROLE/CREATEDB、端口正确                                |
| `bootstrap.sh` 提示口令不合法                     | 口令只允许 `A-Za-z0-9._~-`（≥12 位）；含 `@ : / ? # %` 请改安全字符或改用 `--db-mode url` 自备连接串                                             |

## 14. 已知限制与未验证项

- **未在真实服务器执行**：套件在沙箱（Debian 13 + Node 22 + 真实 PostgreSQL **18.7**）完成了 `bootstrap.sh` 建库→构建→迁移→`/healthz`（预演模式，超级用户 TCP + 宿主 psql）、依赖安装、`--verify` 独立库验证、静态同步、备份与 `--drill` 恢复演练、快照/回滚产物恢复、`bash -n`/`shellcheck`/`systemd-analyze verify`；**systemd 单元未在真机启动过**、`1Panel` 站点/证书/两层反代 WebSocket 未实测、**PG16 原生安装路径（§10.3）未执行过**、**bootstrap 的 1Panel 容器建库分支（docker exec）未实测**（沙箱无 docker），需在服务器逐条跑 §6 验收。
- 生产库若最终用 18.7：它是**非基准版本**，需在发布记录里标注"升级前备份 + 重跑 `--verify`"；PG 18.x 小版本升级后放行记录按主版本仍然匹配，但语义上应重新验证。
- 静态资源同步是"先 assets 后 index.html + 清理旧 hash"，不是原子切换；发布瞬间可能有个别用户拿到旧 index 指向已删除的 asset（刷新即恢复）。
- 单实例、重启有 2–10 秒不可用（`TimeoutStopSec=30`，优雅关闭）；不做蓝绿/多实例。
- 回滚只回构建产物；源码要一起回需重新 `upgrade.sh`。
- 备份保留在本机目录，异地复制需自行配 rsync/对象存储；未内置异地校验。
- 1Panel 的 OpenResty 容器挂载路径随版本可能不同，`WEB_ROOT` 需按 §5.4 实测确认。
- `--drill` 与 `--verify` 都需要 `botc` 角色具备 `CREATEDB`；生产默认未授予。
