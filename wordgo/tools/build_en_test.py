# 从完整 ECDICT（MIT 许可，https://github.com/skywind3000/ECDICT）生成英语词汇量测试的题源 wordgo/data/en-test.json。
# 只给 BNC/COCA 词族表（Nation 2017，25 级 × 1,000 个词族）的词头出释义；学习词库 en.json 不动。
# 用法：python3 build_en_test.py ecdict.csv bnc_coca.json 输出目录 --posdb stardict.db [--sample 抽查表.tsv]
#   stardict.db：ECDICT 官方发布的 sqlite 版（ecdict-sqlite-28.zip），只用它的 pos 列（BNC 统计的词性比例，如 n:47/v:53）。
# 清理规则（和 build_en.py 的 clean_trans 同一写法，再加几条）：
#   1. 去掉「[网络]」义项；去掉圆括号里的补充说明；每个词性一行，每行最多 4 个义项，最多 3 行。
#   2. 只有「[人名]」「[地名]」的词头不出题（name）；只写「××的复数 / 过去式」之类变形说明的不出题（infl）。
#   3. 只有专业义（[医] [化] [计] …）的保留，标注写在义项后面，如「血管瘤（医）」；词性取 ECDICT 英文释义的词性。
#   4. 词性统一写法：n. v. adj. adv. prep. conj. pron. num. int. art. abbr. pref.。
#   5. 词性按 stardict.db 的 pos 比例排序（very 先 adv. 再 adj.）；没有比例的保持 ECDICT 原顺序。
#      short = 出题用的正确项：排第一的词性那一行的前 3 个义项，前面写词性（ECDICT 同一行里第一个义项常常不是最常用的，
#      如 groom「马夫，新郎，男仆」，只取一个会出错）。全大写的词条（GAR、SDI）记为 abbr.。
#   6. en_test_fix.tsv 是逐词修正：第二列「-」= 不出题，第三列是原因代码（见 excl_codes），否则「词性<TAB>short<TAB>mean<TAB>来源」覆盖自动结果；
#      来源 fix = 抽查后人工改的 ECDICT 释义，ai = ECDICT 缺释义、由 AI 补写（创始人 2026-12-12 定，须教研逐条审过）。
#      src 列：ecdict / fix / ai。
#   7. 词头只有两个字母（be go do ox）时，再给它最常见的屈折形式一行，of = 词头（词汇量测评线程要求，见 OF_REP）。
import csv, json, re, sys, os, random, collections, hashlib
csv.field_size_limit(10 ** 9)
args = [a for a in sys.argv[1:] if not a.startswith("--")]
src, fam_path, out = args[:3]
sample_path = sys.argv[sys.argv.index("--sample") + 1] if "--sample" in sys.argv else None
posdb = sys.argv[sys.argv.index("--posdb") + 1] if "--posdb" in sys.argv else None
here = os.path.dirname(os.path.abspath(__file__))
TAGS = ["zk", "gk", "cet4", "cet6", "ky", "toefl", "ielts", "gre"]
POS = {"n": "n", "pl": "n", "na": "n", "un": "n", "a": "adj", "adj": "adj", "ad": "adv", "adv": "adv",
       "v": "v", "vt": "v", "vi": "v", "vbl": "v", "aux": "v", "prep": "prep", "conj": "conj", "pron": "pron",
       "num": "num", "int": "int", "interj": "int", "art": "art", "abbr": "abbr", "pref": "pref", "comb": "pref"}
NAME_TAGS = {"人名", "地名"}
INFL_RE = re.compile(r"[(（]?\s*[A-Za-z][A-Za-z' -]*\s*的(复数|过去式|过去分词|现在分词|第三人称[^)）]*|比较级|最高级|过去式和过去分词)[^)）]*[)）]?")

by = {}
for r in csv.DictReader(open(src, encoding="utf-8")):
    w = r["word"].strip()
    k = w.lower()
    # 同一个小写词有几条时：优先全小写的那条，其次有释义的
    if k not in by or (w == k and by[k]["word"] != k) or (not by[k]["translation"] and r["translation"]):
        by[k] = r
