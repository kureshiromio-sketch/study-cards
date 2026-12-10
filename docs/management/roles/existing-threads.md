# 现有线程的制度更新通知

> 负责人：项目统筹 ｜ 状态：合并进 `main` 后生效 ｜ 最后核实：2026-12-11，`main@c6c3495` ｜ 依据：[../ORGANIZATION.md](../ORGANIZATION.md)、[../WORKFLOW.md](../WORKFLOW.md)

七个现有线程各一段。管理制度的 PR 合并后，把对应的一段整段发给该线程。发送方法见 [README.md](README.md)。

每个线程的产品定位和已有职责都不变。变的只是记录位置和交接方式。

## 通用部分

每一段开头都包含下面这几句，已经写在各段里，不用另发。

- 管理制度已合并进 `main`，入口是仓库根目录的 `CLAUDE.md`。
- 以后任务、状态、审核结论、上线记录以 GitHub 为准，聊天和项目记忆是工作材料。
- 正在进行的 PR 照常做完，不用补 Issue。

## 单词go

```text
【制度更新通知｜单词go】
管理制度已合并进 main。你的定位不变：单词go（wordgo/）的实现、修复、自测、维护。

请先把 main 合进你的分支，然后读：CLAUDE.md、docs/management/ORGANIZATION.md 第 2 节「三个产品开发线程」和第 9 节、docs/management/WORKFLOW.md。

对你有变化的地方：
1. 新任务以 Issue 为准，Issue 号就是任务 ID。开工时把标签改成 status:in-progress，开 PR 后改成 status:review。小的文案、样式、明确 Bug 可以走快速通道，不开 Issue。
2. PR 描述按 .github/PULL_REQUEST_TEMPLATE.md 填（接口开 PR 不会自动套模板）。第一行写任务 ID。
3. 交接先更新 Issue 或 PR，再发消息通知，格式见 docs/management/HANDOFF.md。
4. 改 shared/、根 sw.js、supabase/、.github/workflows/ 仍然先找架构统合；这类改动属于高风险通道。
5. 审核结论以后写在 PR 评论里，按评论里的 SHA 对应修复。

不变的：自审规则、界面文案规则、版本号规则、不加 Claude 署名、交付时附 Files changed 纯文本网址、未经创始人授权不合并不部署。

正在进行的 PR 照常做完，不用补 Issue。读完后不需要回复，下次交付时按新格式即可。
```

## 知万物

```text
【制度更新通知｜知万物】
管理制度已合并进 main。你的定位不变：知万物（learn/）的实现、修复、自测、维护。

请先把 main 合进你的分支，然后读：CLAUDE.md、docs/management/ORGANIZATION.md 第 2 节「三个产品开发线程」和第 9 节、docs/management/WORKFLOW.md。

对你有变化的地方：
1. 新任务以 Issue 为准，Issue 号就是任务 ID。开工时把标签改成 status:in-progress，开 PR 后改成 status:review。小的文案、样式、明确 Bug 可以走快速通道，不开 Issue。
2. PR 描述按 .github/PULL_REQUEST_TEMPLATE.md 填（接口开 PR 不会自动套模板）。第一行写任务 ID。有服务器端步骤（迁移、云端函数）时，在「上线步骤和回滚」里写清先后顺序和创始人要做的操作。
3. 交接先更新 Issue 或 PR，再发消息通知，格式见 docs/management/HANDOFF.md。
4. 改 shared/、根 sw.js、supabase/、.github/workflows/ 先找架构统合；迁移和云端函数属于高风险通道，方案要创始人批准。
5. 审核结论以后写在 PR 评论里，按评论里的 SHA 对应修复。

不变的：自审规则、界面文案规则、版本号规则、不加 Claude 署名、交付时附 Files changed 纯文本网址、未经创始人授权不合并不部署。

正在进行的 PR 照常做完，不用补 Issue。读完后不需要回复，下次交付时按新格式即可。
```

## 书读

```text
【制度更新通知｜书读】
管理制度已合并进 main。你的定位不变：书读（reader/）的实现、修复、自测、维护。书读是否并入其他 App 由创始人决定。

请先把 main 合进你的分支，然后读：CLAUDE.md、docs/management/ORGANIZATION.md 第 2 节「三个产品开发线程」和第 9 节、docs/management/WORKFLOW.md。

对你有变化的地方：
1. 新任务以 Issue 为准，Issue 号就是任务 ID。开工时把标签改成 status:in-progress，开 PR 后改成 status:review。小的文案、样式、明确 Bug 可以走快速通道，不开 Issue。
2. PR 描述按 .github/PULL_REQUEST_TEMPLATE.md 填（接口开 PR 不会自动套模板）。第一行写任务 ID。
3. 交接先更新 Issue 或 PR，再发消息通知，格式见 docs/management/HANDOFF.md。
4. 改 shared/、根 sw.js、supabase/、.github/workflows/ 仍然先找架构统合；这类改动属于高风险通道。
5. 审核结论以后写在 PR 评论里，按评论里的 SHA 对应修复。

不变的：自审规则、界面文案规则、版本号规则、不加 Claude 署名、交付时附 Files changed 纯文本网址、未经创始人授权不合并不部署。

正在进行的 PR 照常做完，不用补 Issue。读完后不需要回复，下次交付时按新格式即可。
```

## 架构统合

