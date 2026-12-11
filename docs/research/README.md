# 教研证据索引

> 适用范围：单词go、知万物、书读、刷题旧版的学习设计和内容质量 ｜ 负责人：教研 ｜ 状态：初版 ｜ 最后核实：2026-12-11，`main@ed386ae` ｜ 依据：教研启动指令（[roles/learning-research.md](../management/roles/learning-research.md)）、[ORGANIZATION.md](../management/ORGANIZATION.md) 第 2 节教研岗位卡

这里记录教研的结论、证据来源和产品依赖的关键假设。教研只给证据和建议，不审批范围、不改算法。建议由立案、设计师、架构统合接手，开发线程实施，审核员验证。

## 1. 报告

| 编号 | 报告 | 适用产品 | 日期 | 基线 |
|---|---|---|---|---|
| ER-01 | [现有学习设计的基线评估](2026-12-baseline.md)：各产品声称的学习收益和可验证程度、评价指标、研究问题清单 | 全部 | 2026-12-11 | `main@ed386ae` |

新报告按 [HANDOFF.md](../management/HANDOFF.md) 的「教研报告」格式写，文件名用 `年-月-主题.md`，在上表加一行。

## 2. 证据分级

每条结论标明属于哪一类。

| 级别 | 含义 | 例子 |
|---|---|---|
| 已确立 | 多项研究、系统综述或元分析一致支持，适用条件清楚 | 间隔学习优于集中学习；测验（提取练习）优于重复阅读 |
| 有限证据 | 有同行评审研究支持，但研究少、条件窄、结果不一致，或和我们的场景差别大 | 交错练习对词汇的效果；词汇量自评测试的校正公式 |
| 产品假设 | 产品里已经在用、但没有直接证据或没在本产品验证过的判断 | 「复习间隔 ≥21 天算已掌握」 |
| 个人建议 | 教研根据经验和推理给的建议，没有直接证据 | 界面上怎么区分「完成」和「掌握」 |

写法要求：

- 引用能追溯到 DOI、正式链接或完整书目。只读了摘要或二手介绍的，写明「只核实了摘要」。
- 不编造研究、数据、效应量。记不清的不写数字。
- 本项目自己的模拟或小样本观察标为「探索性」，写明假设和局限。
- 参与度（打卡、时长、完成数）和学习效果（记得住、会用、看得懂）分开写，不互相代替。

## 3. 关键假设登记

产品现在依赖、但还没验证的判断。相关任务出现时由教研复核，复核结果写在这里。

| 编号 | 假设 | 用在哪里 | 级别 | 状态 |
|---|---|---|---|---|
| A1 | 单词复习间隔达到 21 天的词可以算「已掌握」 | 单词go 单词本状态、首页进度条（`wordStatus`） | 产品假设 | 待验证，见 ER-01 问题 W3 |
| A2 | 复习间隔达到 7 天的词可以用在例句里当作「认识的词」 | 单词go 例句校验（`knownLevel`） | 产品假设 | 待验证 |
| A3 | 词汇量测试里认识率 ≥80% 的词频段，段内的词都可以推测为认识 | 单词go 新词排序、例句难度 | 产品假设 | 待验证 |
| A4 | 「自我评估：认识」和「四选一答对」对复习间隔的作用相同 | 单词go `nextProg`，两种题型共用评分 3 | 产品假设 | 有风险，见 ER-01 问题 W1 |
| A5 | 一道题连续答对 2 次就算「已掌握」、移出错题本，不论两次之间隔多久 | 知万物 `mastered`、刷题旧版和知万物的错题本 | 产品假设 | 有风险，见 ER-01 问题 K1 |
| A6 | 例句只用学习者已认识的词，学习效果更好 | 单词go 例句生成和校验 | 有限证据（覆盖率研究来自阅读理解，不是例句学词） | 待验证 |
| A7 | 每句默认显示译文能帮助理解，不会明显减少对原文的加工 | 书读 `showTr` 默认开 | 产品假设 | 待研究，见 ER-01 问题 R1 |
| A8 | 词汇量测试结果足够稳定，可以用来推测已会的词 | 单词go 测试和 A3 | 探索性模拟：作答诚实时稳定，过度自评时偏高 | 见 ER-01 第 2 节 |

## 4. 常用文献

只列已经在报告里用到的。核实方式：2026-12-11 用网络检索核对了每条的题名、作者、期刊和年份（出版社、PubMed、ACL Anthology 或作者机构页面，链接附在条目后）。本环境打不开 doi.org，标「DOI 已核对」的是在检索页面上看到了同一个 DOI，其余 DOI 按书目记录填写、未逐个解析。全文没有逐篇读，标「读了摘要」的核实了摘要，其余的内容判断以公认的综述结论为准。

### 间隔、测验、反馈、交错

