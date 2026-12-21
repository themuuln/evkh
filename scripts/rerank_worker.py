#!/usr/bin/env python3
"""Optional local single-threaded reranker worker for evkh (JSONL over stdio).

ZERO weights are bundled with evkh. Supply your own local model path via
EVKH_RERANK_MODEL (verify model/tokenizer/dataset licenses before redistributing).

Protocol (one JSON object per line):
  Request:  {"items": ["line 1", ...], "questions": ["query"], "source": "optional"}
  Response: {"scores": [[0.1, ...]], "backend": "python-worker", "model": "<name>"}
"""

import json
import os
import sys

# Force single-threaded CPU execution to keep host responsive.
for var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
    os.environ.setdefault(var, "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("HF_HUB_OFFLINE", "1")


def load_cross_encoder(model_path: str):
    """Attempt to load a user-supplied sentence_transformers CrossEncoder."""
    if not model_path:
        return None
    try:
        from sentence_transformers import CrossEncoder  # type: ignore

        return CrossEncoder(model_path, device="cpu")
    except Exception as exc:  # pragma: no cover
        sys.stderr.write(f"evkh rerank_worker: model load failed ({exc}); using lexical fallback\n")
        return None


def lexical_fallback(items, questions):
    rows = []
    for q in questions:
        q_terms = {t for t in q.lower().split() if len(t) >= 2}
        row = []
        for item in items:
            low = item.lower()
            hits = sum(1 for t in q_terms if t in low)
            row.append(round(hits / max(1, len(q_terms)), 6))
        rows.append(row)
    return rows


def main():
    model_path = os.environ.get("EVKH_RERANK_MODEL", "").strip()
    model = load_cross_encoder(model_path)
    model_name = os.path.basename(model_path) if model is not None else "lexical-fallback"

    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            items = req.get("items") or []
            questions = req.get("questions") or [""]
            if model is not None and items:
                rows = []
                for q in questions:
                    pairs = [(q, it) for it in items]
                    preds = model.predict(pairs, batch_size=16, show_progress_bar=False)
                    rows.append([float(x) for x in preds])
            else:
                rows = lexical_fallback(items, questions)
            sys.stdout.write(json.dumps({"scores": rows, "backend": "python-worker", "model": model_name}) + "\n")
            sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(json.dumps({"error": str(exc)}) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
