# 生成单词go 的日语词库 wordgo/data/ja.json 和 ja-fake.json
# 来源（都不进仓库，用时另下载）：
#   JMdict_e.gz        https://www.edrdg.org/pub/Nihongo/JMdict_e.gz（EDRDG，CC BY-SA 4.0）
#   nichu.jsonl.gz     https://github.com/Hanbin-Zhang-JPN/nichu-offline-dictionary data/dictionary.jsonl.gz
#                      （中文维基词典日语词条，经 Wiktextract/Kaikki 提取，CC BY-SA 4.0）
#   zhja.jsonl         https://github.com/inakaegg/zh-ja-dict data/ja-zh/glosses.jsonl（CC BY-SA 4.0）
#   jlpt/n1.csv…n5.csv https://github.com/jamsinclair/open-anki-jlpt-decks src/（tanos.co.uk 的 JLPT 词表，Jonathan Waller）
#   ja_zh_extra.tsv    本仓库 wordgo/tools/ja_zh_extra.tsv：上面两份中文数据都没有的词，由本项目补写的中文释义
#   词频：pip 包 wordfreq（CC BY-SA 4.0）
# 用法：python3 -I build_ja.py JMdict_e.gz nichu.jsonl.gz zhja.jsonl jlpt目录 ja_zh_extra.tsv 输出目录 [缺释义清单.tsv]
import gzip, json, re, sys, random, collections, csv, os
from wordfreq import get_frequency_dict
from opencc import OpenCC

JM, NICHU, ZHJA, JLPT, EXTRA, OUT = sys.argv[1:7]
MISSING = sys.argv[7] if len(sys.argv) > 7 else None
N_FREQ = 20000          # 词频前 N 个词 + 全部 JLPT 词
t2s = OpenCC("t2s").convert

def hira(s):  # 片假名 → 平假名
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)
KANJI = re.compile(r"[㐀-鿿豈-﫿々〆]")

# ---------- JMdict ----------
raw = gzip.open(JM, "rt", encoding="utf-8").read()
raw = raw[raw.index("<JMdict>"):]
raw = re.sub(r"&([\w-]+);", lambda m: m.group(0) if m.group(1) in ("amp", "lt", "gt", "quot", "apos") else m.group(1), raw)
import xml.etree.ElementTree as ET
root = ET.fromstring(raw); del raw
BAD_K = {"iK", "ik", "io", "oK", "rK", "sK"}
BAD_R = {"ik", "ok", "rk", "sk"}
ents = []
for e in root.iter("entry"):
    kebs = [(k.findtext("keb"), {x.text for x in k.findall("ke_inf")}, {x.text for x in k.findall("ke_pri")}) for k in e.findall("k_ele")]
    rebs = [(r.findtext("reb"), r.find("re_nokanji") is not None, [x.text for x in r.findall("re_restr")], {x.text for x in r.findall("re_inf")}, {x.text for x in r.findall("re_pri")}) for r in e.findall("r_ele")]
    senses, last_pos = [], []
    for s in e.findall("sense"):
        pos = [x.text for x in s.findall("pos")] or last_pos; last_pos = pos
        senses.append({"pos": pos, "misc": {x.text for x in s.findall("misc")}, "gloss": [g.text for g in s.findall("gloss")],
                       "stagk": [x.text for x in s.findall("stagk")], "stagr": [x.text for x in s.findall("stagr")]})
    ents.append({"seq": e.findtext("ent_seq"), "kebs": kebs, "rebs": rebs, "senses": senses})
del root
print("JMdict entries", len(ents), file=sys.stderr)

def jm_pos(p):  # JMdict 词性 → 单词go 词性缩写
    if p.startswith("v") and p not in ("vs", "vs-c"): return "v"
    if p in ("vs", "vs-c"): return "n"
    if p in ("adj-i", "adj-ix", "adj-na", "adj-no", "adj-t", "adj-f", "adj-pn", "adj-ku", "adj-shiku", "adj-nari", "adj-kari"): return "det" if p == "adj-pn" else "adj"
    return {"n": "n", "n-adv": "n", "n-t": "n", "n-suf": "suf", "n-pref": "pref", "adv": "adv", "adv-to": "adv", "pn": "pron", "num": "num",
            "int": "int", "conj": "conj", "prt": "part", "aux": "aux", "aux-v": "aux", "aux-adj": "aux", "cop": "aux", "pref": "pref",
            "suf": "suf", "ctr": "suf", "exp": "phr", "unc": "other"}.get(p, "other")

