# org/

> L2 · [项目索引](../../../../../AGENTS.md)

| 文件 | 职责 |
| --- | --- |
| `OrgRolesPage.tsx` | 配置角色与菜单授权。可编辑用户可从列表删除关联成员数为零的角色。 |
| `OrgMembersPage.tsx` | 组合姓名或邮箱、角色、状态、领域和区域筛选。编辑成员账号、角色和归属。 |
| `memberImportSheet.ts` | 读取批量导入表格并生成成员导入行。 |
| `OrgDeptsPage.tsx` | 编辑区域和领域字典，支持带浮起景深动效的拖拽排序，并实时同步首页侧栏。 |
| `orgDeptOrder.ts` | 计算区域/领域重排后的连续 `sort` 变更集。 |
| `OrgAuditPage.tsx` | 按资产模块和操作类型查询操作日志。 |
| `orgShared.tsx` | 提供菜单编辑权判断、提示和操作控件样式。 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
