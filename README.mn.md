<p align="center">
  <img src="./assets/hero.svg" alt="evkh — Хэрэгцээгүй шуугианыг эвхэж, бодит нотолгоог бүрэн хадгална." width="100%" />
</p>

<h1 align="center">evkh</h1>

<p align="center">
  <em>Монгол <strong>эвхэх</strong> хэмээх үгнээс.</em><br />
  AI coding agent-уудад зориулсан локал, CPU хязгаартай, буцаан сэргээгддэг context folding, кодын бүтцийн тойм (outline), болон SHA-256 баталгаатай яг мөрөөр сэргээх хэрэгсэл.
</p>

<p align="center">
  <a href="./README.md"><img alt="English" src="https://img.shields.io/badge/English-7f9cff?style=flat" /></a>
  <a href="./README.mn.md"><img alt="Монгол" src="https://img.shields.io/badge/%D0%9C%D0%BE%D0%BD%D0%B3%D0%BE%D0%BB-17181b?style=flat" /></a>
</p>

<p align="center">
  <a href="https://github.com/themuuln/evkh/actions/workflows/ci.yml"><img alt="CI Status" src="https://github.com/themuuln/evkh/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/license-MIT-4cc38a?style=flat" /></a>
  <img alt="Runtime Node 20 or Bun" src="https://img.shields.io/badge/runtime-Node%2020%2B%20%7C%20Bun-17181b?style=flat" />
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-0-7f9cff?style=flat" />
  <img alt="Nine safe MCP tools and zero shell exec" src="https://img.shields.io/badge/MCP-9%20safe%20tools%20%7C%200%20shell%20exec-17181b?style=flat" />
  <img alt="Fourteen deterministic parsers" src="https://img.shields.io/badge/parsers-14%20deterministic-17181b?style=flat" />
</p>

`evkh` нь том хэмжээтэй tool гаралтуудыг (build, test, git, npm/pnpm/pip/cargo, Docker, kubectl, Terraform, GitHub Actions, SQL/psql, cloud deploy, log, diff, JSON, код, хайлтын үр дүн) AI-ийн context window-д орохоос өмнө эвхэж багасгадаг — гэхдээ **бүх чухал алдаа (diagnostics), exit code болон тасалсан тухай анхааруулгыг 100% хадгалж**, эх хувилбарыг workspace-оор тусгаарласан SHA-256 snapshot санд автоматаар shard хийгддэг индексээр хадгалдаг тул agent хэрэгтэй мөрөө 1-ээс эхэлсэн мужийн дагуу яг тэр хэвээр нь буцааж уншиж чадна.

- **Нэг ч runtime сангийн хамааралгүй (0 deps)** — цэвэр TypeScript, зөвхөн Node.js / Bun-ийн үндсэн модулиуд.
- **Cloud бүртгэлгүй, тусдаа сервергүй, дотроо model weight байхгүй** — stdio эсвэл loopback (`127.0.0.1`) дээр бүрэн офлайн ажиллана. Хүсвэл нэг урсгалтай (single-threaded) локал reranker worker-ийг [`scripts/rerank_worker.py`](./scripts/rerank_worker.py)-аар холбож болно.
- **Олон хэл + Монгол эгшиг гээгдэх ёсны + 11 домэйны seed lexicon** — Unicode + camelCase + prefix/suffix/n-gram харьцуулалтаар **Монгол кирилл залгамал нөхцөл ба эгшиг гээгдэх ёс** (`төлбөр` → `төлбөрийн`, `ажил` → `ажлын`, `мэдээлэл` → `мэдээллийн`, `газар` → `газрын`, `өдөр` → `өдрийн`), Монгол stopword шүүлт, мөн 11 инженерийн домэйны **цэвэр Монгол↔Англи ба Англи↔Англи seed lexicon** (`санах ой хэтэрсэн гацалт` → `OOMKilled` / `heap allocation`), CJK, Араб, Деванагари бичгийг дэмжинэ.
- **Анхнаасаа аюулгүй** — canonical `realpath` workspace root jail, symlink-ээр гадагш гарах оролдлого хориглох, ReDoS хамгаалалттай regex шалгалт, бүрэн текстийн (5 MiB хүртэл) нууц мэдээлэл илрүүлэлт (DB URL, JWT, API key), binary файл алгасах, concurrent `index.lock` бүхий atomic бичилт, HTTP cross-origin (`403`) + `/v1/fold` semaphore хамгаалалт, MCP дээр нэг ч shell команд ажиллуулах хэрэгсэлгүй.
- **Хос build (Node эсвэл Bun)** — Bun-гүйгээр цэвэр Node.js (`>= 22.18` `stripTypeScriptTypes`)-аар build хийх, эсвэл Bun-аар нэг файлт ESM bundle үүсгэх боломжтой.

## Яагаад `evkh` вэ? Хэрхэн ажилладаг вэ?

