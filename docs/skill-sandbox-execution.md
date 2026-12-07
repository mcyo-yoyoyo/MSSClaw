# 在网页中运行 Skill

成员用浏览器打开「AI工具Hub → Skill Hub」，在已上架 Skill 的「调用」面板选择版本。脚本接收输入文件，Agent 还接收任务描述。重新打开同一版本可恢复自己的最近一次运行，查看步骤、取消任务或下载产物。

## 发布执行包

在「配置Skill」中选择运行方式，上传 ZIP，启用调用并上架。成员提报走现有审批流程。服务端按成员可见范围和任务菜单授权，入队时固定所选版本的模式和包 ID。

| 运行方式 | 版本包 | 用户结果 |
| --- | --- | --- |
| 提示词对话 | 沿用现有执行正文。旧 Skill 默认使用此模式。 | 对话抽屉展示模型回复。 |
| 固定脚本 | ZIP 根目录含 `skill.json`，包内包含清单声明的入口脚本。原生执行还须声明 `nativeTool`。 | Windows 原生 Worker 调用对应的内置工具。容器 Worker 执行包内声明的入口脚本。 |
| Agent | ZIP 含一个 `SKILL.md`，位于根目录或唯一的顶层文件夹中。 | 模型按说明调用当前 Worker 提供的工具，返回正文和产物。 |

`SKILL.md` 使用 YAML frontmatter 声明 `name` 和 `description`。原生 Agent 可列出本次上传附件，读取最多 48,000 字节的 UTF-8 TXT、Markdown、CSV 或 JSON，写出 Markdown、TXT 或 JSON，并用 `summarize_reviews` 生成评论统计 Excel。依赖 Shell、Python 或网页搜索的步骤需要改写为已有工具能够完成的操作。容器模式的包可携带参考资料和脚本，脚本依赖应预先装入镜像。服务端使用发布时上传的 ZIP。

### 试用评论分析

在仓库根目录打包以下两个示例。

```sh
(cd deploy/sandbox/examples/review-analysis && zip -r /tmp/review-analysis.zip SKILL.md scripts)
(cd deploy/sandbox/examples/excel-summary && zip -r /tmp/excel-summary.zip skill.json scripts)
```

Windows PowerShell 可从仓库根目录执行以下命令，把 ZIP 写入本机临时目录。

```powershell
tar.exe -a -cf "$env:TEMP\review-analysis.zip" -C deploy/sandbox/examples/review-analysis SKILL.md scripts
tar.exe -a -cf "$env:TEMP\excel-summary.zip" -C deploy/sandbox/examples/excel-summary skill.json scripts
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

将 `excel-summary.zip` 作为固定脚本上传，再提交一个含表头和数据的 XLSX。下载 `summary.xlsx` 查看各列汇总，在 `summary.md` 核对行列数。此示例在原生 Worker 中通过 `"nativeTool": "excel-summary"` 选择内置工具，无需配置模型。旧版本清单如果只声明了 Python 或 Node 入口，请先确认内置工具能完成同一任务，再添加对应的 `nativeTool` 并发布新版本。[示例清单](../deploy/sandbox/examples/excel-summary/skill.json)

原生表格工具接收的单个 CSV 或 XLSX 最大为 4 MiB。评论统计最多处理 10,000 条评论和 1,000 个站点。Excel 汇总读取第一个工作表，将第一行作为表头，日期按文本汇总。首表最多含 10,000 行数据、256 列，含表头的表格区域最多 250,000 个单元格。其他单元格类型的汇总规则见[原生表格工具实现](../apps/api/src/skill-worker/native-spreadsheet.ts)。

## 部署与启动

Windows 11 内网部署可在应用服务器上直接运行 Node Worker。员工电脑只需浏览器。API 和 Worker 使用同一 PostgreSQL、S3 兼容存储与 `LLM_KEY_SECRET`。运行 Agent 时，Worker 需要能访问支持工具调用的模型网关。它优先使用工作区选定的模型，缺少凭证时读取 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`。[Windows 构建和部署命令](../deploy/LAN-PRODUCTION.md#windows-skill)

无容器部署在 API 和 Worker 的 `apps/api/.env` 中设置以下值。

```dotenv
SKILL_SCRIPT_EXECUTION_ENABLED=true
SKILL_AGENT_EXECUTION_ENABLED=true
SKILL_SANDBOX_DRIVER=native
```

构建 API 后重启 API，然后在第二个 PowerShell 窗口从仓库根目录启动 Worker。生产部署将两者配置为独立常驻进程。

```powershell
$env:NODE_ENV = 'production'
npm.cmd run start:skill-worker
```

使用 Linux 容器的既有部署可显式配置 `SKILL_SANDBOX_DRIVER=docker` 和 `SKILL_SANDBOX_IMAGE=mssclaw-python:1`。在构建机运行 `docker build -t mssclaw-python:1 -f deploy/sandbox/Dockerfile.python deploy/sandbox`，离线执行节点以 `docker save` / `docker load` 方式导入匹配架构的镜像。

| 配置 | 默认值 | 作用 |
| --- | --- | --- |
| `SKILL_SCRIPT_EXECUTION_ENABLED` | `false` | API 接受固定脚本。关闭时沿用脚本回退协议。 |
| `SKILL_AGENT_EXECUTION_ENABLED` | `false` | API 接受 Agent 任务。关闭时拒绝创建。 |
| `SKILL_SANDBOX_DRIVER` | Windows 用 `native`，其他系统用 `docker` | 选择 Worker 的执行方式。 |
| `SKILL_SANDBOX_CLI` | `docker` | 容器命令。也可在兼容环境配置 Podman。 |
| `SKILL_WORKER_CONCURRENCY` | `2` | 同一数据库允许的活跃任务数。 |
| `SKILL_RUN_PER_USER_LIMIT` | `1` | 每个成员排队中和运行中的任务总数。 |
| `SKILL_AGENT_TIMEOUT_SEC` | `180` | 单次 Agent 运行限时，允许范围为 1 至 1800 秒。 |

## 运行与存储

- PostgreSQL 保存运行、租约及递增事件序号。关闭标签页后运行继续；点击取消才会中断。Worker 检查过期租约并清理中断任务。
- 两种驱动的 Agent 每次任务最多调用模型 8 轮、工具 24 次，可以只返回正文。
- 原生驱动只执行服务端随版本部署的工具。容器驱动将本次输入挂到 `/input`，从 `/output` 收集产物。容器禁用网络，使用非 root 用户和只读根文件系统。
- S3 保存成员私有的输入和产物。接口在执行、取消、读取事件和下载时核验成员身份。每份产物最多 20 MiB，总量最多 100 MiB。
- `local` 是开发调试用的固定脚本驱动。生产环境使用 `native` 或 `docker`。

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
npm run test:skill-sandbox --workspace @mss-claw/api
```

队列与权限测试使用独立的 PostgreSQL schema。容器测试需要本机已装载测试镜像。容器测试消息会注明跳过原因。
