# 架构概览

> 适用范围：仓库整体结构和跨 App 的技术边界 ｜ 负责人：架构统合 ｜ 状态：架构统合已对照代码核对（初版由管理咨询整理） ｜ 最后核实：2026-12-12，Issue #61 的分支（基于 `main@80f1e0c`） ｜ 依据：仓库代码；标「据项目记录」的条目没有独立核实

只写概览。细节以代码和下面链接的报告为准。

## 形态

- 纯静态 PWA，没有包管理文件。网页部分没有构建步骤，第三方库已打包放在各自的 `vendor/` 目录。
- 唯一的生成步骤在云端函数：`supabase/functions/ai-proxy/index.ts` 由 `handler.js` 生成，运行 `node tools/build-ai-proxy.mjs`。不直接改 `index.ts`。
- 用 GitHub Pages 发布，站点根是仓库根目录。四个 App 同源，共用同一个 IndexedDB 和同一份登录状态。
- 后端是一个 Supabase 项目：登录、数据表、云端函数。

## 目录

| 路径 | 内容 | 负责 |
|---|---|---|
| 根目录 `index.html` `app.js` `style.css` `sw.js` `config.js` `manifest.webmanifest` `icons/` | 刷题（旧版，2026-12-12 起停止维护：保留在线并保证能用）。`style.css`、`config.js` 另外三个 App 也在用 | 架构统合代管 |
| 根目录 `vendor/` | 多个 App 共用的第三方文件：`supabase.js`（四个 App）、`anthropic.js`（刷题）、`kuromoji/`（日语分词库和词典，约 18 MB，书读和单词go 共用，见下面「共用的大文件」） | 架构统合 |
| `learn/` | 知万物 | 知万物线程 |
| `reader/` | 书读（`reader/vendor/` 里是只有书读用的第三方文件：拼音、音标、解压） | 书读线程 |
| `wordgo/` | 单词go（含 `wordgo/tests/`、`wordgo/tools/`、`wordgo/data/`） | 单词go线程 |
| `shared/` | 四个 App 共用的模块 | 架构统合 |
| `supabase/` | 迁移、云端函数、RLS 检查脚本、`config.toml` | 架构统合 |
| `supabase-setup.sql` `supabase-token-usage.sql` | 最初的建表语句（`items`、刷题的 `ai_token_usage`） | 架构统合 |
| `tests/` | 联合测试、回归测试、数据库测试 | 架构统合（各 App 的回归用例由各线程补） |
| `tools/` | 生成和检查脚本 | 对应模块的负责人 |
| `logs/` | 数据库测试留下的证据日志 | 架构统合 |
| `.github/workflows/` | CI、网站发布（正式版和 Demo 版） | 架构统合 |
| `tools/demo/` | Demo 版的组装和本地数据隔离 | 架构统合 |
| `version.json` | 正式版本号 | 架构统合 |
| `docs/` | 知识库 | 见 [README.md](README.md) |
| `privacy.html` | 隐私政策页 | 架构统合 |

## 共享模块