Энгийн head/tail тайралт цаасан дээр токен хэмнэдэг ч **дунд орсон алдаануудыг гээдэг** (манай 23 fixture-ийн туршилтад `70.2%` diagnostic хадгалсан) тул agent файлыг дахин бүтнээр нь унших зардалд ордог. Харин `evkh` нь давтагдсан шуугианыг эвхэж, алдааны гинж, exit code, diff-ийг **100% хамгаалж**, алгассан ямар ч мөрийг 1-ээс эхэлсэн мужийн дагуу яг тэр хэвээр нь буцаан сэргээх баталгаа өгдөг.

![Before vs. After Context Folding](./assets/before-after-fold.svg)

Tool гаралт эсвэл файл уншилт бүр дараах 4 алхамт, нэг урсгалт, deterministic дамжлагаар орно:

![How evkh Works — 4-Step Pipeline](./assets/how-evkh-works.svg)

- **Буцаан сэргээгдэх 1-based snapshot:** Эвхэлт бүр эх гаралтыг workspace+session-оор тусгаарлагдсан хувийн (`0o700`/`0o600`) SHA-256 blob-д хадгална. `evkh_expand(snapshot_id, start, end)` дуудвал яг тэр мөрүүдийг тэр хэвээр нь буцаах ба хугацаа дууссан (`expired`), хандах эрхгүй (`forbidden`), эвдэрсэн (`corrupted`), эсвэл файл өөрчлөгдсөн (`stale`) бол ил тодоор мэдэгдэнэ.
- **Бүтцийн тойм (outline) ба файл хоорондын symbol хайлт:** 800 мөр файлыг бүтнээр нь уншихын оронд `evkh_outline` нь symbol-уудын яг 1-based мөрний мужийг (TS/JS, Python, Go, Rust, C-family, Markdown, JSON) гаргаж, `evkh_symbol` нь бүх файл дахь тодорхойлолт (definition) ба дуудалтыг (reference) олно.
- **Монгол кирилл нөхцөл, эгшиг гээгдэх ёс ба seed lexicon:** Suffix stripping + гийгүүлэгч skeleton түлхүүрээр `төлбөр` → `төлбөрийн` төдийгүй эгшиг гээгдэх хосуудыг (`ажил` → `ажлын`, `мэдээлэл` → `мэдээллийн`, `газар` → `газрын`, `өдөр` → `өдрийн`) холбож, 11 домэйны цэвэр seed lexicon нь `санах ой хэтэрсэн гацалт` гэсэн Монгол хайлтаас Англи `OOMKilled` / `heap allocation` мөрүүдийг ямар ч neural weight-гүйгээр олно.
- **Автомат shard хийгддэг artifact хайлт:** 16-аас цөөн snapshot үед индекс `search-index/manifest.json` дотор 1 atomic бичилтээр хадгалагдах ба ≥16 snapshot хүрэхэд автоматаар **16 FNV-1a lazy shard** руу шилжиж (Монгол эгшиг гээгдэх түлхүүртэй) 120+ гаралт дотроос <20ms-д хайна.

## Хэмнэсэн токеноо шууд харах (Per-Fold, All-Time & Inspector UI)

Чимээгүй ажиллаад хэдэн токен хэмнэсэн нь мэдэгддэггүй хэрэгслүүдээс ялгаатай нь **`evkh` нь тэмдэгт ба тооцоолсон токен хэмнэлтийг 5 давхаргаар ил тод харуулна** (`--price-per-mtok` / `EVKH_PRICE_PER_MTOK`, өгөгдмөл `$3/M`, `0` бол нууна — локал тооцоолол, provider-ийн бодит нэхэмжлэх биш):

| Давхарга | Хаана ажиллах вэ | Юу харагдах вэ |
| --- | --- | --- |
| **1-р мөрийн header** | Бүх harness, CLI, hook | `[evkh: 35.1K→19.7K chars (-44%, ~3.8K est. tok saved) \| snap=cd46fde7 \| lines=996 \| expand via evkh_expand]` гэж эвхсэн гаралт, өөрчлөгдөөгүй тэмдэглэгээ, incremental diff бүрийн хамгийн эхний мөрөнд гарна. |
| **MCP эхний түлхүүр `"report"`** | Claude Code, Antigravity, Codex | `evkh_read`, `evkh_search`, `evkh_fold`, `evkh_outline`, `evkh_symbol` нь `"report": "evkh · read fold.ts · 35.1K → 19.7K chars · saved ~3.8K est. toks (−44%) [████░░░░] (~$0.01 est. @ $3/M) ..."` талбарыг **JSON-ийн хамгийн эхний түлхүүрээр** буцаадаг тул tool кард эвхээтэй байсан ч харагдана. |
| **Native `systemMessage` + `statusLine`** | Claude Code | `PostToolUse` hook нь дуудлага бүрт `systemMessage`-ээр нийт хэмнэлт, тооцоолсон `$`, давсан milestone-ийг харуулна; сонголтоор `--with-statusline` нэмэхэд өнгөтэй `evkh statusline --color` доод мөрөнд гарна (`all-time:` нийлбэртэй). |
| **Терминал HUD (`evkh watch`) & баримт (`evkh stats --color`)** | Ямар ч harness / терминал | `evkh watch` нь эвхэлт, `evkh_expand` сэргээлт, milestone-ийг шууд урсгана; `evkh stats --color` нь **All-Time Impact & Savings Receipt** (rank progress, `reads @ 20t`, алгассан хуудас/мөр, том эвхэлтүүд)-ийг харуулна. |
| **Шууд dashboard + Spotlight Inspector (`evkh dashboard --port 8742`)** | Локал хөтөч / CI | Локал SSE HTML dashboard: **All-Time odometer**, **Rank bar**, **Copy Savings Card**, **Multi-Turn & Annual Impact Simulator**, мөн мөр дээр дарж нээгддэг **Spotlight-style Fold Inspector Modal** (minimap, score heat, **"What the model saw"**). |

