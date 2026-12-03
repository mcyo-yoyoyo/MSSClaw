# 内网生产部署（给业务 + IT）

> **业务同学只需把本文件 + 代码仓库发给 IT。**  
> 登录用户**不用**配置 API 地址；系统自动连当前网站下的 `/api`。

---

## 一、业务同学交给 IT 的输入（填好再发）

| 需要你提供 | 示例 | 说明 |
|------------|------|------|
| ① 代码 | 本仓库最新版（含 `deploy/` 目录） | Git 地址或打包 zip |
| ② 访问地址 | `https://claw.公司域名.com` 或 `http://192.168.x.x` | 同事浏览器打开的地址 |
| ③ 服务器 | Windows 内网应用服务器 | 托管前端与 Nest API。开启网页脚本或 Agent 时另配 Linux 执行环境，可在同一物理机内。 |
| ④（可选）HTTPS 证书 | 公司域名证书 | 没有可先用内网 HTTP |

你本人**不用**再告诉同事去填「API 地址」。

部署完成后，用两台电脑验收：A 上传案例附件 → B 刷新能看到，即成功。

---

## 二、IT 要装什么（一句话）

**同一台（或同域名）机器上：静态前端 + Nest 后台 + Nginx 把 `/api` 转到后台。**

```
同事浏览器
  → 你们的内网地址（Nginx）
       ├─ /        → 前端静态文件（apps/web/dist）
       └─ /api/    → Nest 后台（默认本机 :3000）
```

不要只部署前端静态页（否则多用户附件仍不通）。  
不要用 Vercel / GitHub Pages 当公司正式多用户环境。

<a id="windows-skill"></a>

### Windows 内网部署网页 Skill

Windows 继续托管 Nginx 或 IIS、前端静态文件和 Nest API。提示词对话由 API 直接处理。固定脚本和 Agent 由独立 Worker 通过 PostgreSQL 领取任务，无需给 Worker 配置浏览器访问地址。

