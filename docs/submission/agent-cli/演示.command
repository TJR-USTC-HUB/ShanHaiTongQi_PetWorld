#!/bin/sh
cd "$(dirname "$0")"
if [ ! -d node_modules ]; then
  if command -v pnpm >/dev/null 2>&1; then pnpm install; else npm install; fi
fi
[ -f .env ] || echo "（提示：没有 .env，将使用离线规则；复制 .env.example 为 .env 并填入密钥可使用真实模型）"
npx tsx cli/shanhai.ts demo
echo; read -p "按回车键关闭…" _