B = json.load(open(fam_path, encoding="utf-8"))
fix = {}
fp = os.path.join(here, "en_test_fix.tsv")
if os.path.exists(fp):
    for ln in open(fp, encoding="utf-8"):
        if not ln.strip() or ln.startswith("#"): continue
        p = ln.rstrip("\n").split("\t")
        fix[p[0]] = p[1:]

def norm_ph(p):
    p = p.replace("^", "ɡ").replace("ә", "ə").replace("З", "ʒ").replace("ʃ", "ʃ")
    return "" if re.search(r"[^a-zA-Zɑɒæʌəɜɪʊɔθðʃʒŋɡːˈˌ:'.,\- ()ɛɚɝɐɯɨʉøœɶɘɵɤʏɥʁʀɾɹɫʔ̃]", p) else p.strip()

PPOS = {"n": "n", "j": "adj", "v": "v", "r": "adv", "i": "prep", "u": "int", "m": "num", "p": "pron", "c": "conj", "d": "pron", "a": "art", "t": "prep"}
# m（序数词、数量词，如 last first）也可能写成 adj.；a、d（冠词、限定词）可能写成 art. pron. adj.
PMULTI = {"m": ["num", "adj"], "a": ["art", "pron", "adj"], "d": ["pron", "adj", "art"]}
share = {}
if posdb:
    import sqlite3
    for w, p in sqlite3.connect(posdb).execute("select word, pos from stardict where pos != ''"):
        k = w.lower()
        if k not in share or w == k:
            d = collections.Counter()
            for x in p.split("/"):
                if ":" not in x: continue
                t, n = x.split(":")[0], int(x.split(":")[1] or 0)
                for q in PMULTI.get(t, [PPOS.get(t)]):
                    if q: d[q] += n
            share[k] = d

def def_pos(r):
    for ln in r["definition"].replace("\\n", "\n").split("\n"):
        m = re.match(r"^\s*([a-z]+)\.?\s", ln)
        if m and m.group(1) in POS: return POS[m.group(1)]
        if m and m.group(1) in ("s", "r"): return {"s": "adj", "r": "adv"}[m.group(1)]  # WordNet：s = 形容词卫星义，r = 副词
    return ""

