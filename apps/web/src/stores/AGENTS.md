# stores/

> L2 · [项目索引](../../../../AGENTS.md)

| 文件 | 职责 |
| --- | --- |
| `agentStore.ts` | 维护 Agent 列表、选中项和状态筛选。 |
| `aiBotDailyNewsStore.ts` | 触发快讯拉取并保存同步结果。 |
| `aiBriefEmailCopyStore.ts` | 读取并保存快讯邮件模板文案。 |
| `aiNewsPreferenceStore.ts` | 保存成员的快讯订阅与推送选择。 |
| `aiNewsStore.ts` | 读取快讯并更新发布状态。 |
| `appViewStore.ts` | 切换应用视图和导航分组。 |
| `assetApprovalStore.ts` | 提交并流转资产审批，批准换版时归档原包及运行方式。 |
| `auditStore.ts` | 记录成员动作和审计条目。 |
| `authGateStore.ts` | 展示登录浮层并在登录后重放操作。 |
| `authModeStore.ts` | 读取平台登录方式和身份源名称。 |
| `businessScenarioCatalogStore.ts` | 保存业务场景分类和展示顺序。 |
| `commandPaletteStore.ts` | 维护命令面板的筛选词和选中项。 |
| `contentEngagementStore.ts` | 汇总内容互动与成员反馈。 |
| `conversationStore.ts` | 维护对话消息、执行流和任务会话。 |
| `externalTaxonomyCatalogStore.ts` | 保存外部工具的分类目录。 |
| `externalToolLayoutStore.ts` | 读取并保存外部工具布局。 |
| `homeFeaturedStore.ts` | 读取并更新首页精选栏目。 |
| `homeStore.ts` | 保存首页输入草稿和已选能力。 |
| `inboxStore.ts` | 读取成员收件箱并更新消息状态。 |
| `internalOfficeSceneCatalogStore.ts` | 配置办公场景及其工具顺序。 |
| `knowledgeStore.ts` | 维护知识库和当前文档。 |
| `llmConfigStore.ts` | 读取模型配置、模型列表和连接状态。 |
| `marketCompareStore.ts` | 保存同一货架的对比卡片。 |
| `marketFavoriteStore.ts` | 维护成员收藏的资产。 |
| `marketFeaturedStore.ts` | 保存各货架的精选项。 |
| `marketFilterStore.ts` | 维护货架场景和组织筛选。 |
| `marketHiddenStore.ts` | 保存货架隐藏项。 |
| `marketplaceStore.ts` | 同步 Skill、Agent 和工具目录及成员互动。 |
| `memoryStore.ts` | 维护记忆库及当前层级。 |
| `mssBuildStatsCopyStore.ts` | 读取和保存集市统计文案。 |
| `navPresentationStore.ts` | 按角色和服务端菜单判定页面可见范围。 |
| `navigationIntentStore.ts` | 承载跨页跳转的目标和返回位置。 |
| `orgTaxonomyStore.ts` | 维护部门及区域目录。 |
| `plazaToolGuideStore.ts` | 保存工具广场的使用指引。 |
| `portalContentStore.ts` | 读取和编辑门户案例。 |
| `promptStore.ts` | 维护提示词列表与生命周期筛选。 |
| `recentMarketStore.ts` | 保存成员最近使用的集市资产。 |
| `sessionStore.ts` | 恢复成员身份、角色和菜单。 |
| `settingsStore.ts` | 读取设置及成员配置快照。 |
| `shellPerspectiveStore.ts` | 切换业务与运营导航视角。 |
| `skillReviewStore.ts` | 读取 Skill 评价。 |
| `skillStore.ts` | 维护 Skill 列表及生命周期筛选。 |
| `stationAnnouncementStore.ts` | 读取和更新站内公告。 |
| `taskStore.ts` | 保存任务面板的折叠与焦点状态。 |
| `toolStore.ts` | 维护平台工具列表和类型筛选。 |
| `workflowStore.ts` | 维护工作流及选中节点。 |
| `workspaceStore.ts` | 读取平台目录并记录共享 API 连接状态。 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