- Cepeda, N. J., Pashler, H., Vul, E., Wixted, J. T., & Rohrer, D. (2006). Distributed practice in verbal recall tasks: A review and quantitative synthesis. *Psychological Bulletin, 132*(3), 354–380. https://doi.org/10.1037/0033-2909.132.3.354 （PubMed：https://pubmed.ncbi.nlm.nih.gov/16719566/）
- Dunlosky, J., Rawson, K. A., Marsh, E. J., Nathan, M. J., & Willingham, D. T. (2013). Improving students' learning with effective learning techniques. *Psychological Science in the Public Interest, 14*(1), 4–58. https://doi.org/10.1177/1529100612453266
- Rowland, C. A. (2014). The effect of testing versus restudy on retention: A meta-analytic review of the testing effect. *Psychological Bulletin, 140*(6), 1432–1463. https://doi.org/10.1037/a0037559 （PubMed：https://pubmed.ncbi.nlm.nih.gov/25150680/）
- Yang, C., Luo, L., Vadillo, M. A., Yu, R., & Shanks, D. R. (2021). Testing (quizzing) boosts classroom learning: A systematic and meta-analytic review. *Psychological Bulletin, 147*(4), 399–435. https://doi.org/10.1037/bul0000309 （PubMed：https://www.pubmed.gov/33683913/）
- Butler, A. C., & Roediger, H. L. (2008). Feedback enhances the positive effects and reduces the negative effects of multiple-choice testing. *Memory & Cognition, 36*(3), 604–616. https://doi.org/10.3758/MC.36.3.604 （PubMed：https://pubmed.ncbi.nlm.nih.gov/18491500/）
- Brunmair, M., & Richter, T. (2019). Similarity matters: A meta-analysis of interleaved learning and its moderators. *Psychological Bulletin, 145*(11), 1029–1052. https://doi.org/10.1037/bul0000209 （PubMed：https://pubmed.ncbi.nlm.nih.gov/31556629/）

### 记忆模型和排程算法

- Settles, B., & Meeder, B. (2016). A trainable spaced repetition model for language learning. *Proceedings of ACL 2016*, 1848–1858. https://aclanthology.org/P16-1174/
- Ye, J., Su, J., & Cao, Y. (2022). A stochastic shortest path algorithm for optimizing spaced repetition scheduling. *Proceedings of KDD 2022*. https://doi.org/10.1145/3534678.3539081 （DOI 已核对）
- SM-2 算法说明：Woźniak, P. A. SuperMemo 的算法文档（方法文档，非同行评审）。单词go 用的是简化版。

### 词汇习得和阅读

- Nation, I. S. P. (2006). How large a vocabulary is needed for reading and listening? *Canadian Modern Language Review, 63*(1), 59–82. https://doi.org/10.3138/cmlr.63.1.59 （作者机构全文：https://www.wgtn.ac.nz/__data/assets/pdf_file/0018/1626120/2006-How-large-a-vocab.pdf）
- Webb, S. (2007). The effects of repetition on vocabulary knowledge. *Applied Linguistics, 28*(1), 46–65. https://doi.org/10.1093/applin/aml048 （DOI 已核对）
- Uchihara, T., Webb, S., & Yanagisawa, A. (2019). The effects of repetition on incidental vocabulary learning: A meta-analysis of correlational studies. *Language Learning, 69*(3), 559–599. https://doi.org/10.1111/lang.12343 （DOI 已核对）
- Nakata, T. (2017). Does repeated practice make perfect? The effects of within-session repeated retrieval on second language vocabulary learning. *Studies in Second Language Acquisition, 39*(4)（2016 年在线发表）. https://www.cambridge.org/core/journals/studies-in-second-language-acquisition/article/does-repeated-practice-make-perfect-the-effects-of-withinsession-repeated-retrieval-on-second-language-vocabulary-learning/F14BA8A576CD2563D14CEA46E35D842E （读了摘要；DOI 未核对）
- Yanagisawa, A., Webb, S., & Uchihara, T. (2020). How do different forms of glossing contribute to L2 vocabulary learning from reading? A meta-regression analysis. *Studies in Second Language Acquisition, 42*(2)（2020 年 1 月在线发表）. https://cambridge.org/core/journals/studies-in-second-language-acquisition/article/how-do-different-forms-of-glossing-contribute-to-l2-vocabulary-learning-from-reading/38124150D59DF3039EE1FF5AE88FE922 （读了摘要；DOI 未核对）

### 词汇量测试

- Meara, P., & Buxton, B. (1987). An alternative to multiple choice vocabulary tests. *Language Testing, 4*(2), 142–154. https://doi.org/10.1177/026553228700400202 （全文：https://www.lextutor.ca/rand/meara_buxton.pdf）

## 5. 隐私和实验规则

- 教研不收集用户数据。需要用到使用数据的研究，先写清必要性、匿名化和最小化、保留期限，交创始人批准，批准前不做。
- 不做影响学习权益的实验：对照组不能被拿走已有功能，不能故意给错误内容。
- 优先用不需要用户数据的方法：代码审读、用纯逻辑做模拟、对公开文献的综述、对内容抽样检查。
- 用户数量、使用数据、实验的具体结果属于敏感运营信息，放私密知识库，这里只写位置。分类见 [../README.md](../README.md) 的「公开和私密」。

## 6. 工具

- [sim/vocab-test-sim.mjs](sim/vocab-test-sim.mjs)：词汇量测试估计精度的模拟。只用 `wordgo/core.js` 和合成数据。仓库根目录运行 `node docs/research/sim/vocab-test-sim.mjs`。
