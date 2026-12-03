---
name: review-analysis
description: 汇总用户上传的评论 CSV，按站点计算均星和差评率，生成 Excel 报表。
---

# 评论分析

在输入目录读取一个 UTF-8 CSV。表头必须包含 site 和 rating。rating 是 1 至 5 的整数。每行代表一条评论，1 至 2 星计为差评。

使用此包的 scripts/summarize.py 计算指标。以 python3 执行该文件。脚本从环境变量 MSSCLAW_INPUT_DIR 读取输入，在 MSSCLAW_OUTPUT_DIR 写入 review-summary.xlsx，同时在标准输出中给出按站点汇总的 JSON。

根据脚本输出答复用户，写明各站点的样本量、均星、差评数和差评率。若用户要求行动建议，先指出需要复核的站点和样本量。遇到空表或格式错误，说明用户需要修正哪一列。只依据本次上传的数据作答。
