# domain/

> L2 · [项目索引](../../../../AGENTS.md)

页面和 store 从此目录导入业务类型、规则及浏览器端操作。`prototype/` 定义原型资产类型，`agents/` 与 `skills/` 定义各自目录和运行能力，`persistence/` 封装浏览器存储。

`agentLifecycle.ts` 提供 Agent 成熟度选项，并为详情页选择使用入口。

`markdownRender.ts` 转义 Markdown 正文，限定链接协议，并按调用方设置加载图片。

`orgAxisTags.ts` 按管理后台启用的部门与区域字典生成侧栏及首页筛选项，保留后台维护顺序。

`contentBadges.ts` 定义资产 14 天 NEW 标签规则、Skill 技能包/案例附件 `contentUpdatedAt` 更新判定，以及严格基于 `createdAt` 的本月新增统计口径。

## Skill 运行

`skillVersionDownloads.ts` 为详情和运营提供相同的版本行。每行独立选择下载链接、归档包和按钮可见性。

`skillRuntime.ts` 判定当前 Skill 可调用。`skillVersionArchive.ts` 为各版本保留原包与运行方式。`skillRun.ts` 校验执行状态、答复和事件。`skillSheetImport.ts` 解析 Excel 明细并生成标准导入模板。

## Agent 材料

`agentMaterialTags.ts` 从上传原件提取正文并调用 Skill Hub 打标。案例附件和执行包引用分别保存识别结果，门户审批与详情复用原件引用。

## 办公工具入口

| 文件 | 职责 |
| --- | --- |
| `desktopClientLaunch.ts` | 用隐藏 iframe 请求客户端协议。页面失焦时清理请求，两秒后页面仍可见时执行备用入口。 |
| `employeeAssistantLaunch.ts` | 按资产 ID 识别员工助手。请求 `weclaw://`，超时后在新标签页打开配置的地址。 |
| `officeAceLaunch.ts` | 识别果办的中英文名称。请求 `officeace://`，超时后在当前标签页打开配置的地址。 |
| `internalOfficeScenes.ts` | 连接办公场景与目录工具，按来源场景和工具绑定读取场景使用指导。 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
