# 生成单词go 日语卡片「汉字构成」用的 wordgo/data/ja-kanji.json
# 来源（不进仓库，用时另下载）：
#   kanjidic2.xml.gz              https://www.edrdg.org/kanjidic/kanjidic2.xml.gz（EDRDG，CC BY-SA 4.0）
#   JPShinjitaiCharacters.txt     https://github.com/BYVoid/OpenCC data/dictionary/（OpenCC，Apache 2.0）：日本新字体 → 繁体
#   繁体 → 简体：pip 包 opencc-python-reimplemented 的 t2s（同为 OpenCC 数据）
# 用法：python3 -I build_ja_kanji.py kanjidic2.xml.gz JPShinjitaiCharacters.txt ../data/ja.json ../data/ja-kanji.json
# 每个字：[音读（片假名，顿号分隔）, 训读（平假名，送假名用「.」隔开，顿号分隔）, 简体字（和原字相同为空）]；只收 ja.json 词键表记里出现的汉字
import gzip, json, re, sys
import xml.etree.ElementTree as ET
from opencc import OpenCC

KD, JP, JA, OUT = sys.argv[1:5]
t2s = OpenCC("t2s").convert
jp2t = {}
for line in open(JP, encoding="utf-8"):
    if line.startswith("#") or "\t" not in line: continue
    k, v = line.rstrip("\n").split("\t"); jp2t[k] = v.split()[0]
need = set()
for r in json.load(open(JA, encoding="utf-8"))["rows"]:
    for w in [r[0].split("|")[0]] + r[7].split():
        need |= {c for c in w if re.match(r"[㐀-鿿豈-﫿]", c)}
rows = {}
for ch in ET.parse(gzip.open(KD)).getroot().iter("character"):
    c = ch.findtext("literal")
    if c not in need: continue
    on, kun = [], []
    for r in ch.iter("reading"):
        if r.get("r_type") == "ja_on": on.append(r.text)
        elif r.get("r_type") == "ja_kun": kun.append(r.text)
    s = t2s(jp2t.get(c, c))
    rows[c] = ["、".join(dict.fromkeys(on)), "、".join(dict.fromkeys(kun)), "" if s == c else s]
miss = sorted(need - set(rows))
print("kanji", len(rows), "simplified differs", sum(1 for v in rows.values() if v[2]), "not in KANJIDIC2", len(miss), "".join(miss[:40]), file=sys.stderr)
json.dump({"src": "KANJIDIC2 (EDRDG, CC BY-SA 4.0); 简体字: OpenCC (Apache 2.0)", "rows": dict(sorted(rows.items()))},
          open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
