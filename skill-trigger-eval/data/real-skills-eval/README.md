# data/real-skills-eval

真实技能（`data/real-skills`）的检索评测查询集与校准记录。与 `data/vector-eval`（合成技能基准）分开维护。

## 当前正式查询集

```text
queries.jsonl     # 72 条匹配查询 + 40 条 easy OOD（floor 校准用）
ood-easy.jsonl    # 40 条 easy OOD，20 dev / 20 test
ood-hard.jsonl    # 10 条 hard OOD，5 dev / 5 test，仅报告，不参与 floor
queries-meta.json # 数量、分层、hard OOD id 列表
```

匹配查询构成：24 个技能 × 3 条。

| 类型 | 数量 | 说明 |
| --- | ---: | --- |
| paraphrase | 24 | 中文改写，带技能独有术语 |
| specific | 24 | 带参数、失败分支、边界条件 |
| english | 12 | 纯英文 |
| cross-lingual | 12 | 中英混合 |

## OOD 分层

| 层 | 数量 | 用途 |
| --- | ---: | --- |
| easy | 40 | floor 校准；日常、生活、自然常识，明确不属于任何技能领域 |
| hard | 10 | 仅报告；与技能领域接近的边界问题（学习记忆、沟通、笔记整理、摄影、专注、睡眠） |

分层原因：hard OOD 与 `research`、`xlsx`、`docx` 等技能语义接近，用它们校准 floor 会逼着阈值去拦正常查询，导致阈值不可用。因此阈值只用 easy OOD 校准，hard OOD 单独报告模型 `none` 表现。

## 历史实验文件

```text
queries-24ood.jsonl        # 最初版本：72 匹配 + 24 OOD
floor-24ood.json           # 最初版本校准结果
queries-50ood.json         # 50 OOD 版本（清理前）
queries-50ood-mixed.jsonl  # 50 OOD 混合版备份
floor-examples-only.json   # 50 OOD 版本校准结果
floor-easy.json            # 仅 easy OOD 的分数校准结果
ood-source.json            # OOD 来源与剔除记录
```

这些文件用于对照，不代表当前正式配置。另有 `data/real-skills-eval-v2/`：一次更严格的匹配查询重写实验（强制带正文术语、加大与 examples 的差异），recall@1 反而降到 65.3%，未采用，仅作记录。

## 生产配置

生产使用低分保险线而不是高 floor：

```json
{
  "kinds": ["example"],
  "topK": 5,
  "minScore": 0.35
}
```

判定流程：

```text
top1 < 0.35            → 直接返回无匹配，不调用模型
top1 >= 0.35           → 固定返回 top-5，由模型选择 id 或 none
```

`floor-easy.json` / `floor-examples-only.json` 里的 floor（约 0.47）只是实验记录，不用于生产，因为它在 0.6B embedding 上无法同时满足 easy OOD ≤5% 和正常查询不被拦截。

## 结果

```text
results/real-top5-selection/   # 72 匹配 + 40 easy OOD 的 top-5 选择评测
results/real-top5-hard/        # 10 条 hard OOD 的 none 判定
```

结论：top-5 93.1%，端到端 91.7%，easy OOD none 95.0%，hard OOD none 100%。

## 重新生成与校准

```bash
# 重建真实技能索引
node scripts/build-vector-index.mjs --skills-dir data/real-skills --out data/index-real

# 校验真实技能格式与 examples
node scripts/check-real-skills.mjs --dir data/real-skills

# 重新生成匹配查询（读取 SKILL.md，不读 examples）
node scripts/build-real-matching-queries.mjs

# 仅用 easy OOD 校准分数 floor（实验用途）
EMBEDDING_BASE_URL=http://127.0.0.1:8766/v1 \
EMBEDDING_MODEL=Qwen3-Embedding-0.6B \
node eval/calibrate-examples-only-floor.mjs \
  data/real-skills-eval/queries.jsonl \
  data/index-real \
  data/real-skills-eval/floor-easy.json
```
