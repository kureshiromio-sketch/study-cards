# 知万物 AI 生成（第二期）：Supabase 后台部署步骤

这次改动分成两部分：**服务器端**（数据库 + 云端函数 learn-gen）和 **App**（知万物 1.04a）。
必须先做完服务器端步骤，再合并 App 的改动。顺序反了的话，知万物里的「AI 生成」会显示「AI 生成服务暂不可用」，直到服务器端做完为止。已有的题库、学习项目、单词数据都不受影响。

前提：AI 密钥代发（迁移 002 + 云端函数 ai-proxy）已经部署完成，并且在 设置 → AI 服务 里填过 API 密钥。learn-gen 用的是同一份密钥，不需要再填。

全程在电脑浏览器里操作，大约 5 分钟。

---

## 第 1 步：建数据库表和函数（SQL）

1. 打开 https://supabase.com/dashboard ，进入 App 用的项目。
2. 左侧菜单点 **SQL Editor** → **New query**。
3. 打开这个文件，全选、复制全部内容（点页面右上角的「Copy raw file」按钮最方便）：
   https://github.com/kureshiromio-sketch/study-cards/blob/claude/project-thread-tamrcm/supabase/migrations/003-learn-gen.sql
4. 粘贴到 SQL Editor，点 **Run**。
5. 看到 `Success. No rows returned` 就完成了。

这一步只新建 3 张表（lg_sources 上传的资料、lg_jobs 生成任务、lg_segments 资料分段）和一组只给服务器端用的函数；不改动已有的 items 表结构。生成好的章节、知识点、题目仍然写进 items 表，和手动导入的内容一样同步到各设备。

## 第 2 步：部署云端函数 learn-gen

1. 左侧菜单点 **Edge Functions**。
2. 点 **Deploy a new function** → **Via Editor**。
3. 函数名改成 `learn-gen`（必须完全一样；编辑器默认会给一个随机名字，一定要改掉，否则 App 会显示「无法连接」）。
4. 把编辑器里的示例代码全部删掉，粘贴这个文件的全部内容：
   https://github.com/kureshiromio-sketch/study-cards/blob/claude/project-thread-tamrcm/supabase/functions/learn-gen/index.ts
5. 点 **Deploy function**，等 10～30 秒，显示部署成功即可。
6. 进入这个函数的设置，把 **Verify JWT with legacy secret** 关掉（和 ai-proxy 一样：本项目用的是新式密钥，开着会让所有请求被拒；函数自己会核对登录）。

不需要另外填任何密钥：函数需要的项目地址和服务端密钥由 Supabase 自动提供。

## 第 3 步：告诉我已完成

做完第 1～2 步后告诉我，再合并 App 的改动并上线。上线后在真实环境跑一遍：

1. 打开知万物，登录，新建一个学习项目（或打开已有的）。
2. 项目页右上 ⋯ → **AI 生成**。
3. 添加文件（txt、docx 或文字版 PDF）或粘贴文本，选讲解语言和题型，点 **开始生成**，确认预计用量。
4. 几十秒到几分钟后显示「章节待确认」：检查、修改章节后点 **确认章节，生成知识点**。
5. 显示「知识点待确认」：检查、修改后点 **确认知识点，生成讲解和题目**。
6. 生成完成后进入章节查看讲解、小题和课后练习。生成期间可以锁屏、关掉 App，再打开会接着跑。

---

## 出问题时

- **显示「AI 生成服务暂不可用」**：第 1 步没执行或执行失败。重新执行第 1 步。
- **显示「无法连接 AI 生成服务」**：第 2 步函数名不是 learn-gen，或 Verify JWT 没关。
- **显示「未设置 API 密钥」**：到 设置 → AI 服务 填密钥。
- **任务显示「已达到每日请求上限…，次日打开 App 后自动继续」**：第二天打开知万物就会接着跑，或到 AI 服务里调高上限后点 **继续**。
- **任务显示出错**：点 **继续** 从断点重试；连续失败多次会再次停下。
- **想撤销这次改动**：在 SQL Editor 里执行
  https://github.com/kureshiromio-sketch/study-cards/blob/claude/project-thread-tamrcm/supabase/migrations/003-learn-gen.rollback.sql
  然后在 Edge Functions 里删除 learn-gen。撤销只删除上传的资料和任务记录；已经生成到 items 里的章节、知识点、题目都保留。

---

## 更新：自定义接口地址检查（Issue #47，知万物 1.05a）

这次只重新部署云端函数 learn-gen，不执行 SQL。建议先部署函数，再合并网页：顺序反了也不会有安全问题（旧函数照样拒绝自定义接口），只是这期间用自定义接口生成会提示「AI 生成暂不支持自定义接口」。

1. Supabase 后台 → **Edge Functions** → 打开 **learn-gen**。
2. 把编辑器里的代码全部删掉，粘贴这个文件的全部内容：
   https://github.com/kureshiromio-sketch/study-cards/blob/e2bef471f6fbee0294021d02eb84be97e3f80a92/supabase/functions/learn-gen/index.ts
   （固定到提交 e2bef47 的版本；不要用分支上的链接，分支以后有提交内容会变）
3. 点 **Deploy**，显示部署成功即可。确认 **Verify JWT with legacy secret** 仍是关闭状态。

验证：设置 → AI 服务 选「其他（OpenAI 兼容接口）」并填好公网接口地址和密钥，在 AI 生成页能开始生成并走到「章节待确认」。

回滚：把上一版 index.ts（main 上 Issue #47 合并前的版本）粘贴回去重新部署即可；旧版对自定义接口一律拒绝。