![evkh Live Dashboard — All-Time Impact Hero and Multi-Turn Simulator](./assets/dashboard-preview.png)

![evkh Spotlight-Style Fold Inspector Modal](./assets/spotlight-inspector.png)

![evkh Terminal Savings Receipt (evkh stats --color)](./assets/terminal-hud.png)

```bash
# Odometer, simulator ба Spotlight Fold Inspector-той шууд локал dashboard
evkh dashboard --port 8742

# Өнгөтэй All-Time Impact & Savings Receipt (олон repo нийлбэр + rank + том эвхэлтүүд)
evkh stats --color

# Эвхэлт, expand ба milestone бүрийг хажуугийн терминалд шууд харах
evkh watch

# Сүүлийн 20 дуудлагын токен хэмнэлтийн тайлан
evkh log --limit 20

# Нэг мөртэй шууд статус (Claude Code statusLine JSON stdin дэмжинэ; --color нь ANSI)
evkh statusline --color

# Claude Code дээр hook + доод статус мөрийг хамтад нь суулгах
evkh install claude-code --with-hooks --with-statusline
```

> **OMP vs. бусад harness:** Oh My Pi (OMP) нь өөрийн TUI extension дотор эвхэгддэг interactive карт харуулдаг. Claude Code, Antigravity, Codex нь өөрсдийн UI chrome-ийг хянадаг тул `evkh` ижил ил тод байдлыг 1-р мөрийн header, MCP эхний `"report"` түлхүүр, Claude Code `systemMessage` + `statusLine`, `evkh watch` / `evkh stats --color`, болон `evkh dashboard --port 8742` доторх Spotlight Fold Inspector-аар өгдөг. *(Токен, multi-turn read болон долларын тооцоолол нь локал үнэлгээ бөгөөд provider-ийн бодит нэхэмжлэх биш.)*

## 1 Промптоор шууд тохируулах (AI Agent-д хуулж явуулна уу)

Доорх промптийг **Claude Code**, **Google Antigravity**, **OpenAI Codex**, эсвэл **OMP / Oh My Pi** дээрээ шууд хуулж явуулна уу. Дэлгэрэнгүй заавар: [`docs/agent-setup.md`](./docs/agent-setup.md) · Машинд уншигдах баримт: [`llms.txt`](./llms.txt) / [`llms-full.txt`](./llms-full.txt).

**Монгол:**

```text
Энэ AI coding agent дээр `evkh` тохируулж өгөөч: `node --version` шалгаад `evkh` (эсвэл `./dist/cli.js`) олоорой, `evkh detect` ажиллуулж `evkh install <harness> --dry-run` preview-г харуул (user scope дээр `--workspace` бүү бэхлэ; Claude Code/Antigravity дээр `--with-hooks` нэмэхээс өмнө асуу; Codex дээр hook бүү нэм), миний зөвшөөрлөөр суулгаад `evkh doctor`-оор шалга, дараа нь `AGENTS.md` / `CLAUDE.md`-д товч дүрэм нэмэх эсэхийг асуу.
```

**English:**

```text
Set up `evkh` for this coding agent: check `node --version`, locate `evkh` (or build `./dist/cli.js` with `npm run build`), run `evkh detect`, preview `evkh install <harness> --dry-run` (omit `--workspace` in user scope so it works across repos; ask before adding `--with-hooks` on Claude Code/Antigravity, never add hooks on Codex), wait for my confirmation before writing config, then verify with `evkh doctor` and ask if I want the `evkh` rules added to `AGENTS.md` / `CLAUDE.md`.
```

<details>
<summary>Бусад промпт: Зөвхөн энэ төсөлд (project-only) ба Хоёр дахь машин (SSH / Tailscale)</summary>

**Зөвхөн энэ repository дээр суулгах (`--scope project`):**

```text
Энэ repository дээр л `evkh` тохируул (`--scope project`):
1. `evkh` (эсвэл checkout доторх `dist/cli.js`) ол.
2. `evkh detect` болон `evkh install <harness> --scope project --dry-run` ажиллуулж preview-г харуул.
3. Яг ямар project config файл (жнь `.mcp.json`) өөрчлөхийг харуулаад зөвшөөрөл хүлээ.
4. Зөвшөөрсний дараа `--scope project`-ээр суулгаж `evkh doctor`-оор шалга, глобал home directory config-ийг бүү өөрчил.
```

