# 跨模块契约

[index.ts](index.ts) 使用 Zod 定义 Web 与 Android 共用的任务、观察、快照动作、模型决策、反馈、事件和运行结果。两端实现 `ExecutionSession`。跳过原因使用 `skipCode`，仅 `permission` 表示控件因未明确允许而被跳过。

[lab.ts](lab.ts) 约束本机工作台四类运行目标、设备摘要和运行详情。Android 真机要求设备、包名、本地规则和当前分支模式。Python 解析器的中间结果仅在[移动端执行器](../workers/mobile/AGENTS.md)内部使用。

[tasks.ts](tasks.ts) 定义已保存的探索任务及 Web、Android 归属。模板、任务和运行记录按相同规则归类，编辑已保存任务时不能切换平台。

[chat.ts](chat.ts) 定义对话、测试人物、任务草稿和图片大小限制。[models.ts](models.ts) 定义服务商、模型能力、场景路由、用量与仅限服务端的调用配置。已保存的模型任务可指定 `modelId` 或跟随探索决策路由，运行时固定实际模型。旧 `env` 引用仅可读取。规则任务不携带模型引用。

调整字段、状态或错误语义时，联查[运行时](../packages/AGENTS.md)、[Web 执行器](../workers/web/AGENTS.md)和[实验](../experiments/AGENTS.md)。L2 探索的断言为 `not_applicable`，显式比价须核对两份证据并以整数分比较。运行完成、目标达成、断言结论和产物齐全分别记录。
