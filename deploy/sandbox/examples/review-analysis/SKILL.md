---
name: review-analysis
description: 汇总用户上传的评论 CSV，按站点计算均星和差评率，生成 Excel 报表。
---

# 评论分析

使用用户上传的一个 UTF-8 CSV。表头必须包含 site 和 rating。rating 是 1 至 5 的整数。每行代表一条评论，1 至 2 星计为差评。

在原生 Worker 中调用 `summarize_reviews` 计算指标、生成 `review-summary.xlsx`。需要确定输入文件时先用 `list_inputs` 查看本次上传。

在容器中使用 `python3` 执行包内 `scripts/summarize.py`。脚本从 `MSSCLAW_INPUT_DIR` 读取输入，在 `MSSCLAW_OUTPUT_DIR` 写入同名工作簿，并输出统计 JSON。

根据工具返回的统计答复用户，写明各站点的样本量、均星、差评数和差评率。若用户要求行动建议，先指出需要复核的站点和样本量。遇到空表或格式错误，说明用户需要修正哪一列。只依据本次上传的数据作答。
