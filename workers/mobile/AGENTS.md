# 移动端执行器

[index.ts](index.ts) 通过 `createAndroidSession` 实现[共享会话契约](../../contracts/AGENTS.md)。[Android 合成场景](../../experiments/android/index.ts) 注入内存传输，与真机共用 Python 3 标准库解析器 [parse.py](parse.py)。只有仓库内可信实验可注入传输。观察最多输出 80 个入口、32 个页面信号。坐标、原始控件树和输入值不进入轨迹，检测到登录验证时隐藏全页内容。

[adb.ts](adb.ts) 负责本机 adb 设备枚举、进程内独占、前台包检查、读取 UI Automator 树、点击与清理。真机要求指定已授权设备和已在前台的测试应用。仅对明确允许的唯一普通控件执行点击，空白名单只观察。每次操作消耗一次观察并再次校验控件、边界和前台应用。真机禁止自动输入和重置。调用端在 `finally` 关闭会话，计划模式使用 `local`。

本地执行 `pnpm exec tsx --test workers/mobile/*.test.ts experiments/android/*.test.ts`，需要 PATH 中的 `python3`，用模拟 adb 命令和合成控件树验证，不连接设备。真实设备需要另备 Android SDK Platform-Tools，测试只用脱敏应用数据。控件文字仍可能包含业务信息，输出仅保留在本地。
