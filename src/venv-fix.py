# 装依赖时，pip 在 .venv/bin 里放的小程序（flask、uvicorn 这些）把位置写死了，副本换个地方就用不了。改成“用旁边的那个 python 运行”。
# 在隔离里运行，只碰参数里说的那个文件夹。
import os
import re
import sys

OLD = re.compile(rb"\A(?:#!/bin/sh\n'''exec' \"?[^\"\n]*?/bin/python[\w.]*\"? \"\$0\" \"\$@\"\n' '''|#![^\n]*?/bin/python[\w.]*[^\n]*)\n")
NEW = b"""#!/bin/sh
'''exec' "$(dirname -- "$(realpath -- "$0")")/python" "$0" "$@"
' '''
"""
folder = os.path.join(sys.argv[1], "bin")
for name in os.listdir(folder) if os.path.isdir(folder) else []:
    path = os.path.join(folder, name)
    if os.path.islink(path) or not os.path.isfile(path) or os.path.getsize(path) > 200_000:
        continue
    with open(path, "rb") as file:
        old = file.read()
    new = OLD.sub(lambda _: NEW, old, count=1)
    if new != old:
        with open(path, "wb") as file:
            file.write(new)
