# 0007 面板参数基线由宿主下发

## 背景

参数区的初始值原本写在浏览器半侧的 `PANEL_DEFAULTS` 里，与 `core.DEFAULTS` 数值相同。
宿主 Config 另有 `defaultRuns` / `defaultWarmup` / `defaultMaxTokens` / `defaultContextTokens`
四项，合成 `settings.defaults` 后只在请求缺字段时兜底——而面板每次都把全部字段传上去，
所以这四项对面板的实际行为没有影响。

两份常量并存，违反「单一事实来源」：宿主侧改了默认值，面板不跟随，只能靠人记得同步。

## 决策

- 宿主 `/health` 额外下发 `defaults: settings.defaults`，把 `core.DEFAULTS` 与 Config 覆盖后的
  结果合成一份交出去。
- 浏览器半侧在 `apply` 里预取一次，缓存于模块级 `panelDefaults`；面板首帧用它初始化。
  应答未到时用 `PANEL_DEFAULTS` 兜底，挂载后按字段补齐，补齐只覆盖仍等于兜底值的字段——
  用户已经改过的输入不会被覆盖。
- `PANEL_DEFAULTS` 保留为兜底，并由回归脚本逐项比对 `core.DEFAULTS`，漂移即红。

## 后果

- 插件设置里的四项默认值从「摆设」变成真正生效：改了设置，面板打开就是新值。
- 多一次 `/health` 请求（页面加载时一次，结果缓存到页面卸载）。
- 首帧与补齐之间可能出现一次可见的数值切换，仅发生在宿主应答慢于面板打开的少数情况；
  补齐用函数式 `setState` 比较当前值，用户输入不会被回滚。
- 若将来参数项增加，`PANEL_DEFAULTS`、`core.DEFAULTS` 与 Config schema 三处仍需各登记一次，
  前者由回归脚本守住，后两者由 `/health` 的下发路径自然对齐。
