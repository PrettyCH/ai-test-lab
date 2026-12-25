# AI Test Lab

独立开发的 Web 与 Android AI 自动化测试项目。已有项目仅用于理解业务和比较设计方案。仓库从空白历史开始，不引入其他项目的内部源码、配置或业务数据。

## 项目导航

本机工作台使用 Node.js 22.13+、TypeScript 和 React。根目录运行 `pnpm install --frozen-lockfile`，然后 `pnpm lab` 启动 [测试工作台](http://127.0.0.1:4317)。内置商店与 Android「野径」均可使用规则执行。Android 控件解析需要 `python3`，连接设备另需 `adb`。保留 Web 命令行入口 `pnpm demo --trace` 和 `pnpm start --help`。

- [命令行与执行内核](packages/AGENTS.md) 管理决策、预算、动作、结果和轨迹。
- [Web 执行器](workers/web/AGENTS.md) 提供合成 DOM 和 Playwright 会话。
- [合成实验](experiments/AGENTS.md) 提供实验页面、预期反馈、显式价格检查与反例。
- [共享契约](contracts/AGENTS.md) 校验任务、观察、动作、决策、结果和事件。
- [平台](platform/AGENTS.md) 管理本机账号、SQLite、分端探索任务、单任务执行与结果回放。首次访问创建唯一账号，工作台提供汇总，Web 和 Android 分开管理任务。Chat 助手可创建测试人物、生成任务草稿、分析运行和图片。模型管理使用本机账号自带的服务，按场景选模型并统计用量，不读取 CLI 模型凭据。
- [移动端执行器](workers/mobile/AGENTS.md) 通过 ADB 连接 Android 设备，复核前台应用与当前控件后执行允许的点击。

本地验证使用 `pnpm typecheck`、`pnpm test` 和 `pnpm build`。测试使用临时数据库、合成数据、内存 DOM、模拟 ADB 和本机模拟模型端点，需要 Python 3。默认不启动真实浏览器，不连接设备、外部目标或真实模型服务。工作台使用 `output/lab.sqlite`，CLI 使用 `output/<runId>/`。禁止提交本地数据库、含页面内容的轨迹、模型凭据或个人数据。

先读目标模块的导航。改动跨模块交互时，联查共享契约、平台和相应执行器，区分流程完成、断言结论和产物是否齐全。

涉及智能体引擎、工作流或跨模块架构时，先读[智能体引擎架构与实现逻辑 V2](docs/agent-engine-v2.md) 的速览和设计结论，再按目录查阅相关章节。该文档区分已定方向、候选方案和待验证问题，实际实现以代码和测试为准。
