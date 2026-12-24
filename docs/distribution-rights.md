# Distribution Rights & License Verification

## Shipped Core (`evkh` v1.0.0)

- **Code license:** MIT ([LICENSE](../LICENSE)).
- **Runtime dependencies:** None (zero entries in `package.json` `dependencies`).
- **Bundled weights/tokenizers/datasets:** None.
- **Generated build output:** `dist/cli.js` and `dist/index.js` contain solely `evkh`'s own TypeScript modules compiled for Node.js/Bun built-ins.

## Before Redistributing Any Optional Neural Scorer Bundle

If a downstream distributor later bundles an optional Python worker, model checkpoint, tokenizer, or derived ranking matrix, complete every item below before publishing:

1. **Model architecture/code license** — confirm upstream repository license (e.g., Apache-2.0, MIT) and include required notices.
2. **Pretrained base weight license** — verify the exact model card and revision SHA.
3. **Fine-tuning dataset restrictions** — specifically check MS MARCO-derived checkpoints, as MS MARCO dataset terms contain non-commercial/redistribution constraints that may apply to derived weights or distilled artifacts.
4. **Tokenizer and vocabulary files** — verify redistribution permission for WordPiece/SentencePiece/BPE assets.
5. **Attribution and NOTICE file** — record upstream commit hashes, checksums, and licenses in `THIRD_PARTY_LICENSES.md`.

Because `evkh` v1.0.0 ships with deterministic parsers, a clean-room BM25/structural scorer and its own line-ranking model (plus an optional pluggable user-supplied scorer interface), no third-party code or weights restrict MIT distribution. The line-ranking model was trained on private tool outputs labelled by a commercial language model: it contains only numeric thresholds, but the owner should confirm that provider's terms before publishing a release with it.