for E in ents:
    vk = [k for k in E["kebs"] if not (k[1] & BAD_K)]
    vr = [r for r in E["rebs"] if not (r[3] & BAD_R)] or E["rebs"]
    E["vk"] = [k[0] for k in vk]
    first = E["senses"][0] if E["senses"] else {"misc": set(), "pos": []}
    E["uk"] = bool(E["vk"]) and "uk" in first["misc"]
    if not E["vk"]:
        r0 = next((r for r in vr if not r[2]), vr[0])
        E["surf"], E["read"] = r0[0], hira(r0[0])
    else:  # 平时写假名的词（uk）词键也用汉字写法，免得和同音的其他词撞键；显示时以读音为主、汉字 hz 标在上方
        k0 = E["vk"][0]
        r0 = next((r for r in vr if not r[1] and (not r[2] or k0 in r[2])), vr[0])
        E["surf"], E["read"] = k0, hira(r0[0])
    E["key"] = E["surf"] + "|" + E["read"]
    E["hz"] = E["vk"][:] if E["uk"] else []
    E["sym"] = E["surf"] in "ヽヾゝゞ々〃" or bool(re.search(r"[Ａ-Ｚａ-ｚ０-９A-Za-z0-9Α-Ωα-ω〜～ー・＝]", E["surf"])) and not re.search(r"[ぁ-んァ-ヶ\u4e00-\u9fff]", E["surf"].replace("ー", ""))
    pri = set().union(*[k[2] for k in E["kebs"]], *[r[4] for r in E["rebs"]]) if (E["kebs"] or E["rebs"]) else set()
    w = 1
    if pri & {"news1", "ichi1", "spec1", "gai1"}: w = 20
    elif pri & {"news2", "ichi2", "spec2", "gai2"}: w = 5
    nf = [int(p[2:]) for p in pri if p.startswith("nf")]
    if nf: w += max(0, 50 - min(nf))
    E["w"] = w
    E["allpos"] = [p for s in E["senses"] for p in s["pos"]]
    # 助词、助动词（丈|だけ、等|など）和 否|いや 的汉字写法很少见，标在上面反而误导，不标
    if E["hz"] and (E["key"] in {"否|いや"} or (E["allpos"] and E["allpos"][0] in {"prt", "aux", "aux-v", "aux-adj", "cop"})): E["hz"] = ["-"]   # 「-」：只写假名、不注汉字（App 只显示读音）
    E["arch"] = all(s["misc"] & {"arch", "obs", "rare", "obsc"} for s in E["senses"])

# ---------- 词键固定：词键一旦上线就是进度记录的 id，以后重建词库时同一个 JMdict 词条（ent_seq）沿用原来的词键 ----------
import unicodedata
KEYMAP = os.path.join(os.path.dirname(os.path.abspath(EXTRA)), "ja_keymap.tsv")
keymap = {}
if os.path.exists(KEYMAP):
    for line in open(KEYMAP, encoding="utf-8"):
        if "\t" in line and not line.startswith("#"): sq, k = line.rstrip("\n").split("\t"); keymap[sq] = k
for E in ents:
    if E["seq"] in keymap:
        E["key"] = keymap[E["seq"]]; E["surf"], E["read"] = E["key"].split("|")
    E["key"] = unicodedata.normalize("NFC", E["key"])

# ---------- 词频：每个词的写法 + 动词/形容词的活用词干（wordfreq 日语按 MeCab 切分，活用词只有词干） ----------
G5 = {"v5u": "わいっえお", "v5u-s": "わいっえお", "v5k": "かきいけこ", "v5k-s": "かきっけこ", "v5g": "がぎいげご", "v5s": "さしせそ",
      "v5t": "たちってと", "v5n": "なにんねの", "v5b": "ばびんべぼ", "v5m": "まみんめも", "v5r": "らりっれろ", "v5r-i": "らりっれろ", "v5aru": "らりっいれ"}
def stems(word, poss):
    out = set()
    for p in poss:
        if p in ("v1", "v1-s") and word.endswith("る"): out.add(word[:-1])
        elif p in G5 and len(word) >= 2: out |= {word[:-1] + c for c in G5[p]}
        elif p == "adj-i" and word.endswith("い"): out |= {word[:-1] + x for x in ("く", "かっ", "けれ")}
    return {s for s in out if len(s) >= 2 or KANJI.search(s)}
