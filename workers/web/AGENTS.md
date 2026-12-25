# Web 执行器

负责会话、环境感知、快照绑定和操作。运行预算与 L2 反馈判定由[运行时](../../packages/AGENTS.md)管理，显式价格断言在[合成实验](../../experiments/AGENTS.md)中。

[index.ts](index.ts) 的 `createDomSession` 只执行仓库内可信合成 HTML，禁止输入外部 HTML。`createPlaywrightSession` 按需加载浏览器，限制为同源 GET，使用隔离上下文。真实站点仅用于获授权的测试环境，同源 GET 不能保证业务无副作用。

[observe.ts](observe.ts) 的 `capture` 需可序列化到页面内执行。一次观察最多保留 80 个控件、32 个信号，截断时标记 `truncated`。检测到密码或验证码输入时隐藏观察内容。修改映射时检查 [index.test.ts](index.test.ts) 的快照过期、重排、脱敏和序列化用例。
