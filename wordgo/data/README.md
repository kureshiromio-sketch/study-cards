# 单词go 词库

- `en.json`：由 `../tools/build_en.py` 从 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT 许可，Copyright (c) 2017 Linwei）生成。每行 `[词, 音标, 中文释义, 考试标签位, 词频排名, 词性, 变形]`；标签位顺序：中考、高考、四级、六级、考研、托福、雅思、GRE。收录词频前 3 万的词和所有带考试标签的词。
- `en-fake.json`：词汇量测试用的假词，由同一个脚本按常用词的字母组合随机拼出，已去掉 ECDICT 里存在的词。
