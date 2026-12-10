# 知万物 1.04a「资料导入 + AI 生成」实现与自审报告

自审针对的提交：`33d72375ce4acc015c174afbb68d6aa97b4e14df`（分支 claude/project-thread-tamrcm，基于 main c6c3495）。本报告在其后的提交中加入，不改动代码。

## 1. 做了什么

| 部分 | 文件 | 内容 |
|---|---|---|
| 数据库 | `supabase/migrations/003-learn-gen.sql`（回滚 `003-learn-gen.rollback.sql`） | 表 `lg_sources`（上传资料，RLS：本人增删查）、`lg_jobs`（任务，RLS：本人只读）、`lg_segments`（分段，无策略，只给服务端）；服务端专用函数 `lg_job_create / claim / update / get / latest`、`lg_segments_put / get`、`lg_segment_outline`、`lg_sources_get`、`lg_ai_prefs`、`lg_items_get / put`。不改 `items` 结构。 |
| 云端函数 | `supabase/functions/learn-gen/handler.js`（源码）、`index.ts`（`node tools/build-learn-gen.mjs` 生成） | 动作 start / run / confirm / cancel / regen。阶段：outline（每段提纲）→ chapters → chapters_review（等用户）→ points → points_review（等用户）→ content（每个知识点讲解 + 1～3 道小题；每章课后练习）→ done。 |
| App | `learn/gen.js`、`learn/learn.js`、`learn/learn.css`、`learn/vendor/pdfjs/` | 项目 ⋯ → AI 生成；txt / md / docx / 文字版 PDF 在手机上抽取文字（docx 用 DecompressionStream 解 zip，PDF 用 pdf.js 按需加载）；预计用量确认；任务卡片（进度、检查 / 确认、停止 / 继续、已用请求与 tokens）；首页和项目页的任务提示条；章节页「生成中…」、知识点「重新生成」、「重新生成课后练习」；设置 → AI 服务。 |

### 关键设计
- **只走代理方式**：learn-gen 和 ai-proxy 一样用 `ai_key_get`（service_role）在服务器端取密钥、`ai_usage_begin / add_tokens` 计用量，共用每日上限；App 端不接触密钥。
- **锁屏、关 App 后继续**：任务在 `lg_jobs`；每次 run 用 `lg_job_claim` 原子占用 150 秒租约，连续执行最多 60 秒后释放并自调用（`x-learn-internal` 头 + `EdgeRuntime.waitUntil`）接力；每步结果立即写入 `items`。App 打开时若任务超过 170 秒无更新则重新发 run；因每日上限暂停的任务隔天打开 App 自动继续。
- **用户修改优先**：每步都从 `items` 当前状态决定下一步（没有知识点的章节才生成知识点、`gen.pending` 的知识点才生成讲解），所以在待确认阶段增删改章节、知识点都会被尊重；重新生成 = 置 `gen.pending / gen.pracPending`。
- **内容以资料为准**：每个提示词都附上该章节对应的资料原文段（≤ 40000 字），要求只依据资料。
- **失败处理**：AI 失败按任务计数，3 次记为出错（可「继续」）；数据库失败释放租约、不计数；每日上限 → 暂停；无密钥、上游 401/403 → 立即出错；错误信息去掉密钥片段。
- 003 未执行 / 函数未部署时 App 显示「AI 生成服务暂不可用」「无法连接 AI 生成服务」。

## 2. 自审发现的问题与处理
1. 分段偶尔多 1 字（6001）→ 切分点回退一位，补测试。
2. 数据库错误被当作 AI 失败计数 → `e.rpc` 直接抛出，释放租约不计数，补测试（B16）。
3. 上游 401 的错误信息带密钥片段写进 `lg_jobs.error` → 加 `scrub()`，补测试。
4. 开始生成时项目尚未同步到服务器 → 返回 404「学习项目不存在」→ 开始前先 `syncNow()`，界面测试覆盖。
5. 云端执行者可能被回收导致任务停在 running → App 端 170 秒无更新重新发 run（任务租约 150 秒到期后可被重新占用）。
6. 模型名未限长 → 截到 100 字符。
7. 暂停提示写「次日自动继续」但没人触发 → App 打开时发现暂停任务且暂停日期不是今天就自动发 run；文案改为「次日打开 App 后自动继续」，补界面测试 2 项。

## 3. 实际执行的检查与证据
| 检查 | 结果 |
|---|---|
| `node tests/learn-gen/handler.test.mjs`（假数据库 + 假 AI：完整流程、用户中途改章节、重新生成、鉴权 / 404 / 409 / 403 / 401 / 来源、租约互斥与过期、JSON 失败重试、致命错误、每日上限暂停与续跑、取消、数据库失败、003 缺失 503、Claude 接口格式） | 55 / 55 PASS |
| `PSQL=… bash tests/pg/learn-gen.sh`（本地 PostgreSQL 16 + Supabase 兼容层 + 迁移 001/002/003：RLS、并发 claim 原子性、lg_job_update 语义、lg_items_put 经 RLS 可见且与 001 触发器兼容、回滚保留 items、可重复执行） | 39 / 39 PASS |
| `node tests/regression/learn/gen.test.cjs`（Playwright + 假 Supabase + 真实 handler：登录、上传 txt/docx/pdf、粘贴、删除、不支持类型、预计用量确认、自动跑到章节待确认、提示条、改章节名 + 加章后确认、知识点「生成中…」、确认后完成、章节页讲解 / 小题 / 课后练习、判分、重新生成、出错 → 继续、当天暂停不动 / 隔天自动继续、停止、003 缺失提示、无页面错误） | 34 / 34 PASS |
| `node tests/regression/learn/t2.js`（旧回归） | FAIL 0 |
| `bash tests/run-all.sh`（全部 19 组，含导入检查、四 App 回归、store、round2–4、ai-proxy、learn-gen build 一致性） | EXIT 0，无 FAIL（PostgreSQL 组单独按上一行执行） |
| 迁移 003 执行 → 回滚 → 再执行 | 通过（G37、G38） |

## 4. 未验证项与剩余风险
- **真实 Supabase / Deno 未跑**：容器连不上 supabase.co，没有 Deno。`index.ts` 只做了与 handler 一致性检查，Edge Runtime 下 `waitUntil` 保活和自调用接力是否稳定未实测；兜底是 App 打开时重新发 run。上线前必须在真实环境按部署文档跑通一遍。
- **真实 AI 输出质量未测**：提示词只用假 AI 验证了格式；真实模型给的章节划分、题目质量需要用户用自己的资料试。
- **扫描版 PDF 不支持**（没有文字层时提示字数为 0）；后续可加 OCR。
- 单个文件上限 150 万字、合计 300 万字；一步送给 AI 的资料原文上限 4 万字，超长章节只取前面的段。
- 预计用量是按字数估算（每段 1 次提纲 + 每章约 1 次知识点 + 每点 1 次讲解 + 每章 1 次练习），实际会随模型回答长度浮动。
- iOS Safari 未测（DecompressionStream、pdf.js 的 ESM worker）。
