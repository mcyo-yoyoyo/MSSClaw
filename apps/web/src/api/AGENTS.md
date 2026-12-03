# api/

> L2 · [项目索引](../../../../AGENTS.md)

| 文件 | 职责 |
| --- | --- |
| `client.ts` | 解析 API 地址、会话请求头与超时。 |
| `agentRuntime.ts` | 调用 Agent 的服务端执行流。 |
| `aiBriefSubscriptionsApi.ts` | 读写快讯订阅。 |
| `aiKnowledgeApi.ts` | 调用知识赋能对话和方案生成。 |
| `announcementApi.ts` | 读写公告与阅读统计。 |
| `authOAuthApi.ts` | 与后端交换 OAuth 登录参数和状态。 |
| `blobApi.ts` | 捕获上传身份，上传和读取原件，保留附件标签。 |
| `caseInsightsApi.ts` | 读取、发布和编辑案例洞察。 |
| `centerApi.ts` | 读取和写入中心资产。 |
| `deliverableLlm.ts` | 生成任务交付物。 |
| `inboxApi.ts` | 读取和更新用户收件箱。 |
| `kbClient.ts` | 调用知识库检索、解析和索引接口。 |
| `llmClient.ts` | 提供模型配置和对话请求。 |
| `marketEngagementApi.ts` | 读写集市资产的用户互动。 |
| `orgAdminApi.ts` | 对接组织管理接口。 |
| `persistenceApi.ts` | 读写平台目录和运营记录。 |
| `personalDataApi.ts` | 读写用户个人数据。 |
| `platformDocsApi.ts` | 对接平台配置文档的存取。 |
| `portalAnalyticsApi.ts` | 记录门户访问并查询统计。 |
| `skillRuns.ts` | 按成员身份上传输入、固定版本并读取运行结果。 |
| `skillEvaluationApi.ts` | 请求 Skill 评测结果。 |
| `skillHubTagApi.ts` | 提交 Skill 或 Agent 材料正文，读取受控标签。 |
| `workspaceApi.ts` | 读取平台资源树和对话目录。 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
