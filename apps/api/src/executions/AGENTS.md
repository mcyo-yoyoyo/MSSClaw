# executions/

> L2 | 上级索引见[项目说明](../../../../AGENTS.md)。

| 成员 | 职责 |
| --- | --- |
| `executions.module.ts` | 向执行控制器注入执行服务与持久层。 |
| `executions.controller.ts` | 校验成员身份，提供模型探测、评测、标签和执行流。 |
| `executor-registry.ts` | 读取版本模式和部署开关，选择执行路径。 |
| `skill-run-launcher.ts` | 校验成员可见的版本和输入；在原生部署核对工具支持后入队。 |
| `skill-runs.controller.ts` | 成员提交任务，读取私有事件，取消或下载产物。 |
| `executions.service.ts` | 选择模型，发起执行或材料分析，保存并查询执行记录。 |
| `workspace-model.ts` | 为执行服务和独立 Worker 解析同一工作区的模型和凭证。 |
| `llm.client.ts` | 解析模型配置，读取模型响应流并记录用量。 |
| `llm-execution.ts` | 组装请求消息，将模型返回转为文本或执行事件。 |
| `skill-evaluation.ts` | 按 TRACE 规则生成评测，合并模型复核。 |
| `skill-hub-tags.ts` | 将 Skill 信息或 Agent 上传材料正文交给模型，按共用词表筛选标签。 |
| `dto/stream-execution.dto.ts` | 约定执行请求、步骤、用量和流事件的结构。 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