| 文件 | 作用 |
|---|---|
| `shared/db-guard.js` | 本地数据层：IndexedDB `study-cards`（版本 2）、账号归属和代次、账号切换、本机专属记录、带版本号（`rev`）的写入、同步、同步锁、旧数据迁移 |
| `shared/store.js` | 账号、数据、同步的统一入口。各 App 只通过 `createStore` 读写，不直接碰 IndexedDB 或 `items` 表。登录、Google 登录、注册、重设密码也在这里。启动时本地数据库被同源的其他页面占用超过约 8 秒，会显示占用提示 |
| `shared/account.js` | 共用的账号区界面 `renderAccount`：Google 登录、邮箱登录、注册、忘记密码、修改密码。传入 `ai` 选项时，在账号区下方显示「AI 服务」一节 |
| `shared/ai.js` | 共用的 AI 接入 `createAI`：密钥只写不读、请求经云端函数 `ai-proxy` 代发、用量和上限、机器翻译 `ai.translate`、设置界面 `renderAISettings`、错误提示 `aiError` |
| `shared/ai-call.js` | AI 请求组装和响应读取的纯函数（#54）：`aiRequest` 按服务商和型号定额度（思考型号放大、Claude 下拉型号 effort low、DeepSeek 旧名换算），`aiResult` 只取正文并统一结束原因，`aiStopError` 统一「超出长度上限、拒绝、未返回内容」三种提示。书读、单词go 直接引入；`learn-gen` 构建时原样内联 |
| `shared/kuromoji.js` | 日语分词库的加载入口 `loadKuromoji()`：调用时才从 `vendor/kuromoji/` 下载，同一页面只加载一次，失败可重试。下载前先等接管页面的 `sw.js` 认识共用缓存（最多 10 秒），见下面「共用的大文件」 |
| `shared/press.js`、`shared/press.css` | 按钮按下反馈 `installPress({ sound })`：给元素加 `data-press="primary | secondary | icon | row | card"`，按下立刻有位移、缩放或变色，手指移出或页面滚动就取消；松开按类型出声，主按钮和开关在安卓上震动 10ms。开关整行可点 `switchRow()`（`role="switch"`，键盘空格、回车可切换）。系统开了「减少动态效果」时只变颜色。演示页 `tests/integration/press.html` |
| `shared/ui.js`、`shared/layer.js`、`shared/ui.css` | 共用界面组件（#43）：☰ 按钮和菜单 `openMenu`（从 ☰ 展开的动效）、底部弹层 `openSheet`（滑入、下滑关闭）、二级页顶部 `subTopHTML`、设置首页 `settingsHomeHTML`（固定顺序）、显示页 `displayHTML`、分段按钮、滑块、亮度遮罩 `setBrightness`、深色模式 `applyDark`、同步失败提示 `syncNotice`。弹出层打开时往浏览记录里放一条同网址记录，系统返回（侧滑）只关弹层；返回按钮 `navBack` 回到来的地方。演示页 `tests/integration/ui.html` |
| `shared/i18n.js`、`shared/t.js`、`shared/strings.zh.js` | 语言底层（#144、#145）：取字函数 `makeT`（各目录的 `t.js` 导出 `$t(键, 参数)`）、`index.html` 用的 `applyI18n`、界面语言 `uiLang()`（只有 Demo 版能切换）、AI 内容语言 `contentLang()`（固定 zh-CN）和记录里的语言标记 `hl`。`i18n.js` 会被云函数 word-notes 原样拼进去，不能引用别的文件 |

**界面文字写进文字表**（#144）：界面上的文字（按钮、提示、设置、弹窗、说明页）不写死在代码里，放各目录的 `strings.zh.js`，代码里用 `$t("键")`；译文表 `strings.en.js`、`strings.ja.js`、`strings.ko.js` 同键。可以先写中文，再在仓库根目录跑 `node tools/i18n.mjs extract <learn|reader|wordgo|shared>` 自动换；`node tools/i18n.mjs check` 检查没有写死的中文。AI 指令、数据、拿来比较的内部代号等例外列在 `tools/i18n.config.mjs`。

各 App 的 `sw.js` 离线清单要包含入口脚本直接或间接引用的全部共享模块，`tests/integration/sw-shell.test.mjs` 会检查。

改共享模块的接口时，共享层的 PR 要列出受影响的 App 和接口，合并后通知受影响的线程，见 [management/WORKFLOW.md](management/WORKFLOW.md) 第 9 节。

## 共用的大文件

多个 App 都要用的大文件放在根目录 `vendor/` 下，各 App 的 `sw.js` 用同一个缓存名保存，手机上只存一份。目前只有日语分词库：

