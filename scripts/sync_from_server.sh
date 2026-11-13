#!/usr/bin/env bash
# 从服务器把文档和小文件同步回本地（git 不方便时的备选）。
# 用法：scripts/sync_from_server.sh <host> <远端项目路径>
# 例子：scripts/sync_from_server.sh me@server /home/me/pet-world
# 只同步文档、代码和小型结果文件；排除依赖、构建产物、上传文件和大于 50MB 的文件。
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "用法：$0 <host> <远端项目路径>" >&2
  exit 1
fi

HOST="$1"
REMOTE="${2%/}"
LOCAL="$(cd "$(dirname "$0")/.." && pwd)"

rsync -avz --prune-empty-dirs --max-size=50m \
  --exclude 'node_modules/' \
  --exclude '.next/' \
  --exclude '.git/' \
  --exclude 'uploads/' \
  --exclude '.env' \
  --exclude '.env.*' \
  --include '*/' \
  --include '*.md' \
  --include '*.ts' --include '*.tsx' --include '*.js' --include '*.mjs' \
  --include '*.css' \
  --include '*.prisma' --include '*.sql' \
  --include '*.py' --include '*.sh' \
  --include '*.yaml' --include '*.yml' --include '*.json' --include '*.csv' \
  --include '*.png' --include '*.pdf' \
  --include 'Dockerfile' --include '.env.example' --include '.gitignore' \
  --exclude '*' \
  "${HOST}:${REMOTE}/" "${LOCAL}/"

echo "已同步到 ${LOCAL}"
