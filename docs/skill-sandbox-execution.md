# 在网页中运行 Skill

成员在「AI工具Hub → Skill Hub」打开已上架 Skill 的「调用」，选择可用版本。脚本接收输入文件，Agent 还接收任务描述。重新打开同一成员、同一版本的面板可恢复最近一次运行，查看步骤、取消任务或下载产物。

## 发布执行包

在「配置Skill」中选择运行方式，上传 ZIP，启用调用并上架。成员提报走现有审批流程。服务端按成员可见范围和任务菜单授权，入队时固定所选版本的模式和包 ID。

| 运行方式 | 版本包 | 用户结果 |
| --- | --- | --- |
| 提示词对话 | 沿用现有执行正文。旧 Skill 默认使用此模式。 | 对话抽屉展示模型回复。 |
| 固定脚本 | ZIP 根目录含 `skill.json` 及其声明的入口文件。 | 运行清单指定的脚本，保存声明的产物。 |
| Agent | ZIP 含一个 `SKILL.md`，位于根目录或唯一的顶层文件夹中。 | 模型读取指定 Skill，调用容器工具，返回正文和产物。 |

`SKILL.md` 使用 YAML frontmatter 声明 `name` 和 `description`。将参考资料和脚本放在同一包中。发布者应将依赖装入 Worker 使用的镜像。下载链接仅供用户取包，服务端执行使用上传的 ZIP。

### 试用评论分析

在仓库根目录打包以下两个示例。

```sh
(cd deploy/sandbox/examples/review-analysis && zip -r /tmp/review-analysis.zip SKILL.md scripts)
(cd deploy/sandbox/examples/excel-summary && zip -r /tmp/excel-summary.zip skill.json scripts)
```

Windows PowerShell 可从仓库根目录执行以下命令，把 ZIP 写入本机临时目录。

```powershell
Compress-Archive -Path .\deploy\sandbox\examples\review-analysis\* -DestinationPath "$env:TEMP\review-analysis.zip" -Force
Compress-Archive -Path .\deploy\sandbox\examples\excel-summary\* -DestinationPath "$env:TEMP\excel-summary.zip" -Force
```

将 `review-analysis.zip` 作为 Agent 包上传。准备一个 UTF-8 CSV，内容如下。

```csv
site,rating
UK,1
UK,3
US,5
US,5
```

在调用面板上传 CSV，输入“按站点计算均星和差评率，生成 Excel”。示例按 1 至 2 星计算差评。下载的 `review-summary.xlsx` 应包含 UK 两条、均星 2、差评率 50%，以及 US 两条、均星 5、差评率 0%。

将 `excel-summary.zip` 作为固定脚本上传。输入一个 Excel 后应出现 `summary.xlsx` 和 `summary.md`。清单中的 `entry`、`runtime`、`inputs`、`outputs`、`platforms` 见[示例清单](../deploy/sandbox/examples/excel-summary/skill.json)。运行时支持镜像中已安装的 Python 或 Node。仓库镜像内置 Python、pandas 和 openpyxl。

## 部署与启动

Windows 应用服务器的 PowerShell 命令，以及 Windows Server 和 WSL 2 的执行节点配置，见[内网部署手册](../deploy/LAN-PRODUCTION.md#windows-skill)。

API 和 Worker 使用相同的 PostgreSQL、S3 和 `LLM_KEY_SECRET`。Worker 在本地 Docker 主机启动，每次运行只读挂载本次任务的包和输入文件。模型凭证只在 Worker 中解析。Worker 与现有聊天共用工作区模型选择，当工作区没有凭证时读取部署的 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`。

```sh
npm ci
npm run prisma:generate --workspace @mss-claw/api
npm exec --workspace @mss-claw/api -- prisma migrate deploy
npm run build:api
docker build -t mssclaw-python:1 -f deploy/sandbox/Dockerfile.python deploy/sandbox
```

在 `apps/api/.env` 设置部署开关，重启 API，并在另一个进程启动 Worker。生产环境用进程管理器分别运行 API 和 Worker。离线部署先在同架构构建机用 `docker save` 导出镜像，再在执行节点用 `docker load` 导入。

```dotenv
SKILL_SCRIPT_EXECUTION_ENABLED=true
SKILL_AGENT_EXECUTION_ENABLED=true
SKILL_SANDBOX_DRIVER=docker
SKILL_SANDBOX_IMAGE=mssclaw-python:1
```

```sh
npm run start:skill-worker
```

| 配置 | 默认值 | 作用 |
| --- | --- | --- |
| `SKILL_SCRIPT_EXECUTION_ENABLED` | `false` | API 接受固定脚本。关闭时沿用脚本回退协议。 |
| `SKILL_AGENT_EXECUTION_ENABLED` | `false` | API 接受 Agent 任务。关闭时拒绝创建。 |
| `SKILL_SANDBOX_CLI` | `docker` | 容器命令。也可在兼容环境配置 Podman。 |
| `SKILL_WORKER_CONCURRENCY` | `2` | 同一数据库允许的活跃任务数。 |
| `SKILL_RUN_PER_USER_LIMIT` | `1` | 每个成员排队中和运行中的任务总数。 |
| `SKILL_AGENT_TIMEOUT_SEC` | `180` | 单次 Agent 运行限时，允许范围为 1 至 1800 秒。 |

## 运行与存储

- PostgreSQL 保存运行、租约及递增事件序号。关闭标签页后运行继续；点击取消才会中断。Worker 检查过期租约并清理中断任务。
- Deep Agents 的 Skill 与文件工具共用单次运行的容器。任务最多调用模型 8 轮、工具 24 次。容器关闭网络，以非 root 用户运行，根文件系统只读。
- 工具通过 `/input` 读取文件，通过 `/output` 交付结果。Agent 支持输出 Markdown、TXT、JSON、XLSX 和 PNG。每份产物最多 20 MiB，总量最多 100 MiB。允许任务仅返回正文。
- S3 保存私有输入和产物。运行、取消、事件和下载接口核验成员身份。容器只接收文件内容，不接收数据库、模型或 S3 凭证。
- 开发用的 `local` 驱动只支持可信固定脚本。Agent 需要容器。生产模式禁止使用 `local`。

## API 与检查

使用现有成员会话访问 `/api/v1/skill-runs` 下的接口。

| 请求 | 用途 |
| --- | --- |
| `POST /inputs` | 上传成员输入，取得文件 ID。 |
| `POST /` | 以 `skillId`、`version`、`inputBlobIds` 和 Agent 的 `task` 创建运行。 |
| `GET /:id` | 查询状态、最终正文及产物清单。 |
| `GET /:id/events?afterSeq=N` | 获取游标之后的真实运行事件。 |
| `POST /:id/cancel` | 取消排队或执行中的任务。 |
| `GET /:id/artifacts/:blobId` | 下载当前成员成功运行的指定产物。 |

构建 API 后，可用部署实际选定的模型检查三轮流式和非流式工具调用。探针只发送自带的回声任务。

```sh
node --env-file=apps/api/.env apps/api/scripts/probe-llm-tool-calls.mjs --workspace
node --test apps/api/tests/agentSkillAdmission.test.mjs apps/api/tests/agentSkillRuntime.test.mjs apps/api/tests/skillSandbox.test.mjs
```

队列与权限测试使用独立的 PostgreSQL schema。容器测试需要本机已装载测试镜像。容器测试消息会注明跳过原因。
