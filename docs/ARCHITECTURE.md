# 架构概览

> 适用范围：仓库整体结构和跨 App 的技术边界 ｜ 负责人：架构统合 ｜ 状态：初版，由管理咨询按代码核实后整理，待架构统合核对 ｜ 最后核实：2026-12-11，`main@c6c3495` ｜ 依据：仓库代码；标「据项目记录」的条目没有独立核实

只写概览。细节以代码和下面链接的报告为准。

## 形态

- 纯静态 PWA，没有构建步骤，没有包管理文件。第三方库已打包放在各自的 `vendor/` 目录。
- 用 GitHub Pages 发布，站点根是仓库根目录。四个 App 同源。
- 后端是一个 Supabase 项目：登录、数据表、云端函数。

## 目录

| 路径 | 内容 | 负责 |
|---|---|---|
| 根目录 `index.html` `app.js` `style.css` `sw.js` `config.js` | 刷题（旧版） | 架构统合代管 |
| `learn/` | 知万物 | 知万物线程 |
| `reader/` | 书读 | 书读线程 |
| `wordgo/` | 单词go（含 `wordgo/tests/`、`wordgo/tools/`、`wordgo/data/`） | 单词go线程 |
| `shared/` | 四个 App 共用的模块 | 架构统合 |
| `supabase/` | 迁移、云端函数、RLS 检查脚本 | 架构统合 |
| `supabase-setup.sql` `supabase-token-usage.sql` | 最初的建表语句 | 架构统合 |
| `tests/` | 联合测试、回归测试、数据库测试 | 架构统合（各 App 的回归用例由各线程补） |
| `tools/` | 生成和检查脚本 | 对应模块的负责人 |
| `.github/workflows/` | CI | 架构统合（发布运维启动后移交） |
| `docs/` | 知识库 | 见 [README.md](README.md) |
| `privacy.html` | 隐私政策页 | 架构统合 |

## 共享模块

| 文件 | 作用 |
|---|---|
| `shared/db-guard.js` | 本地数据层：IndexedDB `study-cards`（版本 2）、账号归属和代次、账号切换、本机专属记录、同步、同步锁 |
| `shared/store.js` | 账号、数据、同步的统一入口。各 App 只通过 `createStore` 读写，不直接碰 IndexedDB 或 `items` 表 |
| `shared/account.js` | 共用的账号区界面：Google 登录、邮箱登录、注册、忘记密码、修改密码 |
| `shared/ai.js` | 共用的 AI 接入：密钥只写不读、请求经云端函数 `ai-proxy` 代发 |

## 数据

- 一张表 `public.items`：`user_id, id, kind, data(jsonb), updated_at, deleted, server_ts`，RLS 按 `auth.uid()` 隔离。各 App 用不同的 `kind` 区分数据，字段说明在各 App 主文件开头的注释里：
  - 知万物：`lp lc lk lst lex lexh lpos`，错题和刷题共用 `prog`。见 `learn/learn.js`。
  - 书读：`rb rbt rbx rbg rbp`。见 `reader/reader.js`。
  - 单词go：`wgt wgw wgs wgc wgn wgconf`。见 `wordgo/wordgo.js`。
  - 单词本各 App 共用：deck `vocabulary-book`。
- AI 相关的表和函数在迁移 002：`ai_keys`、`ai_prefs`、`ai_usage` 等，密钥本身在 Supabase Vault。
- 迁移文件在 `supabase/migrations/`，每个迁移配一个回滚文件。

## 环境

| 环境 | 实际情况 |
|---|---|
| 生产 | GitHub Pages（`main` 分支）加一个 Supabase 项目 |
| 测试、预发布 | 没有。没有独立的测试用 Supabase 项目，也没有预览站点 |
| 自动化测试 | 模拟环境：假 Supabase、AI 请求全部拦截；数据库测试用 PostgreSQL 16 加最小兼容层，不是真实 Supabase |

生产库的迁移状态（据项目记录，未独立核实）：002 已于 2026-12-11 由创始人执行，云端函数 `ai-proxy` 已部署；001 尚未执行，客户端兼容没有 `rev` 列的情况。

## 已知的硬约束

- IndexedDB 已升到版本 2，旧版代码打不开。回滚不能重新发布集成前的旧 `main`，只能发兼容版本。
- 云端线程连不上 Supabase 和线上站点，真实环境的验证目前只能由创始人做。
- 各 App 的版本号写在三处：主 JS 的 `VERSION`、`sw.js` 的 `CACHE`、`index.html` 里的 `?v=`，要一起改。

## 详细资料

- [集成修复报告.md](集成修复报告.md)：共享数据层的设计、各轮审查和修复。
- [AI密钥-实现报告.md](AI密钥-实现报告.md)、[AI代理-部署步骤.md](AI代理-部署步骤.md)：AI 密钥和代理。
- 架构决定记录在 [adr/](adr/README.md)。
