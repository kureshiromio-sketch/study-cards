# AI 代理安全加固：Supabase 后台部署步骤

这次要在服务器端做的事：执行数据库脚本 004、更新云端函数 ai-proxy、（可选）设置机器翻译密钥、检查。
全程在电脑浏览器里操作，大约 10 分钟。已有的密钥、题库、书、单词数据都不受影响。

**顺序**：第 1 步 → 第 2 步 →（第 3 步可选）→ 第 4 步检查 → 最后才是网页新版本上线（合并 PR，由我来做，等你说「上线」）。
服务器端先做没有问题：现在线上的旧版网页和新的数据库、新的函数是兼容的。

下面的链接都固定在这次交付的版本（提交 8dd4343），内容不会变。

---

## 第 1 步：执行数据库脚本 004

1. 打开 https://supabase.com/dashboard ，进入 App 用的项目。
2. 左侧菜单点 **SQL Editor** → **New query**。
3. 打开这个文件，点右上角的「Copy raw file」复制全部内容：
   https://github.com/kureshiromio-sketch/study-cards/blob/8dd4343fc3dfa18ba19d866c53b4411165b61dd4/supabase/migrations/004-ai-hardening.sql
4. 粘贴到 SQL Editor，点 **Run**。如果弹出「Potential issue detected」提示，点 **Run query**（脚本里的 drop 只针对这次新加或替换的函数和规则，不删数据）。
5. 看到 `Success. No rows returned` 就完成了。

这一步做的事：加每小时上限（默认 400 次）、每日上限默认改为 2000 次（仍是旧默认 200 的会一起改成 2000）、失败退还、同时进行的请求数上限、限流计数、机器翻译每日字符数上限、自定义接口地址的检查更严格、给已保存的密钥补上长度（界面按实际长度显示圆点）。

注意：
- 004 可以重复执行。
- 执行过 004 之后，不要再单独执行 002（会报错，不会改动任何东西）。要退回旧版时按最后一节「出问题时撤销」做。
- 知万物的 003 脚本（另一个 PR）和 004 互不依赖，先后都可以。

## 第 2 步：更新云端函数 ai-proxy

1. 左侧菜单点 **Edge Functions**，在列表里点 **ai-proxy**。
2. 点顶部的 **Code** 标签页。
3. 打开这个文件，点「Copy raw file」复制全部内容：
   https://github.com/kureshiromio-sketch/study-cards/blob/8dd4343fc3dfa18ba19d866c53b4411165b61dd4/supabase/functions/ai-proxy/index.ts
4. 回到 Code 页，把编辑器里原来的代码全部删掉，粘贴新内容，点右下角 **Deploy updates**，等 10～30 秒。
5. 点顶部的 **Settings** 标签页，确认 **Verify JWT with legacy secret** 开关是**关闭**的（灰色）。开着的话关掉并点 **Save changes**。

必须先做完第 1 步再做这一步：新函数要用 004 里的数据库函数，数据库没更新时所有 AI 请求都会显示「服务暂不可用」。

## 第 3 步（可选）：机器翻译密钥

单词go 的例句翻译要用。不做这一步也不影响其他 AI 功能，只是翻译会显示「翻译服务暂不可用」。

1. 打开 https://console.cloud.google.com ，选你的项目。
2. 顶部搜索框搜 **Cloud Translation API**，点进去，点 **启用**（Enable）。
3. 左侧菜单 **API 和服务 → 凭据**（APIs & Services → Credentials）→ **创建凭据 → API 密钥**。
4. 在新密钥的设置里，「API 限制」选 **限制密钥**，只勾 **Cloud Translation API**，保存。复制这个密钥。
5. 回到 Supabase：左侧 **Edge Functions → Secrets**，点 **Add new secret**：名称填 `GOOGLE_TRANSLATE_KEY`，值粘贴刚才的密钥，保存。

这个密钥只存在 Supabase 服务器上，App 和网页里都没有。

费用：这个密钥是你自己的 Google 项目的，所有账号的翻译都记在它上面。Google 每月前 50 万字符免费（以每月 10 美元抵扣的形式），之后每 100 万字符 20 美元。
服务器端有两层上限：每个账号每天最多 20 万字符，所有账号合计每天最多 50 万字符（按标价最多约每天 10 美元）。
想把费用卡得更死，可以在 Google 后台再设一个每日配额：打开
https://console.cloud.google.com/iam-admin/quotas?service=translate.googleapis.com
找到名字里带「general model per project per day」（每天发送到通用模型的字符数）的那一项，把上限从不限改成你能接受的数，例如 100000。这个页面的按钮名称我没法在你的账号里核对，找不到的话截图给我。

## 第 4 步：检查

用浏览器打开：
https://cymouumznkfprjzrlhlp.supabase.co/functions/v1/ai-proxy/health

- 显示 `{"ok":true,"build":"c15a7a368958"}`：函数已更新成这次的版本，网关没有拦截。build 后面不是这一串，说明粘贴的不是第 2 步链接里的文件。
- 显示 401 或「Invalid JWT」之类：第 2 步第 5 项的 JWT 开关没关。
- 显示「Requested function was not found」：函数名不是 ai-proxy。

然后在手机上打开单词go 或刷题，做一次需要 AI 的操作（生成例句、AI 解析），确认正常。

---

## 出问题时撤销

必须先换回旧函数，再回滚数据库。

1. 函数：Edge Functions → ai-proxy → Code，把代码换成加固前的版本，点 Deploy updates：
   https://github.com/kureshiromio-sketch/study-cards/blob/c6c34953474f77a6a3683d0c9611a9811dbb14e6/supabase/functions/ai-proxy/index.ts
2. 数据库：SQL Editor 先执行
   https://github.com/kureshiromio-sketch/study-cards/blob/8dd4343fc3dfa18ba19d866c53b4411165b61dd4/supabase/migrations/004-ai-hardening.rollback.sql
   再执行
   https://github.com/kureshiromio-sketch/study-cards/blob/c6c34953474f77a6a3683d0c9611a9811dbb14e6/supabase/migrations/002-ai-keys.sql
   （002 在回滚之后可以重复执行，不会删除已保存的密钥）。

回滚后：已保存的密钥和偏好都保留；每小时计数、限流计数、翻译字符数被删除；每日上限保持当前值。新版网页在回滚后的数据库上仍可使用（没有每小时上限和翻译）。
