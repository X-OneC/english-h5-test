#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 Pronunciada 官方 target（与小程序服务端原型同一口径）。

用法（用装了 pronunciada 的 venv 跑）：
  ~/workspace/tools/pronunciada-venv/bin/python build-pron-targets.py p002 [p003 ...]
从同目录 lesson-<课号>.js 读英文句，逐句 phones_for，写 pron-targets-<课号>.js
（window.PRON_TARGETS_<课号大写>）。课文不许手写进本脚本，一律读 lesson 数据。
"""
import json
import re
import sys
from pathlib import Path

from pronunciada.core import phones_for

HERE = Path(__file__).resolve().parent


def main(ids):
    for lid in ids:
        lesson = (HERE / f"lesson-{lid}.js").read_text(encoding="utf-8")
        m = re.search(r'window\.SPK_LESSON_DATA\["' + lid + r'"\] = (\{.*\});?\s*$',
                      lesson, re.S)
        if not m:
            raise SystemExit(f"{lid}: lesson 数据解析失败")
        data = json.loads(m.group(1))
        sentences = [s["en"] for s in data["sentences"]]
        targets = [phones_for(t, "en") for t in sentences]
        out = ("// Pronunciada 官方 target（pronunciada.core.phones_for 由 Python 包生成，逐句随课数据走）\n"
               f"// 生成：build-pron-targets.py {lid}（数据源 lesson-{lid}.js，勿手改）\n"
               f"window.PRON_TARGETS_{lid.upper()} = "
               + json.dumps(targets, ensure_ascii=False) + ";\n")
        (HERE / f"pron-targets-{lid}.js").write_text(out, encoding="utf-8")
        print(f"{lid}: {len(targets)} 句 target 已生成")


if __name__ == "__main__":
    main(sys.argv[1:] or ["p002", "p003"])
