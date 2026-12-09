书读用到的第三方文件（都在手机本地运行）：
- kuromoji.js 0.1.2 + dict/（日语分词，Apache-2.0，见 kuromoji-LICENSE-2.0.txt）。loadArrayBuffer 改过一处：服务器已解压时不再二次解压。
- pinyin-pro 3.29.5（中文拼音，MIT）
- fflate 0.8.4（解压 .docx，MIT）
- en_ipa.txt：由 open-dict-data/ipa-dict 的 en_US.txt 转成（英语音标，MIT），ɹ 改写成 r，每词最多两个读音
