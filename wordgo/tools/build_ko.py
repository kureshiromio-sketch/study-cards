# 生成单词go 的韩语词库 wordgo/data/ko.json 和 ko-fake.json
# 来源（不进仓库，用时另下载）：
#   한국어기초사전（韩国国立国语院，CC BY-SA 2.0 KR）整本 JSON：https://krdict.korean.go.kr/download/downloadPopup 里的「Json 전체 내려받기」
#   （dicBatchDownload?seq=…，解压出 1_5000_*.json … 等文件；只用文字数据，发音音频另有授权，不用）
#   词频：pip 包 wordfreq（CC BY-SA 4.0）
# 用法：python3 -I build_ko.py 解压目录 输出目录 [最大字节数]
import json, glob, re, sys, os, random, collections, unicodedata, itertools
from wordfreq import get_frequency_dict

SRC, OUT = sys.argv[1], sys.argv[2]
MAXB = int(sys.argv[3]) if len(sys.argv) > 3 else 3_000_000
HERE = os.path.dirname(os.path.abspath(__file__))
KEYMAP = os.path.join(HERE, "ko_keymap.tsv")

def lst(x): return [] if x is None else (x if isinstance(x, list) else [x])
def feats(f):
    d = {}
    for x in lst(f): d.setdefault(x["att"], x.get("val"))
    return d
NFC = lambda s: unicodedata.normalize("NFC", s)

POS = {"명사": "n", "의존 명사": "n", "대명사": "pron", "수사": "num", "동사": "v", "보조 동사": "v", "형용사": "adj", "보조 형용사": "adj",
       "부사": "adv", "관형사": "det", "감탄사": "int", "조사": "part", "어미": "suf", "품사 없음": "phr"}
LEVEL = {"초급": 0, "중급": 1, "고급": 2}
ents = []
for fn in sorted(glob.glob(os.path.join(SRC, "*.json"))):
    for e in lst(json.load(open(fn, encoding="utf-8"))["LexicalResource"]["Lexicon"]["LexicalEntry"]):
        ef = feats(e.get("feat"))
        if ef.get("lexicalUnit") != "단어": continue
        w = NFC(feats(lst(e["Lemma"])[0]["feat"])["writtenForm"])
        pron, forms = "", []
        for wf in lst(e.get("WordForm")):
            f = feats(wf.get("feat"))
            if f.get("type") == "발음" and not pron: pron = NFC(f.get("pronunciation") or "")
            if f.get("type") == "활용" and f.get("writtenForm"): forms.append(NFC(f["writtenForm"]))
        zh = []
        for s in lst(e.get("Sense")):
            for q in lst(s.get("Equivalent")):
                f = feats(q.get("feat"))
                if f.get("language") != "중국어": continue
                lm = (f.get("lemma") or "").strip()
                if not lm or "无对应" in lm:   # 没有对应词：用中文解释，太长的截到第一个逗号或句号
                    df = (f.get("definition") or "").strip().rstrip("。")
                    sent = [x.strip() for x in re.split(r"[。；]", df) if x.strip()]
                    if len(sent) > 1 and len(sent[0]) <= 10: sent = sent[1:]   # 「助词。表示……」「连接语尾。表示……」：第一句只是类别
                    lm = sent[0] if sent else ""
                    if len(lm) > 24: lm = re.split(r"[，,]", lm)[0][:24]
                lm = re.sub(r"\s+", " ", lm).strip(" ，,；;。")
                if lm: zh.append(lm)
        if not zh: continue
        p = ef.get("partOfSpeech") or "품사 없음"
        pos = POS.get(p, "other")
        if p == "접사": pos = "pref" if w.endswith("-") else "suf"
        hz = NFC(ef.get("origin") or "")
        if not re.search(r"[一-鿿豈-﫿]", hz): hz = ""   # 只留含汉字的原语（外来语原文不放）
        ents.append({"id": e.get("val"), "w": w, "hom": ef.get("homonym_number") or "0", "pos": pos, "kpos": p,
                     "lv": LEVEL.get(ef.get("vocabularyLevel"), 3), "zh": list(dict.fromkeys(zh)), "pron": pron,
                     "forms": forms, "hz": hz})
print("entries with zh", len(ents), file=sys.stderr)

# ---------- 词键「词#同形号」，按词典条目 id 固定下来，以后重建沿用（词键就是进度记录的 id，不能变） ----------
keymap = {}
if os.path.exists(KEYMAP):
    for line in open(KEYMAP, encoding="utf-8"):
        if "\t" in line and not line.startswith("#"): i, k = line.rstrip("\n").split("\t"); keymap[i] = k
for E in ents: E["key"] = keymap.get(E["id"]) or NFC(E["w"] + "#" + E["hom"])
# 词典偶有两条同形号相同的词条（如 온：관형사 和 품사 없음 都是 0）：级别低（常用）的用原键，其余在后面加「.条目id」
used = set(keymap.values())
for k, grp in itertools.groupby(sorted(ents, key=lambda E: (E["key"], E["lv"], int(E["id"]))), key=lambda E: E["key"]):
    for E in list(grp)[1:]:
        if E["id"] not in keymap: E["key"] = k + "." + E["id"]