- 文件在 `vendor/kuromoji/`，缓存名 `vendor-kuromoji-v1`。按需下载，不进首次安装的离线清单；下载一次一直用，不随 App 版本删除。
- `reader/sw.js` 和 `wordgo/sw.js` 里各有一段「共用的日语分词库缓存」，两边必须逐字相同，`tests/integration/vendor.test.cjs` 会核对。缓存名不能以任何 App 的缓存前缀（`study-cards-`、`shudu-`、`wordgo-`、`zhiwanwu-`）开头。
- 根目录的 `sw.js`（刷题，管整个站点）对 `vendor/kuromoji/` 的请求只放行、不缓存，免得在刷题的缓存里多存一份。
- 书读 1.03 及以前把这些文件放在 `reader/vendor/`。新的 `sw.js` 激活时会把已下载的文件搬进共用缓存，并把旧页面对旧路径的请求转到新位置。
- 页面请求词典之前先问接管页面的 `sw.js`（`loadKuromoji()` 里做，共用段负责回答）：认识共用缓存并且已经激活完才开始请求，否则等新版接管，最多等 10 秒。这样升级后第一次加载不会绕过缓存重新下载。用 `loadKuromoji()` 的 App，`sw.js` 必须带共用段，否则每次都会等满 10 秒。
- 苹果手机上，添加到主屏幕的每个 App 各有自己的存储，互相不共用（WebKit 的设计，没有在真机上验证），所以在苹果手机上书读和单词go 仍会各存一份。
- 决定记录：[adr/0001-共用的大文件放根目录-vendor.md](adr/0001-共用的大文件放根目录-vendor.md)。

## 数据

- 一张表 `public.items`：`user_id, id, kind, data(jsonb), updated_at, deleted, server_ts`，RLS 按 `auth.uid()` 隔离。迁移 001 另加 `rev` 列和版本守卫，生产库没有执行，客户端在没有这一列时自动不带。
- 各 App 用不同的 `kind` 区分数据，字段说明在各 App 主文件开头的注释里：
  - 刷题：`deck card group conf prog sess`。见 `app.js`。
  - 知万物：`lp lc lk lst lex lexh lpos`，错题和刷题共用 `prog`。见 `learn/learn.js`。
  - 书读：`rb rbt rbx rbg rbp`。见 `reader/reader.js`。
  - 单词go：`wgt wgw wgs wgc wgn wgconf`。见 `wordgo/wordgo.js`。
  - 单词本各 App 共用：deck `vocabulary-book`。
- 记录的 `id` 可以含任意字符（日语 `表记|读音`、韩语 `词#同形号`、空格、引号、反斜杠）。`shared/db-guard.js` 拼 PostgREST 过滤条件时一律用 `pgQuote()` 加引号转义，按 id 列表查询时用 `idBatches()` 按网址长度分批（#81）。词键本身的要求（NFC、上线后不变）见 #59。
- 本机数据放在 IndexedDB `study-cards`，四个 App 共用。记录带账号归属，换账号时原子切换，标了 `local` 的记录永不上传。
- AI 相关的表和函数：
  - 迁移 002：`ai_keys`、`ai_prefs`、`ai_usage`，密钥本身在 Supabase Vault。能读出密钥明文的函数只给 `service_role`。
  - 迁移 004（PR #26）：`ai_usage_hour`、`ai_inflight`、`ai_rate`，以及每小时和每日上限、失败退还、并发上限、分钟限流、翻译字符上限的函数。
- 迁移文件在 `supabase/migrations/`，每个迁移配一个回滚文件。编号 003 留给知万物的 AI 生成（PR #28），和 004 互不依赖。

## 云端函数

| 函数 | 作用 | 状态 |
|---|---|---|
| `ai-proxy` | 用账号保存在服务器端的密钥代发 AI 请求，另有余额查询、机器翻译、`/health` 检查 | 已上线；PR #26 做了安全加固 |

- 登录核对在函数内部完成，网关的旧式 JWT 校验保持关闭（`supabase/config.toml` 里 `verify_jwt = false`）。本项目用新式密钥，打开这个开关所有请求都会被网关拦下。
- 在后台网页里部署时，函数名必须是 `ai-proxy`，开关要手动确认。步骤见 [AI代理-部署步骤.md](AI代理-部署步骤.md) 和 [AI代理-加固部署步骤.md](AI代理-加固部署步骤.md)。
- `/health` 不需要登录，返回当前部署的构建编号，用来确认线上是不是预期的版本。

