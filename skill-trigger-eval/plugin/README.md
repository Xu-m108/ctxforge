# ctxforge OpenCode 插件

这是正式的 OpenCode V2 插件入口。它注册一个 `skills(query?, id?)` 工具：

- 只使用 examples-only 向量检索；
- 固定返回 top-5 候选摘要（id、标题、描述、分数）；
- 模型从 5 条里选一个后，再用 `id` 加载该技能正文；
- `name` / `description` 只用于候选展示和模型选择，不进入 examples 向量打分。

## 安装

推荐用仓库根目录的安装器（会自动校验技能、准备索引、写配置）：

```bash
node scripts/install.mjs \
  --project /path/to/project \
  --skills-dir /path/to/project/skills \
  --build-index
```

也可以手动把本目录链接或复制到项目的 `.opencode/plugins/`：

```bash
mkdir -p .opencode/plugins
ln -s /path/to/ctxforge/skill-trigger-eval/plugin .opencode/plugins/ctxforge
```

`@opencode/plugin` 由 OpenCode 提供，不需要额外安装。

## 配置

在项目根目录创建 `ctxforge.plugin.json`：

```json
{
  "skillsDir": "./skills",
  "indexDir": "./.ctxforge/index",
  "minScore": 0.35,
  "embedding": {
    "baseUrl": "http://127.0.0.1:8766/v1",
    "model": "Qwen3-Embedding-0.6B",
    "dimensions": 1024
  }
}
```

也可以放在 `.ctxforge/plugin.json`，或在 OpenCode 插件 options 里覆盖同名配置。

字段：

- `skillsDir`：技能目录，每个技能一个子目录，至少包含 `SKILL.md`；`meta.json` 可选，只用于展示名称/描述。
- `indexDir`：`vectors.f32` 和 `meta.json` 所在目录。
- `minScore`：低分保险线；低于该分数直接返回无匹配，其余交给模型判断 `id` 或 `none`。
- `embedding`：OpenAI 兼容 embedding 服务；可用 `EMBEDDING_BASE_URL` / `EMBEDDING_MODEL` / `EMBEDDING_DIMENSIONS` 环境变量覆盖。

## 索引

索引必须和 `skillsDir` 对应，并且维度与 `embedding.dimensions` 一致。

### 用自己的技能构建

```bash
EMBEDDING_BASE_URL=http://127.0.0.1:8766/v1 \
EMBEDDING_MODEL=Qwen3-Embedding-0.6B \
EMBEDDING_DIMENSIONS=1024 \
node skill-trigger-eval/scripts/build-vector-index.mjs \
  --skills-dir /path/to/skills \
  --out /path/to/.ctxforge/index \
  --examples-only --force
```

### 使用仓库自带索引

从 Release 下载 `ctxforge-index-20261220.zip`，解压出 `vectors.f32`、`meta.json` 到 `indexDir`。当前索引为 12000 条 examples-only 向量，对应仓库里的 1000 个合成技能，SHA256：

```text
ecee4ddae105f8310e82b96865788ee0e2227eaaac2c32d2c5dbc6c4ce62942d
```

查询时仍然需要 embedding 服务：可以用本机 `scripts/local-embedding-server.py`，也可以配置远程 OpenAI 兼容接口。

## 打包

```bash
npm run plugin:pack
```

产物只包含 `*.js`、`README.md` 和 `ctxforge.plugin.example.json`，不含索引和评测数据。包字段里声明了 `repository`、`license` 和 `files`，但仍是 `private: true`，没有发布到 npm。

## 评测兼容

如果项目里存在 `.skill-eval/variant.json`，插件会自动进入评测模式，读取 `.skill-eval/catalog.json`、`.skill-eval/index` 和 `.skill-eval/embedding.json`。这是为了让现有 40 条触发回归不需要改目录结构。
