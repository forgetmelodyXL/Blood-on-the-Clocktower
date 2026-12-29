# R1 Linux 生产部署（运维总纲）

> 目标环境：Ubuntu 22.04，2 vCPU / 4GB / 20GB+，Docker + Docker Compose，**1Panel 面板管理**，境内机房、域名已备案。
> 入口约束：**容器绝不监听 80/443**；唯一入口是 `127.0.0.1:8080`（web 容器内 nginx），公网 80/443 与 TLS 由 1Panel 反代负责。
> 构建与首次部署步骤见 [服务器本地构建部署](computer:///workspace/docs/R1-服务器本地构建部署.md)；验收见 [线上验收清单](computer:///workspace/docs/R1-线上验收清单.md)；跨平台约定见 [环境与部署约定](computer:///workspace/docs/R1-环境与部署约定.md)。

## 0. 阅读须知

- 本文覆盖**运维侧**：编排语义、配置、迁移、备份恢复、升级回滚、资源、监控、Postgres、安全、排障。
- 首次安装/构建/1Panel 反代字段：见构建部署文档，本文不重复。
- **未在真实服务器执行过**：产出环境无 Docker。已做静态校验与脚本失败路径实跑，未验证项见 §13。

---

## 1. 拓扑与端口

```
Internet ──(80/443, TLS)──► 1Panel/OpenResty ──(127.0.0.1:8080)──► web(nginx)
                                                                     ├─ /           静态 + SPA 回退
                                                                     ├─ /api/*      → api:3000
                                                                     └─ /socket.io/ → api:3000（Upgrade）
                                                                                      api ──► postgres:5432
```

| 服务       | 镜像                                                  | 宿主机端口       | 内网            | 卷       | 资源上限        |
| ---------- | ----------------------------------------------------- | ---------------- | --------------- | -------- | --------------- |
| `web`      | 本地构建 `botc-web:<tag>`（nginx:1.27-alpine + dist） | `127.0.0.1:8080` | `edge`          | 无       | 128MB / 0.5 核  |
| `api`      | 本地构建 `botc-api:<tag>`                             | 无               | `edge` + `data` | 无       | 768MB / 1.0 核  |
| `postgres` | `postgres:16-alpine`                                  | 无               | `data`          | `pgdata` | 1200MB / 1.0 核 |

- 网络两段：`edge`（web↔api）与 `data`（api↔postgres），web 无法直连数据库。
- 公网只有 22/80/443，且 80/443 属于 1Panel；8080 仅 loopback，**不要在安全组或 1Panel 防火墙放行**。
- 证书、HSTS 在 1Panel 层；CSP、X-Frame-Options 等在容器 nginx 层（`infra/nginx/default.conf.template`）。

---

## 2. 服务器准备

仅首次执行（详见构建部署文档 §2）：

```bash
sudo timedatectl set-timezone Asia/Shanghai
# 2GB swap：4GB 机器本地 docker build 的兜底
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-botc.conf && sudo sysctl --system

sudo mkdir -p /srv/botc/backup && sudo chown -R "$USER":"$USER" /srv/botc
```

Docker 已在位时只需确认版本：`docker --version`（≥26）、`docker compose version`（≥v2.24）。

### 2.1 备案与合规（已确认：境内、已备案）

| 项         | 状态                               | 部署侧动作                                                           |
| ---------- | ---------------------------------- | -------------------------------------------------------------------- |
| 服务器位置 | 境内机房                           | 1Panel 防火墙 + 云安全组放行 80/443                                  |
| 域名       | 已 ICP 备案且在有效期              | 反代域名与备案域名一致                                               |
| 备案展示   | **页脚必须展示备案号并链接工信部** | `ICP_NUMBER` 进 `.env` → API 运行时经 `/api/config` 下发 → 验收项 10 |
| 主体一致性 | 域名持有者＝备案主体＝页面主办单位 | 换机房/云厂商属"接入备案变更"，未变更前不切流量                      |

境内机房对 80/443 的影响：ACME 校验由 **1Panel** 发起，要求 80 入站可达且**未处于云厂商"未备案拦截"状态**；若域名已接 CDN/WAF，首次申请证书要先切回源站（灰云）。容器侧不参与证书流程。

---

## 3. 配置

```bash
sudo infra/scripts/init-env.sh     # 生成 .env（600），随机 PG_PASSWORD / SESSION_SECRET
sudo -e /srv/botc/.env             # 填 4 项必填 + API_TAG
```

| 变量                                                                                            | 必填 | 说明                                                                   |
| ----------------------------------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------- |
| `PUBLIC_ORIGIN`                                                                                 | 是   | 对外地址，如 `https://botc.example.com`（带协议、不带结尾斜杠）        |
| `APP_ORIGIN`                                                                                    | 是   | Origin 校验白名单，通常与 `PUBLIC_ORIGIN` 相同；多域名逗号分隔         |
| `PG_PASSWORD`                                                                                   | 是   | 32 字节 hex；含 `@ : / ? # %` 会破坏 `DATABASE_URL`                    |
| `SESSION_SECRET`                                                                                | 是   | 会话签名                                                               |
| `ICP_NUMBER`                                                                                    | 是   | 备案号（页脚展示，备案后强制），如 `京ICP备12345678号`；API 运行时下发 |
| `ICP_POLICE_NUMBER`                                                                             | 否   | 公安联网备案号；未备案可留空                                           |
| `API_TAG`                                                                                       | 是   | 当前发布 tag；由 `deploy.sh` 成功后写入，禁止 latest                   |
| `PREV_API_TAG`                                                                                  | 否   | 上一版本，`rollback.sh` 默认目标                                       |
| `WEB_BIND` / `WEB_PORT`                                                                         | 否   | 默认 `127.0.0.1` / `8080`；**不要改成 0.0.0.0**                        |
| `API_IMAGE` / `WEB_IMAGE`                                                                       | 否   | 镜像命名空间，仅作本地 tag，不推送不拉取                               |
| `TZ` / `LOG_LEVEL` / `MAX_ROOMS` / `MAX_SEATS` / `DATA_RETENTION_DAYS` / `ALLOW_GLOBAL_SCRIPTS` | 否   | 应用参数                                                               |
| `IMAGE_HOST_ALLOWLIST`                                                                          | 否   | 逗号分隔，API 校验收链图                                               |
| `CSP_IMG_SRC`                                                                                   | 否   | 空格分隔，注入容器 nginx 的 CSP；**必须与上一项同步**                  |
| `NPM_REGISTRY`                                                                                  | 否   | 构建期 npm 源，默认 npmmirror                                          |
| `BACKUP_DIR` / `BACKUP_KEEP_DAYS`                                                               | 否   | 默认 `/srv/botc/backup` / 14 天                                        |

密钥轮换（怀疑泄露时）：

```bash
docker compose -f infra/compose.yml --env-file .env exec -T postgres \
  psql -U botc -d postgres -c "ALTER USER botc WITH PASSWORD '新的hex口令';"
sudo -e .env      # 更新 PG_PASSWORD
docker compose -f infra/compose.yml --env-file .env up -d api web
```

---

## 4. 编排语义（为什么这样拆）

| 决策                                      | 理由                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------- |
| 入口只留 web 容器一个 loopback 端口       | 面板侧只需一条反代规则；静态与接口同源，无 CORS/多入口                       |
| web 容器内用 nginx 做静态 + 反代          | 不占 80/443；SPA 回退与 WebSocket 头写在同一份模板里                         |
| api 不发布任何宿主机端口                  | 只被同网络 web 访问；排障用 `compose exec`                                   |
| 前端产物打进 web 镜像                     | 镜像即产物，前后端同 tag 发布与回滚，避免手工放文件造成漂移                  |
| 无 `backup` 容器                          | 备份走宿主机 cron + `compose exec`，落盘 `/srv/botc/backup` 便于面板异地拷贝 |
| `mem_limit` 而非 swarm `deploy.resources` | 单机 compose 行为直观，`docker stats` 可直接核对                             |
| 所有服务 `logging: json-file` 限额        | 20GB 盘上不限额会被日志写满                                                  |

---

## 5. 迁移执行策略

| 项       | 约定                                                                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 谁执行   | 只有 `deploy.sh` → `migrate.sh`；一次性容器 `node dist/migrate.js`，不随 api 启动自动迁移（崩溃循环会反复迁移）                                                                                                    |
| 变更类型 | 只做 expand：加表、加可空列、加索引；重命名/删除拆两个版本                                                                                                                                                         |
| 幂等     | 重复执行无副作用，失败可重跑                                                                                                                                                                                       |
| 锁影响   | 迁移在事务内，大表加索引会短暂锁写；R1 数据量 <1GB 可接受                                                                                                                                                          |
| 回滚     | 不支持自动回退，靠"旧版本能读新库"保证                                                                                                                                                                             |
| 查版本   | `docker compose -f infra/compose.yml --env-file .env exec -T postgres psql -U botc -d botc -c 'select * from drizzle.__drizzle_migrations order by created_at desc limit 5;'`（表名以实际 ORM 为准，首次部署核对） |

失败处置：脚本中止 → 镜像未切换、旧版本继续服务 → 修脚本重跑；不要手工改迁移表跳过。

---

## 6. 备份与恢复

### 6.1 策略

| 项        | 约定                                                                                         |
| --------- | -------------------------------------------------------------------------------------------- |
| 方式      | `pg_dump -Fc` + `pg_dumpall --globals-only` + `.sha256`                                      |
| 频率      | 每日 03:10 + 每次发布前自动 + 恢复/大改动前手动                                              |
| 保留      | 14 天（`BACKUP_KEEP_DAYS`）                                                                  |
| 自校验    | 备份后立即 `pg_restore --list`                                                               |
| 异地      | 由 1Panel「计划任务 → 备份目录」把 `/srv/botc/backup` 同步到面板备份存储（03:40，保留 7 份） |
| RPO / RTO | RPO 24h；RTO 约 5~15 分钟                                                                    |

### 6.2 常用命令

```bash
sudo infra/scripts/backup.sh                       # 日常/手动
sudo infra/scripts/backup.sh --label pre-upgrade
sudo infra/scripts/restore.sh <dump> --drill       # 演练：灌临时库、校验、自动删除
sudo infra/scripts/restore.sh <dump> --prod        # 破坏性：停 api → 重建库 → 恢复 → 启 api
```

生产恢复影响：库回到备份时点，之后的对局数据丢失；api 停机 1~3 分钟；客户端需刷新。

### 6.3 与 1Panel 自带备份并存

- 数据库**只认 `pg_dump`**；不要用面板备份 `pgdata` 卷当数据库备份（热备不一致，恢复起不来）。
- 时间错开：我们 03:10，面板 03:40。
- 恢复优先级：业务数据 ← `restore.sh`；面板备份只用于整机/配置回滚。

---

## 7. 升级与回滚

### 7.1 日常发布

```bash
cd /srv/botc
sudo infra/scripts/deploy.sh <新 tag>
```

顺序：config 校验 → 磁盘/内存检查 → 发布前备份 → **本地 build api+web** → 迁移 → `up --wait` → `127.0.0.1:8080/healthz` 校验 → 写回 tag。失败自动回滚镜像。

在线影响：api/web 重建导致连接断开，客户端 Socket.IO 自动重连 + 事件回放，预期 3~5 秒；建议避开对局时段。

### 7.2 回滚

| 情形                        | 动作                                                                         |
| --------------------------- | ---------------------------------------------------------------------------- |
| 部署时起不来 / healthz 不通 | `deploy.sh` 已自动回滚到 `PREV_API_TAG`（前提：本机仍有该 tag 镜像）         |
| 上线后功能缺陷、数据正常    | `sudo infra/scripts/rollback.sh`（或指定 tag）                               |
| 数据被写坏                  | 先回滚止血，再评估 `restore.sh --prod`                                       |
| 旧 tag 镜像已被清理         | `git checkout <旧 commit>` → `deploy.sh <旧 tag>` 重新构建（源码在服务器上） |

`rollback.sh` 不跑迁移（语义是"旧代码 + 现有库"），会把当前 tag 记到 `PREV_API_TAG`。

### 7.3 镜像保留

```bash
sudo docker image ls | grep -E 'botc-api|botc-web'   # 保留当前 + PREV 两个 tag
sudo docker image prune -f                            # 只清悬空镜像（安全）
```

留最近 3 个源码包在 `/srv/botc/releases/`，用于离线重建。

---

## 8. 资源、日志与监控

| 服务     | 内存上限 | CPU 上限 |
| -------- | -------- | -------- |
| web      | 128m     | 0.5      |
| api      | 768m     | 1.0      |
| postgres | 1200m    | 1.0      |

- 合计约 2.1GB，配合 2GB swap，4GB 机器可稳定运行；超标先查泄漏（`docker stats`），不要直接调大上限。
- 升级 4C8G（R2 语音前）：停机改规格 → `docker compose up -d` → 按预算上调 `mem_limit`（api 1536m / pg 2560m），数据在 `pgdata` 卷。

| 日志         | 配置                                                 |
| ------------ | ---------------------------------------------------- |
| 容器日志     | `json-file` 10MB × 3（每服务约 30MB）                |
| web 访问日志 | 容器内 nginx stdout，同上轮转                        |
| 宿主机日志   | `/var/log/botc-*.log` 由 logrotate 每周 4 份         |
| 查看         | `compose logs --since 1h api`、`compose logs -f web` |

| 指标     | 采集                                                     | 阈值                  | 动作                               |
| -------- | -------------------------------------------------------- | --------------------- | ---------------------------------- |
| 服务存活 | 外部 uptime 打 `https://<域名>/healthz`                  | 连续 2 次失败         | 查 `compose ps`、1Panel 反代与证书 |
| 容器健康 | `healthcheck.sh` cron（默认打 `127.0.0.1:8080/healthz`） | 任一 unhealthy        | `compose logs`                     |
| 磁盘     | 同上                                                     | >80% 告警 / >90% 失败 | 清旧镜像/旧备份                    |
| 内存     | 同上（MemAvailable）                                     | <250MB                | `docker stats` 排查                |
| 业务延迟 | `/metrics`（后续接入）                                   | p95 >200ms            | 对照验收标准                       |
| 5xx      | 1Panel 站点访问日志                                      | >1% 持续 5 分钟       | 查 api 日志                        |

`/metrics` 本期只要求端点存在，不部署 Prometheus/Grafana（2C4G 预算）。

2C4G 验收：50 局纯文字并发下命令 p95 <200ms、内存无持续增长（观察 30 分钟）、无 OOM（`dmesg | grep -i oom`）。

cron（`sudo crontab -e`）：

```cron
10 3 * * * /srv/botc/infra/scripts/backup.sh >> /var/log/botc-backup.log 2>&1
*/5 * * * * /srv/botc/infra/scripts/healthcheck.sh >> /var/log/botc-health.log 2>&1
```

---

## 9. Postgres 运维

| 项       | 值 / 做法                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 版本     | `postgres:16-alpine`，R1 不做大版本升级                                                                                                                                         |
| 参数     | `shared_buffers=256MB`、`max_connections=50`、`effective_cache_size=768MB`、`work_mem=8MB`、`maintenance_work_mem=64MB`、`wal_compression=on`、`log_min_duration_statement=500` |
| 连接预算 | api 池 10~20 + 运维 2~3 + 迁移 1；不够先查泄漏（`pg_stat_activity`），别直接调大 `max_connections`                                                                              |
| 容量     | `select pg_size_pretty(pg_database_size('botc'));`                                                                                                                              |
| 膨胀     | `select relname,n_live_tup,n_dead_tup from pg_stat_user_tables order by n_dead_tup desc limit 10;` 异常时 `VACUUM (ANALYZE) 表`                                                 |
| 长事务   | `select pid,state,now()-query_start dur,left(query,80) from pg_stat_activity where state<>'idle' order by dur desc limit 10;`                                                   |
| 保留策略 | events 90 天 / chats 30 天由应用任务清理，运维每月核对                                                                                                                          |
| 慢查询   | 容器日志 `duration: >500ms`                                                                                                                                                     |
| 数据目录 | `/var/lib/postgresql/data/pgdata`（PGDATA 子目录）                                                                                                                              |

---

## 10. 安全加固

| 面       | 措施                                                                                         | 状态                            |
| -------- | -------------------------------------------------------------------------------------------- | ------------------------------- |
| 端口     | 仅 22/80/443（1Panel 持有）；8080 只 loopback，不放进任何防火墙                              | compose + 面板                  |
| SSH      | 禁密码、禁 root 直登、尽量限来源 IP                                                          | 手工                            |
| 密钥     | `.env` 600、随机 hex、不进 git/镜像                                                          | `init-env.sh` + `.dockerignore` |
| 容器     | api 非 root + `read_only` + `tmpfs /tmp` + `cap_drop: ALL` + `no-new-privileges`；web 无特权 | compose                         |
| 镜像     | 本地构建，基础镜像相对固定；建议定期 `docker scout/trivy` 自查                               | 待接入                          |
| 应用限流 | 房间码错误、聊天 5 条/5 秒（应用层）                                                         | 产品侧                          |
| 代理限流 | 依赖 1Panel/OpenResty 侧限流规则（可选）                                                     | 面板配置                        |
| 传输     | 面板层 HTTPS/WSS + HSTS；容器层 CSP、X-Frame-Options、Referrer-Policy                        | 面板 + 模板                     |
| 备案展示 | 页脚备案号 + 工信部链接                                                                      | 前端 + 验收项 10                |
| 备份     | 目录 700 / 文件 600（含口令哈希）                                                            | `backup.sh`                     |

---

## 11. 故障排查

| 症状                      | 判断                                | 处理                                                                 |
| ------------------------- | ----------------------------------- | -------------------------------------------------------------------- |
| 公网 502/504              | 面板到 8080 不通，或 web 容器不健康 | `curl 127.0.0.1:8080/healthz`；`compose ps`；`compose logs web`      |
| 本机 8080 不通            | web 未起来 / 端口被别的进程占       | `ss -ltnp \| grep 8080`；`compose logs --tail 100 web`               |
| 静态页正常但接口 502      | api 不健康                          | `compose logs api`；查 `DATABASE_URL`、`PG_PASSWORD`                 |
| WebSocket 握手失败/频繁断 | 面板反代未开 WebSocket 或超时太短   | 面板反代开启 WS，读超时 300s；确认容器模板 `Upgrade/Connection` 生效 |
| 证书申请失败              | 面板报 ACME 错误                    | 查 DNS、80 入站、备案拦截页、CDN 是否灰云                            |
| api 反复重启              | 环境变量缺失或连不上库              | `compose logs api`；核对口令与连接串字符集                           |
| 构建 OOM / 卡住           | 4GB 内存不足                        | 先 `compose stop api`，确认 swap 生效；见构建部署文档 §4             |
| 迁移卡住                  | 锁等待                              | 查 `pg_stat_activity`；`compose restart api` 释放连接后重跑          |
| 磁盘满                    | 镜像/日志/备份累积                  | `docker system df`；`docker image prune -f`；清旧备份                |
| 时间差 8 小时             | 容器无 TZ                           | 确认 compose 注入 `TZ`；代码不依赖系统时区                           |
| 页脚无备案号              | 环境变量没传或 API 未重启           | 检查 `.env` 的 `ICP_NUMBER`，重启 api 容器（无需重新 build 前端）    |

---

## 12. 已知限制

1. **单机无 HA**：宕机即不可用，恢复靠重启与备份。
2. **RPO 24h**：仅每日全量，未做 WAL 归档；异地副本依赖 1Panel 备份目录。
3. **不可水平扩展**：无 Redis、Actor 在单进程内存，只能纵向升级。
4. **迁移不支持自动回滚**：靠 expand/contract 保证旧版本可读新库。
5. **镜像只在本机**：无 registry，回滚依赖本机旧 tag 镜像或旧源码重建；换服务器需重新构建。
6. **构建在服务器上做**：构建期间会占用 CPU/内存，建议低峰发布。
7. **备案为人工维护**：页脚文案、主体/域名/接入商变更需同步；换云厂商属接入备案变更。
8. **语音（R2）不在本期**：届时新增 livekit 服务与 UDP 端口，并升级 4C8G、调整反代规则。

---

## 13. 验证状态

| 已完成的静态/本地验证 | 结果                                                   |
| --------------------- | ------------------------------------------------------ |
| `compose.yml`         | Compose v2.29.7 `config` 通过，端口仅 `127.0.0.1:8080` |
| 全部 `.sh`            | `bash -n` 通过；缺 docker/缺参数/缺镜像等失败路径实跑  |
| `init-env.sh`         | 生成 600 `.env`、随机 hex 密钥                         |
| `preflight.sh`        | 无 Docker 机器上正确 FAIL/WARN 并退出 1                |
| `healthcheck.sh`      | 不可达 URL 时输出单行摘要并退出 1                      |

| 未验证（必须有 Docker + 1Panel）                                         |
| ------------------------------------------------------------------------ |
| api/web 镜像构建、nginx 模板渲染（`envsubst` + `NGINX_ENVSUBST_FILTER`） |
| `/api`、`/socket.io` 经容器 nginx 与面板反代两层转发的实际表现           |
| 1Panel 反代字段、证书签发与续期、防火墙规则                              |
| 迁移/备份/恢复端到端、`mem_limit` 与日志轮转实测                         |

逐项命令见 [线上验收清单](computer:///workspace/docs/R1-线上验收清单.md)。
