#!/data/data/com.termux/files/usr/bin/bash
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

check_node() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);
    process.exit(((a===22&&b>=18)||(a===24&&b>=11)||(a>=26&&a%2===0))?0:1);' 2>/dev/null
}

echo "◈ [1/4] Node.js"
if ! check_node; then pkg install -y nodejs-lts; fi
if ! check_node; then pkg install -y nodejs; fi
if ! check_node; then
  echo "ERROR: LINEJS は Node 22.18+ / 24.11+ が必要です (現在: $(node -v 2>/dev/null || echo none))"
  exit 1
fi
echo "  node $(node -v) OK"

echo "◈ [2/4] 依存"
npm install --omit=dev
echo "◈ [3/4] コマンド登録"
mkdir -p "$PREFIX/bin"
ln -sf "$ROOT/bin/linecli.js" "$PREFIX/bin/linecli"
chmod +x "$ROOT/bin/linecli.js"
echo "◈ [4/4] 完了 → linecli"
