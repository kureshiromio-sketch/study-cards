# 岗位启动指令

> 负责人：项目统筹 ｜ 状态：合并进 `main` 后生效 ｜ 最后核实：2026-12-11，`main@c6c3495`

岗位的职责和权限以 [../ORGANIZATION.md](../ORGANIZATION.md) 为准。这里放的是开线程时用的文字。

| 文件 | 用途 |
|---|---|
| [program-manager.md](program-manager.md) | 新开「项目统筹」线程时粘贴 |
| [release-ops.md](release-ops.md) | 新开「发布运维」线程时粘贴 |
| [learning-research.md](learning-research.md) | 新开「教研」线程时粘贴 |
| [existing-threads.md](existing-threads.md) | 发给七个现有线程的制度更新通知，每个线程一段 |

## 怎么用

线程只能由项目聊天里的协调者开，线程读不到别的线程的聊天记录，所以启动指令要完整粘贴。

开新岗位：
1. 确认管理制度的 PR 已经合并进 `main`。没合并时启动指令里引用的文件还不存在。
2. 在项目聊天里对协调者说：「开一个新线程，名叫项目统筹，把 `docs/management/roles/program-manager.md` 里『启动指令』一节的全文发给它。」另外两个岗位同理。
3. 新线程会先读文档再给出第一份报告。在 [../ORGANIZATION.md](../ORGANIZATION.md) 第 5 节把该岗位的现状改为已启动（由项目统筹改）。

通知现有线程：
1. 同样在 PR 合并后进行。
2. 对协调者说：「把 `docs/management/roles/existing-threads.md` 里各线程对应的那一段，分别发给单词go、知万物、书读、架构统合、审核、立案、设计师。」
3. 线程正在赶工时不用打断，等它交付当前 PR 后再发。

建议的启动顺序：先项目统筹，再发现有线程通知，然后发布运维。教研等有具体研究问题时再开。

## 维护

- 岗位职责变了，先改 ORGANIZATION.md（实质变化要创始人批准），再同步这里的启动指令。
- 线程换新时用同一份启动指令重开，不依赖旧线程的聊天记录。