def clean(r, depth=0):
    """返回 (lines=[(pos, [义项…])], 排除原因或 None)"""
    raw = [l.strip() for l in r["translation"].replace("\\r", "").replace("\r", "").replace("\\n", "\n").split("\n") if l.strip()]
    raw = [l for l in raw if not l.startswith("[网络]")]
    if not raw: return [], "nomean"
    lines, domain, only_name, only_infl = [], [], True, True
    for ln in raw:
        ln = ln.replace("<<", "《").replace(">>", "》")
        ln = re.sub(r"[-┭]|<[^>]*>", "", ln)
        tag = None
        m = re.match(r"^\[([^\]]+)\]\s*(.*)$", ln)
        if m: tag, ln = m.group(1).strip(), m.group(2)
        if tag in NAME_TAGS or re.match(r"^(\(|（)?[A-Z][a-z]+(\)|）)?\s*人名", ln): continue
        only_name = False
        # 「=sodomize」「[方]=unbeknown」这类只写参见的：用被参见词的释义
        m = re.fullmatch(r"([a-z]+\.?[\s,&.a-z]*)?(?:\[[^\]]*\]\s*)?=\s*([A-Za-z][A-Za-z-]*)(?:\s*\(.*\)|\s*\[.*\])?\s*", ln.strip())
        if m and depth == 0 and m.group(2).lower() in by:
            sub, why = clean(by[m.group(2).lower()], 1)
            if not why:
                # 「adv. & adj.<苏格兰>=well」：只取被参见词里同词性的行
                want = {POS[x] for x in re.findall(r"[a-z]+", m.group(1) or "") if x in POS}
                if want and any(p in want for p, _ in sub): sub = [x for x in sub if x[0] in want]
                only_infl = False; lines.extend(sub); continue
        had_infl = bool(INFL_RE.search(ln))
        ln = INFL_RE.sub("", ln)
        m = re.match(r"^([a-z]+)\.\s*(.*)$", ln.strip())
        pos, body = (POS.get(m.group(1), ""), m.group(2)) if m else ("", ln)
        mt = re.match(r"^\[([^\]]+)\]\s*(.*)$", body.strip())
        if m and mt and not tag: tag, body, m = mt.group(1).strip(), mt.group(2), None
        body = re.sub(r"\[[^\]]*\]|［[^］]*］|【[^】]*】|〈[^〉]*〉", "", body).replace("...", "…")
        # 先按括号外的逗号分号切义项，再去括号；括号在义项中间的（「把(人造卫星)射入(轨道)」）去掉后不通顺，排到后面
        parts, depth, cur = [], 0, ""
        for ch in body:
            if ch in "(（": depth += 1
            elif ch in ")）": depth = max(0, depth - 1)
            if depth == 0 and ch in ",，;；": parts.append(cur); cur = ""
            else: cur += ch
        parts.append(cur)
        senses, mid = [], []
        for s0 in parts:
            s1 = re.sub(r"（[^）]*）|\([^)]*\)", "", s0)
            s1 = re.sub(r"(?<=[\u4e00-\u9fff])\d+$", "", s1.strip(" .　"))
            if not s1: continue
            inner = re.search(r"[\u4e00-\u9fff…][(（][^)）]*[)）][\u4e00-\u9fff]", s0.strip())
            (mid if inner else senses).append(s1)
        senses += mid
        # 「纱线，人名，亚尔」：去掉人名、音译义项；含英文字母的义项（「jockey 职业赛马手」）排到后面
        # 行内夹着的词性标记（「污染，褪色，vt. 变色」）、义项前面的英文原词（「telecommunication 电信」）、没配对的括号
        senses = [re.sub(r"^(?:&\s*)?(?:(?:vt|vi|v|n|a|adj|ad|adv|prep|conj|pron|int)\s*\.?\s*)+(?=[\u4e00-\u9fff.])\.?|^-[a-z]+\s+", "", x) if re.match(r"^(&|-[a-z]|(vt|vi|v|n|a|adj|ad|adv|prep|conj|pron|int)\.)", x) else x for x in senses]
        # 「photon的形容词形式」「says的古体」「——见 in utero」只是指向别的词，不算释义
        if any(re.search(r"^[A-Za-z-]+\s*的(变形|[形副名动]容?词形式|古体|变体)$|^——见", x) for x in senses): had_infl = True
        senses = [x for x in senses if not re.search(r"^[A-Za-z-]+\s*的(变形|[形副名动]容?词形式|古体|变体)$|^——见", x)]
        senses = [re.sub(r"^[A-Za-z][A-Za-z .'-]*\s+(?=[\u4e00-\u9fff])", "", x) for x in senses]
        senses = [re.sub(r"[（(][^）)]*$", "", re.sub(r"^([^（(]*)[）)]", r"\1", x)).strip() for x in senses]
        senses = [x for x in senses if re.search(r"[\u4e00-\u9fff]", x)]
        cut = next((i for i, x in enumerate(senses) if re.search(r"人名|地名|姓氏", x)), None)
        if cut is not None: senses = senses[:cut]  # 人名后面跟的是音译（「人名，佩德」）
        senses = [x for x in senses if not re.search(r"[A-Za-z]", x)] + [x for x in senses if re.search(r"[A-Za-z]", x)]
        senses = [s for s in senses if re.search(r"[一-鿿]", s)]
        if not senses:
            if not had_infl: only_infl = False
            continue
        only_infl = False
        if tag and not m: domain.append((tag, senses))
        else: lines.append((pos, senses[:4]))
    if not lines and domain:
        lines = [("", [s + "（" + t + "）" for s in ss[:4]]) for t, ss in domain[:1]]
    if not lines: return [], ("name" if only_name else "infl" if only_infl else "nomean")
    # 同一词性合并成一行
    merged = collections.OrderedDict()
    for p, ss in lines:
        merged.setdefault(p, [])
        for s in ss:
            if s not in merged[p] and len(merged[p]) < 4: merged[p].append(s)
    return list(merged.items()), None