# ---------- 词频：wordfreq 韩语按词素切分，动词形容词只有词干（먹、했），对回原形 ----------
fd = get_frequency_dict("ko")
L0, V0, T0 = 0x1100, 0x1161, 0x11A7
def dec(c):
    o = ord(c) - 0xAC00
    return (o // 588, (o % 588) // 28, o % 28) if 0 <= o < 11172 else None
def com(l, v, t): return chr(0xAC00 + l * 588 + v * 28 + t)
# 元音缩约：ㅗ+ㅏ=ㅘ，ㅜ+ㅓ=ㅝ，ㅣ+ㅓ=ㅕ，ㅚ+ㅓ=ㅙ，ㅡ+ㅓ=ㅓ；하→해
CON = {8: 9, 13: 14, 20: 6, 11: 10, 18: 4}
def stems(w, pos):
    if pos not in ("v", "adj") or not w.endswith("다") or len(w) < 2: return set()
    st = w[:-1]; out = {st}
    d = dec(st[-1])
    if d and d[2] == 0:
        l, v, _ = d
        v2 = 1 if st.endswith("하") else CON.get(v, v)
        out.add(st[:-1] + com(l, v2, 0)); out.add(st[:-1] + com(l, v2, 20))   # 해 / 했（20 = 받침 ㅆ）
    if w.endswith("하다") and len(w) > 2: out.add(w[:-2])   # 名词+하다：명사 部分也算
    return {s for s in out if s}
W = {0: 100, 1: 30, 2: 5, 3: 1}
tok = collections.defaultdict(dict)
for i, E in enumerate(ents):
    for t in {E["w"]} | stems(E["w"], E["pos"]):
        if t not in fd: continue
        w = W[E["lv"]]
        if t == E["w"] and E["kpos"] in ("조사", "어미"): w = 1000   # 单音节词形大多是助词、词尾（는、을、이）
        tok[t][i] = max(tok[t].get(i, 0), w)
score = collections.Counter()
for t, ws in tok.items():
    tw = sum(ws.values())
    for i, w in ws.items(): score[i] += fd[t] * w / tw
ranked = sorted(score, key=lambda i: -score[i])
rank = {i: n + 1 for n, i in enumerate(ranked)}

# ---------- 选词：初级、中级全收；高级和无级别的按词频补到文件大小上限 ----------
def row(i):
    E = ents[i]
    ph = E["pron"] if E["pron"] and E["pron"].replace("ː", "") != E["w"] else ""
    tags = (1 << E["lv"]) if E["lv"] < 3 else 0
    forms = " ".join(dict.fromkeys(f for f in E["forms"] if E["pos"] in ("v", "adj") and f != E["w"]))
    return [E["key"], ph, f'{E["pos"]}. ' + "；".join(E["zh"][:5]), tags, rank.get(i, 100000 + i), E["pos"], forms, E["hz"]]
core = [i for i, E in enumerate(ents) if E["lv"] <= 1]
rest = [i for i in ranked if ents[i]["lv"] >= 2 and ents[i]["pos"] not in ("suf", "pref")]
sel, size = list(core), sum(len(json.dumps(row(i), ensure_ascii=False)) + 1 for i in core)
for i in rest:
    b = len(json.dumps(row(i), ensure_ascii=False)) + 1
    if size + b > MAXB - 2000: break
    sel.append(i); size += b
rows = sorted((row(i) for i in sel), key=lambda r: r[4])

# 词键检查（同步游标的要求）
bad = [r[0] for r in rows if re.search(r'[\\"\x00-\x1f\x7f]', r[0]) or r[0] != r[0].strip() or NFC(r[0]) != r[0]]
rows = [r for r in rows if r[0] not in bad]
dup = [k for k, n in collections.Counter(r[0] for r in rows).items() if n > 1]
print("key check: dropped", bad, "has , ( )", [r[0] for r in rows if re.search(r"[,()]", r[0])], "dup", dup, file=sys.stderr)
assert not dup
for i in sel: keymap.setdefault(ents[i]["id"], ents[i]["key"])
with open(KEYMAP, "w", encoding="utf-8") as f:
    f.write("# 한국어기초사전 条目 id → 单词go 韩语词键。词键上线后不能改（进度记录的 id 就是它），重建词库时沿用；只增不改\n")
    for i in sorted(keymap, key=int): f.write(f"{i}\t{keymap[i]}\n")
lv = collections.Counter(r[3] for r in rows)
print("rows", len(rows), "levels", dict(lv), "with freq", sum(1 for r in rows if r[4] < 100000), "hz", sum(1 for r in rows if r[7]), file=sys.stderr)
out = {"src": "한국어기초사전 (国立国语院, CC BY-SA 2.0 KR); 词频: wordfreq (CC BY-SA 4.0)",
       "tags": ["beg", "mid", "adv"], "cols": ["w", "ph", "mean", "tags", "rank", "pos", "forms", "hz"], "rows": rows}
json.dump(out, open(os.path.join(OUT, "ko.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

# ---------- 假词：常用双音节、三音节词的音节重组，去掉词典和 wordfreq 里有的 ----------
random.seed(63)
allw = {E["w"] for E in ents} | set(fd)
common = [r[0].split("#")[0] for r in rows[:4000] if r[5] == "n" and 2 <= len(r[0].split("#")[0]) <= 3]
sy = [c for w in common for c in w]
fakes = set()
while len(fakes) < 400:
    n = random.choice((2, 2, 3))
    w = "".join(random.choice(sy) for _ in range(n))
    if len(set(w)) == n and w not in allw: fakes.add(w)
json.dump(sorted(fakes), open(os.path.join(OUT, "ko-fake.json"), "w", encoding="utf-8"), ensure_ascii=False)