**Хоёр дахь машин / алсын scorer (`SSH tunnel` эсвэл `Tailscale`):**

```text
`evkh mcp`-ийг энэ laptop дээрээ ЛОКАЛААР ажиллуулж (root-jailed хурдан файл хандалттай), scoring-ийг `evkh serve` ажиллаж буй хоёр дахь машин руу чиглүүл:
- SSH tunnel ашиглахыг зөвлөе (`ssh -L 8741:127.0.0.1:8741 <host>`) — алсын сервер `127.0.0.1:8741` дээр л үлдэнэ.
- Хувийн Tailscale ашиглах бол зөвхөн Tailscale IP дээр bind хий (`evkh serve --host <tailscale-ip> --port 8741 --allow-non-loopback`), хэзээ ч `0.0.0.0` бүү ашигла.
- `EVKH_SCORER_URL="http://127.0.0.1:8741/v1/score"` (эсвэл `http://<tailscale-ip>:8741/v1/score`), OMP бол `SPOTLIGHT_URL="http://.../v1/spotlight"` тохируул.
- `curl http://127.0.0.1:8741/health` дээр `"ok": true` буцаж байгааг болон алсын машин унтарсан үед локал lexical горим руу асуудалгүй шилжиж байгааг шалга.
```

</details>

## Суулгах ба Ажиллуулах

**macOS**, **Linux / WSL**, болон **Windows** дээр ажиллана (Node.js `>= 22.18`, эсвэл Bun-тэй бол Node.js `>= 20`).

### 1 мөрөөр суулгах (Зөвлөмж)

**macOS / Linux / WSL:**

```bash
curl -fsSL https://raw.githubusercontent.com/themuuln/evkh/main/install.sh | sh
# Устгах:
# curl -fsSL https://raw.githubusercontent.com/themuuln/evkh/main/install.sh | sh -s -- --uninstall
```

**Homebrew (macOS & Linuxbrew):**

```bash
brew install --HEAD https://raw.githubusercontent.com/themuuln/evkh/main/Formula/evkh.rb
```

**Windows (PowerShell 5.1 & 7+):**

```powershell
irm https://raw.githubusercontent.com/themuuln/evkh/main/install.ps1 | iex
# Устгах:
# .\install.ps1 -Uninstall
```

**Windows (Scoop):**

```powershell
scoop install https://raw.githubusercontent.com/themuuln/evkh/main/packaging/scoop/evkh.json
```

### Эх кодоос build хийх (Node эсвэл Bun)

```bash
git clone https://github.com/themuuln/evkh.git && cd evkh
npm run build:node   # цэвэр Node.js stripTypeScriptTypes (Bun шаардлагагүй)
# эсвэл: npm run build  # Bun байвал нэг файлт bundle үүсгэнэ
node dist/cli.js --help
npm test             # Node.js test runner (81/81 тест, 21 suite)
npm run test:bun     # Bun test runner (81/81 тест, 21 suite)
npm run release:check
npm run doctor
```

### npm (нийтэлсний дараа)

```bash
npm install -g evkh
# эсвэл шууд ажиллуулах:
npx evkh --help
```

## Хурдан эхлэл

```bash
# Командын гаралтыг stdin-ээр эвхэж, бодит exit code-ийг хэвээр хадгалах
output=$(npm test 2>&1); code=$?
printf '%s' "$output" | node dist/cli.js fold --tool test --query "failure" --exit-code "$code"

# Кодын бүтцийн тойм (TS/JS/Py/Go/Rust/C-family/MD/JSON) + snapshot
node dist/cli.js outline src/core/pipeline.ts --query "processText"

# Файл хоорондын symbol тодорхойлолт ба дуудалт + snapshot
node dist/cli.js symbol EvkhEngine --kind all

# Файлыг буцаан сэргээгдэх байдлаар, өөрчлөгдсөн бол diff-ээр унших
node dist/cli.js read src/core/pipeline.ts --query "processText"

# Snapshot header дээрх ID-гаар алгассан мөрүүдийг яг тэр хэвээр нь сэргээх
node dist/cli.js expand <snapshot_id> 40 90

# Хадгалсан snapshot-уудаас Монгол нөхцөлтэй хайлт хийх
node dist/cli.js artifacts search "төлбөр холболт"

# Claude Code / Antigravity JSONL transcript шалгах
node dist/cli.js verify-transcript claude-code session.jsonl

# 23 fixture-ийн бенчмарк (+ өрсөлдөгч tool шалгалт)
node dist/cli.js bench --format markdown --compare-external

# 3 олон алхамт workflow (MCP schema зардал ба break-even эргэлттэй)
node dist/cli.js eval-session --format markdown

