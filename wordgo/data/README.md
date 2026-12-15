# 单词go 词库

- `en.json`：由 `../tools/build_en.py` 从 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT 许可，Copyright (c) 2017 Linwei）生成。每行 `[词, 音标, 中文释义, 考试标签位, 词频排名, 词性, 变形]`；标签位顺序：中考、高考、四级、六级、考研、托福、雅思、GRE。收录词频前 3 万的词和所有带考试标签的词。
- `en-fake.json`：词汇量测试用的假词，由同一个脚本按常用词的字母组合随机拼出，已去掉 ECDICT 里存在的词。

## 日语、韩语（#59）

两种语言的词库和英语分开放，每行 8 列 `[词键, 读音, 中文释义, 级别标签位, 词频排名, 词性, 其他写法, 汉字]`（第 8 列 `hz` 是新增的，英语没有）。释义每个词性一行，行首是词性缩写（n. v. adj. adv. pron. num. int. conj. part. det. pref. suf. aux. phr. other.）。词频排名从 1 起，没有词频的词排在 100000 以后。

- `ja.json`：由 `../tools/build_ja.py` 生成，约 1.9 万词（wordfreq 词频前 2 万左右 + tanos JLPT 词表的全部词）。
  - 词键「表记|读音」，读音是平假名，如 `勉強|べんきょう`。表记取 JMdict 的首个常用写法。
  - `ph`：平假名读音。`hz`：平时写成假名的词（JMdict 标 uk，如 ありがとう）在这里放汉字写法，多个用空格隔开，显示时以读音为主、汉字标在上方；平时写汉字的词为空；`-` 表示只写假名、不注汉字（助词、助动词和 否|いや 这类汉字写法很少见的词，如 丈|だけ），App 只显示读音。
  - 标签位顺序：N5、N4、N3、N2、N1（tanos 词表）。按词频分级用词频排名切段。
  - 中文释义：本项目补写（`../tools/ja_zh_extra.tsv`，含常用词校对）优先；其次中文维基词典日语词条，但维基只有一个词性时改用 zh-ja-dict（有的话）；多词性的保留维基；都没有时用 zh-ja-dict。同一个汉字写法有几个读音的（空|そら、空|から），zh-ja-dict 只给最常用的读音，其余读音逐条补写；补写表里以「↓」开头的读音在同一写法里少见，词频只算一小部分。
- `ko.json`：由 `../tools/build_ko.py` 生成，约 2.6 万词（한국어기초사전里初级、中级全部，加上高级和无级别里有词频的词）。
  - 词键「词#同形号」，同形号取词典的 homonym_number（0 表示没有同形词），如 `눈#1`（眼睛）、`눈#4`（雪）。词典里同形号重复的少数词条，后一条加「.词典条目号」。
  - `ph`：词典给的发音（和拼写不同时才写，如 `학교` 的 `학꾜`）。`hz`：原语汉字（如 `學校`、`靑바지`），固有词为空。
  - 标签位顺序：初级、中级、高级（词典的分级）。
  - `forms`：动词、形容词的词典活用形（먹는 먹어 먹으니 먹습니다）。
- `ja-fake.json`、`ko-fake.json`：词汇量测试用的假词各 400 个。日语是常用词里的汉字两两重组，已去掉 JMdict、wordfreq 日语和 wordfreq 中文里存在的；韩语是常用名词的音节重组，已去掉词典和 wordfreq 里存在的。

**词键不能改**：词键就是学习进度等记录的 id。`../tools/ja_keymap.tsv`（JMdict 条目号 → 词键）和 `../tools/ko_keymap.tsv`（基础词典条目号 → 词键）记下了已发布的词键，重建词库时沿用，只增不改。词键已检查：Unicode NFC、不含 `\`、`"`、控制字符和半角逗号括号，首尾无空格。

许可：`ja.json`、`ja-fake.json`、`ja_zh_extra.tsv` 为 CC BY-SA 4.0；`ko.json`、`ko-fake.json` 为 CC BY-SA 2.0 KR（按该许可的「后续版本」条款，也可按 CC BY-SA 4.0 使用）。署名全文见 App 的「数据来源」页。
- `ja-kanji.json`：由 `../tools/build_ja_kanji.py` 从 KANJIDIC2 生成，卡片「汉字构成」用。`rows` 以汉字为键，值是 `[音读（片假名，顿号分隔）, 训读（平假名，送假名用「.」隔开，前后接辞用「-」，顿号分隔）, 简体字（和原字相同为空）]`。只收 `ja.json` 表记和 hz 里出现的汉字（约 2,700 个）。简体字由 OpenCC 的日本新字体→繁体表再转简体得到。许可 CC BY-SA 4.0。

## 英语词汇量测试题源（V2.1，#94）

- `en-test.json`：由 `../tools/build_en_test.py` 从完整 ECDICT（ecdict.csv，MIT 许可）生成，只给 BNC/COCA 词族表（Nation 2017，25 级 × 1,000 个词族）的词头出释义，只在做词汇量测试时用；学习词库 `en.json` 不动。词性排序用 ECDICT 官方 sqlite 版（ecdict-sqlite-28）的 pos 列。
  - `cols`：`w` 词头、`lv` 级别（1～25）、`ph` 音标、`mean` 释义（每个词性一行，显示用）、`pos` 主要词性、`short` 出题用的正确项（主要词性那一行的前 3 个义项，前面写词性）、`frq` `bnc` ECDICT 词频排名（0 = 没有）、`tags` 考试标签（zk gk cet4 cet6 ky toefl ielts gre）、`forms` 变形、`of` 非空时表示这一行是两个字母的词头（be do go ox）的代表形式、`src` 释义来源（`ecdict` / `fix` 抽查后改过 / `ai` ECDICT 缺释义、AI 补写）。`sent` 测试短句（照 VST：4～8 词、最少语境，除目标词外只用 BNC/COCA 1～2 级的词）、`sense` 四选一的正确项（句中义项，取代 `short`）、`note` 为 `idiom` 时句子用了固定习语。`frame` 句式（短句遮掉目标词和它的变形，a/an 合并成 a）。`leak` 为 1 时遮词猜题两组都答对（来源 `wordgo/tools/en_test_leak.tsv`；出题怎么用见教研规则）。`pos` 已按句中义项统一。短句来源是 `wordgo/tools/en_test_sent.tsv`，写句时判定不出题的词（性相关 `sex`、粗俗 `vulgar`、毒品俗称 `drug` 等）进 `excluded`。`d1` `d2` 两组固定干扰项，每组是 3 个义项字符串的列表（写法同 `sense`），照 VST 由模型从同级同词性（先同 `frame`）候选里挑能放进这句话、和正确项意思不同、长度相近的；出题时用其中一组加 `sense` 打乱成四选一。来源 `wordgo/tools/en_test_dist.tsv`（级、词、第 1 组、第 2 组，组内用 `|` 隔开）。`scope` 为 1 的才出题（创始人 2026-12-16 定）：内置单词本（zk gk cet4 cet6 ky toefl ielts gre）用到的词族，加 15～25 级按种子 20261216 随机补到每级 200 族（从未标 leak、可出题的里抽），来源 `wordgo/tools/en_test_scope.tsv`；`scope` 为 0 的 `d1` `d2` 为空。范围内的 `leak` 是用固定干扰项、种子 20261221、换模型全量遮词猜题的结果，范围外的保留上一次的结果。
  - `excluded`：`[词头, 级别, 原因代码]`，不出题；代码含义见文件里的 `excl_codes`。
  - 逐词修正和 AI 补写都在 `../tools/en_test_fix.tsv`，重建时照用。