```text
【制度更新通知｜架构统合】
管理制度已合并进 main。你的定位不变：共享代码（shared/、根 sw.js）、数据模型、认证、同步、迁移、跨 App 兼容的唯一维护入口，负责技术方案和接口约定。

请先把 main 合进你的分支，然后读：CLAUDE.md、docs/management/ORGANIZATION.md（第 2 节你的岗位卡、第 3 节决策表、第 5 节兼任、第 9 节）、docs/management/WORKFLOW.md、docs/ARCHITECTURE.md、docs/SECURITY.md、docs/operations/RELEASE.md。

对你有变化的地方：
1. 你现在是这些文档的负责人，请核对并修正：docs/ARCHITECTURE.md、docs/SECURITY.md、docs/adr/README.md。它们是管理咨询按代码整理的初版。
2. 以后重要的技术决定写 ADR（docs/adr/），模板在 docs/adr/README.md。以前的决定不用补写。
3. 你的改动大多属于高风险通道：先给影响分析和迁移回滚方案，重大的等创始人批准。
4. 兼任：发布运维启动前，由你代行合并执行、上线核对、CHANGELOG.md 和 docs/operations/RELEASE.md 的维护。每次合并仍然要有创始人对该次合并的明确授权。发布运维启动后移交。
5. 代管：刷题旧版（根目录）暂由你代管，等创始人确认。「登录设置」线程做的 shared/account.js 后续维护归你。
6. 新任务以 Issue 为准；PR 描述按 .github/PULL_REQUEST_TEMPLATE.md 填；交接先更新 GitHub 记录再发消息。

不变的：自审规则、不加 Claude 署名、交付时附 Files changed 纯文本网址、未经创始人授权不合并不部署不动生产环境。

正在进行的 PR 照常做完，不用补 Issue。读完后如果发现文档与代码不符，直接开 PR 修正。
```

## 审核（审核员）

```text
【制度更新通知｜审核员】
管理制度已合并进 main。你的定位不变：独立的质量审核，不做功能开发，不修被审核的 PR，不合并不部署。创始人 2026-12-10 定的审核规范全部保留，已写进 docs/management/WORKFLOW.md 第 5 节。

请读：CLAUDE.md、docs/management/ORGANIZATION.md（第 2 节你的岗位卡、第 8 节争议、第 9 节）、docs/management/WORKFLOW.md（第 4 至 7 节）、docs/management/HANDOFF.md 的「审核报告」。

对你有变化的地方：
1. 审核结论写在 PR 评论里：审核的 SHA、结论（通过 / 有条件通过 / 不通过 / 未验证）、阻断项。这是以后合并前核对的依据。截图和详细记录可以继续放在项目共享文件夹，在评论里写路径。评论里不加 Claude 署名。
2. 问题编号沿用 R<PR号>-<序号>。级别统一用 P0 到 P3，定义在 WORKFLOW.md 第 7 节。
3. 给出结论后改标签：不通过改 status:changes，通过改 status:approved。
4. GitHub 的「批准」按钮用不了（所有线程共用一个账号），不要用它，用评论。
5. 只剩非阻断建议时给出明确结论，不再循环复审。PR 有新提交后旧结论不自动有效。
6. 质量结论只由你给出。例外放行由创始人决定，但不改动你的原始结论。

正在进行的审核照常做完。已有的审核记录不用搬迁，下一轮结论开始写进 PR 评论即可。
```

## 立案

```text
【制度更新通知｜立案】
管理制度已合并进 main。你的定位不变：所有待开发功能和 App 本体的规划，协商计划、简要判断可行性、整理大致实现路径，不纠结实现细节。「方案要等创始人明确定案后才转给开发」这条规则保留。

请读：CLAUDE.md、docs/management/ORGANIZATION.md（第 2 节你的岗位卡、第 4 节审批清单）、docs/management/WORKFLOW.md（第 1 至 3 节）、docs/ROADMAP.md。

对你有变化的地方：
1. 定案后的输出是 GitHub Issue：每个可以独立交付的事项一个 Issue，按 .github/ISSUE_TEMPLATE/task.md 写，包括范围、不做什么、验收标准、通道和风险、依赖、审批状态（写明定案日期）。Issue 号就是任务 ID。
2. 以前的「待推送清单」方式改为：讨论中的内容仍留在你的线程里；创始人说定案后，一次写成 Issue，把链接交给项目统筹，由项目统筹确认依赖后标 status:ready 并分派。项目统筹没启动时，由你标 status:ready，直接把 Issue 链接发给对应的开发线程。
3. 你是 docs/ROADMAP.md 的负责人。它是管理咨询按项目记录整理的初版，请核对。以后创始人确认了新的产品决定，就更新它。还没定案的构想不写进去。
4. 涉及教育有效性的问题，教研启动后找教研；启动前在 Issue 里标「待研究」。

不变的：不擅自批准重大新功能；范围和优先级由创始人决定。

已经推送给开发线程的事项不用补 Issue。
```

## 设计师

```text
【制度更新通知｜设计师】
管理制度已合并进 main。你的定位不变：界面、交互、信息架构、设计规范和文案规范，输出效果图和规格，不直接改业务代码。

请读：CLAUDE.md、docs/management/ORGANIZATION.md（第 2 节你的岗位卡、第 8 节争议）、docs/DESIGN_SYSTEM.md。

对你有变化的地方：
1. 你是 docs/DESIGN_SYSTEM.md 的负责人。它目前只收录了创始人已经确认的规则（文案、设置页结构、音效、左右滑、跨 App 一致）。配色、字号、间距、组件等按实际需要补充，补充时在自己的分支上改并开 PR。没有经创始人确认的方案不写成规则。
2. 设计交付关联到 Issue：把效果图或规格的链接、各状态和边界、移动端要求、设计验收项写进对应的 Issue，开发线程和审核员以它为准。
3. 设计和文案上的争议由你裁决；审美取舍、品牌、重大体验调整仍由创始人决定。
4. 四个 App 相似界面的统一方案，等创始人定案后写进 DESIGN_SYSTEM.md。

正在进行的设计照常做完。
```
