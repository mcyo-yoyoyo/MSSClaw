"""
[INPUT]: 从本次运行的输入目录读取含 site、rating 两列的 CSV。
[OUTPUT]: 输出各站点的统计 JSON 并保存 Excel。
[POS]: 评论分析 Skill 的离线统计脚本。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import csv
import json
import os
from collections import defaultdict
from pathlib import Path

from openpyxl import Workbook

inputs = list(Path(os.environ["MSSCLAW_INPUT_DIR"]).glob("*.csv"))
if len(inputs) != 1:
    raise ValueError("请上传一个 CSV 文件")

totals = defaultdict(lambda: [0, 0, 0])
with inputs[0].open(encoding="utf-8-sig", newline="") as source:
    reader = csv.DictReader(source)
    if not {"site", "rating"}.issubset(reader.fieldnames or []):
        raise ValueError("CSV 缺少 site 或 rating 列")
    for row in reader:
        site = (row["site"] or "").strip()
        rating = (row["rating"] or "").strip()
        if not site or rating not in {"1", "2", "3", "4", "5"}:
            raise ValueError(f"第 {reader.line_num} 行需要站点和 1 到 5 的整数评分")
        counts = totals[site]
        counts[0] += 1
        counts[1] += int(rating)
        counts[2] += int(rating) <= 2

if not totals:
    raise ValueError("CSV 没有评论记录")

book = Workbook()
sheet = book.active
sheet.title = "评论汇总"
sheet.append(["站点", "评论数", "均星", "差评数", "差评率"])
summary = []
for site, (count, stars, negative) in sorted(totals.items()):
    mean = round(stars / count, 2)
    sheet.append([site, count, mean, negative, negative / count])
    sheet.cell(sheet.max_row, 1).data_type = "s"
    sheet.cell(sheet.max_row, 5).number_format = "0.00%"
    summary.append(dict(site=site, count=count, mean=mean, negative=negative,
                        negative_pct=round(100 * negative / count, 2)))
book.save(Path(os.environ["MSSCLAW_OUTPUT_DIR"]) / "review-summary.xlsx")
print(json.dumps(summary, ensure_ascii=False))
