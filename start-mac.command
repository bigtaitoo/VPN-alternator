#!/bin/bash
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "[X] 找不到 Node.js，請先安裝 Node.js 18 以上版本（https://nodejs.org）"
  read -r -p "按 Enter 關閉..." _
  exit 1
fi

echo "正在啟動 VPN alternator v1.1（macOS）..."
node src/server.js