| 主机条件 | Worker 部署位置 |
| --- | --- |
| Windows Server 可使用 Hyper-V，或已有内网 Linux 服务器 | 选一台 Linux 虚拟机或已有节点，在里面同时运行 Node Worker 与 Docker Engine。Docker Desktop 的支持范围限于客户端 Windows。[Microsoft Hyper-V 来宾支持](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/supported-linux-and-freebsd-virtual-machines-for-hyper-v-on-windows) · [Docker 系统要求](https://docs.docker.com/desktop/setup/install/windows-install/#system-requirements) |
| 受支持的 Windows 10/11，允许 WSL 2 和 Docker Desktop | 切换到 Linux 容器，启用目标 WSL 发行版的 Docker 集成。在该发行版的 Linux 文件系统中安装依赖、构建并启动 Worker。 |
| 只允许原生 Windows 进程，且没有可用的 Linux 节点 | 部署门户、API 和提示词对话，两项沙箱执行开关继续设为 `false`。当前脚本和 Agent 驱动依赖 Linux 容器。 |

**Windows 11 单机部署。** 可以在同一台电脑保留网站和 API，并把下面的「Linux 执行节点」步骤放进 WSL 2 执行。

1. 在 PowerShell 运行 `wsl -l -v`，确认用于运行 Worker 的发行版（例如 Ubuntu）显示 `VERSION 2`。
2. 在 Docker Desktop 的 **Settings → General** 启用 **Use the WSL 2 based engine**，再到 **Resources → WSL Integration** 勾选该发行版并应用。进入 Ubuntu 后运行 `docker info --format '{{.OSType}}'`，应显示 `linux`。Worker 会挂载 Ubuntu 临时目录中的输入文件。[Docker WSL 集成说明](https://docs.docker.com/desktop/features/wsl/)
3. 将同一版代码放在 Ubuntu 的主目录中，在 Ubuntu 内安装 Node 依赖并生成 Prisma Client。Windows API 和 Ubuntu Worker 各自读取本机项目的 `apps/api/.env`。
4. 如果 PG 和 MinIO 已在独立内网服务器上，Worker 配置直接填写其内网地址。如果服务只监听 Windows 的 `127.0.0.1`，WSL 2 默认 NAT 模式需要 Windows 主机地址及可从 WSL 访问的监听接口。可在 Ubuntu 用 `ip route show default` 查看网关。Windows 11 22H2 及以上已启用镜像网络时，可从 Ubuntu 用 `127.0.0.1` 访问 Windows 服务。以 Worker 实际连接结果为准。[微软 WSL 网络说明](https://learn.microsoft.com/en-us/windows/wsl/networking)

**Windows 应用服务器。** 以下 PowerShell 命令在仓库根目录执行，使用 Node.js 22.19+。首次部署时从 `deploy\api.env.example` 生成 `apps\api\.env`，填写现有数据库、对象存储、模型加密密钥和 JWT 签名密钥。升级沿用原配置。在执行节点准备好后，将 API 的 `SKILL_SCRIPT_EXECUTION_ENABLED`、`SKILL_AGENT_EXECUTION_ENABLED` 设为 `true`，再启动或重启 API。

```powershell
npm.cmd ci
npm.cmd run prisma:generate --workspace @mss-claw/api
npm.cmd exec --workspace @mss-claw/api -- prisma migrate deploy
npm.cmd run build:api
npm.cmd run build:web:prod
$env:NODE_ENV = 'production'
npm.cmd run start:api:prod
```

将 `apps\web\dist` 作为网站根目录，将 `/api/` 反代到 Nest。Windows 上已有站点可沿用当前域名及证书。[Windows Nginx 配置](nginx.windows.conf.example)

**Linux 执行节点。** 使用同一版本的仓库代码，在 Linux 环境安装依赖并生成适配该平台的 Prisma Client。配置该节点的 `apps/api/.env` 指向同一数据库和 S3 桶，填写与 API 相同的 `LLM_KEY_SECRET`。Worker 必须能访问工作区选定的模型网关。如果 PG 或 MinIO 部署在另一台机器，使用可从 Worker 访问的内网地址。项目 Compose 默认仅绑定回环地址；跨机部署时选择服务端内网接口，并允许 API、Worker 来源访问。

```sh
npm ci
npm run prisma:generate --workspace @mss-claw/api
npm run build:api
docker info --format '{{.OSType}}/{{.Architecture}}'
docker image inspect mssclaw-python:1 --format '{{.Os}}/{{.Architecture}}'
NODE_ENV=production npm run start:skill-worker
```

在后两条 Docker 检查中确认引擎和镜像均为 Linux 且架构匹配。镜像构建与离线导入见[执行说明](../docs/skill-sandbox-execution.md)。内网无公网时，使用内部 npm 镜像或在相同操作系统、架构和 Node 版本的构建环境准备依赖。沙箱包与输入通过执行节点本地目录挂载，Node Worker 和 Docker 使用同一份文件系统路径。当前部署使用一个执行节点，租约过期后由该节点回收容器和工作目录。

**验收。** 在 Windows 浏览器打开 Skill Hub，用[评论分析示例](../docs/skill-sandbox-execution.md#试用评论分析)上传 CSV、执行并下载 Excel。若任务停在排队中，先检查执行节点的 Worker 进程及其数据库地址。若模型调用失败，在执行节点运行文档中的 `--workspace` 网关探针。

---

## 三、IT 操作步骤（复制执行）

### 1. 拉代码并构建前端

构建前端时：

- **阶段 1 体验首发建议保留演示内容**（不要设 `VITE_INCLUDE_DEMO_CONTENT=false`），便于同事先逛通路径。  
- 若必须关闭演示样例，开放前用平台运营账号导入公司 Skill/Agent/工具后再发访问地址。

```bash
cd /opt/mssclaw   # 路径自定
# git clone / 解压代码到此处

# 阶段 1 体验（推荐，带演示样例）：
npm ci
npm run build --workspace @mss-claw/web

# 若正式去演示样例（须先备好导入数据）：
# VITE_INCLUDE_DEMO_CONTENT=false npm ci
# VITE_INCLUDE_DEMO_CONTENT=false npm run build --workspace @mss-claw/web
```

若后端开启了 `API_KEY`，构建时一并写入：

```bash
VITE_API_KEY=与后端API_KEY相同的值 VITE_INCLUDE_DEMO_CONTENT=false npm run build --workspace @mss-claw/web
```

**禁止**设置：`VITE_API_BASE_URL=http://localhost:3000`  
（会导致每台电脑去连自己本机，数据无法互通。）

### 2. 启动后端 API

```bash
cd apps/api
cp ../../deploy/api.env.example .env
# 编辑 .env（参考下列推荐值）
#   PORT=3000
#   CORS_ORIGIN=https://你们的访问地址   （与浏览器地址一致，可逗号分隔多源）
#   JSON_BODY_LIMIT=150mb
#   PACKAGE_BLOB_MAX_BYTES=209715200     （用户侧 Skill / Agent 原始包最大 200 MiB）
#   HTTP_REQUEST_TIMEOUT_MS=600000       （接收完整请求最多 10 分钟）
#   THROTTLE_LIMIT=6000                 （内网 NAT 共享出口 IP，勿用过小默认）
#   MAX_CONCURRENT_SSE=200
#   S3_ENDPOINT / S3_BUCKET / S3_ACCESS_KEY / S3_SECRET_KEY   （文件存储 MinIO，见下方「文件存储」）
#   DATABASE_URL="postgresql://mssclaw:密码@127.0.0.1:5432/mssclaw?schema=public"   （见下方「数据库」）
#   AIHOT_PROXY_ENABLED=1                （生产启用 AIHOT 显式代理）
#   HTTPS_PROXY=http://proxyjp.huawei.com:8080
#   不要设置 NODE_USE_ENV_PROXY=1；模型请求必须直连内网

npx prisma migrate deploy   # 建表 / 升级表结构，每次发版都执行
npm run build
# 该入口会设置 AIHOT_PROXY_ENABLED=1，并清除 Node 全局环境代理开关
node scripts/start-api.mjs production
# systemd / pm2 也应托管上面的 launcher，不要绕过它直接执行 npm run start:prod
# 建议用 systemd / pm2 守护进程
```

### 数据库（PostgreSQL）

```bash
# 在数据库服务器上，先用环境变量或同目录 .env 覆盖默认口令（PG_USER / PG_PASSWORD / PG_DB）
docker compose -f deploy/docker-compose.infra.yml up -d postgres
```

备份用 `pg_dump`（`docker compose -f deploy/docker-compose.infra.yml exec postgres pg_dump -U mssclaw -Fc mssclaw > mssclaw-$(date +%F).dump`），建议每天定时执行并拷到另一台机器。

**从旧版 SQLite 一次性迁移（停机进行）**：只迁 `ws-cn-marketing` 与全局数据，其他工作区的文档不迁；统计（行为事件、页面访问、每日登录、转化事件）各工作区合并，互动累计值按内容求和。

1. 停止 API；备份 SQLite 文件（`prod.db` 连同 `prod.db-wal`、`prod.db-shm`）和 `BLOB_ROOT` 目录
2. 启动 PostgreSQL，把 `apps/api/.env` 的 `DATABASE_URL` 换成 PG 连接串，执行 `npx prisma migrate deploy`（在 `apps/api` 下）建表
3. 预览：`npm run migrate:sqlite-to-pg --workspace @mss-claw/api -- /绝对路径/prod.db`，核对各工作区数据量，确认 `ws-cn-marketing` 以外的空间只是种子数据或可以舍弃
4. 执行：同一命令末尾加 `--apply`。目标表必须为空，全部写入在一个事务里，失败整体回滚；输出「完成。」才算成功
5. 文件存储还没迁到 MinIO 的，接着做下面「文件存储」的迁移步骤（`migrate:blob-refs` 改的是 PG 里的数据，必须在第 4 步之后、第 6 步之前）
6. 依次做下面第 3～6 期的「预览 → 执行」（`migrate:assets` → `migrate:identity` → `migrate:personal-data` → `migrate:remaining`）。第 2 步的 `migrate deploy` 已经建好所有表，各期里的 `migrate deploy` 和启动 API 都跳过；第 6 期之前先配好 `LLM_KEY_SECRET`
7. 启动 API，抽查登录、三个货架、看板数字、一个附件
8. SQLite 文件保留到下个版本；回滚 = 停 API、`DATABASE_URL` 改回 SQLite、部署上一个版本

**资产表（第 3 期，停机进行）**：工具、Skill、Agent、自动化、知识库文档从 JSON 记录拆进独立的表。已经跑在 PG 上的环境升级时：

1. 停止 API；`pg_dump` 备份（命令见上）
2. `npx prisma migrate deploy`（在 `apps/api` 下）建资产表
3. 预览：`npm run migrate:assets --workspace @mss-claw/api`，逐条校验，每一类都不能有「不合格」；有的话先修正源数据
4. 执行：`npm run migrate:assets --workspace @mss-claw/api -- --apply`。资产表必须为空，写入与删除旧 JSON 记录在一个事务里；读回核对每类都输出「一致」才算成功
5. 启动 API，抽查三个货架、Skill / Agent Hub、看板资产数，再用运营账号改一条工具保存一次
6. 回滚 = 停 API、用第 1 步的备份 `pg_restore`、部署上一个版本

注意：API 启动后如果资产表是空的，第一次读取工具目录会用内置清单自动播种。所以第 4 步之前不要启动 API。

**身份表（第 4 期，停机进行）**：成员、密码、登录会话从 JSON 文档拆进 member / member_credential / auth_session。

1. 停止 API；`pg_dump` 备份
2. `npx prisma migrate deploy`（在 `apps/api` 下）建身份表
3. 预览：`npm run migrate:identity --workspace @mss-claw/api`，核对成员数、密码数；「找不到成员丢弃」的密码属于已经不在成员表里的邮箱，迁过去也用不上
4. 执行：同一命令末尾加 `-- --apply`。身份表必须为空，读回核对成员、密码、会话都输出「一致」才算成功
5. 启动 API。未过期的登录会话照常有效，大家不用重新登录；抽查一次登录、退出、成员管理里改一个人的部门
6. 回滚 = 停 API、`pg_restore` 第 1 步的备份、部署上一个版本

注意：成员表为空时 API 会播种演示成员，所以第 4 步之前同样不要启动 API。

**个人数据表（第 5 期，停机进行）**：收藏、最近浏览、隐藏、Skill 评价从 JSON 文档拆进独立的表，点赞点踩拆进 market_user_vote。

1. 停止 API；`pg_dump` 备份
2. `npx prisma migrate deploy`（在 `apps/api` 下）：建表，同时把旧互动表里的点赞点踩复制过去并删除旧表
3. 预览：`npm run migrate:personal-data --workspace @mss-claw/api`，核对各项条数和「跳过」列出的记录
4. 执行：同一命令末尾加 `-- --apply`，输出「与预期一致」才算成功
5. 前端随这一期一起发版（收藏等改走 /api/v1/me/... 接口），启动 API 后用一个账号收藏、取消收藏、写备注各试一次
6. 回滚 = 停 API、`pg_restore` 第 1 步的备份、前后端都部署上一个版本

**其余数据（第 6 期，停机进行）**：会话、办公场景、门户内容、公告、AI 新闻与快讯归档、审批、审计、模型配置、执行记录、AI 智库、原型中心资源拆进各自的表，导航、精选等配置文档移到 `app_setting`，搬完删除过渡表 `center_record`。

1. 停止 API；`pg_dump` 备份
2. 在 `apps/api/.env` 配置 `LLM_KEY_SECRET`（`openssl rand -hex 32` 生成，见 `deploy/api.env.example`）。模型 API Key 用它加密存库，API 启动时缺它直接退出；丢了或改了，已存的 Key 只能在「模型与 API」里重新填写，所以要和数据库口令一样单独保管
3. `npx prisma migrate deploy`（在 `apps/api` 下）建表；`center_record` 里还有数据时这一步不删它
4. 预览：`npm run migrate:remaining --workspace @mss-claw/api`。脚本在事务里完整跑一遍、逐类读回核对后回滚，每一类都要是「一致」；它还会列出丢弃的内容：
   - 审计只保留最近 180 天
   - 旧站内信文档（8 月起前端已改读站内信表，里面是当时的公告副本），列出标题后丢弃
   - 从未使用的 `ai-news-prefs`
   - 遇到不认识的记录或目标表已有数据会直接停下
5. 执行：同一命令末尾加 `-- --apply`，输出「完成，center_record 已删除」才算成功
6. 前端随这一期一起发版（会话接口改为登录后才可读写），启动 API 后抽查：首页公告和办公场景、AI 快讯、模型与 API 页的 Key、审批列表；两个账号各建一个任务，互相看不到
7. 回滚 = 停 API、`pg_restore` 第 1 步的备份、前后端都部署上一个版本

注意：API 启动时会给空的办公场景、模型配置等写入默认数据，导致脚本因「目标表不是空的」停下，所以第 5 步之前不要启动 API。

### 文件存储（MinIO）

附件与 Skill / Agent 能力包存于 S3 兼容对象存储，API 启动时校验连通性和桶，连不上直接退出。

```bash
# 在存储服务器上，先用环境变量或同目录 .env 覆盖默认口令（MINIO_ROOT_USER / MINIO_ROOT_PASSWORD / MINIO_BUCKET），
# API 与 MinIO 不在同一台机器时再设 INFRA_BIND=0.0.0.0，并用防火墙只放行 API 服务器
docker compose -f deploy/docker-compose.infra.yml up -d minio
```

注意：MinIO 官方已停止发布社区版镜像，compose 里的 Bitnami 冻结版不再有安全更新，内网上线前需换成自行从源码构建的镜像。

**从旧版本地磁盘一次性迁移（停机进行）**：

1. 停止 API；备份 `BLOB_ROOT` 目录和数据库文件
2. 在 `apps/api/.env` 配好 `S3_*`，并把 `BLOB_ROOT` 指向旧目录
3. `npm run migrate:blobs --workspace @mss-claw/api`：输出「失败 0」才算完成，可重复执行，已复制的会跳过
4. `npm run migrate:blob-refs --workspace @mss-claw/api`（数据库已迁到 PG 之后、拆资产表之前）：把数据库里内嵌的图片（工具 Logo、Skill 图标、Agent 头像、案例封面等 data URL）上传到对象存储并替换成地址，同时把旧的 `/api/v1/workspaces/<ws>/blobs/<id>` 地址改写为 `/api/v1/blobs/<id>`；输出「失败 0」才算完成，可重复执行。SVG 和 HTML 正文里嵌着的图片保持原样
5. 启动 API，抽查一个附件、一个能力包、一个工具 Logo 能正常显示或下载
6. 旧目录保留到下个版本，确认无误后再删除

开启 `API_KEY` 时，单个 blob 中的 PNG / JPEG / GIF / WebP / AVIF 图片不校验 API Key（供 `<img>` 直接显示，地址含不可猜的随机 ID），其他类型照常校验。

### 3. 配置 Nginx

参考同目录 `nginx.mssclaw.conf.example`，关键两点：

- `server_name`、证书、`root` 指到 `apps/web/dist`
- **必须**有 `location /api/` 反代到 `127.0.0.1:3000`（不要让 SPA 的 `try_files` 吃掉 `/api`）
- 用户侧上传保留 `client_max_body_size 210m;`；运营后台 Skill 专用路径按 Nginx 示例设为 `client_max_body_size 0;`，两者都应关闭请求缓冲并设置至少 600 秒代理超时

### 4. 健康检查（必须过）

浏览器或 curl：

`https://你们的访问地址/api/v1/health`

应返回 JSON，且包含：

```json
{ "status": "ok", "service": "mss-claw-api" }
```

若返回 HTML 页面 → `/api` 反代失败，需修 Nginx。

---

## 四、验收清单（业务 + IT 一起点）

### 阶段 1（部门机体验 · 必须过）

1. 打开内网地址能登录（体验账号见组织权限说明，默认演示口令以登录页提示为准）。  
2. 普通同事**看不到**、也**不用填** API 地址。  
3. 开发者工具 Network：`/api/v1/health` = 200 JSON（失败则 Agent/Skill/工具无法跨人共享）。  
4. **双机共享**：电脑 A 用平台运营账号新建并保存一条 Skill（或工具）→ 电脑 B 刷新后能看到并可下载。  
5. 若构建时关闭了演示内容（`VITE_INCLUDE_DEMO_CONTENT=false`），开放前须先导入公司 Skill/Agent/工具，否则目录为空。  
6. 平台运营保存时若出现「仅存本机 / 同步失败」Toast 或顶栏橙/红条，说明 `/api` 未通，**先修部署再开放体验**。  
7. 电脑 A 上传案例附件并保存 → 电脑 B **刷新**后能打开同一附件。  
8. （可选）两人几乎同时改同一门户条目：后保存方应提示冲突并加载最新版。

补充：管理员若曾在旧版手填过 API 地址 → 偏好「数据同步」→「恢复自动连接」。

---

## 五、容量与已知边界

| 场景 | 建议 |
|------|------|
| 数据库 | PostgreSQL；货架资产已是正式表但仍按整份快照保存（后保存的覆盖先保存的），成员与密码已是正式表并有版本号冲突提示，配置、门户内容等仍是过渡表里的整份 JSON，靠 revision 冲突提示，后续各期拆成正式表 |
| 附件与能力包 | 普通附件默认 ≤100MiB；用户侧 Skill / Agent 原始包默认 ≤200MiB；已鉴权的运营后台 Skill 原包流式上传不设体积上限；JSON 只存 `url`/`blobId` |
| 限流 | 默认 6000/IP/分钟（应对公司 NAT）；过严会出现集体 429 |
| How to | 部分仍偏本机 localStorage；核心案例 / 货架走共享 API |
| 会话 | 当前仍为工作区级 chats 快照；大规模多用户请勿依赖其作为每人私有聊天真相源 |
| 实时 | 门户无推送，他人改完需刷新；下一阶段可加轮询 |

硬件（如 64G+2T）通常够用；瓶颈在同步模型与数据库选型，不在内存本身。
