# dsh-task-eta

[![npm version](https://img.shields.io/npm/v/dsh-task-eta.svg)](https://www.npmjs.com/package/dsh-task-eta) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

DeepSeek Harness（DSH）插件：**点下开始就知道这轮任务大概要多久，到点提醒你回来看看，结束时响铃叫你**。

> 社区自建的第一个 DSH 插件（Skill），由 [Esa-M-JZ](https://github.com/Esa-M-JZ) 开发。配合 [dsh-work-status](https://github.com/xsllo425/dsh-work-status) 一起使用。

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

![任务进行中](docs/start.png)

## English quick start

**DSH Task ETA** is a DeepSeek Harness Desktop plugin, not a generic standalone Agent Skill. It estimates the length of a turn from recent completed turns, displays elapsed/estimated time, supports check-back reminders, and offers a completion chime.

- Latest stable package on npm as checked on 2026-12-31: [dsh-task-eta@0.1.1](https://www.npmjs.com/package/dsh-task-eta/v/0.1.1).
- Release and installable tarball: [v0.1.1 release](https://github.com/Esa-M-JZ/dsh-task-eta/releases/tag/v0.1.1).
- DSH community listing: [Open Plugin Market](https://dshopen.org/plugins/dsh-task-eta/). If a listing still offers v0.1.0, use v0.1.1 from the verified npm package or release: v0.1.1 fixes the older DSH version restriction.

### Install on DSH Desktop

The plugin requires the companion `dsh-work-status` plugin, which supplies the current turn's progress information. Use the DSH Desktop bundled CLI for its desktop profile:

```sh
dsh plugin --profile desktop add dsh-work-status
dsh plugin --profile desktop add dsh-task-eta@0.1.1
```

In your desktop profile's package.json, ensure `dsh.profile.bundles` includes both `dsh-work-status` and `dsh-task-eta`; preserve existing entries. Fully restart DSH so the host-side plugins load. The original installation section below has more details and the local tarball alternative.

### What to expect and how to troubleshoot

| Symptom | First thing to check |
| --- | --- |
| No ETA row appears | Confirm v0.1.1 is installed, both bundles are enabled and `dsh-work-status` supplies its `workStatus` projection. The v0.1.0 engine range could silently skip the plugin on DSH 0.4. |
| No estimate on a new installation | There may not be enough completed-turn history yet. The estimate is a historical median, not a prediction from the current model. |
| No completion sound | The host chime uses Windows system sounds. On other operating systems, use the available visual progress and notification features. |
| No desktop notification | Check that your system permits DSH notifications. |
| Check-back reminder did not ring while DSH was closed | DSH must be running to notify at the scheduled time; the documented catch-up window on reopening is 15 minutes. |

The maintained compatibility range is `>=0.3.0-rc.2` and the maintainer verified DSH 0.4.0-rc.1; that declared range is not evidence that every future DSH version has been tested. Normal history samples contain only duration, step count, and timestamp. The optional history-import script reads local DSH session logs if you explicitly choose to run it.

The source and this documentation remain MIT-licensed.

## 它解决什么问题

DSH 原生只在这轮任务**结束之后**告诉你"用时 2 分 15 秒"；模型思考 / 写代码的过程中，输入框上方只有一行"深度求索中，用时 1 分 16 秒"，既没有进度条，也没有"还要多久"。已有的插件里：

- `dsh-live-task-progress` 只跟踪 DSH 的长时命令 / 等待类 **job**，纯模型思考的轮次没有 job 可画，所以没有进度条；
- `dsh-work-status` 显示"现在第几步、每步做什么、已用多久"，但 README 明确说明**刻意不预测整轮剩余时间**；
- `dsh-progress-notifications` 解决"完成时反复响铃 + 强提醒"。

于是做了这个插件，把缺的那一块补上：**开始即估时 → 进度条 → 定时回看提醒 → 完成响铃/通知**。

## 功能

| 时机 | 你会看到 / 听到 |
| --- | --- |
| 任务一开始（约 1 秒内） | 输入框上方出现 `⏱ 本轮任务  预计约 1 分 44 秒  第 1 步 … 已用 0:02  剩余约 1 分 42 秒`，下面一条进度条，并注明估算是怎么来的（`按本会话近 N 轮中位数估算` / `按跨会话 N 轮中位数估算`） |
| 进行中 | 已用时间、剩余时间、当前第几步、待办清单 `清单 3/7` 每 0.5 秒刷新；超过预计后变为橙色的 `已超预计 0:31` |
| 你要离开时 | 点 `10 分钟后提醒` 或 `30 分钟后提醒`，行内变为 `⏰ 09:58 后提醒我` + `取消提醒`；计时存在浏览器 localStorage，关掉 DSH 再打开仍在 |
| 到点 | 响 30 秒提醒音（`Alarm01.wav`）+ 桌面通知「⏰ 回看提醒时间到了」；行变为 `⏰ 回看提醒到了  任务还在进行  第 5 步  已用 10:02`，并按当前预计给出 `预计还剩约 …` / `已超预计 …`，可点 `再等 10 分钟` 或 `知道了` |
| 任务结束 | 响铃 15 秒（出错/中止 8 秒）+ 桌面通知，并弹出结算横幅：`✅ 本轮任务已完成  用时 43 秒（预计约 1 分 44 秒，快 1 分 1 秒）`，点 `知道了` 关闭并停止响铃 |

![到点提醒](docs/alarm.png)

到点（10 分钟后）实际弹出的回看提醒行 — 显示当前第几步、已用时间、超时多久，并附 `再等 10 分钟` / `知道了`：

![回看提醒到点](docs/fired.png)

![完成结算](docs/done.png)

## 预计用时是怎么算的

不是瞎猜，是**历史中位数**：

1. 优先用当前会话里最近 12 轮已完成任务的耗时中位数（至少 2 轮才采用）；
2. 否则用跨会话历史中位数（`~/.dsh/task-eta/history.json`，至少 3 条才采用）；
3. 再否则用本会话仅有的 1 轮，并标注"未必准确"；
4. 一条历史都没有时显示 `暂无历史预估`，进度条变为流动的不确定态，任务完成后自动记录样本。

每轮成功完成的任务会追加一条 `{ ms, steps, at }` 样本（最多保留 500 条，**不保存任何提示词或对话内容**）。首次安装可以用 `scripts/import-history.mjs` 从 DSH 的历史会话日志里补样本（见下）。

> 估算是统计值，不是精确预测：任务差异大时会偏快或偏慢，界面会如实显示 `已超预计`，不会假装还在剩余时间内。

## 安装

前提：DSH 0.3.0+（已在 DSH 0.4.0-rc.1 上验证），并先装配套插件 **dsh-work-status**（提供 `workStatus` 会话投影；没有它本插件拿不到"第几步 / 是否进行中"，不会显示任何内容）。

```bash
# 1. 装配套插件 dsh-work-status
dsh plugin --profile desktop add dsh-work-status

# 2. 装本插件（已发布到 npm）
dsh plugin --profile desktop add dsh-task-eta
```

> - 上面两条用的是 `dsh plugin` 原生命令（参数转发给 profile 目录里的 pnpm）。`dsh` 不在 PATH 时，用安装目录里的 `resources/runtime/cli/bin/dsh.cmd`。
> - npm 包页面：<https://www.npmjs.com/package/dsh-task-eta>。备用安装方式：`dsh plugin --profile desktop add https://github.com/Esa-M-JZ/dsh-task-eta/releases/download/v0.1.1/dsh-task-eta-0.1.1.tgz`，或把 tgz 下到本地后 `dsh plugin --profile desktop add file:<tgz 路径>`。
> - 本机验证用的是 dsh-work-status 0.17.1；npm 上的 0.12.3 的 `workStatus` 字段（`phase / startedAt / endedAt / turn / step / todos`）与 0.17.1 一致。

3. 编辑 `~/.dsh/profiles/desktop/package.json`，在 `dsh.profile.bundles` 数组里加入 `"dsh-work-status"` 和 `"dsh-task-eta"`（已存在则跳过）：

   ```json
   "bundles": [..., "dsh-work-status", "dsh-task-eta"]
   ```

4. 完全退出并重启 DeepSeek Harness（host 侧插件需要重启才加载）。

安装后在 DSH「插件」页应能看到「任务预计与提醒」，并显示「1 个组件 · 运行中」。

### 从历史会话补样本（可选）

```bash
"$DSH_NODE" scripts/import-history.mjs --max-files 8 --max-turns 120
```

> 注意：DSH 的 `session.v4.jsonl.zstd` 是多帧 zstd 流，系统 Node 22 的 `zstdDecompressSync` 只能解出第一帧；这个脚本必须用 DSH 自带的 Node 24（就是上面那个 `$DSH_NODE`）来跑。

## 兼容性与限制

- **DSH 版本范围**：`engines.dsh` 为 `>=0.3.0-rc.2`（不设上限）。DSH 启动时会按 `engines.dsh` 判断插件是否兼容，不满足就**整个插件静默跳过**（界面不出现、不报错），所以 0.1.0 写的 `^0.3.0-rc.2` 在 DSH 0.4 上一度让插件“消失”；0.1.1 起改为开放下限，DSH 0.4.x / 0.5.x 都不会再被跳过。若未来 DSH 真的改了插件 API，会再发新版适配，而不是靠版本号提前把插件挡掉。

- **响铃仅 Windows**：通过 PowerShell `System.Media.SoundPlayer` 播放系统自带 wav；其他系统上其他功能正常，只是没有声音。
- **到点提醒依赖 DSH 正在运行**：计时存在 localStorage；如果到点时 DSH 是关着的，15 分钟内重新打开会立刻补响一次，超过 15 分钟则静默丢弃（避免几小时后突然响）。
- **桌面通知**：需要系统允许 DSH 发通知；如果之前拒绝过，需要到系统通知设置里给 DSH 打开。
- **必须搭配 dsh-work-status**：本插件只读取它提供的 `workStatus` 投影，不读取提示词、不修改会话数据。

## 开发与测试

```bash
git clone https://github.com/Esa-M-JZ/dsh-task-eta.git
cd dsh-task-eta
npm test        # node --test：估算/格式化/提醒存储共 16 个用例
npm pack        # 生成 dsh-task-eta-0.1.1.tgz
```

结构：

- `index.js` — host 半部：`/api/dsh-task-eta/{stats,record,chime,stop}` 接口、历史样本文件、Windows 响铃；`statsOf` 可被测试直接导入。
- `client.js` — 浏览器半部：`conversation.input.dock` 槽位里的 `TaskEtaDock`（输入框上方那一行）、localStorage 提醒存储、纯函数在 `__test` 上导出供单测。
- `cordis.patch.yml` — 把 `task-eta` 插件插入 DSH bundle。
- `locale/`、`icon.svg` — 插件页显示信息。

## License

MIT © 2026 Esa-M-JZ
