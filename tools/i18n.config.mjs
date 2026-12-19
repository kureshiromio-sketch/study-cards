// tools/i18n.mjs 的例外清单：这些中文留在代码里，不进文字表。每条写明原因。
// skipScopes：整个函数或常量（AI 指令、数据表）；skipTexts：整句相同的文字（数据或程序内部的代号）。
// 以后做翻译时：「内部代号」一类要改成「代号 + 显示文字」分开，才能翻译；其余是数据，不翻。
const CODES = {
  "请先登录": "内部代号：ai.ready()/gen.ready() 返回、错误信息里也用它，各处拿它比较；也直接显示（翻译时要分开）",
  "云同步未配置": "内部代号：同上",
  "AI 服务暂不可用": "内部代号：同上",
};
export default {
  learn: {
    skipScopes: { TF_T: "判断题答案的写法（导入格式），程序按它识别", TF_F: "同上", LANG_NAMES: "讲解语言的选项用各语言自己的名字（中文 / 日本語 / English），不随界面语言变" },
    skipTexts: { ...CODES, "对": "判断题答案的写法（导入格式、编辑表单的值）", "错": "同上" },
  },
  reader: {
    skipScopes: {
      SYS: "AI 指令（以后单独做）", READING_HINT: "AI 指令里的注音说明", aiGloss: "AI 指令", aiTranslate: "AI 指令",
      COMMON_HAN: "判断文字语言用的常用汉字表（数据）",
      LOGIN_WHY: "内部代号：和 shared/ai.js 的 ai.ready() 返回值比较（翻译时要分开）",
    },
    skipTexts: {
      "今日はいい天気ですね。": "测试连接用的日语例句（数据，不随界面语言变）", "天気": "同上",
      "こんにちは": "试听用的日语句子（数据）", "こんにちは。今日はいい天気ですね。": "同上",
    },
  },
  shared: {
    skipScopes: {},
    skipTexts: { ...CODES },
  },
  wordgo: {
    skipMarkers: { "core.js": [["// ---------- 词性缩写：", "// ---------- 词根词源指令结束 ----------", "云函数 word-notes 构建时原样拼进去（tools/build-word-notes.mjs），含 AI 指令"]] },
    skipScopes: {
      sentPrompt: "AI 指令（以后单独做）", sentPromptL: "AI 指令",
      HT_GLYPH: "各语言的代表字（あ、한），不随界面语言变", HELLO: "各语言自己的问候语（数据）", HELLO_PG: "同上",
      JA_FREE: "日语词性名（分词结果里的数据）", KO_AUX: "韩语辅助词干（数据）", DAKU: "假名浊音表（数据）",
      isHangul: "韩文字母范围（数据）", readingFits: "假名（数据）",
    },
    skipTexts: {
      ...CODES,
      "For each English word below, write in …": "AI 指令（词根词源）",
      "适中": "学新词档位：LEARN_TIERS 的键，界面上直接显示键名（翻译时要分开）", "巩固": "同上", "挑战": "同上",
    },
  },
};
