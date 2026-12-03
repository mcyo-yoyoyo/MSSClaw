# market/

> L2 · [项目索引](../../../../../AGENTS.md)

集市从资产目录和运营配置构建货架。详情组件展示资产资料，提报组件将新资产送入审批。

| 文件 | 职责 |
| --- | --- |
| `MarketShelfPage.tsx` | 组合外部工具、内部办公及 Skill 和 Agent 货架。负责筛选、排序和卡片操作。 |
| `MarketToolDetailModal.tsx` | 展示工具详情，按配置分别显示工具使用指导和场景使用指导。将桌面客户端启动交给[领域层](../../domain/AGENTS.md)。 |
| `MarketDetailTabs.tsx` | 为 Skill 和目录 Agent 详情渲染文字标签、选中下划线及可选角标。各详情页提供栏目与选中状态。 |
| `CatalogAgentDetailModal.tsx` | Agent 详情默认打开案例与方案包。文件页复用 Skill 执行包文件树，版本页提供原包下载。 |
| `CatalogAgentMaterials.tsx` | 展示上传材料的识别标签、附件预览和关联案例。原件与预览件分开选取。 |
| `MarketAgentDetailModal.tsx` | 展示场景 Agent 的案例、演示步骤和运行入口。 |
| `MarketSkillDetailModal.tsx` | 展示 Skill 详情。按版本下载设置显示按钮，优先打开该版本链接，其次下载归档包。 |
| `MarketSubmitModal.tsx` | 提报外部工具和内部办公工具。 |
| `MarketSkillSubmitModal.tsx` | 在 Skill Hub 提报 Skill，保存运行方式和原包后提交审批。 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