def guess_pos(w):
    if re.search(r"(ic|al|ous|ive|ful|less|able|ible|ary|ish)$", w): return "adj"
    if w.endswith("ly"): return "adv"
    if re.search(r"(ize|ise|ate|ify)$", w): return "v"
    return "n"

def entry(w, r, extra=None):
    lines, why = clean(r)
    if why: return None, why
    dp = def_pos(r)
    # 全大写词条（SDI、FAS）：ECDICT 没写词性或写的 abbr. 就是缩写词；写了普通词性的（CORE、OK）照常
    if r["word"].isupper() and len(r["word"]) > 1 and lines[0][0] in ("", "abbr"): return None, "abbr"
    lines = [(p or dp or guess_pos(w), ss) for p, ss in lines]
    # ECDICT 标 abbr. 但英文释义是普通词性的（sitcom）按英文释义的词性；仍是 abbr. 的不出题（缩写词）
    if dp and dp != "abbr": lines = [(dp if p == "abbr" else p, ss) for p, ss in lines]
    # 同一词性合并（参见词、补词性后可能重复）
    mg = collections.OrderedDict()
    for p, ss in lines:
        for x in ss:
            if x not in mg.setdefault(p, []) and len(mg[p]) < 4: mg[p].append(x)
    lines = list(mg.items())
    sh = share.get(w)
    if sh: lines.sort(key=lambda x: -sh.get(x[0], 0))
    lines = lines[:3]  # 先按词性比例排序再截，否则 well 的 adv. 行（第 4 行）会被截掉
    pos = lines[0][0]
    if pos == "abbr": return None, "abbr"
    mean = "\n".join(f"{p}. " + "，".join(ss) for p, ss in lines)
    # 出题用的义项要短：先取 16 个字以内的，都太长就只取第一个（长的另列清单逐条看）
    ok = [x for x in lines[0][1] if len(x) <= 16]
    short = f"{pos}. " + "，".join((ok or lines[0][1][:1])[:3])
    ex = dict(x.split(":", 1) for x in r["exchange"].split("/") if ":" in x)
    forms = " ".join(sorted({f.lower() for k, f in ex.items() if k in "pdi3rts" and re.fullmatch(r"[A-Za-z]+", f) and f.lower() != w}))
    tags = " ".join(t for t in TAGS if t in r["tag"].split())
    row = [w, norm_ph(r["phonetic"]), mean, pos, short, int(r["frq"] or 0), int(r["bnc"] or 0), tags, forms]
    return row, None

# 词头只有两个字母、进不了测评总体的词族，用它最常见的屈折形式出题（和 build-families.mjs 现在选的一致；
# ECDICT 的 exchange 里有自动生成的错形 iding、loing，所以不自动挑）
OF_REP = {"be": "being", "go": "going", "do": "does", "ox": "oxen"}
rows, excluded, per = [], [], collections.defaultdict(collections.Counter)
for lv in range(1, 26):
    for h0 in B["bands"][str(lv)]:
        h = h0.lower()
        r = by.get(h)
        if h in fix and fix[h][0] == "-":
            code = fix[h][1] if len(fix[h]) > 1 and fix[h][1] else "bad"
            excluded.append([h, lv, code]); per[lv][code] += 1; continue
        why = "noentry" if not r or not r["translation"].strip() else None
        row = None
        if not why: row, why = entry(h, r)
        if h in fix:
            # 逐词修正 / AI 补写：[词性, 出题用, 释义, 来源 fix|ai]
            p, short, mean = fix[h][:3]
            srcv = fix[h][3] if len(fix[h]) > 3 and fix[h][3] else "fix"
            if row is None:
                ex = dict(x.split(":", 1) for x in r["exchange"].split("/") if ":" in x) if r else {}
                row = [h, norm_ph(r["phonetic"]) if r else "", "", "", "", int(r["frq"] or 0) if r else 0, int(r["bnc"] or 0) if r else 0,
                       " ".join(t for t in TAGS if r and t in r["tag"].split()),
                       " ".join(sorted({f.lower() for k, f in ex.items() if k in "pdi3rts" and re.fullmatch(r"[A-Za-z]+", f) and f.lower() != h}))]
            # 释义列留空 = 只改出题用的 short 和词性（1～5 级逐条过时用），mean 里同词性那行换成 short
            if mean:
                mean = mean.replace("\\n", "\n")
            else:  # 释义列留空：出题用的这一行换到最前，其他词性的行照自动结果
                mean = "\n".join([short] + [l for l in row[2].split("\n") if l and not l.startswith(p + ".")])
            row[2], row[3], row[4] = mean, p, short
            why = None
        else:
            srcv = "ecdict"
        if why: excluded.append([h, lv, why]); per[lv][why] += 1; continue
        row.insert(1, lv); row += ["", srcv]
        rows.append(row); per[lv]["ok" if srcv != "ai" else "ai"] += 1
        if h in OF_REP:
            f = OF_REP[h]; e2, why2 = entry(f, by[f])
            if e2: e2.insert(1, lv); e2 += [h, "ecdict"]; rows.append(e2)
            else: print("代表词没有释义", f, why2)
