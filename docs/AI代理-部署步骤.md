# AI 密钥「只写不读」：Supabase 后台部署步骤

这次改动分成两部分：**服务器端**（数据库 + 云端函数）和 **App**（刷题、书读、单词go）。
必须先做完下面的服务器端步骤，再合并 App 的改动。顺序反了的话，App 里的 AI 会显示「AI 服务暂不可用」，直到服务器端做完为止。已有的题库、书、单词数据都不受影响。

全程在电脑浏览器里操作，大约 10 分钟。

---

## 第 1 步：确认 Vault 已开启

1. 打开 https://supabase.com/dashboard ，进入 App 用的项目。
2. 左侧菜单点 **SQL Editor** → **New query**，粘贴下面这一行，点 **Run**：

   ```sql
   select extname, extversion from pg_extension where extname = 'supabase_vault';
   ```

3. 结果出来一行 `supabase_vault` 就是已开启。结果为空时，再运行下面这一行，然后继续第 2 步：

   ```sql
   create extension if not exists supabase_vault with schema vault;
   ```

   （新版后台的 Database → Extensions 列表里搜不到 vault，这是正常的，Vault 已移到 Integrations → Vault。）

## 第 2 步：建数据库表和函数（SQL）

1. 左侧菜单点 **SQL Editor** → **New query**。
2. 打开这个文件，全选、复制全部内容：
   https://github.com/kureshiromio-sketch/study-cards/blob/main/supabase/migrations/002-ai-keys.sql
   （点页面右上角的「Copy raw file」按钮最方便）
3. 粘贴到 SQL Editor，点 **Run**。
4. 看到 `Success. No rows returned` 就完成了。
   如果弹出「Run without RLS」之类的提示，点它照常执行（新建的三张表都已经在脚本里开启了 RLS）。

这一步只新建 3 张表（ai_keys、ai_prefs、ai_usage）和几个函数，不改动、不读取已有的 items 表。

## 第 3 步：部署云端函数 ai-proxy

1. 左侧菜单点 **Edge Functions**。
2. 点 **Deploy a new function** → **Via Editor**。
3. 先记住：编辑器右下角「Deploy function」按钮旁有函数名输入框，默认是随机名字（如 rapid-api），**部署前必须改成 `ai-proxy`**（App 按这个名字调用；部署后不能改名，填错只能用正确名字重新部署再删掉错的）。
4. 把编辑器里的示例代码全部删掉，粘贴这个文件的全部内容：
   https://github.com/kureshiromio-sketch/study-cards/blob/main/supabase/functions/ai-proxy/index.ts
5. 确认函数名是 `ai-proxy` 后点 **Deploy function**，等 10～30 秒；回到 Edge Functions 列表，确认有一行名字是 ai-proxy、网址以 /functions/v1/ai-proxy 结尾。
6. 打开函数的 **Details** 页，把 **Verify JWT with legacy secret**（或 **Enforce JWT Verification**）开关**关掉**并保存。本项目使用新式 API 密钥，这个开关只认旧式凭证，开着会在请求进入函数之前就拒绝（App 里显示「无法连接 AI 服务」）。函数自己会核对登录，关掉后未登录的请求仍会被拒绝。

不需要另外填任何密钥：函数需要的项目地址和服务端密钥由 Supabase 自动提供。

## 第 4 步：告诉我已完成

做完第 1～3 步后告诉我，我再合并 App 的改动并上线。上线后：

1. 打开任意一个 App（刷题、书读或单词go），先登录。
2. 如果这台手机上以前填过 API 密钥，会弹出「这台设备上保存了 N 个 API 密钥。是否上传到账号？」，点 **上传**。上传成功后手机上就不再保存明文密钥。
3. 进入 设置 → AI 服务，密钥一栏会显示 `••••` 加末四位，说明已保存在账号里。三个 App、其他设备登录同一账号都能直接用。
4. 书读里可以点 **测试连接** 确认能用。

---

## 出问题时

- **App 里显示「AI 服务暂不可用」**：第 2 步没执行或执行失败。重新执行第 2 步。
- **App 显示「无法连接 AI 服务」**：检查 Edge Functions 列表里函数名是否正好是 ai-proxy，以及第 3 步第 6 项的 JWT 开关是否已关掉。
- **测试连接显示「请先登录」，但已经登录了**：先退出再登录一次。
- **想撤销这次改动**：在 SQL Editor 里执行
  https://github.com/kureshiromio-sketch/study-cards/blob/main/supabase/migrations/002-ai-keys.rollback.sql
  然后在 Edge Functions 里删除 ai-proxy。注意：撤销会删除服务器上保存的所有 API 密钥，之后需要重新填写。

## 安全说明（简要）

- 密钥保存在 Supabase Vault（服务器端加密）。App、网页、浏览器开发者工具里都读不到明文，只能看到末四位。
- 只有云端函数能在服务器上取出密钥，用来替你向 AI 服务商发请求。
- 「其他（OpenAI 兼容接口）」的接口地址和密钥绑定保存：改地址必须重新填密钥，防止别人改地址把密钥骗走。
- 每个账号每天有请求次数上限（默认 200 次，可在 设置 → AI 服务 里改；也可以加 token 上限）。
