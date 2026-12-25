# 命令行与执行内核

- [lab/index.ts](lab/index.ts) 将[工作台](../platform/AGENTS.md)任务转换为运行配置，选择 Web 或 Android 会话、模型与工作流。工作台和 CLI 共用执行内核，各自负责保存记录。
- [cli/index.ts](cli/index.ts) 解析参数并选择会话、Actor 和工作流。在 `output/<runId>/` 追加 `trace.jsonl`，最后写入 `result.json`。退出码 0 表示正常结束，1 为错误，2 为断言失败，3 为阻塞、预算耗尽或取消。
- [runtime/index.ts](runtime/index.ts) 管理一次运行与收尾。[driver.ts](runtime/driver.ts) 在操作、重置和重放之间共享时长、步数和取消状态。
- [explore.ts](runtime/explore.ts) 管理入口队列和动作范围。默认 `dynamic` 允许回起点，只有可信样例能自动重放路径。`local` 只走当前分支。两种都是程序策略，尚未接入 LangGraph 或模型 Planner。
- [feedback.ts](runtime/feedback.ts) 基于动作前后的目标控件、匹配的导航或新增语义信号判断 L2。入口按页面和控件去重，入口数不能直接当作独立业务功能总数。
- [models/index.ts](models/index.ts) 在 CLI 指定 `--actor model` 或工作台选择模型决策时发送目标、页面标题、候选及近期动作。模型仅可选已有候选、细化未知预期。[completion.ts](models/completion.ts) 负责单次 Chat Completions JSON 请求、图文输入、超时、取消及用量回调。仅 CLI 从 `AI_TEST_ENDPOINT`、`AI_TEST_MODEL` 和可选的 `AI_TEST_API_KEY` 读取配置。工作台运行必须显式传入所选模型配置。
- [chat/index.ts](chat/index.ts) 按任务、测试人物、运行分析或图片分析分别构造上下文，解析模型返回的结构化建议。外部任务草稿不得预选设备或赋予点击权限。运行分析只读取选定运行，引用入口编号和证据步骤，保留原始断言。Android 真机只提供状态、统计与入口编号。

联查[共享契约](../contracts/AGENTS.md)和 [Web 会话](../workers/web/AGENTS.md)。模型或工具失败须保留错误状态，禁止静默改用规则并报告成功。
