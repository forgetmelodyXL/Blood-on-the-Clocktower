# 染·钟楼谜团 离线 Docker 包（976af28）

适用：用户自有 Linux x86_64 服务器 + Docker Compose + 1Panel 反代。  
本包只包含**已构建好的镜像**，服务器不需要 Node、pnpm、源码，也不需要联网拉镜像。

| 项 | 值 |
| --- | --- |
| 源码 commit | `976af285b149e7484cdd1d49f10c10c179e00869`（short `976af28`） |
| 业务镜像 tag | `976af28`（`botc-api:976af28` / `botc-web:976af28`，linux/amd64） |
| 数据库镜像 | `postgres:16-alpine`（linux/amd64） |
| 入口 | `127.0.0.1:8080`（web 容器内 nginx） |
| 公网 | 1Panel 反代 HTTPS，容器不监听 80/443 |

## 1. 包内容

```
botc-docker-976af28/
├── README.md                       # 本文件
├── SHA256SUMS                      # 所有文件校验和（在包根目录执行 sha256sum -c SHA256SUMS）
├── .env.production.example         # 生产变量模板（API_TAG 已预填 976af28）
├── images/
│   └── botc-images-976af28.tar     # docker save：api + web + postgres（linux/amd64）
├── infra/
│   ├── compose.yml                 # 离线编排（无 build，pull_policy: never）
│   └── scripts/
│       ├── install-offline.sh      # 首次安装：校验 → load → 迁移 → 启动 → 健康检查
│       ├── start.sh                # 日常启动/重启
│       ├── migrate.sh              # 迁移（node dist/migrate.js）
│       ├── backup.sh               # pg_dump 备份 + sha256 + 保留期
│       ├── restore.sh              # 恢复（默认临时库演练）
│       ├── rollback.sh             # 镜像回滚到本机旧 tag
│       ├── healthcheck.sh          # 巡检（可挂 cron）
│       ├── preflight.sh            # 上线前体检
│       ├── init-env.sh             # 生成 .env（随机密钥）
│       ├── smoke-offline.sh        # 冒烟：健康检查/注册/建房/日志
│       └── lib.sh
├── 1panel/
│   └── reverse-proxy.conf          # 1Panel 反代 location 配置
├── nginx/
│   └── botc-https.conf.example     # 不用 1Panel 时的独立 nginx HTTPS 示例
└── smoke/
    └── smoke.log                   # 本包构建时的冒烟证据
```

## 2. 服务器要求

- Linux **x86_64（amd64）**；本包镜像不能在 ARM64（鲲鹏、Ampere 等）上运行。
- Docker Engine **26+**，Docker Compose **v2.24+**（需要 `up --wait`、`mem_limit`）。
- 最低 2 vCPU / 4GB 内存 / 20GB 可用磁盘；语音上线前再升级 4C8G。
- 1Panel 已安装并持有 80/443；域名已备案并解析到服务器。
- 不需要服务器安装 Node、pnpm，也不需要访问 npm/Docker Hub。

## 3. 首次安装

### 3.1 解压

```bash
sudo mkdir -p /srv/botc
sudo tar xzf botc-docker-976af28.tar.gz -C /srv/botc --strip-components=1
cd /srv/botc
sudo chmod +x infra/scripts/*.sh
```

> 解压后确认 `infra/compose.yml`、`images/*.tar`、`.env.production.example` 在同一层。
> 不要用 `docker compose down -v`，那会删除数据库卷 `botc_pgdata`。

### 3.2 生成并填写 .env

```bash
sudo infra/scripts/init-env.sh          # 生成 .env（600），随机 PG_PASSWORD / SESSION_SECRET
sudo -e .env
```

必须人工填写：

| 变量 | 示例 | 说明 |
| --- | --- | --- |
| `PUBLIC_ORIGIN` | `https://botc.example.com` | 带协议、不带结尾斜杠；用于 Origin 校验 |
| `APP_ORIGIN` | `https://botc.example.com` | 通常同上；多个域名用逗号分隔 |
| `ICP_NUMBER` | `京ICP备12345678号` | 备案号，API 运行时下发到页脚 |
| `API_TAG` | `976af28` | 包内已预填，不要改成 `latest` |
| `PG_PASSWORD` / `SESSION_SECRET` | 脚本已随机生成 | 除非轮换，不要手改 |

可选：`ICP_POLICE_NUMBER`（公安联网备案号）、`AUTH_REGISTRATION_MODE`（默认 `open`）、
`MAX_ROOMS` 等应用参数。生产保持 `ENABLE_TEST_BOTS=false`。

### 3.3 一键安装