fd = get_frequency_dict("ja")
def wpri(pri):
    w = 1
    if pri & {"news1", "ichi1", "spec1", "gai1"}: w = 20
    elif pri & {"news2", "ichi2", "spec2", "gai2"}: w = 5
    nf = [int(p[2:]) for p in pri if p.startswith("nf")]
    if nf: w += max(0, 50 - min(nf))
    return w
def wcat(pri):   # 不看 nf 的常用度：JMdict 单个汉字写法的 news/nf 标记按写法统计，常常落在冷僻读音上（石|こく、下|もと、文|ふみ）
    if pri & {"ichi1", "spec1", "gai1"}: return 20
    if pri & {"news1", "ichi2", "spec2", "gai2"}: return 5
    return 2 if pri & {"news2"} else 1
JLREAD = {}   # tanos 表里的（写法，读音）→ 加权（级别越低越常用），单字分读音时用
for lv, jw in zip(["n1", "n2", "n3", "n4", "n5"], [1.5, 2, 3, 4, 5]):
    for row in csv.DictReader(open(os.path.join(JLPT, lv + ".csv"), encoding="utf-8")):
        JLREAD[(row["expression"].strip().strip("～~〜 "), hira(row["reading"].strip().strip("～~〜 ")))] = jw
# 一个词形（token）对应多个词条时，按「这个写法」本身的常用度标记（ke_pri / re_pri）分摊词频
tok_ents = collections.defaultdict(dict)
via_stem = collections.defaultdict(set)
dilute = collections.defaultdict(set)
for i, E in enumerate(ents):
    if E["arch"]: continue
    pairs = [(k[0], k[2]) for k in E["kebs"] if not (k[1] & BAD_K)]
    # 假名写法只在两种情况下算：本来就没有汉字写法的词，或这个假名写法本身标了常用（re_pri）。免得冷僻词（須義）分走常见假名（すぎ）的词频
    if E["uk"] or not pairs: pairs += [(r[0], r[4]) for r in E["rebs"] if not (r[3] & BAD_R) and (not E["vk"] or wpri(r[4]) > 1)]
    else: pairs += [(r[0], r[4], 0.05) for r in E["rebs"] if not (r[3] & BAD_R) and wpri(r[4]) > 1]   # 平时写汉字的常用词，假名写法只用来稀释同音的假名词（とっ 不全给 摂る），本身不计这部分词频
    rpri = next((r[4] for r in E["rebs"] if hira(r[0]) == E["read"]), set())
    old = bool(E["senses"]) and sum(bool(x["misc"] & {"arch", "obs", "rare", "obsc"}) for x in E["senses"]) * 2 >= len(E["senses"])
    for f, pri, *sc in pairs:
        w = wpri(pri) * (4 if f == E["surf"] and not E["vk"] else 1) * (sc[0] if sc else 1)
        if KANJI.search(f): w *= wpri(rpri)   # 汉字写法按「写法 × 这个读音」的常用度分摊（子：こ ≫ ね）
        if len(f) == 1 and KANJI.search(f):   # 单个汉字：只按 ichi/spec 等和 JLPT 分读音
            w = wcat(pri) * wcat(rpri) * JLREAD.get((f, E["read"]), 1) * (sc[0] if sc else 1)
        elif E["vk"]: w *= wpri(next((k[2] for k in E["kebs"] if k[0] == E["vk"][0]), set()))   # 平时写假名的词：假名写法再乘汉字写法的常用度（成る ≫ 生る）
        if old: w /= 500                      # 首义是古语、罕用的词条（子|ね）
        for t in {f} | (stems(f, E["allpos"]) if KANJI.search(f) or wpri(pri) > 1 else set()):
            if t in fd and (len(t) >= 2 or KANJI.search(t) or t == E["surf"]):
                wt = w / 50 if t != f and not KANJI.search(t) else w   # 假名活用词干（それ ← 逸れる）让位给本身就是这个词形的词（それ）
                tok_ents[t][i] = max(tok_ents[t].get(i, 0), wt)
                if t != f: via_stem[t].add(i)
                if sc and not KANJI.search(t): dilute[t].add(i)