# Бие даасан HTML dashboard үүсгэх
node dist/cli.js dashboard --once --format html --with-bench > dashboard.html
```

## CLI командууд

| Команд | Тайлбар |
| --- | --- |
| `fold` | stdin текстийг deterministic parser, BM25/нөхцөл болон snapshot-тайгаар эвхэнэ |
| `read <path>` | Workspace доторх файлыг уншина (өөрчлөгдөөгүй бол marker, бага өөрчлөлтөд diff) |
| `outline <path>` | Symbol-уудын яг 1-based мөрний мужийг гаргаж snapshot хадгална |
| `symbol <name>` | Файл хоорондын definition ба reference хайна (`--kind all\|definitions\|references`, `--include-body`) |
| `search <pattern>` | Workspace дотор literal/regex/glob хайлт хийнэ (хязгаарласан бол анхааруулгатай) |
| `expand <id> <start> <end>` | Snapshot-аас 1-based inclusive мөрүүдийг яг тэр хэвээр нь сэргээнэ (`--reject-stale` сонголттой) |
| `artifacts search <query>` | Автомат shard хийгддэг индексээр хадгалсан snapshot-уудаас BM25/regex/олон хэлээр хайна |
| `store <list\|inspect\|delete\|prune\|clear\|purge>` | Snapshot хадгалалт ба устгалтыг удирдана |
| `serve` | Loopback HTTP сервер ажиллуулна (`/v1/score` + OMP `/v1/spotlight` alias; `127.0.0.1:8741`) |
| `mcp` | Цэвэр newline-delimited JSON-RPC 2.0 stdio MCP сервер (9 аюулгүй хэрэгсэл) |
| `hook <claude-code\|antigravity\|codex>` | `--event pre\|post` (`--hook-mode assist\|enforce`) hook payload боловсруулна |
| `verify-transcript <claude-code\|antigravity> <path>` | JSONL transcript дахин тоглуулж schema аюулгүй байдал ба ашиглалтыг шалгана |
| `detect` | Суусан harness ба баталгаажсан rewrite чадваруудыг илрүүлнэ |
| `install <harness>` | stdio MCP config суулгана (`--dry-run`, `--with-hooks`, `--hook-mode assist\|enforce`, `--with-statusline`, `--scope user\|project`) |
| `uninstall <harness>` | `evkh`-ийн MCP, `PreToolUse`, `PostToolUse`, болон удирдсан `statusLine`-ийг цэвэрхэн устгана |
| `doctor` | Node хувилбар, store бичих эрх, CLI bundle, loopback default шалгана |
| `stats` | Тусгаарласан бүртгэл ба сүүлийн дуудлагуудын хэмнэлтийг хэвлэнэ |
| `log` | Сүүлийн дуудлагуудын хэмнэлтийн тайланг хэвлэнэ (`--limit N`, `--format text\|json`) |
| `watch` | `ledger.jsonl`-аас эвхэлт ба сэргээлтийн хэмнэлтийг шууд урсгаж харуулна (`--interval ms`) |
| `statusline` | Нэг мөртэй шууд хэмнэлтийн статус хэвлэнэ (Claude Code `statusLine` JSON stdin дэмжинэ) |
| `bench` | 23 fixture бенчмарк ажиллуулна (`--compare-external` нь суусан өрсөлдөгчдийг шалгана) |
| `eval-session` | 3 олон алхамт workflow-ийг MCP tool-schema зардалтай нь тооцож шалгана |
| `dashboard` | Text, JSON эсвэл бие даасан HTML dashboard үүсгэнэ |

## MCP интеграци (stdio)

`evkh mcp` нь **0 shell команд ажиллуулах хэрэгсэлтэй**, зөвхөн **9 аюулгүй хэрэгсэл** гаргана:

1. `evkh_read` — workspace доторх файл унших (эвхэлт + incremental diff)
2. `evkh_outline` — олон хэлний symbol тойм (1-based мөрний муж + snapshot)
3. `evkh_symbol` — файл хоорондын definition ба reference хайлт + snapshot
4. `evkh_search` — literal/regex/glob хайлт (тасалсан бол анхааруулгатай)
5. `evkh_expand` — snapshot-аас яг 1-based мөр сэргээх (`expired`/`forbidden`/`corrupted`/`stale`)
6. `evkh_search_artifacts` — автомат shard индексээр хадгалсан гаралтуудаас хайх
7. `evkh_fold` — 14 deterministic parser + lexical/concept эвхэлт + snapshot
8. `evkh_stats` — 7 ангиллын тусгаарласан бүртгэл (бодит net vs. таамагласан)
9. `evkh_store_manage` — snapshot жагсаах, устгах, цэвэрлэх

### Harness нийцтэй байдал

| Harness | MCP stdio | PreToolUse assist/enforce | PostToolUse rewrite | Тохиргоо |
| --- | --- | --- | --- | --- |
| **Claude Code** | Дэмжинэ (`~/.claude.json` / `.mcp.json`) | Сонголттой (`~/.claude/settings.json` / `.claude/settings.json`) | Сонголттой (`updatedToolOutput` + `systemMessage` + `statusLine`) | `evkh install claude-code [--with-hooks] [--with-statusline]` |
| **Google Antigravity** | Дэмжинэ | Сонголттой (`--hook-mode assist\|enforce`) | Сонголттой (`overwriteResult`, App >= 2.38.0 / CLI >= 1.5.21) | `evkh install antigravity [--with-hooks]` |
| **OpenAI Codex** | Дэмжинэ | Зөвхөн pass-through | **Дэмжихгүй** (parser нь `updatedMCPToolOutput`-ийг татгалздаг) | `evkh install codex` |
| **Oh My Pi (OMP)** | Сонголттой | Host-native | HTTP (`POST /v1/score` ба `/v1/spotlight` alias) + extension | `evkh serve` (`127.0.0.1:8741`) |

**Олон repo дээрх горим:** `--scope user` глобал суулгалт нь `--workspace`-ийг бэхэлдэггүй тул `evkh mcp` болон hook нь harness бүрийн идэвхтэй фолдерыг автоматаар дагана. Ганц repo-д бэхлэх бол `--scope project` (эсвэл `--workspace <dir>`) ашиглана уу.

### Хуулж тавих Agent дүрэм (`AGENTS.md` / `CLAUDE.md`)

```markdown
## Context Folding (`evkh`)
- For files larger than ~150 lines, prefer `evkh_outline(path, query)` or `evkh_symbol(name, mode)` before full reads.
- Use `evkh_read(path, query)` for focused reads and incremental diff-on-reread.
- When output contains `[omitted output lines start-end]` and `[evkh: snapshot=<id> ...]`, call `evkh_expand(snapshot_id, start, end)` to inspect exact verbatim lines before guessing.
- Check `evkh_search_artifacts(query)` before rerunning a build/test/search command to find earlier output.
- Never claim folded or truncated search views are exhaustive.
```

## Локал vs. Хоёр дахь машин (SSH Tunnel / Tailscale)

![Deployment Topology — Local MCP vs. Optional Remote Scorer](./assets/deployment-topology.svg)

**`evkh mcp`** ба hook-уудыг **локалаар** байлга (root-jailed файл хандалт, нээлттэй портгүй). Хоёр дахь машиныг зөвхөн нэмэлт HTTP scorer (`evkh serve`) ажиллуулах үед (жишээ нь OMP client эсвэл нэмэлт neural reranker) ашиглана уу:

```bash
# Зөвлөмж: SSH tunnel (алсын машин 127.0.0.1 дээр л үлдэнэ)
# Алсын машин дээр: evkh serve --host 127.0.0.1 --port 8741
ssh -N -L 8741:127.0.0.1:8741 <user>@<remote-host>
export EVKH_SCORER_URL="http://127.0.0.1:8741/v1/score"

