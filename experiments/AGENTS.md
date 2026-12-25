# 合成实验

[android/index.ts](android/index.ts) 以合成 UI Automator XML 和内存点击模拟「野径」应用。通过工作台运行 Android 示例，与[设备执行器](../workers/mobile/AGENTS.md)共用解析、定位校验和 L2 判断。刷新推荐仅改变广告，收藏路线触发身份验证，删除足迹应跳过。

[shop/index.ts](shop/index.ts) 提供合成页面及搜索输入与反馈提示。[shop/check.ts](shop/check.ts) 沿首页搜索、目标商品、黑色规格路径采集两份报价并独立验证。判断逻辑只读观察证据，禁止按场景名直接返回结论。

- `pnpm demo --trace` 观察筛选面板新增入口、搜索、规格切换、登录要求和被跳过的敏感入口。
- `pnpm demo --scenario noisy` 的筛选只会改变广告，预期未观察到筛选反馈。
- `pnpm start check` 比较两处黑色普通售价。加上 `--scenario mismatch` 为 299 元对 329 元，预期退出 2。`blocked` 和 `missing` 分别模拟身份验证和证据不足，预期退出 3。

只使用合成数据，验证分支不发送短信。更改样例时联查[运行时](../packages/AGENTS.md)和 [Web 观察](../workers/web/AGENTS.md)。