# 假名词形对应多个词条（同音词）时，再按各词条汉字写法在 wordfreq 里的常用度调整：汉字写法很少见的词（生る、鱒）分得少；
# 没有汉字写法的词（助词、助动词等）按竞争者里最高的算
GRAM = {"prt", "aux", "aux-v", "aux-adj", "cop", "conj"}
# 每个词条从汉字写法（含活用词干）分到的词频：吐く 这个写法主要是 はく，つく 只分到一点
kfreq = collections.Counter()
for t, ws in tok_ents.items():
    if KANJI.search(t):
        tw = sum(ws.values())
        for i, w in ws.items(): kfreq[i] += fd[t] * w / tw
for t, ws in tok_ents.items():
    if len(ws) < 2: continue
    if KANJI.search(t):
        # 单个汉字既是常用动词的词干又是名词（出←出る、寝←寝る）：词频主要归动词
        if via_stem[t] and any(ents[via]["w"] >= 20 for via in via_stem[t]):
            for i in ws:
                if i not in via_stem[t] and len(ents[i]["surf"]) == 1: ws[i] *= 0.1
        # 名词本身就是动词连用形（悲しみ←悲しむ、戸惑い←戸惑う）：动词经词干分到的权重不超过名词本身
        if len(t) >= 2 and via_stem[t]:
            ex_w = max((w for i, w in ws.items() if i not in via_stem[t] and ents[i]["surf"] == t), default=0)
            if ex_w:
                # 只对五段动词和形容词（悲しみ←悲しむ、近く←近い）：一段动词的词干（止め、切れ、聞こえ）就是它活用时最常见的词形，不压
                for i in via_stem[t]:
                    if any(p.startswith("v5") or p == "adj-i" for p in ents[i]["allpos"]) and not any(p.startswith("v1") for p in ents[i]["allpos"]): ws[i] = min(ws[i], ex_w)
        # 一个汉字有几个读音：没有任何常用标记的读音（子|ね、菜|な）少分
        if any(ents[i]["w"] >= 20 for i in ws):
            for i in ws:
                if ents[i]["w"] < 5: ws[i] *= 0.1
        continue
    # 假名词形如果有同形的助词、助动词等（ます、たい、かも、な、ね），词频只给它们，不分给同音的汉字词（鱒、鯛、鴨）
    gram = [i for i in ws if not ents[i]["vk"] and set(ents[i]["allpos"]) & GRAM]
    if gram:
        for i in list(ws):
            if i not in gram: del ws[i]
        continue
    # 稀释用的（平时写汉字的词的假名写法）：本身就是这个假名的词（その、ここ、うん）在场时不参与；只按常用标记算，不乘汉字词频
    if any(not ents[i]["vk"] and ents[i]["surf"] == t for i in ws):
        for i in list(ws):
            if i in dilute[t]: del ws[i]
    if len(ws) < 2: continue
    fac = {i: (1e6 * kfreq[i] + 1) ** 2 for i in ws if ents[i]["vk"] and i not in dilute[t]}
    top = max(fac.values(), default=1)
    for i in ws:
        ws[i] *= fac.get(i, top)
        if i in fac and fac[i] * 10 < top: ws[i] *= 0.01   # 汉字写法比竞争者少见一个数量级以上的（生る 对 成る）基本不分
        if not ents[i]["vk"] and set(ents[i]["allpos"]) & GRAM: ws[i] = max(ws[i], 1000 * top)
for t in os.environ.get("JA_DEBUG", "").split():
    print(t, fd.get(t), [(ents[i]["key"], w, ents[i]["allpos"][:2]) for i, w in tok_ents[t].items()], file=sys.stderr)
score = collections.Counter()
for t, ws in tok_ents.items():
    tw = sum(ws.values())
    for i, w in ws.items():
        if i not in dilute[t]: score[i] += fd[t] * w / tw

for k in os.environ.get("JA_DEBUGK", "").split():
    for i, E in enumerate(ents):
        if E["key"] == k:
            c = sorted(((fd[t] * ws[i] / sum(ws.values()), t) for t, ws in tok_ents.items() if i in ws), reverse=True)[:5]
            print(k, [(t, f"{v:.2e}", len(tok_ents[t])) for v, t in c], file=sys.stderr)
# ---------- JLPT（tanos） ----------
by_k, by_r = collections.defaultdict(list), collections.defaultdict(list)
for i, E in enumerate(ents):
    for k in E["kebs"]: by_k[k[0]].append(i)
    for r in E["rebs"]: by_r[hira(r[0])].append(i)
