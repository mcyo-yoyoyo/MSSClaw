# persistence/

> L2 | 上级索引见[项目说明](../../../../AGENTS.md)。

| 成员 | 职责 |
| --- | --- |
| `persistence.module.ts` | 注册持久层控制器和服务。 |
| `persistence.controller.ts` | 提供集市快照、互动、会话、收件箱、门户内容和文件接口。 |
| `persistence.service.ts` | 协调目录写入、集市读取和互动记录的数据库事务。浏览按「访客 + 内容」单独限流，不占其他行为的访客总量上限。 |
| `catalog.controller.ts` | 按成员归属读取目录。成员提报本人草稿，配置菜单控制发布和导出。 |
| `asset-catalog.ts` | 映射目录资产和归属标签。校验 Skill 下载设置与 `contentUpdatedAt`，新建/更新 Skill 时确保保留 `createdAt`。 |
| `skill-export-statistics.ts` | 为全量 Skill 清单汇总互动统计。旧统计接口仅汇总成员可见的 Skill。 |
| `skill-sheet-update.ts` | 在导入事务中锁定已有 Skill，按表格差异更新字段。版本号变更时自动归档旧版本，保留原有技能包。 |
| `marketplace-center-sync.ts` | 将集市中的 Skill、Agent 和工具映射为配置中心记录。 |
| `json-table.ts` | 在 JSON 记录与 Prisma 行之间转换，按表定义读取和替换行。 |
| `home.controller.ts` | 提供首页展示接口。 |
| `home-showcase.ts` | 按首页精选配置选取展示资产。 |
| `admin.controller.ts` | 提供成员、角色、菜单、组织字典和操作日志接口。 |
| `rbac-store.ts` | 持久化角色、菜单及读写授权。 |
| `menu.guard.ts` | 按路由的菜单声明校验访问权限。 |
| `identity-store.ts` | 读写成员、凭据、修订号和会话。 |
| `identity-bootstrap.service.ts` | 在 API 启动时初始化身份数据。 |
| `auth-tokens.ts` | 签发访问令牌，轮换刷新令牌。 |
| `password-hash.ts` | 生成和验证密码哈希。 |
| `me.controller.ts` | 提供当前成员的收藏、最近使用和隐藏条目接口。 |
| `personal-data.ts` | 读写成员个人集市记录。 |
| `chat-session-store.ts` | 按成员读取聊天会话，持久化和导入会话。 |
| `skill-snapshot-access.ts` | 对比新旧可执行配置、版本下载设置及归属，校验快照写入权限。 |
| `read-blob.ts` | 限量读取对象。入库和入队共用包校验，入队同时取得清单声明的原生工具名。 |
| `blob-store.service.ts` | 存取上传文件和资源包，校验删除凭证。 |
| `platform-docs.controller.ts` | 提供平台文档和成员认证接口。 |
| `platform-docs.service.ts` | 按文档类型读写平台数据，验证成员登录和会话。 |
| `operations-store.ts` | 读写运营内容、审批和审计记录。 |
| `operation-log.ts` | 记录资产配置变更，提供日志分页查询。 |
| `llm-config-store.ts` | 读写模型配置文档。 |
| `station-announcement-broadcast.ts` | 将站内公告同步到收件箱广播。 |
| `announcement-metrics.controller.ts` | 提供公告互动统计接口。 |
| `case-insights.controller.ts` | 提供案例的编辑、发布、下架和恢复接口。 |
| `case-insights.service.ts` | 读取和写入案例及其发布状态。 |
| `ai-daily-news.controller.ts` | 提供 AI 快讯接口。 |
| `ai-news-archive.service.ts` | 获取并持久化 AI 快讯归档。 |
| `ai-brief-subscriptions.controller.ts` | 提供简报订阅与退订接口。 |
| `ai-brief-subscriptions.service.ts` | 读写成员的简报订阅并列出订阅者。 |
| `ai-brief-email-recipients.ts` | 按邮箱去重简报收件人。 |
| `portal-analytics.controller.ts` | 提供门户行为上报与统计查询接口。 |
| `portal-analytics.service.ts` | 记录门户访问和登录，汇总门户统计。 |
| `portal-analytics-time.ts` | 按上海时区计算门户统计日期。 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
