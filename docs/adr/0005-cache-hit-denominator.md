# 0005 命中率的分母与「没报字段」的语义

## 背景

命中率定义为 `cacheReadTokens / prompt token 总数 × 100%`。DSH 的 `TokenUsage` 约定三类输入计数互斥：
`inputTokens` 只含未缓存输入，缓存命中与写入分别记在 `cacheReadTokens` / `cacheWriteTokens`，
完整 prompt token 是三者之和。`inputTokens` 单独既不是完整总数，也不能忽略写入部分。

另外，「接口没上报命中字段」和「这次命中 0」是两件事，两者在数据里都可能表现为 null；
失败的请求行也会带 null，但它不代表命中 0。

## 决策

- prompt 总数按互斥三段相加：`inputTokens + cacheReadTokens + cacheWriteTokens`；
  缺失的可选字段按 0 计，三者都没有报告时为 null。
- 命中率直接用 `cacheReadTokens / promptTokens × 100%`；命中字段为 null 或总数为 0 时算不出来。
- 一轮里只要有任何**成功行**报了命中字段，就认定该接口会上报；之后成功行没报按命中 0 计。
  失败行不参与上报判定、有效命中率、首字中位数与换尾/对照结论。整轮成功重放都没有命中字段时，
  结论写「这个接口没有上报缓存字段，命中率算不出来」；没有成功重放样本时写缺少样本。
- 结果行保留 `uncachedInputTokens` 与 `cacheWriteTokens`，便于从导出的原始字段核对分母拆分。

## 后果

- 冷启动写入、重放命中与未命中输入全部进入分母，命中率不会超过 100%，也不会被低估一半。
- 每一行的分母只由该行 usage 的三段计数得出，不依赖调用顺序或其他行。
- 适配器若改变 TokenUsage 契约，需在宿主层先归一化；本插件只按该契约消费。
  回归覆盖「冷启动写入 + 重放命中」「高命中不超 100%」「成功行缺字段按 0」「失败行不计 0」。
