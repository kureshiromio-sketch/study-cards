# 发布

> 适用范围：知万物、书读、单词go 的正式发布和 Demo 发布、版本号、回滚（刷题旧版停止维护，只在共用文件变化时跟着发布） ｜ 负责人：架构统合 ｜ 状态：2026-12-16 组织重构版 ｜ 最后核实：2026-12-16，`main@c68f08c` ｜ 依据：GitHub 接口查询结果、仓库代码、创始人《组织架构与研发流程重构》任务书（2026-12-16）；标「据项目记录」的条目没有独立核实

## 现状

| 项目 | 实际情况 |
|---|---|
| 托管 | GitHub Pages。网站由 `.github/workflows/pages.yml` 组装：`main` 原样放在 `/study-cards/`，`demo` 分支改造后放在 `/study-cards/demo/`。要求 Settings → Pages 的 Source 是「GitHub Actions」 |
| 正式版发布 | 任何提交进入 `main` 就自动发布，没有人工确认环节。合并进 `main` 前的检查是唯一的关口 |
| Demo 版发布 | 任何提交进入 `demo` 就自动发布（`demo-push` → `pages`），不影响正式版的文件 |
| CI | `integration-tests` 只在 PR 上运行。进入 `main` 或 `demo` 后不再运行 |
| 分支保护 | 没有。约束靠制度，外加 `release-guard`（来源是 `demo` 的 PR 合进 `main` 时报错） |
| 环境 | 正式版：生产 Supabase 项目。Demo 版：测试用 Supabase 项目（在 `tools/demo/config.demo.js` 里配置；没配置时 Demo 只能离线用） |
| 数据库迁移、云端函数 | 手工：创始人在 Supabase 后台执行或部署。函数名必须和代码目录名一致，见 [../AI代理-部署步骤.md](../AI代理-部署步骤.md) |
| 线程能做的 | 合并、查看发布结果。连不上 Supabase 和线上站点，做不了真实环境的验证 |
| 监控、告警、备份 | 仓库里没有。Supabase 侧的备份能力和启用状态未核实（#38） |

## Demo 版

- 地址：`https://kureshiromio-sketch.github.io/study-cards/demo/`（总入口），三个 App 在它下面的 `wordgo/`、`learn/`、`reader/`。
- 和正式版的隔离（`tools/demo/build-site.mjs`、`tools/demo/demo-env.js`，测试 `tests/integration/demo.test.cjs`）：
  - 安装：manifest 的 id 是 `/study-cards/demo/<App>/`，名称加「 Demo」，图标加 DEMO 标记，和正式版是两个可以同时安装的应用。
  - Service Worker：作用域是 `/study-cards/demo/<App>/`，缓存名都以 `demo-` 开头，正式版和 Demo 版的缓存清理互不删除。
  - 本地数据：Demo 页面里的 localStorage、sessionStorage 键加 `demo:` 前缀，IndexedDB、BroadcastChannel、Web Locks 的名字加 `demo-` 前缀。装不上时 Demo 停止运行，不会退回去用正式版的数据。
  - 云端：`config.js` 换成 `tools/demo/config.demo.js`；构建时检查它不是正式版的项目，是就报错不发布。
- 测试用 Supabase 项目由创始人新建（技术步骤在项目共享文件夹 `架构统一/37-38-测试项目与恢复演练/`）：执行 `supabase-setup.sql` 和 `supabase/migrations/` 里的迁移、按需部署云端函数，在 Authentication 里把 `https://kureshiromio-sketch.github.io/study-cards/demo/**` 加进 Redirect URLs，然后把项目网址和 publishable key 交给架构统合写进 `config.demo.js`（这两个值是公开的）。
- 现状（2026-12-16）：测试项目 study-cards-demo 已建好并写进 `config.demo.js`，执行过 `supabase-setup.sql` 和迁移 002～004；云端函数和 Google 登录还没配置，所以 Demo 版能用邮箱账号登录和同步，用不了云端 AI 服务和 Google 登录。
- Demo 构建失败时，那一次只发布正式版（Demo 版是缺的），看 Actions 里 `pages` 工作流的日志。

## 版本号（2026-12-16 起）

- 正式版本号：`0.NN`，从 `0.00` 开始。知万物、书读、单词go 三个统一，每次大版本更新一起加一（0.00 → 0.01），没有功能变化的 App 也加，更新说明写「仅更新版本号，内容无更新」。写在 `version.json` 和各 App 的四处（主 JS 的 `VERSION`、`sw.js` 的 `CACHE`、`index.html` 的 `?v=`、App 内 JS 互相 import 的 `?v=`），由 `node tools/set-version.mjs 0.NN` 一起改。
- Demo 版本号：`0.NN` 加小写字母（a…z、aa、ab…），各 App 独立。发布 Demo 时自动算：正式版本号最近一次变化之后，往 `demo` 合入、改到这个 App 的次数（改到共用文件算所有 App）。没改到的 App 不加。大版本更新后 `demo` 合入新的 `main`，从新版本号的 a 重新开始；`demo` 里没上线的成果保留。开发者不用改版本号。
- 2026-12-16 从 1.06 改为 0.00：缓存名只按是否相同比较（不同就删旧建新），版本号变小不会造成缓存倒退。IndexedDB 版本（`DB_VERSION`）、本地迁移标记（`MIGRATION_VERSION`）、数据库迁移编号（`supabase/migrations/00N`）各自独立，和产品版本号无关，不受影响。
- 刷题已停止维护，不参加统一版本号。它用根 `sw.js` 的 `CACHE`（`study-cards-v<数字>`），只有改了它会用到的共用文件时才加一（`set-version.mjs` 的 `--root-cache`）。
- 界面上不显示版本号（Demo 总入口页除外）。