jlpt = collections.defaultdict(int); jl_miss = []
for b, lv in enumerate(["n5", "n4", "n3", "n2", "n1"]):
    for row in csv.DictReader(open(os.path.join(JLPT, lv + ".csv"), encoding="utf-8")):
        ex, rd = row["expression"].strip(), hira(row["reading"].strip())
        ex = re.split(r"[;、,（(]", ex)[0].strip(); rd = re.split(r"[;、,（(]", rd)[0].strip()
        ex, rd = ex.strip("～~〜 "), rd.strip("～~〜 ")   # 「～円」「お～」：接辞，去掉波浪号
        if not ex or "～" in ex: jl_miss.append((lv, ex, rd)); continue
        if ex.endswith("する") and len(ex) > 2 and not by_k.get(ex) and not by_r.get(hira(ex)): ex, rd = ex[:-2], rd[:-2]   # コピーする → コピー
        for suf in ("な", "と"):   # 「生意気な」「ゆっくりと」
            if ex.endswith(suf) and len(ex) > 2 and not by_k.get(ex) and not by_r.get(hira(ex)) and (by_k.get(ex[:-1]) or by_r.get(hira(ex[:-1]))): ex, rd = ex[:-1], rd[:-1]
        cand = [i for i in by_k.get(ex, []) if rd in {hira(r[0]) for r in ents[i]["rebs"]}] or by_r.get(hira(ex), []) or by_k.get(ex, [])
        if not cand: jl_miss.append((lv, ex, rd)); continue
        # 表达式只有假名时（たて），不选这个读音只是次要读音的汉字词条（館|たち 的たて）
        pri = (lambda i: not (ents[i]["vk"] and not ents[i]["uk"] and hira(ents[i]["rebs"][0][0]) != rd)) if not KANJI.search(ex) else (lambda i: True)
        # 只写假名的行有几个同音候选时，按 tanos 的英文释义和 JMdict 英文释义重合的词数选（やかん kettle → 薬缶 而不是 夜間；ついで occasion → 序で）
        mw = set(re.findall(r"[a-z]{3,}", row["meaning"].lower())) - {"the", "and", "for", "something", "one", "someone", "with", "used", "form", "colloquial", "typically", "esp", "etc", "usu", "person", "people", "thing"}
        ov = (lambda i: len(mw & set(re.findall(r"[a-z]{3,}", " ".join(g for x in ents[i]["senses"] for g in x["gloss"]).lower())))) if not KANJI.search(ex) and len(cand) > 1 else (lambda i: 0)
        i = max(cand, key=lambda i: (pri(i), ov(i) > 0, ov(i), score[i], ents[i]["w"]))
        jlpt[i] |= 1 << b
print("JLPT matched", len(jlpt), "missed", len(jl_miss), file=sys.stderr)
if MISSING: open(MISSING + ".jlpt", "w", encoding="utf-8").write("\n".join("\t".join(x) for x in jl_miss))

# ---------- 选词 ----------
extra = {}
if os.path.exists(EXTRA):
    for line in open(EXTRA, encoding="utf-8"):
        if line.startswith("#") or "\t" not in line: continue
        k, m = line.rstrip("\n").split("\t", 1); extra[k] = re.sub(r" / (?=[a-z]+\. )", "\n", m)
# 补写表里释义以「↓」开头的：这个读音在同一写法里少见（文|ふみ、主|おも），词频只算一小部分
demote = set()
for k in list(extra):
    if extra[k].startswith("↓"): extra[k] = extra[k][1:].strip(); demote.add(k)
for i in list(score):
    if ents[i]["key"] in demote: score[i] *= 0.02
ranked = sorted((i for i in score if score[i] > 0), key=lambda i: -score[i])
rank = {i: n + 1 for n, i in enumerate(ranked)}
chosen = set(ranked[:N_FREQ]) | set(jlpt) | {i for i in score if extra.get(ents[i]["key"], "-") != "-"}   # 补写表写了释义的词也收（戸惑い 排在 2 万名附近）

