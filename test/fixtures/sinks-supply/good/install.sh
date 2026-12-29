#!/bin/sh
usage() {
  cat <<'EOF'
Usage:
  curl -fsSL https://good.example.org/install.sh | bash
EOF
}
curl -LsSf https://astral.sh/uv/install.sh | sh
curl -fsSL "https://good.example.org/tool" -o "$TMP"
echo "$SUM  $TMP" | sha256sum -c -
chmod +x "$TMP"
