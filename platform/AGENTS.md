# 本机测试工作台

根目录执行 `pnpm lab`，默认仅监听 `127.0.0.1:4317`，可通过 `PORT` 调整。每个进程只允许一个运行中的任务，同一个输出目录使用一个工作台进程。

- [web/app.tsx](web/app.tsx) 负责路由与导航。[account.tsx](web/account.tsx) 处理首次设置、登录和退出。[explore.tsx](web/explore.tsx) 将工作台汇总与分端探索分开。无记录时首页引导进入探索。`#web`、`#android` 分别列出该平台的已保存任务、实验模板和运行记录。前端构建入口为 [web/build.mjs](web/build.mjs)。
- [config.tsx](web/config.tsx) 区分保存配置与单次运行。弹窗内按目标保留草稿，修改地址、浏览器、设备或包名时清空原点击名单。[overview.tsx](web/overview.tsx) 分别筛选执行状态和断言结论，列表筛选仅保留在当前页面会话内。[detail.tsx](web/detail.tsx) 通过 [replay.ts](web/replay.ts) 按观察 ID 定位探索和比价证据，仅根据已保存事件回放。
- [server/app.ts](server/app.ts) 使用 Node 内置 `node:sqlite` 打开 `output/lab.sqlite`。仅提供静态构建目录 `dist/client/`。[auth.ts](server/auth.ts) 管理本机单账号和会话，首次创建后关闭初始化入口。设备、任务、运行、回放和取消接口均需登录。退出会撤销当前会话，已启动的任务继续执行。
- [server/tasks.ts](server/tasks.ts) 按平台保存和编辑探索配置。运行时复制任务配置，修改或删除已保存任务不改变历史。执行入口为 [packages/lab](../packages/lab/index.ts)，联查[运行契约](../contracts/lab.ts)和[任务契约](../contracts/tasks.ts)。
- [server/store.ts](server/store.ts) 负责运行摘要、事件序列、结果与中断恢复。[migration.ts](server/migration.ts) 按运行 ID 从旧的 `output/<runId>/lab.json`、`trace.jsonl`、`result.json` 导入历史，保留旧文件，跳过没有工作台清单的 CLI 记录。中断任务不自动重试。
- [web/models.tsx](web/models.tsx) 管理使用者自带的兼容 Chat Completions 服务、模型、场景路由与调用统计。工作台不读取 CLI 模型环境变量。[server/models.ts](server/models.ts) 负责目录及旧数据迁移。同一服务商下的模型共用地址和密钥。[provider-vault.ts](server/provider-vault.ts) 将密钥加密写入 SQLite，首次保存密钥时生成本地 `output/model.key`。备份时妥善保护两者。本机账号共享同一套配置。
- [server/routing.ts](server/routing.ts) 优先使用手选模型，再按场景和默认文本模型解析。图片分析须指定视觉模型。模型失效或调用失败不自动切换。[usage.ts](server/usage.ts) 按场景记录调用结果、耗时、用量和当次单价。连接测试也计入，未知费用不能按零处理。
- [web/chat.tsx](web/chat.tsx) 提供测试人物、任务草稿、运行分析和手动上传图片分析。对话文字与已保存人物由 [server/chat.ts](server/chat.ts) 持久化，上传原图不写入对话。模型接口统一经过登录校验和 [server/ai.ts](server/ai.ts)。只有显式发送消息才会调用 Chat，任务与人物草稿由用户另行确认。分析结论不能覆盖原始运行结果。

外部目标仅用于已授权的测试环境。Android 真机保持目标应用在前台，第一次留空点击名单，只观察。再次运行可选取已观察的普通控件。身份验证需人工完成，再发起新任务。详情与 JSON 包含页面内容，只使用脱敏测试数据。