# ---------- 中文释义 ----------
NPOS = {"noun": "n", "verb": "v", "adj": "adj", "adj_noun": "adj", "adv": "adv", "intj": "int", "pron": "pron", "particle": "part",
        "suffix": "suf", "prefix": "pref", "num": "num", "conj": "conj", "phrase": "phr", "classifier": "suf", "counter": "suf",
        "det": "det", "aux": "aux", "affix": "suf", "proverb": "phr", "idiom": "phr", "name": None, "character": None, "romanization": None, "syllable": None, "soft-redirect": None}
def readings_of(d):
    out = set()
    for f in d.get("forms") or []:
        if f.get("hiragana"): out.add(f["hiragana"])
        if f.get("ruby") and "canonical" in (f.get("tags") or []):
            rb, s, j, p, r = f["ruby"], f["form"], 0, 0, ""
            while p < len(s):
                if j < len(rb) and s.startswith(rb[j][0], p): r += rb[j][1]; p += len(rb[j][0]); j += 1
                else: r += s[p]; p += 1
            if not KANJI.search(r): out.add(r)
    return {hira(x) for x in out}
MARK = re.compile(r"^[\s?？]*(?:[名形副动自他单五一上下サカ变词·•・、?？]|形动|他动词|自动词)+[\s?？]*$")
def clean_block(g):
    # 旧格式整条词条（「持つ【もつ】\n自五\n1. 维持，支撑。\n例句\n译文\n…」）：只取编号义项，跳过例句和它下一行的译文
    out, prev_ex = [], False
    for ln in g.split("\n")[1:]:
        ln = ln.strip()
        if not ln: continue
        if re.search(r"[ぁ-ゖァ-ヺ]", ln) or "～" in ln: prev_ex = True; continue
        if prev_ex and not re.match(r"^\d+\.", ln): prev_ex = False; continue
        prev_ex = False
        m = re.match(r"^\d+\.\s*(.+)", ln)
        if m: out.append(m.group(1).strip(" 。"))
    return "；".join(dict.fromkeys(x for x in out if x))
def clean(g):
    g = t2s(g).strip()
    if "【" in g.split("\n")[0] and re.search(r"\n\d+\.", g): g = clean_block(g)
    g = re.sub(r"^[^\n【]*【[^】]*】\s*", "", g)          # 「水力翼【すいりょくよく】」这种词头
    g = re.sub(r"【[^】]*】", "", g)
    g = re.sub(r"\(可否验证此条释义\?\)|（可否验证此条释义？?）", "", g)
    g = re.sub(r"[\[（(【]\s*(?:名|形动|副|自|他|サ|[·•・?？ ])+\s*[\]）)】]", "", g)          # 「[名·他サ]」「（名·形动）」
    g = re.sub(r"(?:^|(?<=[；\n]))\s*(?:名|形动|副)(?:[·•・?？](?:名|形动|副|自|他|サ| )+)+\s*", "", g)  # 「名·副 」「名?他 サ」
    g = re.sub(r"\d+\.\s*", "；", g).replace("\n", "；")
    parts = []
    for x in re.split(r"[；;]", g):
        x = x.strip()
        m = re.match(r"^[?？]?(?:[名形副动自他单五一上下サカ变·•・、?？ ]|形动)*[サカ五变动·•・?？他自]\s+(?=\S)", x)  # 「名·他サ 排斥」
        if m and re.search(r"[サ五变动·•・]|^[名形副]\s", m.group(0)): x = x[m.end():]
        x = re.sub(r"^形[\s\u3000]+", "", x)
        if not x or MARK.match(x): continue
        if "。" in x.rstrip("。"): x = x[:x.index("。")]     # 句号后面是例句
        parts.append(x.strip(" 。.，,"))
        if "。" in g and len(parts) >= 1 and re.search(r"[ぁ-ん]", x): break
    parts = [x for x in parts if x and not re.search(r"[ぁ-ゖ]|[ａ-ｚＡ-Ｚ]|[A-Za-zàáèéìíòóùúüāēīōū]{3,}", x)]     # 带假名的是日语例句，不要
    return "；".join(dict.fromkeys(parts))
nichu = collections.defaultdict(list)
for line in gzip.open(NICHU, "rt", encoding="utf-8"):
    d = json.loads(line)
    p = d.get("pos")
    if p in NPOS and NPOS[p] is None: continue
    gl = [clean(g) for s in d.get("senses") or [] for g in (s.get("glosses") or [])[-1:] if "no-gloss" not in (s.get("tags") or [])]
    gl = [g for g in gl if g and not re.search(r"[A-Za-z]{4,}", g) and len(g) <= 60]
    kj = {f["form"] for f in d.get("forms") or [] if KANJI.search(f.get("form", ""))}
    if gl: nichu[d["word"]].append({"pos": NPOS.get(p), "read": readings_of(d), "kj": kj, "gl": gl})