只升版本号对用户的影响（2026-12-12 核实）：用户下次打开时只重新下载这个 App 自己的页面文件，词库、书读词典、日语分词词典的缓存名不带版本号，不删不重下。

## 正式发布检查表

- [ ] 范围只含创始人确认定型的功能；确切 SHA、创始人的授权都明确。
- [ ] 测试员发布测试没有未处理的 P0、P1；没有不得例外放行的问题。
- [ ] CI 在该 SHA 上通过（含完整测试、安全和账号隔离测试）。
- [ ] 三个正式版本号相同、各处一致（`node tools/set-version.mjs` 改的），不带字母。
- [ ] 有迁移或云端函数时：执行顺序、备份、恢复方式已写明，创始人知道自己要做哪几步。没有就标「不适用」。
- [ ] 合并后核对 `pages` 工作流成功、线上 SHA 一致。
- [ ] 上线记录写进 [CHANGELOG.md](../../CHANGELOG.md)，PR 评论里写发布记录（格式见 [../management/HANDOFF.md](../management/HANDOFF.md)）。
- [ ] 把新的 `main` 合进 `demo`。

## 记录更新不是新版本

上线后补写记录的提交，只改 `CHANGELOG.md` 或 `docs/` 里的文档，叫记录更新。它不是新的产品版本：

- 不改任何 App 的版本号和缓存名。
- 不为它自己再写一条 CHANGELOG，不写发布记录，不做上线验证，不触发 App 的重新测试。
- 它进入 `main` 时 Pages 会照常重新发布一次，站点上的 App 文件不变，这不算一次产品上线。
- 对正在准备的发布分支来说，它不算相关的变化。

怎么进 `main`，两种都可以：

- 写在下一个要上线的 PR 里。上一次上线的 SHA 和时间可以在这时补上。
- 单独开一个只含记录的 PR，按 [ORGANIZATION.md](../management/ORGANIZATION.md) 第 6 节的长期授权合并。

为了少一次补写，上线的 PR 可以在合并前就把自己的 CHANGELOG 条目写好（版本、PR 号、内容、服务器端步骤），合并后的 SHA 和时间留到下一次记录更新时补。

## 回滚和恢复的限制

- 前端回滚：用 revert 提交进入 `main`，Pages 会重新发布。已安装的 PWA 要等 service worker 更新后才生效。
- 不能把 `main` 退回到集成前的旧版本（`b5dcf92` 之前）。IndexedDB 已升到版本 2，旧代码打不开，只能发兼容版本。见 [../ARCHITECTURE.md](../ARCHITECTURE.md)。
- AI 代理（迁移 004）的撤销顺序：先把云端函数 ai-proxy 换回旧版，再执行 004 的回滚文件，最后执行 002。执行过 004 之后不能单独重跑 002。
- 回滚代码不等于回滚数据库。迁移各有回滚文件，但回滚文件在生产环境没有演练过，执行前要评估数据影响。
- 不可逆的迁移必须事前写明恢复限制和可能的数据损失。没演练过的恢复方案不能写成已验证。

## 回滚和恢复的限制

- 前端回滚：用 revert 提交进入 `main`，Pages 会重新发布。已安装的 PWA 要等 service worker 更新后才生效。Demo 版回滚同理（revert 进 `demo`）。
- 不能把 `main` 退回到集成前的旧版本（`b5dcf92` 之前）。IndexedDB 已升到版本 2，旧代码打不开，只能发兼容版本。见 [../ARCHITECTURE.md](../ARCHITECTURE.md)。
- 发布方式回退：Settings → Pages 的 Source 改回「Deploy from a branch / main」即恢复以前的发布方式（Demo 版随之下线）。
- AI 代理（迁移 004）的撤销顺序：先把云端函数 ai-proxy 换回旧版，再执行 004 的回滚文件，最后执行 002。执行过 004 之后不能单独重跑 002。
- 回滚代码不等于回滚数据库。迁移的回滚文件在生产环境没有演练过，执行前要评估数据影响。

## 已立案、待创始人批准的工程安全事项

创始人 2026-12-11 批复：下面各项调查后立案（#35～#39），**未经创始人批准不得实施**。2026-12-16 起由架构统合负责（原发布运维）。

- 分支保护：是否给 `main` 加保护，在所有线程共用一个账号的情况下能起什么作用。
- CI：是否在进入 `main` 时也运行，是否把通过 CI 设为合并的前提。
- 测试环境：预览站点已由 Demo 版解决（2026-12-16）；测试用 Supabase 项目要创始人新建，见下面「Demo 版」。
- 备份和恢复：Supabase 的备份方式、保留期、恢复步骤，有没有演练过。
- 私密漏洞报告：是否开启 GitHub 的这项功能。

Issue 是公开的。调查结果里涉及后台具体配置、安全薄弱点细节的部分放私密知识库，Issue 里只写结论和需要批准的事项。

另外要核实的现状：

- 上线后的冒烟验证由谁在什么设备上做。
- 外部依赖（AI 服务商、Google 登录、Supabase 免费额度）的限额和失效时的表现。
