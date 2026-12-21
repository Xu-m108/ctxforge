# 1000 技能 × 12 条固定槽位 examples 复核

日期：2026-12-21

## 数据

- 1000 个技能全部生成 12 条固定槽位 examples，共 12000 条
- 生成模型：`commandcode/deepseek/deepseek-v4.1-flash`
- 校验：1000 个目录均有 12 条，重复 0，缺少 0
- 索引：examples-only，12000 条向量，1024 维，46.9MB
- 查询集：120 条匹配查询 + 50 条 OOD（25 dev / 25 test）
- floor：0.6278（dev OOD 校准，test OOD 只报告）

## 结果

| 指标 | 旧 JSON examples（5825 条） | 新 12 槽位 examples（12000 条） |
| --- | ---: | ---: |
| recall@1 | 65.0% | **68.3%** |
| recall@3 | 76.7% | **81.7%** |
| recall@5 | 80.8% | **88.3%** |
| MRR | 0.722 | **0.758** |
| test OOD 误匹配 | 0 / 25 | **0 / 25** |
| 正常查询被 floor 拦截 | 0 / 120 | **0 / 120** |

## 按查询类型

| 类型 | recall@1 | recall@3 | recall@5 | MRR |
| --- | ---: | ---: | ---: | ---: |
| 中文改写 paraphrase | 73.3% | 88.3% | **95.0%** | 0.809 |
| 中文具体细节 specific | 45.0% | 55.0% | **65.0%** | 0.530 |
| 英文 english | 65.0% | 80.0% | **85.0%** | 0.731 |
| 中英混合 cross-lingual | 80.0% | 90.0% | **95.0%** | 0.861 |

specific 从 45% → 65%，提升最大，但仍然是短板。

## 结论

- 全量替换 12 条固定槽位后，examples-only recall@5 从 **80.8% 提升到 88.3%**，recall@1 从 65.0% 到 68.3%。
- OOD 控制没有退化：test 25 条 OOD 仍然 0 误匹配，正常查询 0 被 floor 拦截。
- 已经接近 90% 的 recall@5，但还没有达到；specific 查询仍只有 65%。
- 下一步应该优先补 specific 槽位的具体字段、错误码、版本号和边界情况，而不是继续增加泛化例子。
- 当前仍是单一 embedding 模型 `Qwen3-Embedding-0.6B`；换 4B/8B 可能继续提升，但需要重新校准 floor。

## 产物

- `results/examples-only-retrieval/summary-12.json`
- `results/examples-only-retrieval/rows-12.json`
- `data/vector-eval/floor-examples-only.json`
- `data/index/meta.json`（12000 条 examples-only 索引）

## 触发回归（12 槽位索引）

- 模型：`commandcode/deepseek/deepseek-v4.1-flash`
- 40 条用例：**100%（40/40）**
- TP=20，FN=0，TN=20，FP=0
- 工具调用：49 次
- `search_query`：24 次，全部返回 5 条；`kinds=["example"]`，body 分量全部为 null
- 超时：2 条（超时前已发生工具调用，仍计 TP）

结论：全量 12 槽位索引和 floor=0.6278 接入后，触发回归仍为 40/40，没有因为 examples-only 改动出现漏触发或误触发。