```bash
sudo infra/scripts/install-offline.sh
```

脚本顺序：

1. 校验 `SHA256SUMS`（镜像 tar 较大，需要几十秒）；
2. `docker load` 导入 api / web / postgres 三个镜像，并检查均为 `linux/amd64`；
3. 检查 `.env` 必填项、`compose config -q`；
4. `migrate.sh` 执行数据库迁移；
5. `compose up -d --wait` 启动三容器，等待健康检查；
6. 请求 `http://127.0.0.1:8080/healthz`（web nginx → api → postgres 全链路）。

成功后会打印：

```
[时间] 安装完成：976af28
[时间]   本机入口：http://127.0.0.1:8080/healthz
[时间]   外部地址：https://botc.example.com（需 1Panel 反代已指向 127.0.0.1:8080）
```

### 3.4 1Panel 建站与反代

1. **网站 → 创建网站**：域名填备案域名，运行环境选“静态网站”（不需要 PHP/Node）。
2. **HTTPS**：申请 Let's Encrypt 证书，打开强制 HTTPS 与自动续期。
3. **反向代理 → 创建**：
   - 名称：`botc`
   - 目标 URL：`http://127.0.0.1:8080`
   - 发送域名：`$host`
4. 若 WebSocket 不通，把包内 `1panel/reverse-proxy.conf` 的 `location ^~ / { ... }`
   合并进该站点“配置文件”的 HTTPS `server {}`（保留 1Panel 生成的证书行）。
5. 防火墙/安全组只放行 **22 / 80 / 443**；**不要放行 8080**。8080 只绑 `127.0.0.1`。

不用 1Panel 时，参考 `nginx/botc-https.conf.example`（替换域名与证书路径）。

## 4. 验收

```bash
# 容器内入口（不经过面板）
curl -fsS http://127.0.0.1:8080/healthz && echo OK

# 经过 1Panel（验证 TLS、反代、WebSocket 升级）
curl -fsS https://botc.example.com/healthz && echo OK
curl -sI https://botc.example.com | grep -iE 'strict-transport|content-security|x-frame'

# 容器与资源
sudo docker compose -f infra/compose.yml --env-file .env ps
sudo docker stats --no-stream
sudo infra/scripts/healthcheck.sh
```

浏览器验收：注册账号 → 建房 → 第二浏览器加入 → 发牌 → 夜晚/白天 → 公聊 → 投票 →
刷新后回到原座位；房间页页脚能看到备案号。

## 5. 日常运维

```bash
cd /srv/botc
sudo infra/scripts/start.sh                 # 启动/重启（不迁移）
sudo docker compose -f infra/compose.yml --env-file .env ps
sudo docker compose -f infra/compose.yml --env-file .env logs -f --tail=100 api web
sudo docker compose -f infra/compose.yml --env-file .env restart api
```

日志已按 `json-file` 限制为单文件 10MB × 3，不会写满磁盘。

建议 cron（root）：

```cron
# 每天 03:10 备份
10 3 * * * /srv/botc/infra/scripts/backup.sh >> /var/log/botc-backup.log 2>&1
# 每 5 分钟巡检；退出码非 0 时由外部监控/邮件告警
*/5 * * * * /srv/botc/infra/scripts/healthcheck.sh >> /var/log/botc-health.log 2>&1
```

## 6. 备份与恢复

### 6.1 备份

```bash
sudo infra/scripts/backup.sh --label manual-$(date +%F)
```

- `pg_dump -Fc` 事务一致快照，不停止数据库；
- 输出 `/srv/botc/backup/botc-<UTC时间>.dump` + `.sha256` + `globals-*.sql`；
- 自动用 `pg_restore --list` 验证归档可读，异常偏小直接判失败；
- 默认保留 14 天（`BACKUP_KEEP_DAYS`）；
- 建议 rsync 到异地：`rsync -av /srv/botc/backup/ <备份机>:/backup/botc/`。

### 6.2 恢复演练（不碰生产库）

```bash
sudo infra/scripts/restore.sh /srv/botc/backup/botc-YYYYMMDDTHHMMSSZ.dump
```

脚本会建临时库、灌入、检查表数 ≥5，然后自动删除临时库。**没演练过的备份等于没有备份。**

### 6.3 生产恢复（破坏性）

```bash
sudo infra/scripts/restore.sh /srv/botc/backup/<file>.dump --prod
```

影响：当前库被替换为备份时点数据，备份点之后的对局全部丢失；api 停机约 1–3 分钟，
客户端需刷新。脚本会要求输入 `RESTORE-PROD`，并先自动做一次 `pre-restore` 备份。

## 7. 升级与回滚

### 7.1 升级（离线包）

