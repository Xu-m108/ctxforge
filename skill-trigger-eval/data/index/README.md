# 向量索引

Git 仓库不保存以下文件：

- `vectors.f32`
- `meta.json`
- `embed-cache.json`

`vectors.f32` 与 `meta.json` 请从 GitHub Release 的 `ctxforge-index-20261220.zip` 解压到本目录。

当前本地索引为 examples-only 模式：12000 条 example 向量，不包含 body 向量。Release 资产应替换为同一模式。

当前资产：`ctxforge-index-20261220.zip`（约 41MB）

SHA256：`ecee4ddae105f8310e82b96865788ee0e2227eaaac2c32d2c5dbc6c4ce62942d`

`embed-cache.json` 可以不下载；重建索引时会自动生成。

校验：

```bash
shasum -a 256 ctxforge-index-20261220.zip
```
