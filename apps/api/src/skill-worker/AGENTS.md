# skill-worker/

> L2 | [项目索引](../../../../AGENTS.md)

API 将版本、成员输入和任务固定于 PostgreSQL。Worker 调用工作区模型。原生模式只向预装工具提供本次输入。容器模式将包和输入挂入本次任务的容器。

| 文件 | 职责 |
| --- | --- |
| `skill-worker.main.ts` | 连接数据库和对象存储。领取任务，响应退出信号。 |
| `skill-run.service.ts` | 串行校验成员并发数，分配租约，记录事件和终态。 |
| `package.ts` | 验证 ZIP、清单、原生工具名及输入约束。定位单个 Agent Skill。 |
| `sandbox-driver.ts` | 选择执行方式。容器会话提供受限命令执行与产物复制。 |
| `agent-harness.ts` | 固定版本说明并限制模型和工具调用数。按部署装配原生工具或 Deep Agents 容器工具。 |
| `native-agent-tools.ts` | 在本次成员输入中读取附件。交付文本，调用内置工具生成评论报表。 |
| `native-table-task.ts` | 将表格运算分配给独立 Node 线程。收到取消信号后终止线程。 |
| `native-spreadsheet.ts` | 校验表格大小与范围。从评论 CSV 计算站点评分，从 XLSX 首表生成各列统计。 |
| `skill-worker.ts` | 装载所属版本和输入，调用执行器，校验产物并保存为成员私有文件。 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