# Хувилбар 2: хувийн Tailscale IP (олон нийтийн сүлжээнд хэзээ ч 0.0.0.0 бүү bind хий)
# Алсын машин дээр: evkh serve --host <tailscale-ip> --port 8741 --allow-non-loopback
export EVKH_SCORER_URL="http://<tailscale-ip>:8741/v1/score"
export SPOTLIGHT_URL="http://<tailscale-ip>:8741/v1/spotlight" # OMP
```

Дэлгэрэнгүй заавар ба аюулгүй байдлын анхааруулга: [`docs/agent-setup.md`](./docs/agent-setup.md).

## Судалгааны үндэслэл (Яагаад `evkh` вэ?)

Яагаад том log-уудыг шууд 1M context window руу шидэх, эсвэл LLM-ээр дахин хураангуйлуулахаас илүү deterministic эвхэлт дээр байдаг вэ?

1. **JetBrains Research & TUM (2025) — *The Complexity Trap* ([arXiv:2508.21433](https://arxiv.org/abs/2508.21433)):** Coding agent-ийн нийт токений **~84%** нь tool гаралт (observations) байдаг. Энгийн deterministic masking нь *SWE-bench Verified* дээр зардлыг **хоёр дахин бууруулж**, үнэтэй LLM summarization-тэй тэнцэх эсвэл илүү үр дүн үзүүлсэн.
2. **Stanford (TACL 2024) — *Lost in the Middle* ([arXiv:2307.03172](https://arxiv.org/abs/2307.03172)):** LLM-үүд промптийн эхлэл ба төгсгөлийг сайн санадаг ч **дунд орсон мэдээллийг алддаг** (U-хэлбэрийн муруй). Тиймээс түүхий log дундах алдаа чанарыг унагаж, энгийн head/tail тайралт чухал алдааг гээдэг (`70.2%`).
3. **NVIDIA (COLM 2024) — *RULER* ([arXiv:2404.06654](https://arxiv.org/abs/2404.06654)) & Chroma Research (2025) — *Context Rot*:** Сурталчилсан context хэмжээ ≠ бодит ашигтай хэмжээ. 18 frontier загвар дээр шуугиан ихсэх тусам загварын нарийвчлал window дүүрэхээс өмнө тасралтгүй буурдаг.
4. **University of Oxford (NeurIPS 2023) — *Language Model Tokenizers Introduce Unfairness Between Languages* ([arXiv:2305.15425](https://arxiv.org/abs/2305.15425)):** Англи хэл дээр сургагдсан BPE tokenizer-ууд бусад хэл дээр **15× хүртэл олон токен** зарцуулдаг. Монгол кирилл бичгийн fertility өндөр (`~1.8 chars/tok` vs Англи `~4 chars/tok`) тул Монгол баримт, log-ийг эвхэх нь тэмдэгт тутамд илүү их бодит токен, хугацаа хэмнэдэг.
5. **Princeton (NeurIPS 2024) — *SWE-agent: Agent-Computer Interfaces* ([arXiv:2405.15793](https://arxiv.org/abs/2405.15793)):** Түүхий терминал гаралтын оронд тусгай зориулалтын хязгаарлагдмал харагдац, бүтцийн навигаци (ACI) өгөхөд agent-ууд хавьгүй илүү ажилладаг.
6. **Prompt-Cache хамгаалалт — *Context-Folding* ([arXiv:2510.11967](https://arxiv.org/abs/2510.11967)) & *LLMLingua-2* ([arXiv:2403.12968](https://arxiv.org/abs/2403.12968)):** `LLMLingua-2` нь neural загвараар токен устгадаг (алдагдалтай, код эвдэнэ), `Context-Folding (FoldGRPO)` нь RL fine-tuning шаарддаг. Харин **`evkh`** нь tool гаралтыг **KV cache-д орохоос өмнө** эвхдэг тул өмнөх эргэлтүүдийн prompt cache-ийг хэзээ ч эвдэхгүй, ямар ч загвар дээр шууд ажиллаж, **SHA-256 баталгаатай 1-based алдагдалгүй сэргээлт** өгдөг.

## Мэдэгдэж буй хязгаарлалт (`evkh` юу БИШ вэ)

- **Бүрэн AST / LSP сервер биш:** `evkh_outline` ба `evkh_symbol` нь хамааралгүй brace/indent/signature scanner тул `tsserver`, `gopls`, `rust-analyzer` шиг бүрэн type resolution хийхгүй.
- **Open-vocabulary neural embedder биш:** `semantic-lite.ts` нь 11 инженерийн домэйны **цэвэр seed lexicon** юм. Бүрэн semantic reranking хэрэгтэй бол `--scorer-url` / `scripts/rerank_worker.py`-ээр өөрийн локал загварыг холбоно.
- **Synthetic regression suite vs. бодит session:** Доорх 23 fixture нь давтан шалгадаг **локал regression бенчмарк** (22 synthetic + 1 бодит `src/core/pipeline.ts`), provider-ийн нэхэмжлэл биш. Өөрийн бодит session дээр `evkh verify-transcript <claude-code|antigravity> <path>` ажиллуулж хэмжээрэй.

## Хэмжсэн бенчмарк ба Токены хэмнэлтийн тооцоо (`v1.0.0`, 23 Fixture, Node.js `v24.21.0` `darwin/arm64`)

![Measured Benchmarks & Multi-Turn Break-Even](./assets/benchmark-chart.svg)

Бүрэн аргачлал ба 23 fixture-ийн жагсаалт: [`docs/benchmarks.md`](./docs/benchmarks.md).

### 1. 5 стратегийн харьцуулалт (23 Fixture, локал хэмжилт)

| Стратеги | Нийт (Gross) | Цэвэр (Net) | Diag хадгалалт | Нотолгоо ололт | Яг сэргээлт | Det p95 | Оргил RSS | Загвар $/1k дуудлага* |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `raw` | 0% | 0% | 100% | 100% | 100% | 0 ms | 72.39 MiB | $3.7629 |
| `unranked_head_tail` | 81.41% | 50.01% | 70.18% | 41.67% | 8.7% | 0 ms | 112.17 MiB | $1.8186 |
| `lexical_only` | 61.35% | 61.35% | 100% | 100% | 13.04% | 0 ms | 151.56 MiB | $1.4196 |
| **`evkh_auto`** | **70.2%** | **70.2%** | **100%** | **100%** | **100%** | **4.811 ms** | **112.17 MiB** | **$1.097** |
| `evkh_hybrid_sim` *(oracle sim)* | 70.33% | 70.33% | 100% | 100% | 100% | 4.709 ms | 153.38 MiB | $1.0925 |

### 2. Олон алхамт workflow токены хэмнэлт ба Break-Even (`evkh eval-session`)

MCP tool-schema зардлыг 1-р эргэлт дээр шударгаар тооцон (**9 хэрэгсэл = 5,767 тэмдэгт, ~1,442 est. токен**; дараагийн эргэлтүүдэд 10% cache ханшаар), **эргэлт бүрийн** cache тохируулсан нийлбэрийг тооцов:

| Workflow | Эргэлт | Raw est. tok | `evkh`+schema est. tok | Хэмнэсэн est. tok | Net хэмнэлт | Cache тохируулсан | Break-even |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bug_fix_workflow` | 6 | 12,723 | 4,111 | ~8,612 | **67.69%** | **63.82%** | 2-р эргэлт |
| `incident_triage_workflow` | 5 | 9,995 | 2,378 | ~7,617 | **76.21%** | **74.72%** | 1-р эргэлт |
| `bilingual_infra_workflow` | 5 | 9,770 | 2,437 | ~7,333 | **75.06%** | **73.43%** | 1-р эргэлт |
| **Нийт** | **16** | **32,488** | **8,926** | **~23,562** | **72.53%** | **70.01%** | **1–2-р эргэлт** |

