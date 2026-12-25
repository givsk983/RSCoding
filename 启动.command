#!/bin/zsh
# 双击这个文件启动 app。
cd "${0:A:h}" || exit 1
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"

if ! command -v node >/dev/null; then
  echo "还没有安装 Node.js。"
  echo "请打开 https://nodejs.org 下载 LTS 版安装，装好后再双击这个文件。"
  exit 1
fi
if (( $(node -p 'process.versions.node.split(".")[0]') < 24 )); then
  echo "Node.js 版本太旧（$(node -v)），需要 24 或更新的版本。"
  echo "请打开 https://nodejs.org 下载 LTS 版重新安装。"
  exit 1
fi
exec node src/server.ts