# 测试短句（照 VST，创始人 2026-12-13 定）：en_test_sent.tsv 每行 级、词、义项词性、短句、正确项、标记。
# 短句「-」= 写句时判定不出题，标记是原因代码；标记 idiom = 句子用了固定习语。正确项 sense 取代 short 作四选一的正确项。
SENT = {}
sp = os.path.join(here, "en_test_sent.tsv")
if os.path.exists(sp):
    for ln in open(sp, encoding="utf-8"):
        p = ln.rstrip("\n").split("\t")
        if len(p) == 6: SENT[p[1]] = p
def frame(w, forms, sent):
    # 句式 = 短句遮掉目标词（含 forms 里的变形，找不到时按词头前缀）后的样子，a/an 合并成 a；干扰项从同句式里抽
    ws = {w} | set(forms.split())
    t = re.sub(r"[A-Za-z]+", lambda m: "____" if m.group().lower() in ws else m.group(), sent)
    if "____" not in t:
        t = re.sub(r"\b" + re.escape(w[:max(3, len(w) - 2)]) + r"[a-z]*\b", "____", sent, flags=re.I)
    return re.sub(r"\b[Aa]n ____", lambda m: m.group()[0] + " ____", t)
# 遮词猜题（教研 2026-12-13 定）：换种子全量重跑后两组都答对的词，leak = 1；出题时怎么用由测评线程按教研规则处理
LEAK = set()
lp = os.path.join(here, "en_test_leak.tsv")
if os.path.exists(lp):
    LEAK = {ln.rstrip("\n").split("\t")[1] for ln in open(lp, encoding="utf-8") if "\t" in ln}
# 干扰项（照 VST，教研 2026-12-13 定）：en_test_dist.tsv 每行 级、词、第 1 组、第 2 组，每组 3 个义项用 | 隔开；
# 模型从同级同词性（先同句式）候选里挑能放进这句话、和正确项意思不同的。题库范围（创始人 2026-12-16 定）：
# en_test_scope.tsv = 内置单词本用到的词族 + 15～25 级按种子 20261216 随机补到每级 200 族；scope = 0 的不出题。
DIST, SCOPE = {}, set()
dp, scp = os.path.join(here, "en_test_dist.tsv"), os.path.join(here, "en_test_scope.tsv")
if os.path.exists(dp):
    for ln in open(dp, encoding="utf-8"):
        p = ln.rstrip("\n").split("\t")
        if len(p) == 4: DIST[p[1]] = [p[2].split("|"), p[3].split("|")]
if os.path.exists(scp):
    SCOPE = {ln.rstrip("\n").split("\t")[1] for ln in open(scp, encoding="utf-8") if "\t" in ln}