## 环境

| 环境 | 实际情况 |
|---|---|
| 正式版 | GitHub Pages `/study-cards/`（`main` 分支）加生产 Supabase 项目 |
| Demo 版 | GitHub Pages `/study-cards/demo/`（`demo` 分支，自动部署）加测试用 Supabase 项目（创始人新建前为空，Demo 只能离线用） |
| 自动化测试 | 模拟环境：假 Supabase、AI 请求全部拦截；云端函数用 Node 和 Deno 运行真实的处理代码，上游服务是模拟的；数据库测试用 PostgreSQL 16 加最小兼容层和不加密的 Vault 模拟，不是真实 Supabase |

生产库的迁移状态（据项目记录，未独立核实）：002 已于 2026-12-11 由创始人执行，云端函数 `ai-proxy` 已部署；001 尚未执行。004 和加固后的 `ai-proxy` 随 PR #26 上线，实际执行情况以 [../CHANGELOG.md](../CHANGELOG.md) 为准。

## 正式版和 Demo 版

两者在同一个网址源（`kureshiromio-sketch.github.io`），浏览器的本地存储默认共用，所以只靠不同分支不能隔离。隔离做在 Demo 版的构建里（`tools/demo/build-site.mjs`），正式版的代码不动：

| 共用的东西 | Demo 版怎么分开 |
|---|---|
| 安装（PWA） | manifest id `/study-cards/demo/<App>/`、名称加「 Demo」、图标带 DEMO 标记 |
| Service Worker | 作用域 `/study-cards/demo/<App>/`；缓存名全部加 `demo-` 前缀，双方的旧缓存清理互不影响 |
| localStorage、sessionStorage | `tools/demo/demo-env.js` 在页面最先运行，把键放进 `demo:` 前缀下，Demo 看不到也改不到正式版的键 |
| IndexedDB、BroadcastChannel、Web Locks | 同上，名字加 `demo-` 前缀（`study-cards` → `demo-study-cards`） |
| Supabase | `config.js` 换成 `tools/demo/config.demo.js`（测试项目），构建时拒绝正式版的项目 |

隔离装不上时 Demo 页面停止运行，不会退回去用正式版的数据。验证见 `tests/integration/demo.test.cjs`。

## 已知的硬约束

- IndexedDB 已升到版本 2，旧版代码打不开。回滚不能重新发布集成前的旧 `main`，只能发兼容版本。
- 云端线程连不上 Supabase 和线上站点，真实环境的验证目前只能由创始人做。
- 各 App 的版本号写在三处：主 JS 的 `VERSION`、`sw.js` 的 `CACHE`、`index.html` 里的 `?v=`，要一起改。单词go 还有第四处：`wordgo.js` 里引用 `core.js` 的 `?v=`。
- AI 代理的上线顺序：先执行迁移，再更新函数，最后合并网页。加固后的函数不能配没有执行 004 的数据库（所有 AI 请求返回「服务暂不可用」）；旧网页兼容新数据库和新函数，新网页也兼容旧数据库。
- 执行过 004 之后不能单独重新执行 002（一个函数的返回列不同，会报错且不做任何修改）。回滚顺序：先换回旧函数，再执行 004 的回滚文件，再执行 002。

## 详细资料

- [集成修复报告.md](集成修复报告.md)：共享数据层的设计、各轮审查和修复。
- [AI密钥-实现报告.md](AI密钥-实现报告.md)、[AI代理-部署步骤.md](AI代理-部署步骤.md)：AI 密钥和代理。
- [AI代理-安全加固报告.md](AI代理-安全加固报告.md)、[AI代理-加固部署步骤.md](AI代理-加固部署步骤.md)：AI 代理的安全加固、上限数值、部署和撤销步骤。
- 架构决定记录在 [adr/](adr/README.md)。
