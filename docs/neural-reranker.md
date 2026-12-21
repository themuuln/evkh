# Optional Local Neural Reranker

`evkh` ships with **zero bundled model weights** and runs completely offline using deterministic format parsers plus a clean-room BM25/morphological scorer.

If you want optional local neural reranking on top of the lexical shortlist (`shortlistForNeural`, capped at 128 candidate lines so neural CPU stays bounded), you can wire either:

1. **A local or tunneled HTTP scorer** via `--scorer-url <url>` / `EVKH_SCORER_URL` (for `evkh` CLI/MCP/HTTP) or `EVKH_URL` (for `evkhClient()`), implementing `POST /v1/score` (or `/v1/spotlight`). If unreachable, `evkh` automatically falls back to local lexical folding.
2. **The included optional Python stdio worker** [`scripts/rerank_worker.py`](../scripts/rerank_worker.py).

For SSH-tunnel and private Tailscale remote-host setups (never bind `0.0.0.0` on untrusted networks; `evkh serve` ships without built-in auth/TLS), see [`docs/agent-setup.md`](./agent-setup.md#4-local-vs-remote-host-guide).

## Using `scripts/rerank_worker.py`

The worker enforces single-threaded CPU execution (`OMP_NUM_THREADS=1`, `OPENBLAS_NUM_THREADS=1`, `MKL_NUM_THREADS=1`, `VECLIB_MAXIMUM_THREADS=1`, `TOKENIZERS_PARALLELISM=false`, `HF_HUB_OFFLINE=1`) and speaks one JSON object per line over `stdin`/`stdout`.

### Protocol

```json
// Request (stdin)
{"items": ["line 1", "line 2"], "questions": ["query"], "source": "optional"}

// Response (stdout)
{"scores": [[0.12, 0.87]], "backend": "python-worker", "model": "<name>"}
```

### Supplying Your Own Model

```bash
export EVKH_RERANK_MODEL=/path/to/local-cross-encoder
python3 scripts/rerank_worker.py
```

If `sentence_transformers` or `EVKH_RERANK_MODEL` is unavailable, the worker degrades cleanly to a deterministic lexical fallback without crashing.

## License Reminder

Before redistributing any model weights, tokenizers, or derived ranking matrices alongside `evkh`, complete the checklist in [`docs/distribution-rights.md`](./distribution-rights.md). Specifically check dataset terms for MS MARCO-derived fine-tunes, as they often restrict commercial redistribution.
