# 真实技能 hard OOD 选择评测

`hard OOD` 指语义上不属于任何真实技能、但和技能领域接近的边界问题（学习记忆、沟通、笔记整理、手机摄影、专注、睡眠建议等）。

这批样本**只用于报告**，不参与 floor 校准，也不作为“必须 5% 以内”的指标。

## 配置

| 项 | 值 |
| --- | --- |
| 模型 | `commandcode/deepseek/deepseek-v4.1-flash` |
| 索引 | `data/index-real`（examples-only，240 条 examples） |
| 查询集 | `data/real-skills-eval/ood-hard.jsonl`（10 条，5 dev / 5 test） |
| 低分保险线 | `minScore = 0.35` |

命令：

```bash
node eval/run-top5-selection-eval.mjs \
  --queries data/real-skills-eval/ood-hard.jsonl \
  --index data/index-real \
  --skills-dir data/real-skills \
  --min-score 0.35 \
  --out results/real-top5-hard
```

## 结果

```text
10 / 10 选择 none
none 率 100%
低分自动 none：0 条（全部由模型判断）
```

说明：

- 这批问题 top-1 分数都不低于 `0.35`，没有被低分保险线拦截；
- 全部由 DeepSeek V4.1 Flash 在看 top-5 摘要后主动选择 `none`；
- 说明“模型判断 none”对边界 OOD 也有效，而这正是单一分数阈值做不到的部分。

## 结论

hard OOD 证明了低分保险线不是唯一防线：真正区分边界样本的是模型对候选摘要的语义判断。因此阈值校准应继续使用 easy OOD，hard OOD 单独报告。
