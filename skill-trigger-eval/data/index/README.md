# 向量索引

Git 仓库不保存以下文件：

- `vectors.f32`
- `meta.json`
- `embed-cache.json`

`vectors.f32` 与 `meta.json` 请从 GitHub Release 的 `ctxforge-index-20261220.zip` 解压到本目录。

`embed-cache.json` 可以不下载；重建索引时会自动生成。

校验：

```bash
shasum -a 256 ctxforge-index-20261220.zip
```