### 3. Токен ба зардлын жишээ тооцоолол

`evkh_auto`-ийн 22 тохирох fixture дээр хэмжсэн дундаж хэмнэлтэд тулгуурласан загвар (**1,000 тохирох дуудлагад ~$2.70 хэмнэлт**, `$3/MTok` + 50% cache hit үед; cache хямдралгүйгээр `~1.71M` est. токен):

| Тохирох эвхсэн дуудлага | Хэмнэх est. токен (uncached дүйцэхүйц) | `$3/MTok` (50% cache hit)* | `$3/MTok` (cache-гүй) | `$15/MTok` (cache-гүй) |
| ---: | ---: | ---: | ---: | ---: |
| 100 дуудлага (хөнгөн өдөр) | ~171K est. tok | ~$0.27 | ~$0.51 | ~$2.57 |
| 1,000 дуудлага (идэвхтэй долоо хоног) | ~1.71M est. tok | ~$2.70 | ~$5.14 | ~$25.68 |
| 10,000 дуудлага (баг / сар) | ~17.1M est. tok | ~$27.02 | ~$51.37 | ~$256.83 |

*\*Эдгээр нь локал скрипт-мэдрэгчтэй токен тооцоолол (`~1.5 chars/tok` CJK, `~1.8 chars/tok` кирилл/Монгол, бусад хэл `~4 chars/tok`) бөгөөд provider-ийн бодит нэхэмжлэх **биш** юм. `evkh_hybrid_sim` нь бодит neural загвар биш, дотоод oracle ceiling симуляци. Бодит хэмнэлт нь prompt cache, гаралтын хэмжээ, мөн `evkh_expand` давтамжаас хамаарна. Өөрийн бодит session дээр `evkh verify-transcript <claude-code|antigravity> <path>` эсвэл `evkh log` / `evkh watch` ажиллуулж хэмжээрэй.*

