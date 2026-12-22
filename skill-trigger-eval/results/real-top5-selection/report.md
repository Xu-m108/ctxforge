# 真实技能 top-5 选择评测

## 配置

| 项 | 值 |
| --- | --- |
| 模型 | `commandcode/deepseek/deepseek-v4.1-flash` |
| 索引 | `data/index-real`（examples-only，24 技能 / 240 条 examples，1024 维） |
| 技能目录 | `data/real-skills` |
| 查询集 | `data/real-skills-eval/queries.jsonl`（72 匹配 + 40 easy OOD） |
| 低分保险线 | `minScore = 0.35` |
| 固定候选数 | top-5 |

命令：

```bash
node eval/run-top5-selection-eval.mjs \
  --queries data/real-skills-eval/queries.jsonl \
  --index data/index-real \
  --skills-dir data/real-skills \
  --min-score 0.35 \
  --out results/real-top5-selection
```

## 结果

```text
top-5 命中：       93.1%
模型 5 选 1：      91.7%
候选命中时选对：   98.5%
easy OOD none：    95.0%（2/40 误选）
低分自动 none：    5 条
```

按查询类型：

| 类型 | n | top-5 命中 | 最终选对 |
| --- | ---: | ---: | ---: |
| paraphrase | 24 | 91.7% | 87.5% |
| specific | 24 | 91.7% | 91.7% |
| english | 12 | 100% | 100% |
| cross-lingual | 12 | 91.7% | 91.7% |

## 与高 floor 方案对比

| 方案 | 正常查询被拦 | top-5 可用 | 端到端 | easy OOD 误选 |
| --- | ---: | ---: | ---: | ---: |
| `minScore = 0.6278` | 10 / 72 | 83.3% | — | 0 / 25 |
| `minScore = 0.35` + 模型 `none` | 0 / 72 | 93.1% | 91.7% | 2 / 40 |

高 floor 把 10 条正常查询挡在模型之前；低分保险线只处理明显无关的问题，其余交给模型判断 `id` 或 `none`。

## 失败样例

easy OOD 被误选（2 条）：

```text
O033 冰箱里的剩菜放几天就不能吃了        → research（0.426）
O046 为什么下雨之前会觉得特别闷          → research（0.445）
```

匹配查询未选对（6 条）：

```text
R028 playwright-best-practices 查询 → playwright-cli
R032 pptx 查询 → none
R040/R041/R042 research 查询 → none
R043 skill-creator 查询 → none
```

其中 4 条（R032/R040/R041/R042/R043 里的 none）是模型主动 `none`，属于提示词偏保守；后续可在“候选命中但模型回 none”时加一次重试或更明确的二选一提示。

## 局限

- 只有 24 个真实技能，样本量小，单条错误对比例影响约 1.4%。
- easy / hard OOD 由人工划分，划分标准尚未写成规则。
- 低分保险线 `0.35` 只针对当前 embedding 与当前 examples，换模型或重建索引后需重新校准。
