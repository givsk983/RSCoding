#!/bin/zsh
# 改过渐识渐行的代码以后，双击这个文件，重新打包并装进“应用程序”。聊天记录不受影响。
cd "${0:A:h}" || exit 1
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"

if ! command -v node >/dev/null; then
  echo "还没有安装 Node.js。请打开 https://nodejs.org 下载 LTS 版，装好后再双击这个文件。"
  exit 1
fi
[[ -d node_modules/@electron/packager ]] || npm install || exit 1
node desktop/build.js && open -a "/Applications/渐识渐行.app"