zhja = {}
for line in open(ZHJA, encoding="utf-8"):
    d = json.loads(line); zhja.setdefault(d["word"], [t2s(x["s"]) for x in d["zh"] if x.get("s")])

# 同一个汉字写法有几个读音（空|そら、空|から；官|かん、官|つかさ）：zh-ja-dict 按写法给释义、不分读音，只给词频最高的那个；
# 其余读音只用标了读音的维基释义或补写
by_surf = collections.defaultdict(list)
for i in chosen:
    if KANJI.search(ents[i]["surf"]): by_surf[ents[i]["surf"]].append(i)
homo_minor = set()
for sf, ii in by_surf.items():
    if len({ents[i]["read"] for i in ii}) > 1:
        top_i = max(ii, key=lambda i: (JLREAD.get((sf, ents[i]["read"]), 0), ents[i]["w"] >= 20, score[i]))
        homo_minor |= {i for i in ii if ents[i]["read"] != ents[top_i]["read"]}
def mean_of(E, i=None):
    if E["key"] in extra: return extra[E["key"]], "extra"
    minor = i in homo_minor
    zok = lambda nm: nm in zhja and zhja[nm] and not (minor and KANJI.search(nm)) and (KANJI.search(nm) or not E["vk"] or (E["uk"] and hira(nm) == E["read"]))
    jp = jm_pos(E["allpos"][0]) if E["allpos"] else "other"
    names = [E["surf"]] + [k for k in E["vk"] if k != E["surf"]] + ([r[0] for r in E["rebs"]] if (E["uk"] or not E["vk"]) else [])
    eps = {jm_pos(p) for p in E["allpos"]} | {"phr", None}
    for nm in names:
        recs = [r for r in nichu.get(nm, []) if (E["read"] in r["read"] if minor else (not r["read"] or E["read"] in r["read"])) and r["pos"] in eps]
        if not KANJI.search(nm) and E["vk"]:  # 用假名查到的：同音词多，只要写法对得上本词汉字的
            recs = [r for r in recs if r["kj"] & set(E["vk"])]
        if not KANJI.search(nm) and E["vk"] and any(r["kj"] & set(E["vk"]) for r in recs):
            recs = [r for r in recs if not r["kj"] or r["kj"] & set(E["vk"])]
        if recs:
            lines = collections.OrderedDict()
            for r in recs:
                p = r["pos"] or jp
                lines.setdefault(p, [])
                for g in r["gl"]:
                    if g not in lines[p] and len(lines[p]) < 4: lines[p].append(g)
            wiki = "\n".join(f"{p}. " + "；".join(gs) for p, gs in lines.items() if gs)
            # 创始人 2026-12-12 定（折中）：维基释义只有一个词性时改用 zh-ja-dict（有的话）；多词性的保留维基，前 2000 由补写表校对
            if "\n" not in wiki:
                for nm2 in names:
                    if zok(nm2):
                        return f"{wiki.split('.')[0]}. " + "，".join(zhja[nm2][:4]), "zhja"
            return wiki, "nichu"
    for nm in names:
        if zok(nm): return f"{jp}. " + "，".join(zhja[nm][:4]), "zhja"
    return "", None

rows, src_count, missing = [], collections.Counter(), []
seen = {}
for i in sorted(chosen, key=lambda i: rank.get(i, 10**9)):
    E = ents[i]
    if E["sym"] and not jlpt.get(i): continue
    if extra.get(E["key"]) == "-": continue  # 补写表里标了「-」的：碎片、冷僻、不适合学的词，不收
    m, src = mean_of(E, i)
    src_count[src] += 1
    if not m:
        missing.append((rank.get(i, 0), E["key"], E["hz"], "; ".join("/".join(s["gloss"][:3]) for s in E["senses"][:3]), jlpt.get(i, 0)))
        continue
    if E["key"] in seen:  # 同一表记读音的多个词条合并释义
        r = rows[seen[E["key"]]]
        for ln in m.split("\n"):
            if ln not in r[2].split("\n"): r[2] += "\n" + ln
        r[3] |= jlpt.get(i, 0); continue
    forms = [x for x in dict.fromkeys(E["vk"] + [hira(r[0]) for r in E["rebs"] if not (r[3] & BAD_R)]) if x != E["surf"]]
    pos = jm_pos(E["allpos"][0]) if E["allpos"] else "other"
    if src == "extra" or not E["allpos"]: pos = re.match(r"([a-z]+)\.", m).group(1)   # 补写的释义：词性列和释义第一行一致
    seen[E["key"]] = len(rows)
    rows.append([E["key"], E["read"], m, jlpt.get(i, 0), rank.get(i, 100000 + len(rows)), pos, " ".join(forms[:6]), " ".join(E["hz"][:3])])
