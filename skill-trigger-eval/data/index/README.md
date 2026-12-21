# 向量索引

Git 仓库不保存以下文件：

- `vectors.f32`
- `meta.json`
- `embed-cache.json`

`vectors.f32` 与 `meta.json` 请从 GitHub Release 的 `ctxforge-index-20261220.zip` 解压到本目录。

当前本地索引为 examples-only 模式：只包含 example 向量，不包含 body 向量。Release 资产应在最终重建后替换为同一模式。

`embed-cache.json` 可以不下载；重建索引时会自动生成。

校验：

```bash
shasum -a 256 ctxforge-index-20261220.zip
```
