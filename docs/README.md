# 项目知识库

> 负责人：项目统筹（入口和索引）；各文档正文由表里的负责人维护 ｜ 状态：合并进 `main` 后生效 ｜ 最后核实：2026-12-11，`main@c6c3495`

这里是项目的持久记录。聊天记录、项目记忆、共享文件夹里的笔记都是工作材料，和这里不一致时先标出差异，由该文档的负责人判断哪边对。

按任务挑着读，不用全读。

## 索引

| 文档 | 内容 | 负责人 |
|---|---|---|
| [../CLAUDE.md](../CLAUDE.md) | 协作入口、不能破的规则 | 项目统筹 |
| [management/ORGANIZATION.md](management/ORGANIZATION.md) | 岗位、权限、决策表、审批清单、平台限制 | 项目统筹 |
| [management/WORKFLOW.md](management/WORKFLOW.md) | 通道、生命周期、状态标签、交付标准、发布门槛 | 项目统筹 |
| [management/HANDOFF.md](management/HANDOFF.md) | 交接、审核、发布、简报模板 | 项目统筹 |
| [management/roles/](management/roles/README.md) | 岗位启动指令、现有线程的制度通知 | 项目统筹 |
| [management/CONSULTING_CLOSEOUT.md](management/CONSULTING_CLOSEOUT.md) | 2026-12 管理咨询的现状调查、验收和交接（一次性记录） | 不再维护 |
| [ROADMAP.md](ROADMAP.md) | 产品定位、已确认的决定、进行中的工作 | 立案（创始人确认） |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 目录、共享模块、数据、环境 | 架构统合 |
| [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) | 界面和文案规则 | 设计师 |
| [SECURITY.md](SECURITY.md) | 安全规则 | 架构统合 |
| [operations/RELEASE.md](operations/RELEASE.md) | 发布链路、版本号、发布检查表、回滚限制 | 发布运维（未启动期间架构统合代管） |
| [adr/](adr/README.md) | 架构决定记录 | 架构统合 |
| [../CHANGELOG.md](../CHANGELOG.md) | 上线记录 | 发布运维（未启动期间架构统合代管） |
| `research/` | 教研证据索引。教研启动后建立 | 教研 |

既有的技术报告，保持原样，由架构统合维护：
- [AI代理-部署步骤.md](AI代理-部署步骤.md)
- [AI密钥-实现报告.md](AI密钥-实现报告.md)
- [集成修复报告.md](集成修复报告.md)

## 各类信息以哪里为准

| 信息 | 以哪里为准 | 维护人 |
|---|---|---|
| 规则、权限、流程 | `docs/management/` 里已合并的文档 | 项目统筹；实质变化由创始人批准 |
| 产品方向、已批准的需求 | ROADMAP.md 和关联 Issue | 立案；创始人确认 |
| 架构现状和技术决定 | ARCHITECTURE.md、`docs/adr/`、实际代码 | 架构统合 |
| 界面和文案规范 | DESIGN_SYSTEM.md | 设计师 |
| 单项任务、缺陷、负责人、状态 | GitHub Issue 和标签 | 项目统筹和主责 |
| 开发成果和自测 | PR、commit、CI 结果 | 开发线程 |
| 审核结论 | PR 评论（带 SHA） | 审核员 |
| 上线记录、恢复手册 | CHANGELOG.md、`docs/operations/` | 发布运维 |
| 教研结论 | `docs/research/` | 教研 |

PR 证明代码是否合并，上线记录证明是否上线，两者不能互相代替。

## 文档写法

- 每份长期文档开头写：适用范围、负责人、状态、最后核实日期和 SHA、依据。
- 没核实的事实写「未核实」并写谁来核实，不从聊天推断。
- 没批准的提案不写成规则。
- 仓库是公开的，本目录也会随站点发布。不写密钥、个人信息、用户数据、真题内容、未修复漏洞的细节。
- 文档链接检查：`node tools/check-doc-links.mjs`。
