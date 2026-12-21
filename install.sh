#!/bin/sh
# evkh cross-platform installer for macOS, Linux, and WSL.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/themuuln/evkh/main/install.sh | sh
#   sh install.sh [--prefix <dir>] [--ref <branch-or-tag>] [--uninstall]
set -eu

REPO_URL="https://github.com/themuuln/evkh"
EVKH_HOME="${EVKH_HOME:-$HOME/.local/share/evkh}"
BIN_DIR="${BIN_DIR:-$HOME/.local/bin}"
REF="main"
UNINSTALL=0

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix)
      shift
      [ $# -gt 0 ] || { printf 'error: --prefix requires a directory\n' >&2; exit 1; }
      BIN_DIR="$1/bin"
      EVKH_HOME="$1/share/evkh"
      ;;
    --ref)
      shift
      [ $# -gt 0 ] || { printf 'error: --ref requires a branch or tag\n' >&2; exit 1; }
      REF="$1"
      ;;
    --uninstall)
      UNINSTALL=1
      ;;
    --help|-h)
      cat <<'USAGE'
evkh installer (macOS / Linux / WSL)

Options:
  --prefix <dir>   Install under <dir>/share/evkh and <dir>/bin/evkh
  --ref <ref>      Git branch or tag to install (default: main)
  --uninstall      Remove evkh installation and shim
  --help, -h       Show this help message
USAGE
      exit 0
      ;;
    *)
      printf 'error: unknown option: %s\n' "$1" >&2
      exit 1
      ;;
  esac
  shift
done

if [ "$UNINSTALL" -eq 1 ]; then
  rm -f "$BIN_DIR/evkh"
  rm -rf "$EVKH_HOME"
  printf 'evkh uninstalled from %s and %s\n' "$BIN_DIR/evkh" "$EVKH_HOME"
  exit 0
fi

# Verify runtime: Node >= 22.18 (pure Node build) or Node >= 20 with Bun.
if ! command -v node >/dev/null 2>&1; then
  printf 'error: Node.js (>= 20 with Bun, or >= 22.18 standalone) is required.\n' >&2
  printf '  macOS:  brew install node\n' >&2
  printf '  Linux:  https://nodejs.org/ or use nvm/fnm/mise\n' >&2
  exit 1
fi

NODE_VER=$(node -p 'process.versions.node')
NODE_MAJOR=$(printf '%s' "$NODE_VER" | cut -d. -f1)
NODE_MINOR=$(printf '%s' "$NODE_VER" | cut -d. -f2)
HAS_BUN=0
if command -v bun >/dev/null 2>&1; then HAS_BUN=1; fi

if [ "$NODE_MAJOR" -lt 20 ]; then
  printf 'error: Node.js %s is too old (need >= 20 with Bun, or >= 22.18 standalone).\n' "$NODE_VER" >&2
  exit 1
fi
if [ "$HAS_BUN" -eq 0 ] && { [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 18 ]; }; }; then
  printf 'error: Node.js %s lacks stripTypeScriptTypes; upgrade to Node >= 22.18 or install Bun.\n' "$NODE_VER" >&2
  exit 1
fi

TMP_DIR=$(mktemp -d)
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT INT TERM

printf 'Installing evkh (%s) -> %s\n' "$REF" "$EVKH_HOME"

if command -v git >/dev/null 2>&1; then
  git clone --depth 1 --branch "$REF" "$REPO_URL.git" "$TMP_DIR/src" >/dev/null 2>&1
  SRC_DIR="$TMP_DIR/src"
elif command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1; then
  curl -fsSL "$REPO_URL/archive/refs/heads/$REF.tar.gz" -o "$TMP_DIR/evkh.tar.gz" 2>/dev/null \
    || curl -fsSL "$REPO_URL/archive/refs/tags/$REF.tar.gz" -o "$TMP_DIR/evkh.tar.gz"
  mkdir -p "$TMP_DIR/extract"
  tar -xzf "$TMP_DIR/evkh.tar.gz" -C "$TMP_DIR/extract"
  SRC_DIR=$(find "$TMP_DIR/extract" -mindepth 1 -maxdepth 1 -type d | head -n 1)
else
  printf 'error: git or curl+tar is required to download evkh.\n' >&2
  exit 1
fi

mkdir -p "$(dirname "$EVKH_HOME")" "$BIN_DIR"
rm -rf "$EVKH_HOME"
mv "$SRC_DIR" "$EVKH_HOME"

(
  cd "$EVKH_HOME"
  node scripts/build.mjs
)

cat >"$BIN_DIR/evkh" <<EOF
#!/bin/sh
exec node "$EVKH_HOME/dist/cli.js" "\$@"
EOF
chmod +x "$BIN_DIR/evkh"

printf '\nInstalled evkh v%s\n' "$("$BIN_DIR/evkh" --version)"
"$BIN_DIR/evkh" doctor

case ":${PATH:-}:" in
  *":$BIN_DIR:"*) ;;
  *)
    printf '\nAdd %s to your PATH:\n' "$BIN_DIR"
    printf '  export PATH="%s:$PATH"\n' "$BIN_DIR"
    ;;
esac

printf '\nNext step: run `evkh detect` then `evkh install <harness> --dry-run`\n'
