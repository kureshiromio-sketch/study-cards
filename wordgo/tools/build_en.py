# 从 ECDICT（MIT 许可，https://github.com/skywind3000/ECDICT）生成单词go 的英语词库
# 用法：python3 build_en.py ecdict.csv 输出目录
import csv, json, re, random, sys, collections
src, out = sys.argv[1], sys.argv[2]
TAGS = ["zk", "gk", "cet4", "cet6", "ky", "toefl", "ielts", "gre"]
rows = list(csv.DictReader(open(src, encoding="utf-8")))
allwords = {r["word"].lower() for r in rows}
POSMAP = {"n": "n", "v": "v", "vt": "v", "vi": "v", "a": "adj", "adj": "adj", "ad": "adv", "adv": "adv", "prep": "prep", "conj": "conj", "pron": "pron", "art": "art", "num": "num", "int": "int", "interj": "int", "aux": "v", "abbr": "abbr"}

def clean_trans(t):
    lines = []
    for ln in t.replace("\\n", "\n").split("\n"):
        ln = ln.strip()
        if not ln or ln.startswith("["): continue
        ln = re.sub(r"\[[^\]]*\]", "", ln)
        ln = re.sub(r"（[^）]*）|\([^)]*\)", "", ln).strip()
        m = re.match(r"^([a-z]+)\.\s*(.*)$", ln)
        pos, body = (m.group(1), m.group(2)) if m else ("", ln)
        parts = [p.strip() for p in re.split(r"[,，;；]", body) if p.strip()]
        if not parts: continue
        lines.append((pos, "，".join(parts[:4])))
        if len(lines) >= 3: break
    return lines

entries = []
for r in rows:
    w = r["word"]
    if not re.fullmatch(r"[a-z]+(-[a-z]+)?", w): continue
    frq, bnc = int(r["frq"] or 0), int(r["bnc"] or 0)
    tags = r["tag"].split()
    rank = frq or bnc
    if not (0 < rank <= 30000) and not tags: continue
    if not rank: rank = 40000
    tr = clean_trans(r["translation"])
    if not tr: continue
    # 某些词是别的词的变形（ran、apples）：不单独收，靠 forms 映射
    ex = dict(x.split(":", 1) for x in r["exchange"].split("/") if ":" in x)
    if "0" in ex and ex["0"] != w and not tags and frq == 0: continue
    mask = sum(1 << i for i, t in enumerate(TAGS) if t in tags)
    pos = POSMAP.get(tr[0][0], "other")
    forms = sorted({f for k, f in ex.items() if k in "pdi3rts" and re.fullmatch(r"[a-z]+", f) and f != w})
    mean = "\n".join((p + ". " if p else "") + b for p, b in tr)
    entries.append([w, r["phonetic"], mean, mask, rank, pos, " ".join(forms)])
entries.sort(key=lambda e: (e[4], e[0]))
print("entries", len(entries))
json.dump({"src": "ECDICT (MIT)", "tags": TAGS, "cols": ["w", "ph", "mean", "tags", "rank", "pos", "forms"], "rows": entries},
          open(f"{out}/en.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

# 假词（词汇量测试里防乱点）：用常用词的字母三元组随机拼，去掉真实存在的词
random.seed(7)
top = [e[0] for e in entries if e[4] <= 8000 and "-" not in e[0] and len(e[0]) >= 4]
nxt = collections.defaultdict(list)
for w in top:
    s = "^^" + w + "$"
    for i in range(len(s) - 2): nxt[s[i:i + 2]].append(s[i + 2])
fakes = set()
def real(f):
    if f in allwords: return True
    for suf in ("s", "es", "ed", "d", "ing", "ly", "er", "est", "ness", "ment"):
        if f.endswith(suf) and f[: -len(suf)] in allwords: return True
    return False
while len(fakes) < 400:
    s = "^^"
    while len(s) < 14:
        c = random.choice(nxt[s[-2:]])
        if c == "$": break
        s += c
    f = s[2:]
    if 5 <= len(f) <= 9 and not real(f) and f not in top: fakes.add(f)
json.dump(sorted(fakes), open(f"{out}/en-fake.json", "w"), separators=(",", ":"))
print("fakes", len(fakes), sorted(fakes)[:30])