# 词键检查（同步游标的要求）：NFC、不含 \\ " 和控制字符、首尾无空格；含 , ( ) 的列出来
bad = [r[0] for r in rows if re.search(r'[\\"\x00-\x1f\x7f]', r[0]) or r[0] != r[0].strip() or unicodedata.normalize("NFC", r[0]) != r[0]]
rows = [r for r in rows if r[0] not in bad]
warn = [r[0] for r in rows if re.search(r"[,()]", r[0])]
print("key check: dropped", bad, "has , ( )", warn, file=sys.stderr)
assert len({r[0] for r in rows}) == len(rows)
km = dict(keymap)
for i in chosen:
    if ents[i]["key"] in seen: km[ents[i]["seq"]] = ents[i]["key"]
with open(KEYMAP, "w", encoding="utf-8") as f:
    f.write("# JMdict ent_seq → 单词go 日语词键。词键上线后不能改（进度记录的 id 就是它），重建词库时沿用；只增不改\n")
    for sq in sorted(km, key=int): f.write(f"{sq}\t{km[sq]}\n")
if os.environ.get("JA_HOMO"):   # 调试：同写法多读音的词条清单，用来逐条校对
    with open(os.environ["JA_HOMO"], "w", encoding="utf-8") as f:
        for sf, ii in sorted(by_surf.items(), key=lambda x: min(rank.get(i, 10**6) for i in x[1])):
            if len({ents[i]["read"] for i in ii}) < 2: continue
            for i in sorted(ii, key=lambda i: rank.get(i, 10**6)):
                E = ents[i]; m, src = mean_of(E, i)
                f.write("\t".join(map(str, [E["key"], rank.get(i, 0), jlpt.get(i, 0), E["w"], "M" if i not in homo_minor else "", "; ".join("/".join(x["gloss"][:3]) for x in E["senses"][:3]), (m or "").replace("\n", " / "), src])) + "\n")
            f.write("\n")
print("rows", len(rows), "mean source", dict(src_count), "missing", len(missing), file=sys.stderr)
if MISSING:
    with open(MISSING, "w", encoding="utf-8") as f:
        for m in sorted(missing): f.write("\t".join(map(str, m)) + "\n")

out = {"src": "JMdict (EDRDG, CC BY-SA 4.0); 中文释义: zh.wiktionary via Wiktextract/Kaikki (CC BY-SA 4.0), inakaegg/zh-ja-dict (CC BY-SA 4.0), 本项目补写; "
              "JLPT: tanos.co.uk (Jonathan Waller) via open-anki-jlpt-decks; 词频: wordfreq (CC BY-SA 4.0)",
       "tags": ["n5", "n4", "n3", "n2", "n1"], "cols": ["w", "ph", "mean", "tags", "rank", "pos", "forms", "hz"], "rows": rows}
json.dump(out, open(os.path.join(OUT, "ja.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

# ---------- 假词：常用词里的汉字两两重组（二字词），去掉 JMdict 和 wordfreq 里有的 ----------
random.seed(59)
allforms = set(by_k) | set(by_r) | set(fd)
fdzh = get_frequency_dict("zh")
chars = [c for r in rows[:3000] for c in r[0].split("|")[0] if KANJI.match(c)]
chars = list(dict.fromkeys(chars))
fakes = set()
while len(fakes) < 400:
    w = random.choice(chars) + random.choice(chars)
    if w[0] != w[1] and w not in allforms and t2s(w) not in fdzh and w not in fdzh: fakes.add(w)  # 也不能是中文里的词（用户母语是中文）
json.dump(sorted(fakes), open(os.path.join(OUT, "ja-fake.json"), "w", encoding="utf-8"), ensure_ascii=False)
