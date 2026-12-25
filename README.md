# <img src="platform/web/mark.svg" width="34" height="34" alt=""> AI Test Lab

**在本机探索 Web 和 Android 界面，回看每一步操作的证据，独立验证业务断言。**

点击「筛选」时，页面上的广告刚好换了一张图。筛选成功了吗？这个项目用两组可复现的实验，分别回答「操作有没有产生预期反馈」和「业务结果是否正确」。

| 实验 | 如何判断 | 可以看到什么 |
| --- | --- | --- |
| **界面探索（L2）** | 比较操作前后的控件状态、页面跳转和相关内容 | 展开筛选后发现「仅看有货」。如果只有广告变化，记录为「无反馈」 |
| **价格检查** | 搜索 T100，选中黑色规格，提取列表和详情的普通售价，以整数分比较 | 两处报价不一致时保留价差。遇到登录验证或缺少报价时，保留「未判定」 |

内置示例默认使用本地规则，无需 API Key、手机或浏览器驱动。接入模型后，可以让模型从候选控件中选择下一步，也可以用 Chat 助手起草任务、分析运行记录和图片。

## 快速开始

准备 **Node.js 22.13+** 和 **pnpm 10.8.1**。Android 示例和完整测试还需要命令行可用的 `python3`，只用标准库。

```bash
git clone https://github.com/PrettyCH/ai-test-lab.git
cd ai-test-lab
pnpm install --frozen-lockfile
pnpm lab
```

打开 [本机测试工作台](http://127.0.0.1:4317)，首次访问时创建本机账号。工作台只监听回环地址，支持一个账号、一次运行一个任务。端口被占用时可设置 `PORT`。

1. **查看一次操作的证据**。进入「Web 探索」并点击「运行示例」。打开「探索结果」，在「筛选」一行点击「查看证据」，对比操作前后的控件。
2. **复现一次业务失败**。进入「Web 探索 → 实验模板」，运行「T100 · 价格差异」。对照两处报价，再运行「T100 · 同价验证」比较结论。
3. **尝试 Android**。进入「Android 探索」并点击「运行示例」。内置的「野径」用合成控件树模拟路线筛选、广告刷新和登录验证，与真机共用解析器。

## 从命令行复现价差

安装依赖后，可以直接在仓库根目录运行 Web 实验。以下命令使用内存中的合成商店，无需启动工作台。

```bash
pnpm start check --scenario mismatch
```

```text
AI Test Lab  ·  T100 价格检查
  T100-BLACK  列表 ¥299.00  详情 ¥329.00
执行 completed · 目标 achieved · 断言 failed
```

**这次检查会以退出码 `2` 结束。** 流程执行完毕（`completed`），也已取得同一规格的两份可比报价（`achieved`）。详情价高出 30 元，因此一致性断言失败（`failed`）。在自动化脚本里可以用退出码区分断言失败、执行异常和证据不足。

| 命令 | 预期结果 | 退出码 |
| --- | --- | ---: |
| `pnpm demo --trace` | 实时查看选择、动作和反馈。收藏需要登录，删除搜索记录只记入口 | 0 |
| `pnpm demo --scenario noisy` | 点击筛选只触发广告变化，筛选记为无反馈 | 0 |
| `pnpm start check` | 两处均为 ¥299，断言 `passed` | 0 |
| `pnpm start check --scenario mismatch` | ¥299 与 ¥329，断言 `failed` | 2 |
| `pnpm start check --scenario missing` | 缺少可比报价，断言 `inconclusive` | 3 |
| `pnpm start check --scenario blocked` | 需要人工验证，断言 `inconclusive` | 3 |

探索时 `assertionStatus` 为 `not_applicable`，入口数只反映本次观察范围。退出码 `1` 表示参数或执行错误，`3` 也涵盖取消、步数或时间耗尽。用 `pnpm start --help` 查看选项，或加 `--json` 读取结构化结果。

## 接入自己的测试环境

仅使用已获授权、数据已脱敏的隔离环境。**首次运行请留空「允许点击的控件名称」**，先查看观察结果。需要操作时，每行指定一个完整控件名。遇到身份验证时请人工处理，再发起新任务。

| 目标 | 准备 | 操作范围 |
| --- | --- | --- |
| Web 站点 | 使用本机 Chrome，或用 `pnpm exec playwright install chromium` 安装 Chromium | Playwright 使用隔离上下文，限制同源 GET 请求。GET 仍可能改变业务数据 |
| Android 真机 | 安装 Android SDK Platform-Tools，确认 `adb devices` 显示已授权。解锁设备，打开测试应用，在「设备管理」选择设备并填写前台包名 | 仅使用本地规则，沿当前分支探索。点击前复核前台应用和控件，不自动输入或重置 |

### 可选的模型能力

- **工作台** · 在「模型管理」添加兼容 Chat Completions 的服务和模型。可为探索决策、测试人物、任务草稿、运行分析和图片分析分别选模型，查看调用记录与用量。图片分析需要视觉模型，Chat 的分析意见与原始断言分开保存。
- **Web CLI** · 在终端设置 `AI_TEST_ENDPOINT`（完整的 Chat Completions 地址）、`AI_TEST_MODEL` 和可选的 `AI_TEST_API_KEY`，再运行 `pnpm demo --actor model --goal "优先探索筛选"`。工作台独立管理模型配置。
- **数据边界** · 模型决策会把目标、页面标题、候选控件和近期动作发给所选服务。模型只能选择当前候选，不能放宽点击权限或修改比价结论。调用失败时保留错误，连接测试也可能产生费用。

### 记录与隐私

工作台将账号、任务、对话和运行事件保存在 `output/lab.sqlite`。首次保存服务商密钥时生成 `output/model.key`，备份时请妥善保护这两个文件。CLI 在 `output/<runId>/` 下分别写入结果 `result.json` 和逐步事件 `trace.jsonl`。轨迹可能含页面文字，请勿提交或直接公开整个 `output/` 目录。

## 开发与验证

```bash
pnpm typecheck
pnpm test
pnpm build
```

自动化测试使用内存 DOM、合成控件树、模拟 ADB、临时 SQLite 和本机模拟模型端点。真实站点、具体机型和远端模型需要单独验证。

| 代码入口 | 职责 |
| --- | --- |
| [工作台](platform/web/app.tsx) · [本机服务](platform/server/app.ts) · [CLI](packages/cli/index.ts) | 创建任务、管理记录、回放证据和输出结果 |
| [执行内核](packages/runtime/) · [反馈判定](packages/runtime/feedback.ts) | 管理候选入口、步数、超时、回访与停止条件 |
| [共享契约](contracts/) · [Web](workers/web/) · [Android](workers/mobile/) | 统一观察与动作格式，在执行前校验目标 |
| [模型决策](packages/models/) · [Chat 助手](packages/chat/) | 构造受限上下文，校验结构化响应 |
| [合成场景](experiments/) · [比价验证器](experiments/shop/check.ts) | 复现实验，依据当次观察独立判断价格 |

更多设计取舍见[智能体引擎架构与实现逻辑 V2](docs/agent-engine-v2.md)。其中 LangGraph、独立评审器和异步学习仍处于设计讨论阶段。
