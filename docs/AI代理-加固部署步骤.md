# AI 代理安全加固：Supabase 后台部署步骤

这次要在服务器端做 3 件事：执行数据库脚本 004、更新云端函数 ai-proxy、（可选）设置机器翻译密钥。
全程在电脑浏览器里操作，大约 10 分钟。已有的密钥、题库、书、单词数据都不受影响。

顺序：先做第 1 步，再做第 2 步。第 1 步做完、第 2 步还没做的这段时间，旧的函数照常能用。

---

## 第 1 步：执行数据库脚本 004

1. 打开 https://supabase.com/dashboard ，进入 App 用的项目。
2. 左侧菜单点 **SQL Editor** → **New query**。
3. 打开这个文件，点右上角的「Copy raw file」复制全部内容：
   https://github.com/kureshiromio-sketch/study-cards/blob/main/supabase/migrations/004-ai-hardening.sql
4. 粘贴到 SQL Editor，点 **Run**。如果弹出「Potential issue detected」提示，点 **Run query**（脚本里的 drop 只针对这次新加或替换的函数和规则，不删数据）。
5. 看到 `Success. No rows returned` 就完成了。

这一步做的事：加每小时上限（默认 400 次）、每日上限默认改为 2000 次（仍是旧默认 200 的会一起改成 2000）、失败退还、同时进行的请求数上限、限流计数、机器翻译每日字符数，自定义接口地址的检查更严格。

## 第 2 步：更新云端函数 ai-proxy

1. 左侧菜单点 **Edge Functions**，在列表里点 **ai-proxy**。
2. 点顶部的 **Code** 标签页。
3. 打开这个文件，点「Copy raw file」复制全部内容：
   https://github.com/kureshiromio-sketch/study-cards/blob/main/supabase/functions/ai-proxy/index.ts
4. 回到 Code 页，把编辑器里原来的代码全部删掉，粘贴新内容，点右下角 **Deploy updates**，等 10～30 秒。
5. 点顶部的 **Settings** 标签页，确认 **Verify JWT with legacy secret** 开关是**关闭**的（灰色）。开着的话关掉并点 **Save changes**。

## 第 3 步（可选）：机器翻译密钥

单词go 的例句翻译要用。不做这一步也不影响其他 AI 功能，只是翻译会显示「翻译服务暂不可用」。

1. 打开 https://console.cloud.google.com ，选你的项目。
2. 顶部搜索框搜 **Cloud Translation API**，点进去，点 **启用**（Enable）。
3. 左侧菜单 **API 和服务 → 凭据**（APIs & Services → Credentials）→ **创建凭据 → API 密钥**。
4. 在新密钥的设置里，「API 限制」选 **限制密钥**，只勾 **Cloud Translation API**，保存。复制这个密钥。
5. 回到 Supabase：左侧 **Edge Functions → Secrets**，点 **Add new secret**：名称填 `GOOGLE_TRANSLATE_KEY`，值粘贴刚才的密钥，保存。

这个密钥只存在 Supabase 服务器上，App 和网页里都没有。每个账号每天最多翻译 20 万字符（Google 每月前 50 万字符免费）。

## 第 4 步：检查

用浏览器打开：
https://cymouumznkfprjzrlhlp.supabase.co/functions/v1/ai-proxy/health

- 显示 `{"ok":true,"build":"……"}`：函数已更新，网关没有拦截。把 build 后面的那串字符发给我，我核对是不是这次的版本。
- 显示 401 或「Invalid JWT」之类：第 2 步第 5 项的 JWT 开关没关。
- 显示「Requested function was not found」：函数名不是 ai-proxy。

---

## 出问题时撤销

1. 函数：Edge Functions → ai-proxy → Code，粘贴旧版本（上一版 main 里的 index.ts，我会提供链接），Deploy updates。
2. 数据库：SQL Editor 依次执行
   https://github.com/kureshiromio-sketch/study-cards/blob/main/supabase/migrations/004-ai-hardening.rollback.sql
   和
   https://github.com/kureshiromio-sketch/study-cards/blob/main/supabase/migrations/002-ai-keys.sql
   （002 可以重复执行，不会删除已保存的密钥）。必须先换回旧函数，再回滚数据库。
