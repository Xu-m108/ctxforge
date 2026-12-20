#!/usr/bin/env python3
"""可选的本机 OpenAI 兼容 embedding 服务（零 API 配额；用于离线建索引/评测）。

示例：
  python scripts/local-embedding-server.py \
    --model-dir ~/.cache/skill-embed/models/Qwen3-Embedding-0.6B \
    --port 8765

然后在其它终端：
  EMBEDDING_BASE_URL=http://127.0.0.1:8765/v1 \
  EMBEDDING_MODEL=Qwen3-Embedding-0.6B \
  EMBEDDING_DIMENSIONS=1024 \
  node scripts/build-vector-index.mjs --force

依赖（装在项目外 venv 即可，不写入仓库）：
  pip install torch transformers numpy safetensors
本脚本只提供 /v1/models 与 /v1/embeddings，不读取任何仓库数据或凭证。
"""
import argparse
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch
import torch.nn.functional as F
from transformers import AutoModel, AutoTokenizer


def parse_args():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True, help="本地 HuggingFace/ModelScope 格式模型目录")
    parser.add_argument("--model-name", default="Qwen3-Embedding-0.6B", help="返回给客户端的 model 字段")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--dimensions", type=int, default=1024, help="MRL 截断维度；<=0 表示不截断")
    parser.add_argument("--batch-size", type=int, default=32, help="单次前向的文本批大小")
    parser.add_argument("--max-length", type=int, default=512)
    parser.add_argument("--device", default="auto", choices=["auto", "cpu", "mps"])
    parser.add_argument("--dtype", default="auto", choices=["auto", "float32", "float16", "bfloat16"])
    return parser.parse_args()


def pick_device(requested):
    if requested != "auto":
        return requested
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def main():
    args = parse_args()
    device = pick_device(args.device)
    if args.dtype == "auto":
        dtype = torch.float16 if device == "mps" else torch.float32
    else:
        dtype = getattr(torch, args.dtype)
    if device == "cpu":
        torch.set_num_threads(max(1, min(8, os.cpu_count() or 4)))

    print(f"[local-embedding] loading model_dir={args.model_dir} device={device} dtype={dtype}", flush=True)
    tokenizer = AutoTokenizer.from_pretrained(args.model_dir, local_files_only=True)
    tokenizer.padding_side = "left"
    model = AutoModel.from_pretrained(args.model_dir, local_files_only=True, torch_dtype=dtype)
    model.to(device)
    model.eval()
    lock = threading.Lock()
    hidden_size = int(getattr(model.config, "hidden_size", args.dimensions))
    out_dim = min(args.dimensions, hidden_size) if args.dimensions and args.dimensions > 0 else hidden_size
    print(f"[local-embedding] ready hidden={hidden_size} out_dim={out_dim} batch={args.batch_size} max_len={args.max_length}", flush=True)

    def embed_texts(texts):
        vectors = []
        total_tokens = 0
        for start in range(0, len(texts), max(1, args.batch_size)):
            batch = texts[start:start + max(1, args.batch_size)]
            encoded = tokenizer(
                batch,
                padding=True,
                truncation=True,
                max_length=args.max_length,
                return_tensors="pt",
            )
            total_tokens += int(encoded["attention_mask"].sum().item())
            encoded = {key: value.to(device) for key, value in encoded.items()}
            with lock, torch.inference_mode():
                output = model(**encoded)
                # Qwen3-Embedding：last-token pooling（左侧 padding，最后一个位置为真实 token）。
                pooled = output.last_hidden_state[:, -1]
                if out_dim < pooled.shape[-1]:
                    pooled = pooled[:, :out_dim]
                normalized = F.normalize(pooled.float(), p=2, dim=-1)
            vectors.extend(normalized.cpu().tolist())
        return vectors, total_tokens

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def _send_json(self, status, payload):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path.rstrip("/") in ("/v1/models", "/models"):
                self._send_json(200, {
                    "object": "list",
                    "data": [{"id": args.model_name, "object": "model", "owned_by": "local"}],
                })
                return
            self._send_json(404, {"error": {"message": "not found"}})

        def do_POST(self):
            if self.path.rstrip("/") not in ("/v1/embeddings", "/embeddings"):
                self._send_json(404, {"error": {"message": "not found"}})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
                raw_input = payload.get("input")
                if isinstance(raw_input, str):
                    texts = [raw_input]
                elif isinstance(raw_input, list) and all(isinstance(item, str) for item in raw_input):
                    texts = raw_input
                else:
                    self._send_json(400, {"error": {"message": "input must be string or string[]"}})
                    return
                started = time.time()
                vectors, prompt_tokens = embed_texts(texts)
                print(
                    f"[local-embedding] embed n={len(texts)} tokens={prompt_tokens} "
                    f"elapsed={time.time() - started:.2f}s",
                    flush=True,
                )
                self._send_json(200, {
                    "object": "list",
                    "model": payload.get("model") or args.model_name,
                    "data": [
                        {"object": "embedding", "index": index, "embedding": vector}
                        for index, vector in enumerate(vectors)
                    ],
                    "usage": {"prompt_tokens": prompt_tokens, "total_tokens": prompt_tokens},
                })
            except Exception as error:  # noqa: BLE001 - 返回 JSON 错误，便于客户端重试/诊断
                print(f"[local-embedding] error: {error}", flush=True)
                self._send_json(500, {"error": {"message": str(error)}})

        def log_message(self, format, *log_args):  # noqa: A002
            return

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[local-embedding] listening http://{args.host}:{args.port}/v1", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
