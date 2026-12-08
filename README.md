# agy-cli-zh

将桌面版 [agy-zh-pack](https://github.com/ncdeng/agy-zh-pack) 的用量监控、费用账本与额度预估能力完整移植到 **Antigravity CLI (`agy`)**，并融合 [CCometixLine](https://github.com/Haleclipse/CCometixLine) v2 的单行自适应排版与双层节奏条设计。

- **零外部依赖**：纯 Node.js ESM（依赖 Node `>= 22.13` 内置 `node:sqlite`）。
- **零侵入只读**：仅通过 `agy` 官方 `statusLine` 接入并只读解析本地对话数据库，不修改 `agy` 二进制，不注入生命周期钩子。
- **桌面版数据互通**：自动读取并与 `~/.gemini/antigravity/plugin_data/agy-zh-pack` 共享在线价格表（`remote/prices.json`）、外观配置（`look.json`）及每日账本（`usage-history.json` / `cost-day.json` / `quota-samples.json`）。

---

## 预览效果

单行自适应（宽屏完整展示，窄屏按优先级两阶段逐级瘦身，绝不折行或叠字）：

```text
✦ Gemini 4 Neon (High) [Auto] │ ◔ 34%·174k │ ≋ 99% 4m │ ⌂ demo-project │ ◆ 3·$5.78      ◉ 今日 $47.78 │ ◷ 7.5s · ▸ 35t/s │ 5h ▀▀▀▀▀ 21% 13:20 │ 7d ▀▀▀▀▀ 46% 周日 ↑18%
```

## 核心特性

### 1. 实时单行自适应状态栏
- **模型与模式**：显示模型名与推理强度、保留原生模式标签（`[Auto]` / `[Plan]` / `[Accept Edits]`）；支持 **Orchestrator 实时执行模型透视**（如 `Orch→Hydro`）以及接口返回模型不一致标黄提醒。
- **上下文与缓存保鲜**：真实上下文总 token（含缓存读/写）+ 压缩次数 `↻N×`；缓存命中率附带 **Prompt Cache 保鲜倒计时**（最后 60 秒变黄提醒，过期标 `冷`）。
- **Swarm / 子代理树算账**：读取 `conversation_summaries.db` 父子对话树，在主行紧凑展示活跃子代理数与子代理合计花费（如 `◆ 3·$5.78`），避免刷屏。
- **双层节奏条（Pace Bar）与额度预估**：用 `▀` 前景色画已用额度、背景色画窗口时间进度，5 格宽直观对比匀速；同时显示重置时间与本周匀速偏离（`↓` 慢于匀速 / `↑` 快于匀速）。
- **零噪音条件徽章**：平时 0 占位，仅在触发时亮起（沙盒/断网、后台任务数、排队消息、`jj:` worktree / Git dirty `*`）。
- **5 套严格统一字形风格 + 单项自定义**：支持 `unicode`（默认几何单宽）/ `nerd` / `emoji` / `ascii` / `none`，可叠加单项 `--icon key=val` 覆盖。
- **8 套配色 + 4 套皮肤 + 自动深浅色**：内置 `cometix` / `catppuccin` / `tokyo-night` / `rose-pine` / `gruvbox` / `nord` / `dracula` / `mono`，支持 `plain` / `bracket` / `pill` / `powerline`（带 WCAG 4.5 自动对比度），默认 `auto` 自动跟随终端 / macOS 深浅色。

### 2. 终端报表 & 本地 Web 看板
- `agy-zh-cli today`：今日花费（桌面 + CLI 合并）、按模型明细与当前额度
- `agy-zh-cli stats [7|30|all]`：每日花费堆叠柱状图与区间模型汇总
- `agy-zh-cli calls [YYYY-MM-DD]`：CLI 每次调用明细 + 缓存未命中多花归因
- `agy-zh-cli tree [convId]`：Swarm / 子代理整棵对话树的分项账单
- `agy-zh-cli speed`：24h 模型生成速度趋势（tok/s）与 7 天基线 / TTFT
- `agy-zh-cli quota`：5h / 7d 额度、匀速偏离、期末预估与提前重置事件
- `agy-zh-cli web`：启动仅监听 `127.0.0.1` 的本地 Web 每日用量看板与可视化外观设置
- `agy-zh-cli sync`：从 `ncdeng/agy-zh-pack` 在线同步最新模型价格表
- `agy-zh-cli preview` / `config`：多宽度预览与自定义外观配置

---

## 安装与接入

需要 Node.js `>= 22.13.0` 与 Antigravity CLI (`agy`)。

```bash
git clone https://github.com/blackrion/agy-cli-zh.git
cd agy-cli-zh

# 1) 打包并安装为 agy 本地插件（排除 .git 与测试目录）
STAGE=$(mktemp -d)/agy-cli-zh
mkdir -p "$STAGE/bin" "$STAGE/hooks" "$STAGE/lib"
cp plugin.json package.json README.md LICENSE "$STAGE/"
cp bin/* "$STAGE/bin/"
cp hooks/* "$STAGE/hooks/"
cp lib/* "$STAGE/lib/"
chmod +x "$STAGE/bin/agy-zh-cli.mjs" "$STAGE/hooks/statusline.sh"
agy plugin validate "$STAGE" && agy plugin install "$STAGE"
rm -rf "$(dirname "$STAGE")"

# 2) （可选）链接全局命令，方便随时运行 agy-zh-cli today / web / tree
ln -sf ~/.gemini/config/plugins/agy-cli-zh/bin/agy-zh-cli.mjs ~/.local/bin/agy-zh-cli
```

在 `agy` 中运行以下命令启用状态栏：
```text
/statusline /bin/sh ~/.gemini/config/plugins/agy-cli-zh/hooks/statusline.sh
```

---

## 常用配置示例

```bash
# 查看多宽度实时预览与当前配置
agy-zh-cli preview

# 一键切换布局预设（single / compact / pill / powerline / two-line）
agy-zh-cli config --preset single
agy-zh-cli config --preset pill

# 切换整套字形风格（unicode / nerd / emoji / ascii / none）
agy-zh-cli config --glyphs unicode
agy-zh-cli config --glyphs nerd
agy-zh-cli config --glyphs emoji

# 单独覆盖某一项图标，或还原
agy-zh-cli config --icon cache=⚡ --icon speed=🚀
agy-zh-cli config --reset-icons

# 切换配色 / 进度条 / 深浅色 / 显示项
agy-zh-cli config --pal tokyo-night --bar pace --mode auto
agy-zh-cli config --show cost --hide path
```

---

## 隐私与安全说明

- 所有对话数据库、账本、缓存和配置均仅在本机读取与存储，不向任何第三方上传对话内容、提示词或个人邮箱。
- Web 看板仅监听 `127.0.0.1` 随机端口，POST 写操作带会话级随机 CSRF Token 校验。
- 仅在手动执行 `agy-zh-cli sync`（或在 Web 看板点击“同步在线价格表”）时，向 jsDelivr / GitHub 拉取公开的模型价格表 JSON 并做严格结构校验。
- 费用为基于公开 API 标准价折算的估算值，仅供参考，并非订阅实际扣费。

## 致谢

- [ncdeng/agy-zh-pack](https://github.com/ncdeng/agy-zh-pack)：定价表、额度分段算法与数据格式设计。
- [Haleclipse/CCometixLine](https://github.com/Haleclipse/CCometixLine)：单行自适应布局、双层 Pace Bar 与多皮肤 WCAG 配色思路。

## License

[MIT](LICENSE)
