# AI 密钥「只写不读」+ 云端代发：实现与自审报告

需求（用户 2026-12-10 定稿）：API 密钥在任一 App 填写后存到服务器，按账号隔离，客户端只能写入、替换、删除，界面只显示末四位；AI 请求经 Supabase Edge Function 代发，支持流式；每用户每日用量上限可调；刷题、书读、单词go 全部改走代理；旧版本机明文密钥登录后引导上传、成功后删除；未登录不能用 AI。知万物目前没有 AI，不改。

部署步骤见 [AI代理-部署步骤.md](AI代理-部署步骤.md)。**必须先完成服务器端（迁移 002 + 部署 ai-proxy），再合并 App 改动。**

## 1. 改了什么

| 部分 | 文件 | 说明 |
|---|---|---|
| 数据库 | `supabase/migrations/002-ai-keys.sql`（+ rollback） | 表 ai_keys（只存 Vault 编号、末四位、其他接口地址）、ai_prefs（服务商/模型/每日上限，用户可读写）、ai_usage（只读）。函数 ai_key_set / ai_key_delete / ai_key_status（登录用户）、ai_key_get / ai_usage_begin / ai_usage_add_tokens（只授权 service_role）。|
| 云端函数 | `supabase/functions/ai-proxy/handler.js` → 生成 `index.ts` | 核对登录 → 取密钥 → 原子占用当日额度 → 转发（流式原样返回）→ 记 token。只开放 3 条路径。错误信息去掉密钥片段。CORS 只允许 App 网址。|
| 共用客户端 | `shared/ai.js` | createAI（状态、请求地址、登录凭证、写/删密钥、偏好、用量、旧密钥上传）、renderAISettings（设置页 AI 服务区）、aiError（错误文字）。|
| 三个 App | `app.js`、`reader/reader.js`、`wordgo/wordgo.js` | 所有 AI 调用改走代理；设置页 AI 区换成共用组件；自己的设置对象不再保存 AI 字段（stripAI / saveAppSettings）。刷题的 Claude 仍用官方 SDK，只把 baseURL 指到代理。DeepSeek 余额查询也经代理。|
| 共享层 | `shared/store.js` | 换账号时清除 `ai_cache`（只有偏好和末四位，不含密钥）。|
| 版本 | 各 sw.js / index.html / VERSION | 刷题缓存 v32、知万物/书读/单词go 1.03a（测试版）。|

## 2. 密钥为什么读不出来

- 明文只在 Vault（服务器端加密）。`ai_keys` 表、`vault` schema 对 anon / authenticated 无权限；没有任何返回明文的函数开放给登录用户。
- 只有 service_role 能调 `ai_key_get`，它只在 ai-proxy 里用。代理把密钥加在发往服务商的请求头里，不出现在返回给 App 的内容、日志、错误信息中。
- 「其他（OpenAI 兼容接口）」的地址和密钥一起保存：改地址必须重新填密钥（客户端拦截 + 服务器端每次写入都重新绑定），防止拿到账号的人把地址改到自己的服务器套出密钥。
- 浏览器里：输入框保存后清空，只显示 `••••` + 末四位；localStorage 只有 `ai_cache`（偏好和末四位）；IndexedDB 里没有 AI 数据。

## 3. 自审发现的问题和处理

| # | 问题 | 处理 |
|---|---|---|
| 1 | 书读设置页有两个 `id="ai-save"`（共用 AI 区和书读自己的选项），书读的点击处理覆盖了共用区，密钥保存不了（AI02/AI08 先失败） | 书读自己的按钮改为 `#rd-save`；AI02、AI08 复测通过 |
| 2 | 服务器还没执行迁移时，App 把「表不存在」当成「没设密钥」，还会弹出上传旧密钥（必然失败） | 识别 42P01/42883/PGRST202/205 → 显示「AI 服务暂不可用」，不弹上传；AI10 覆盖 |
| 3 | App 保存自己的设置时会把内存里的旧 AI 字段写回 localStorage，上传后删掉的明文可能又被写回 | 启动时 stripAI；保存时 saveAppSettings 只带回磁盘上现有的 AI 字段；C08/C13、AI05 覆盖 |
| 4 | 旧密钥合并顺序：书读选了「使用刷题的密钥」时，书读自己那份是失效的，不应优先 | 跳过 keySrc=inherit 的那份；当前服务商按最终有密钥的判断；C02/C04 |
| 5 | 上传后一律清空所有旧密钥，会丢掉没上传的（例如 http 地址的其他接口） | 只清除已上传/账号里已有的服务商；C13 |
| 6 | Supabase 网关自己的 401（登录过期）/404（函数没部署）会被显示成「API 密钥无效」「模型不存在」 | aiError 单独识别；C09/C10 |
| 7 | 部署用的 index.ts 只读 SUPABASE_SERVICE_ROLE_KEY；新版项目的服务端密钥在 SUPABASE_SECRET_KEYS（JSON） | 两种都支持（优先新版）；Deno 实测 D10 |
| 8 | 单词go 的「每日请求上限」与账号的「每日请求上限」同名 | 单词go 的改为「例句每日请求上限」「今日例句请求」 |

## 4. 实际执行的检查

全部在本容器内执行（假 Supabase、本地 PostgreSQL 16、真实 Deno 2.9 运行 index.ts）：

| 检查 | 结果 |
|---|---|
| `bash tests/run-all.sh`（含 PSQL、PGHOST_ARGS、Deno） | 全部通过：共享层 28、四 App 联合 19、单词go 核心 38 / 共享 17 / 界面 48、知万物 0 失败、书读 38、store 2、第二轮 8、第三轮 8、第四轮 10、清单 18、登录 12、AI 联合 10、代理 21、代理生成一致、Deno 10、PG r06、版本保护 23、RLS、AI 迁移 29、CI 失败传播 |
| 自审修复（#4、#5、#6）后复测 | 客户端纯函数 13/13、AI 联合 10/10、书读 38/38、单词go 界面 48/48、四 App 联合 19/19、导入检查通过。其余组没有受影响的改动，沿用上面全套运行的结果 |
| `tests/pg/ai-keys.sh`（迁移 002） | 29/29：登录用户读不到 vault / ai_keys / ai_key_get；B 看不到/删不掉 A 的；替换、删除连带 Vault；HTTPS 校验；次数和 token 上限；并发 20 个请求上限 5 只放行 5；回滚后可重跑 |
| `tests/ai/deno-run.sh` | 10/10：真实 Deno + npm:@supabase/supabase-js 对假后端：未登录 401、无密钥 400、流式原样返回、用量写回、发给服务商的是服务器端密钥、上限 429、别的网站预检 403、日志无密钥 |

## 5. 没有验证的项目（NOT RUN）和剩余风险

- **真实 Supabase**：迁移 002、Vault 加密、Edge Function 部署、网关 JWT 校验和 CORS 预检都没有在真实项目上执行（容器连不上 supabase.co；本地 Vault 是不加密的模拟）。部署后按步骤说明第 4 步实测。
- **真实 AI 服务商**：没有发真实付费请求。流式格式按 OpenAI / Anthropic 公开格式模拟。
- **真机**：没有在手机上测试。
- **风险**：服务器端没部署好之前合并 App，AI 会显示「AI 服务暂不可用」（数据不受影响）。所以顺序是先服务器、后 App。
- **风险**：每日额度按东京时间自然日计算（写死 Asia/Tokyo）。
- **风险**：拿到账号登录状态的人可以用这个账号的额度调用 AI（看不到密钥）；每日上限是这种情况下的止损。
