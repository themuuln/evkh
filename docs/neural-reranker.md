# Optional Local Neural Reranker

`evkh` runs completely offline using deterministic format parsers plus a small built-in line-ranking model. No third-party weights are bundled.

## Built-in line ranking

When no parser applies and the caller passes no scores, `src/core/line-model.ts` ranks the lines: 288 gradient-boosted trees over 63 features per line (query match, line shape, surroundings, position). It is 70 KB, has no dependencies, and takes about 2 ms for a typical 24 KB output. The query must share at least one term with the text; otherwise the output passes through unchanged.

Share of the essential lines kept, on 385 held-out real tool outputs over 3,900 characters (output passed through unfolded counts as fully kept). Essential lines were marked by a language model in two independent passes, not by people:

| Mode | Lines kept before (BM25) | Lines kept now | Output size before | Output size now |
| --- | ---: | ---: | ---: | ---: |
| `conservative` | 84.9% | 87.6% | 80.7% | 80.5% |
| `balanced` | 70.7% | 75.3% | 64.3% | 65.3% |
| `aggressive` | 58.9% | 64.6% | 53.6% | 54.8% |

Cut lines stay recoverable from the snapshot store.

## External rerankers

If you want optional local neural reranking on top of the built-in shortlist (`shortlistForNeural`, capped at 128 candidate lines so neural CPU stays bounded), you can wire either:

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
