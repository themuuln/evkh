# Third-Party Licenses & Distribution Rights

## Bundled Runtime Dependencies

`evkh` v1.0.0 has **zero** runtime npm dependencies and bundles **zero** third-party model weights, tokenizers, or derived matrices. The line-ranking model in `src/core/line-model-data.ts` was trained for `evkh`; see [`docs/neural-reranker.md`](./docs/neural-reranker.md#built-in-line-ranking).

- Core source code, deterministic parsers, lexical BM25 scorer, snapshot store, CLI, stdio MCP server, HTTP server, adapters, benchmark suite, and dashboard renderer are original MIT-licensed code (see [LICENSE](./LICENSE)).
- Runtime uses standard Node.js (>=20) or Bun (>=1.2) built-in modules only.

## Optional User-Supplied Neural Scorers

`evkh` supports connecting to an optional local Python worker or loopback HTTP scorer configured by the user. If you supply external model weights, tokenizers, or derived artifacts, verify their upstream license before redistribution:

| Component type | Example | Redistribution check |
| --- | --- | --- |
| Transformer library & model code | Hugging Face `transformers`, ONNX Runtime | Typically Apache-2.0 or MIT; check exact version |
| Base pretrained weights | Encoder models (e.g., MiniLM, DeBERTa) | Verify model card license (commonly MIT or Apache-2.0) |
| Dataset-derived fine-tunes | MS MARCO-trained checkpoints | **Important:** MS MARCO dataset terms restrict commercial redistribution of certain derived artifacts; verify the specific checkpoint's model card before redistributing weights |
| Tokenizers & vocabularies | WordPiece / SentencePiece files | Verify tokenizer license alongside weights |

`evkh` does **not** download, embed, or redistribute any pretrained weights or datasets. See [docs/distribution-rights.md](./docs/distribution-rights.md) for the release checklist.
