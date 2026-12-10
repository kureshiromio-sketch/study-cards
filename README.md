# 刷题卡片

## 打开链接

| App | 网址 |
|---|---|
| 刷题 | https://kureshiromio-sketch.github.io/study-cards/ |
| 知万物（学习） | https://kureshiromio-sketch.github.io/study-cards/learn/ |
| 书读（阅读） | https://kureshiromio-sketch.github.io/study-cards/reader/ |
| 单词go（背单词） | https://kureshiromio-sketch.github.io/study-cards/wordgo/ |

四个 App 用同一个账号登录，数据互通。安卓手机用 Chrome 打开后，在菜单里选「安装应用」放到桌面（每个 App 分别安装）。

手机上用的刷题 / 背单词 App（PWA）。

- 自建 session，一次一题，选择题和单词卡两种
- 「查看解析」调用 Claude 生成讲解（API Key 只保存在本机）
- 答错自动进错题本，按间隔重复再出现，连续答对 2 次移出
- Supabase 云同步，多设备共享题库和进度
- 支持 JSON / CSV / 表格粘贴批量导入

纯静态文件，用 GitHub Pages 发布。云同步数据库的建表语句在 `supabase-setup.sql`。
`vendor/` 里是打包好的 `@anthropic-ai/sdk@1.8.0` 和 `@supabase/supabase-js@2.119.0`。

## 知万物（新版，`learn/`）

版本 1.04a（测试版；上线一次最后一位数字加一，上线前测试版改字母）。
同站另一路径 `learn/`，和旧版共用 Supabase 账号、`items` 表和本地 IndexedDB（`shared/db-guard.js`：跨页面广播、同步锁、账号归属）。
学习项目 → 章节 → 知识点讲解 + 小练习 → 课后练习 → 模拟考 / 错题本；打开时自动回到上次看到的位置。
错题记录和旧版共用 `prog`（`src:"zw"`，id `p_lq_<项目id>_<题id>`），两边错题本看到的是同一份。
新增数据种类：`lp` 学习项目、`lc` 章节、`lk` 知识点、`lst` 学习记录、`lex` 进行中的模拟考、`lexh` 试卷快照、`lpos` 阅读位置（字段见 `learn/learn.js` 开头注释）。
题型由每个项目自定义，答题界面：单选、多选、判断、填空、数值、簿记分录、论述、自评。
内容用 JSON 导入（项目设置 → 导入 / 更新内容，先预览再写入；导入页有可直接导入的模板）。
AI 生成（第二期，1.04a）：项目 ⋯ → AI 生成，上传考纲 / 教材 / 真题（txt、md、docx、文字版 PDF，`learn/gen.js` 在手机上抽取文字，PDF 用 `learn/vendor/pdfjs/`）或粘贴文本，选讲解语言和题型，确认预计用量后开始。
资料存 `lg_sources`、任务存 `lg_jobs`、分段存 `lg_segments`（`supabase/migrations/003-learn-gen.sql`，回滚 `003-learn-gen.rollback.sql`）。
云端函数 `supabase/functions/learn-gen/`（`handler.js` 为源码，`index.ts` 由 `node tools/build-learn-gen.mjs` 生成）按步执行：大纲 → 章节（待确认）→ 知识点（待确认）→ 讲解 + 小题 + 课后练习；每步结果立即写进 `items`，租约 + 自调用接力，App 关掉也能继续；AI 请求经 ai-proxy 同一套密钥与用量上限。
用户在待确认阶段改过的章节、知识点都保留；`lk.data.gen.pending` / `lc.data.gen.pracPending` 表示正在（重新）生成。
测试：`tests/learn-gen/handler.test.mjs`（云端函数）、`tests/pg/learn-gen.sh`（数据库）、`tests/regression/learn/gen.test.cjs`（界面）。部署步骤见 `docs/知万物-AI生成-部署步骤.md`。
界面（1.04a）：学习、设置两个顶层页不显示标题栏，右上角固定 ☰ 菜单（正文字号、音效音量）；二级页保留小返回图标和标题；不显示同步状态点，同步失败只提示一次；知识点小练习、课后练习、模拟考一题一张卡，左滑下一张、右滑上一张（与刷题 App 一致）；禁用浏览器下拉刷新（`overscroll-behavior-y: none`）。界面测试 `tests/regression/learn/ui.test.cjs`。
