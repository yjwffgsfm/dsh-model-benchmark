# 0005 命中率的分母与「没报字段」的语义

## 背景

`usage.inputTokens` 在各家含义不同：OpenAI 系包含命中部分，Anthropic 系只报未命中部分，
命中数单独放在 `usage.cacheReadTokens`。若直接 `hit / inputTokens`，第二类接口会算出
3000% 这种不可能的命中率。

另外，「接口没上报命中字段」和「这次命中 0」是两件事，但两者在数据里都可能表现为 null。

## 决策

- 分母判定用「命中数不可能超过 prompt 总数」这条硬约束：
  `cacheReadTokens > inputTokens` 时，视为「未命中口径」，分母补成
  `inputTokens + cacheReadTokens + cacheWriteTokens`；否则直接用 `inputTokens`。
- 一轮里只要有任何一行报了命中字段，就认定该接口会上报；那么没报的行等价于命中 0。
  整轮都没人报字段时，结论写成「算不出来」，不写成 0。
- 口径定义与实测数字的唯一来源是 `docs/methodology.md`，代码注释只引用它，不复述数值。

## 后果

- 同一段前缀下，冷启动的 prompt 数与重放补出来的 prompt 数会基本一致（可自证）。
- 若将来某家上报口径变成第三种（例如命中数包含写入），需要回到本 ADR 追加新决策，
  而不是就地改判据。
- 面板与汇总都依赖这条规则，回归用例覆盖了「超 100%」与「null 行按 0」两种情形。
