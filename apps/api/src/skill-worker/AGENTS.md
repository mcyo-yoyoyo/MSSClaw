# skill-worker/

> L2 | [项目索引](../../../../AGENTS.md)

API 把版本、成员输入和任务固定于 PostgreSQL。独立 Worker 领取任务，将模型留在受信进程，将包和输入挂入本次任务的容器。

| 文件 | 职责 |
| --- | --- |
| `skill-worker.main.ts` | 连接数据库和对象存储。领取任务，响应退出信号。 |
| `skill-run.service.ts` | 串行校验成员并发数，分配租约，记录事件和终态。 |
| `package.ts` | 验证 ZIP 及固定脚本清单。按标准元数据定位单个 Agent Skill。 |
| `sandbox-driver.ts` | 运行受限容器。Agent 共用一个会话，从限额输出目录中复制结果。 |
| `agent-harness.ts` | 固定选定 Skill，将 Deep Agents 文件工具接入容器，限制模型和工具调用数。 |
| `skill-worker.ts` | 装载所属版本和输入，调用执行器，校验产物并保存为成员私有文件。 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