```bash
# 1) 备份
sudo infra/scripts/backup.sh --label pre-upgrade-<newtag>

# 2) 导入新包镜像（旧 tag 不要删，回滚要用）
sudo docker load -i /path/to/new/images/botc-images-<newtag>.tar

# 3) 改 .env：PREV_API_TAG=976af28，API_TAG=<newtag>；如脚本也有更新，覆盖 infra/（保留 .env）
sudo -e .env

# 4) 迁移 → 启动 → 验收
sudo infra/scripts/migrate.sh --tag <newtag>
sudo infra/scripts/start.sh
curl -fsS http://127.0.0.1:8080/healthz
```

### 7.2 回滚（镜像层）

```bash
sudo infra/scripts/rollback.sh 976af28
```

- 只回滚 api/web 镜像，**不会回滚数据库**；
- 旧 tag 镜像必须还在本机（`docker image ls` 可查）；
- 迁移采用“只做向后兼容变更”策略；若本次迁移含破坏性变更，回滚代码后仍需按发布说明
  用备份恢复数据（见 §6.3）。

## 8. 数据库迁移

- 入口固定：`node dist/migrate.js`（一次性容器，跑完即退），由 `infra/scripts/migrate.sh` 调用；
- api 启动时也会幂等执行一次迁移，但发布流程仍要求显式先跑 `migrate.sh`，失败就不启动新镜像；
- 迁移按文件名顺序执行，记录在 `schema_migrations`，用 advisory lock 防并发；
- **只向前、不自动回退**：升级前必须备份；破坏性变更需要在发布说明中单独写恢复路径；
- Postgres 数据在命名卷 `botc_pgdata`，不要用 `down -v`。

## 9. 已知限制与风险

1. **架构**：镜像仅 `linux/amd64`。ARM64 服务器无法运行，需要重新构建。
2. **端口**：只允许 `127.0.0.1:8080`；公网 80/443 归 1Panel。不要改 `WEB_BIND=0.0.0.0`，
   也不要在安全组放行 8080。
3. **未在用户服务器实测**：镜像在 GitHub Actions `ubuntu-latest`（amd64）构建并完成
   compose 冒烟；1Panel 的实际反代/证书/WebSocket 两跳链路需按 §4 在目标服务器验收。
4. **限流按代理 IP**：当前业务代码未开启 Fastify `trustProxy`，1Panel → web → api 后
   `request.ip` 是 web 容器地址，注册/登录/房间列表限流会变成全站共享额度。R1 小流量可用；
   放量前需在全栈侧改为只信任 web 容器网段的 `trustProxy`（属业务代码变更，不在本包范围）。
5. **迁移不可回退**：见 §8；回滚镜像不等于回滚数据。
6. **离线包体积**：镜像 tar 未压缩（外层 tar.gz 只做打包压缩），`docker load` 前需保证
   `/var/lib/docker` 所在分区有足够空间。
7. **测试机器人**：生产 `ENABLE_TEST_BOTS=false`；改成 `true` 会暴露“测试房间/补机器人”，
   仅用于演练。
8. **R1 范围**：无语音；语音为 R2，需要重新评估镜像、端口与资源。
9. **密钥**：`.env` 含数据库口令，保持 600；泄露后按 `PG_PASSWORD` 轮换流程处理
   （改数据库口令 → 改 `.env` → 重启 api/web）。

## 10. 故障排查

| 现象 | 先看 | 处理 |
| --- | --- | --- |
| `install-offline.sh` 报 SHA256 失败 | 传输是否中断 | 重新上传/解压，勿改包内文件 |
| `up --wait` 卡在 api unhealthy | `compose logs api` | 多为 `.env` 的 `PUBLIC_ORIGIN`/口令错误；迁移失败也会导致退出 |
| `/healthz` 502 | `compose logs web api` | api 未就绪或 DATABASE_URL 拼错（口令含特殊字符） |
| 页面能开但接口 403 | `.env` 的 `PUBLIC_ORIGIN`/`APP_ORIGIN` | 与实际访问域名不一致；改完重启 api |
| WebSocket 连不上 | 1Panel 反代配置 | 必须透传 `Upgrade`/`Connection`，见 `1panel/reverse-proxy.conf` |
| 磁盘满 | `df -h` / `docker system df` | 清理旧镜像 tag 前先确认不是回滚目标；日志已限额 |
| 忘记数据库口令 | `.env` | 里面就是当前口令；不要删卷重来 |

## 11. 校验

```bash
cd /srv/botc
sha256sum -c SHA256SUMS
```

本包的镜像清单、构建时间与冒烟结果见 `smoke/smoke.log`。
