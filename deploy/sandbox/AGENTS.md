# sandbox/

> L2 | [项目索引](../../AGENTS.md)

`Dockerfile.python` 构建离线 Python 镜像。以 UID 10001 运行。

`examples/excel-summary/skill.json` 声明固定脚本的输入、入口、产物及资源上限。
`examples/excel-summary/scripts/main.py` 读取 Excel，输出汇总工作簿和行列数说明。

`examples/review-analysis/SKILL.md` 指导 Agent 按站点分析评论。
`examples/review-analysis/scripts/summarize.py` 读取 CSV，输出汇总工作簿与统计 JSON。

[PROTOCOL]: Update this header on change, then check AGENTS.md
