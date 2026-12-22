# data/real-skills

真实技能目录（从 `~/.agents/skills` 导入），用于在真实技能上验证触发与检索，不与 `data/skills`（1000 个合成技能基准集）混用。

## 目录格式

```text
data/real-skills/<skill-id>/
├── SKILL.md      # 上游原样拷贝（frontmatter 保留，检索时由 chunker 剥离）
├── examples.txt  # 一行一条用户请求例句；空行与 # 开头行会被忽略
└── meta.json     # 溯源与指纹：来源仓库、bodyHash、examples 数量与 hash
```

`examples.txt` 约定（与 `scripts/lib/skill-examples.mjs` 的读取逻辑一致）：

- 一行一条，纯文本；`- `、`1. `、`1、` 前缀会被自动剥掉，但不要写。
- 每个技能 6–12 条；优先覆盖 12 类场景，不能自然覆盖的槽位不强行凑满。
- 只放正例；反例放 `negative-examples.txt`，不进入 examples 索引。
- 不出现技能名，不出现「请调用某技能」这类元话术。
- 长度 8–160 字，不重复。

## 导入与校验

```bash
# 1) 重新从已安装技能导入（保留已有 examples.txt）
npx skills ls -g --json > /tmp/skills-ls.json
node scripts/import-real-skills.mjs --manifest /tmp/skills-ls.json --out data/real-skills

# 2) 校验目录格式与 examples 规则
node scripts/check-real-skills.mjs --dir data/real-skills

# 3) 用真实技能目录建索引（不触碰 data/index 基准索引需自行换 --out）
node scripts/build-vector-index.mjs --skills-dir data/real-skills --out data/index-real
```

## 与合成基准集的差异

| 维度 | data/skills | data/real-skills |
| --- | --- | --- |
| 数量 | 1000（30 精细 + 970 模板） | 24（真实上游技能） |
| 正文语言 | 中文模板 | 上游原文（多数英文） |
| examples 来源 | LLM 只读正文生成 | 人工按场景撰写（本仓库内） |
| 用途 | 触发/检索回归基准 | 真实技能上的可信度验证 |
