书读用到的第三方文件（都在手机本地运行）：
- 日语分词 kuromoji 已移到仓库根目录 `vendor/kuromoji/`（和单词go 共用），加载入口 `shared/kuromoji.js`，说明见那里的 README。
- pinyin-pro 3.29.5（中文拼音，MIT）
- fflate 0.8.4（解压 .docx，MIT）
- en_ipa.txt：由 open-dict-data/ipa-dict 的 en_US.txt 转成（英语音标，MIT），ɹ 改写成 r，每词最多两个读音