dropped = set(); kept = []
for row in rows:
    w, lv, of = row[0], row[1], row[10]
    if of:
        kept.append(row); continue
    s5 = SENT.get(w)
    if s5 and s5[3] == "-":
        excluded.append([w, lv, s5[5] or "unclear"]); per[lv][s5[5] or "unclear"] += 1
        per[lv]["ok" if row[11] != "ai" else "ai"] -= 1; dropped.add(w); continue
    if s5 and s5[3] != "-":
        row[4] = s5[4].split(".")[0]  # 词性按句中义项统一（pos、sense 前缀、句中用法一致）
    row += [s5[3], s5[4], s5[5], frame(w, row[9], s5[3]), 1 if w in LEAK else 0] if s5 else ["", "", "", "", 0]
    dd = DIST.get(w) if w in SCOPE else None
    row += [dd[0], dd[1], 1] if dd else [[], [], 0]
    kept.append(row)
rows = [r + ["", "", "", "", 0, [], [], 0] if r[10] else r for r in kept if not (r[10] and r[10] in dropped)]
# ECDICT 的旧写法：作「好像」讲的「象」改成「像」（大象、现象、象征、象甲 等不动）；只列实际出现的写法
XIANG = [("a象闪电一样", "像闪电一样的"), ("蝥", "螯"), ("膺象", "赝像"), ("偶象", "偶像"), ("摄象", "摄像"), ("相象", "相像"), ("象是", "像是"),
         ("prep. 象，", "prep. 像，")] + [("象" + x, "像" + x) for x in
         ["猪", "下", "吉", "风筝", "巨浪", "肝", "要", "薄", "马", "鬼", "公", "螯", "猫", "天", "黑", "蒙", "结"]]
def xiang(t):
    for a, b in XIANG: t = t.replace(a, b)
    return t
for row in rows:
    row[3] = xiang(row[3]); row[5] = xiang(row[5])
cols = ["w", "lv", "ph", "mean", "pos", "short", "frq", "bnc", "tags", "forms", "of", "src", "sent", "sense", "note", "frame", "leak", "d1", "d2", "scope"]
sha = hashlib.sha256(open(src, "rb").read()).hexdigest()
outd = {"v": 1, "src": f"ECDICT (MIT, Copyright (c) 2017 Linwei) ecdict.csv sha256 {sha[:16]}；词族表 Nation (2017) BNC/COCA",
        "cols": cols, "excl_codes": {"noentry": "ECDICT 没有这个词或没有中文释义", "nomean": "去掉 [网络] 等后没有可用释义",
                                     "name": "只有人名、地名", "infl": "只写了变形说明（××的复数等）", "bad": "抽查判定释义不对",
                                     "spell": "拼写错误或不规范拼写", "frag": "外语短语或固定短语的一部分（raison d'être 的 raison）",
                                     "foreign": "外语词", "unclear": "查不到确切意思", "abbr": "ECDICT 只有缩写词的释义",
                                     "sex": "性相关（有中学生用户，不出题）", "vulgar": "粗俗、侮辱性的词", "drug": "毒品俗称"},
        "rows": rows, "excluded": excluded}
json.dump(outd, open(os.path.join(out, "en-test.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("rows", len(rows), "excluded", len(excluded))
for lv in range(1, 26): print(lv, dict(per[lv]))

if sample_path:
    # 抽查表：14～25 级每级 25 个 + 1～13 级共 50 个（教研 2026-12-12 定的自抽口径），种子固定
    rnd = random.Random(20261212)
    heads = {lv: [h.lower() for h in B["bands"][str(lv)]] for lv in range(1, 26)}
    pick = [(lv, h) for lv in range(14, 26) for h in rnd.sample(heads[lv], 25)]
    low = [(lv, h) for lv in range(1, 14) for h in heads[lv]]
    pick += rnd.sample(low, 50)
    rowmap = {r[0]: r for r in rows if not r[-2]}
    exmap = {e[0]: e[2] for e in excluded}
    with open(sample_path, "w", encoding="utf-8") as f:
        f.write("级别\t词头\t音标\t清理后释义\t出题用\tECDICT原文\t排除原因\n")
        for lv, h in sorted(pick):
            r = rowmap.get(h); o = by.get(h)
            f.write("\t".join([str(lv), h, r[2] if r else "", (r[3] if r else "").replace("\n", " / "), r[5] if r else "",
                               (o["translation"].replace("\\n", " / ") if o else ""), exmap.get(h, "")]) + "\n")
    print("sample", len(pick), sample_path)