### 4. Release Gate шалгалтууд (`evkh_auto`)

| Шалгуур | Зорилт | Хэмжсэн (`evkh_auto`) | Төлөв |
| --- | --- | --- | --- |
| Чухал алдаа (diagnostics) хадгалалт | 100% | 100% | PASS |
| SHA-256 snapshot яг сэргээлт | 100% | 100% | PASS |
| Богино гаралт алгасах хугацаа | <5 ms | 0.014 ms | PASS |
| Deterministic зам p95 хоцрогдол | <20 ms | 4.811 ms | PASS |
| Бүтэн дамжлага p95 хоцрогдол | <200 ms | 7.713 ms | PASS |
| Оргил RSS санах ой | <150 MiB | 112.17 MiB | PASS |
| Гаралтын хэмнэлт | 50–80%+ | 70.2% (net 70.2%) | PASS |

Гадаад өрсөлдөгч хэрэгслүүд (RTK, Context Mode, Headroom, Token Optimizer MCP) нь энэ орчинд суугаагүй тул `--compare-external` дээр `not_installed` гэж үнэнээр тайлагнасан — гуравдагч талын зохиомол тоо оруулаагүй.

## Баримт бичиг ба Лиценз

- [English README (README.md)](./README.md)
- [Agent тохиргооны гарын авлага (EN/MN)](./docs/agent-setup.md)
- [AGENTS.md](./AGENTS.md)
- [llms.txt](./llms.txt) · [llms-full.txt](./llms-full.txt)
- [Архитектур](./docs/architecture.md)
- [Бенчмарк ба release gates](./docs/benchmarks.md)
- [Өрсөлдөгчдийн шинжилгээ](./docs/competitive-analysis.md)
- [Нэмэлт локал neural reranker](./docs/neural-reranker.md)
- [Түгээх эрх ба лицензийн шалгах хуудас](./docs/distribution-rights.md)
- [Хувь нэмэр оруулах (CONTRIBUTING.md)](./CONTRIBUTING.md)
- [Ёс зүйн дүрэм (CODE_OF_CONDUCT.md)](./CODE_OF_CONDUCT.md)
- [Аюулгүй байдлын бодлого (SECURITY.md)](./SECURITY.md)
- [Гуравдагч талын лицензүүд](./THIRD_PARTY_LICENSES.md)
- [Өөрчлөлтийн түүх (CHANGELOG.md)](./CHANGELOG.md)
- [MIT Лиценз](./LICENSE)
