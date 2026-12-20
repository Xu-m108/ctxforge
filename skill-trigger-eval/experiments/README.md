# 场景式 examples 试验记录

本目录保留“场景式 examples / 查询”从 8 条、12 条到固定槽位的逐轮验证数据与报告。

| 目录 / 文件 | 内容 |
| --- | --- |
| `rich-pilot/` | 10 个失败技能 + 10 个干扰技能的小范围试验；`rich-examples/` 每技能 8 条，`target-queries/` 每技能 2 条 |
| `full-pilot/` | 随机 30 技能、60 查询、全量 1000 索引；旧 examples 与 8 条场景式 examples 对比 |
| `full-pilot-12/` | 同一批 30 技能，在 8 条基础上补到 12 条 |
| `full-pilot-fixed/` | 同一批 30 技能，12 条固定槽位 examples |
| `rich-example-pilot.md` | 第一轮小范围试验报告 |
| `full-pilot-example-report.md` | 随机 30 技能、8 条 examples 报告 |
| `full-pilot-12-report.md` | 12 条自由补全 examples 报告 |
| `full-pilot-fixed-report.md` | 12 条固定槽位 examples 报告 |

所有检索均为 examples-only（不使用正文向量）；报告中的分数只用于比较不同 examples 写法，最终生产接入仍需重新校准 top-5 和置信度门槛。
