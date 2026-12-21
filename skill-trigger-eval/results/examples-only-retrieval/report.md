# Examples-only 检索补测

日期：2026-12-21

## 设置

- 索引：`data/index`，examples-only，5825 条 example 向量，1024 维
- 查询集：120 条匹配查询 + 50 条 OOD
- OOD 拆分：25 条 dev / 25 条 test
- floor：0.5954（dev OOD 校准，test OOD 只报告）
- 检索：只计算 example 分量，固定 top-5

## 结果

| 指标 | 结果 |
| --- | ---: |
| recall@1 | **65.0%** |
| recall@3 | **76.7%** |
| recall@5 | **80.8%** |
| MRR | **0.722** |
| 匹配查询被 floor 拦截 | 0 / 120 |
| dev OOD 误匹配 | 1 / 25（4.0%） |
| test OOD 误匹配 | **0 / 25（0%）** |

## 按查询类型

| 类型 | 数量 | recall@1 | recall@3 | recall@5 | MRR |
| --- | ---: | ---: | ---: | ---: | ---: |
| 中文改写 paraphrase | 60 | 75.0% | 86.7% | 90.0% | 0.818 |
| 英文 english | 20 | 60.0% | 75.0% | 80.0% | 0.690 |
| 中英混合 cross-lingual | 20 | 70.0% | 85.0% | 90.0% | 0.769 |
| 中文具体细节 specific | 20 | **35.0%** | **40.0%** | **45.0%** | **0.419** |

## 按 split

| split | 数量 | recall@1 | recall@3 | recall@5 | MRR |
| --- | ---: | ---: | ---: | ---: | ---: |
| dev | 48 | 62.5% | 72.9% | 81.3% | 0.703 |
| test | 72 | 66.7% | 79.2% | 80.6% | 0.734 |

## 结论

- examples-only 的 OOD 控制已经达标：test OOD 0/25 误匹配，匹配查询 0/120 被 floor 拦截。
- 但是 overall recall@5 只有 80.8%，离可用还有差距。
- 最大短板是 **specific 查询**：20 条里只有 9 条进前 5，说明用户带具体字段、版本、错误码、边界条件时，examples 里缺少对应说法。
- 下一步应优先补 specific 场景的 examples，而不是继续调 floor；floor 已经能很好地区分 OOD 和正常查询。
- 本结果使用当前 1000 技能里的旧 examples；30 个技能试验中的 12 条固定槽位 examples 还没有全量替换。

## 产物

- `results/examples-only-retrieval/summary.json`
- `results/examples-only-retrieval/rows.json`
- `data/vector-eval/floor-examples-only.json`

## 触发回归补测（v2-examples-only）

- 模型：`commandcode/deepseek/deepseek-v4.1-flash`
- 用例：40 条（20 应调用 / 20 不应调用）
- 准确率：**100%（40/40）**
- 混淆矩阵：TP=20，FN=0，TN=20，FP=0
- 插件工具调用：48 次
- 向量检索：26 次 `search_query`，全部返回 5 条，`kinds=["example"]`，body 分量为 `null`
- 超时：1 条（超时前已发生工具调用，仍计 TP）

结论：examples-only 插件在真实 40 条触发用例上仍为 40/40，固定 top-5、只算 example、floor 0.5954 都正常生效。
