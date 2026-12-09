# 刷题卡片

手机上用的刷题 / 背单词 App（PWA）。

- 自建 session，一次一题，选择题和单词卡两种
- 「查看解析」调用 Claude 生成讲解（API Key 只保存在本机）
- 答错自动进错题本，按间隔重复再出现，连续答对 2 次移出
- Supabase 云同步，多设备共享题库和进度
- 支持 JSON / CSV / 表格粘贴批量导入

纯静态文件，用 GitHub Pages 发布。云同步数据库的建表语句在 `supabase-setup.sql`。
`vendor/` 里是打包好的 `@anthropic-ai/sdk@1.8.0` 和 `@supabase/supabase-js@2.119.0`。

## 知万物（新版，`learn/`）

同站另一路径 `learn/`，和旧版共用 Supabase 账号、`items` 表和本地 IndexedDB。
学习项目 → 章节 → 知识点讲解 + 小题 → 课后练习 → 模拟考；打开时自动回到上次看到的位置。
新增数据种类：`lp` 学习项目、`lc` 章节、`lk` 知识点、`lst` 学习记录、`lex` 模拟考、`lpos` 阅读位置（字段见 `learn/learn.js` 开头注释）。
内容用 JSON 导入（项目 ⋯ → 导入 / 更新内容，格式说明在导入页里）。
