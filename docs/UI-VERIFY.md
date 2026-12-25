# 界面验证记录（v1.2 离线 HTML UI）

- 构建：`1.2.0` / `mfj-1.2.0-rule-engine` / 规则 `1.2`　生成时间：`2026-12-26`（本机时间）
- 本机环境：macOS 27.0.1，Node v9.1.0，Google Chrome 159.0.8154.113（headless，`--disable-gpu`）
- 约束：无 npm 依赖、无网络请求；所有验证均为本机离线命令 + headless Chrome DOM 驱动。

## 1. 自动化测试结果（本机实跑）

| 命令 | 结果 | 说明 |
|---|---|---|
| `node test/run-node-tests.js` | **PASS 80 / FAIL 0 / TOTAL 80** | 规则引擎、地图加载校验（Q26/Q45/Q53）、Q01–Q19/Q25/Q30/Q33/Q34/Q37–Q44、Q47–Q52、存档导入导出/回退、确定性模拟 |
| `node test/ui-controller-tests.js` | **PASS 19 / FAIL 0** | controller：开局、回合、跳过动画、主动停留、BLOCKED、GO、提示、选错色、城市卡、B 模式揭示（2 秒/3 秒/5 秒/换座）、保存恢复与 MOVING 中断、终局/平局、导入导出、切图、公开视图 |
| `node test/ui-build-tests.js` | **PASS 16 / FAIL 0** | 产物路径、构建标识、Q56 正式/评审隔离、无外链/fetch/eval、manifest、sw.js 缓存名与 5 个资源、PNG 图标、正式包与评审包 file:// 打开、评审包 DOM 级完整一回合、**Q47 晴港固定骰面序列 DOM 回放**、`parseDiceGroups` 纯函数、覆盖确认（同档案两次打开）、`prefers-reduced-motion` 直接结算、**缺陷 D-1 回归：CDP 真实鼠标单击城市标签/圆点打开地理卡（正式包 CN64 + 评审包 QA-harbor 6 城 + V7 夹具成都 + 拖动不误开）** |
| `node tools/build.js --check` | **build check ok**（exit 0） | 只校验产物与源码一致、不重写（`dist/*` 7 个文件 sha256 与 manifest 一致） |
| `node tools/build.js` | build ok：review 323111 B / release 287967 B（gzip 73713 B）/ PWA cache `mfj-1.2.0-a3c05c327f` | 可复现构建 |

最终提示样例（tail）：

```
MyFirstJourney v1.2 rule engine tests (mfj-1.2.0-rule-engine)
PASS: 80  FAIL: 0  TOTAL: 80
========================================

UI controller tests: PASS 19  FAIL 0
========================================
UI build tests: PASS 16  FAIL 0
========================================
```

确定性模拟摘要（`run-node-tests.js` 输出）：QA-harbor 32 局（2/4 人，A/B）回合数 5–26；CN64 18 局全部 WON，回合数 55–481；中途随机保存/恢复（含 MOVING 中断）结果一致。

## 2. 产物静态检查（已执行）

| 检查 | 结果 |
|---|---|
| `dist/release/index.html`、`dist/山河之旅.html`、`dist/release-pwa/index.html`、`sw.js` 中 `http://` / `https://` 出现次数 | 0 / 0 / 0 / 0 |
| 外部 `<script src>` / `<link rel=stylesheet>` | 0 |
| 正式包中出现评审/测试标记（`QA-harbor`、`V7-partial`、`rvDice`、`rvTickets`、`pluginPanel`、`MFJ_REVIEW_TOOLS`、`parseDiceGroups`、`fixedRngFactory`、`injectTickets`、`V7_FIXTURE`、`plugin-panel`、`评审工具`、`测试图` 等） | 0（Q56） |
| 评审包包含（`MFJ_REVIEW_TOOLS`、`QA-harbor`、`V7-partial`、`pluginPanel`、`rvDice` 等） | 有 |
| 单文件 HTML 大小 | 评审 323111 B（gzip 84595 B）；正式 287967 B（gzip 73713 B）；PWA index 288256 B |
| 正式/评审 sha256 | 正式 `a3840fe5…b61ba5a4f`；评审 `7c70a12f…d58834a5a`（与 `dist/build-manifest.json` 一致） |
| 包内规则/界面源码硬编码地名检查 | 通过（Q45：“同一规则代码无需改动即可加载两包”；无 北京/C01/CN64 分支） |

## 3. 界面截图（`docs/screenshots/`，22 张，全部互不相同）

工具：`node tools/screenshots.js`（评审包 `dist/review/index.html` 驱动到指定状态，Chrome headless `--screenshot`）。最终一轮输出 `screenshots: 22 ok, 0 failed`；`md5` 无重复。

| 文件 | 状态 | 文件 | 状态 |
|---|---|---|---|
| `M-01-setup.png` | Mac 设置页（正式外观） | `M-13-won.png` | 获胜结算 |
| `M-01-setup-review-panel.png` | 设置页 + 评审工具面板展开 | `M-14-confirm-stop.png` | 原地结束确认 |
| `M-00-selected.png` | 已选票未聚焦悬赏 | `M-15-wrong-color.png` | 选错色提示 |
| `M-03-go.png` | 双 GO 选色 | `M-16-hint1.png` | 一级提示 |
| `M-04-plan.png` | 规划中 | `M-20-moving.png` | 移动中 |
| `M-05-city.png` | 城市地理卡 | `H-04-plan.png` | iPad 横屏规划 |
| `M-06-blocked.png` | 无法起步 | `H-10-arrival.png` | iPad 横屏到站结算 |
| `M-08-reveal.png` | B 模式遮罩（未按） | `P-04-plan.png` | iPad 竖屏规划 |
| `M-09-reveal-shown.png` | B 模式按住 2 秒后显露“我的终点 · 南京” | `P-10-arrival.png` | iPad 竖屏到站结算 |
| `M-10-arrival.png` | 到站领赏 | `P-13-won.png` | iPad 竖屏获胜 |
| `M-11-handoff.png` | 交接下一位 | | |
| `M-12-hint3.png` | 三级提示（高亮下一站） | | |

说明（headless 截图已知怪癖）：
- Chrome `--screenshot` 模式会在截图前发出 `visibilitychange → hidden`，应用按规则（U02/T05：切后台立即遮盖）调用 `revealRelease()`；因此 `tools/screenshots.js` 的 M-09 场景在 `revealTick()` 得到 shown 状态后把 `app.revealRelease` 临时置为空实现，以保留“显露”画面用于静态对照。该临时处理只在截图页面内生效，不进入任何构建产物；真实应用（`dist/*.html`）的切后台遮盖逻辑未改动，并有 controller 测试覆盖。
- 同理，M-01 评审面板场景通过 `pluginPanel.open = true` 并用 `resize`/`blur` 监听重新打开（应用重绘会重建 `#pluginHost`），仅截图脚本内使用。
- 上表 22 张为静态示意对照；**不代替真机验收**（Q27/Q28/Q32/Q54）。

## 4. 已用 headless Chrome 验证的交互（DOM 级）

- 正式包 `file://` 打开：设置页渲染、无评审工具、标题正确（`test/ui-build-tests.js`）。
- 评审包 `file://` 打开：设置页 + 评审工具面板默认折叠。
- 评审包：固定骰面 + 手票开新局 → 掷骰 → 排票 → 出发 → 跳过 → 结算 → 下一位；QA-harbor Q47 五回合全程回放，断言每回合骰面、余票、悬赏槽、分数、首胜座位与终局槽 `stage, clock, null`。
- 覆盖确认：存在上一局记录时点“开始旅行”弹确认；取消保留上一局，确认才开新局（同浏览器档案两次打开）。
- 减少动态效果：`matchMedia('(prefers-reduced-motion: reduce)')` 为真时出发直接到结算（RESULT/arrival），不播放动画。
- 另行探查（scratch 驱动）：`localStorage['mfj.v1.save.CN64']` 在 `file://` 下可写入；刷新后出现“找到上一局记录 / 继续上一局”；CN64 固定牌堆+骰面 Q47 路径；B 模式按住 2 秒显露与松手隐藏。
- **缺陷 D-1 回归（CDP 真实鼠标，`test/support/map-click-cdp.js`）**：正式包 CN64 单击北京标签 → 地理卡 C01；评审包 QA-harbor 6 城标签（pier/park/books/C01/stage/clock）与灯塔圆点全部 `modal=city`；从城市标签起手拖动 → 平移生效且 `modal=null`，复位后单击仍可开卡；触摸 tap 打开；触摸后仅移动鼠标不开卡、鼠标单击可开卡；V7 夹具单击成都（C05）标签打开，关闭后 `modal=null / PLAN / 手票 22111` 不变。
- PWA Service Worker：本机未启动 HTTPS 本地服务器验证 `navigator.serviceWorker.ready` 与“已可离线使用”浮层；`sw.js` 的缓存名、5 个资源和同源相对路径由构建测试静态检查。

## 5. 需真机复测项（本环境无法覆盖）

| 用例 | 需要验证的内容 | 建议步骤 |
|---|---|---|
| Q27 | Mac Safari 鼠标/触控板平移缩放，iPad 真机单指拖动、双指捏合不误点城市、不改变规划状态 | 打开评审包 → 任选地图 → 规划中缩放/拖动，检查已选票与玩家栏不变；双指缩放结束不触发点城 |
| Q28 | 横竖屏旋转时布局重排、已选/状态/地图关注点保留；B 模式查看时先隐藏再排版 | iPad Safari 转屏（横→竖→横），检查 M/H/P 档位自动切换与地图复位 |
| Q32 | 1440×900、1180×820、768×1024 三档与额外小窗口下三槽/玩家/票夹/按钮位置 | 对照 `docs/screenshots/` 与 V8 画稿；小窗口用浏览器缩放 |
| Q54 | QA-harbor 6 个地点在 Mac/iPad 平移、缩放、旋转、点地标、定位同城玩家 | 评审包切 QA-harbor；点码头/花园/书屋/灯塔/剧场/钟楼开卡，检查悬赏与玩家区 |
| Q29/Q55 | 真机安装后断网冷启动至终局（Mac 单文件双击；iPad 主屏幕 PWA） | 见 `docs/USAGE.md` 第 2、3 节 |
| Q22–Q24 | iPad 触摸长按 2 秒、松手、移出按钮、切后台、转屏、换人时终点即刻隐藏 | 评审包 B 模式（或 CN64 选 B）逐项执行；`revealSecret` 不应含城市名 |
| Q36 | 真机开启“减弱动态效果”后出发直接到结算 | iOS 设置 → 辅助功能 → 动态效果 → 减弱动态效果；Chrome 亦可用 DevTools 模拟 |
| Q20/Q35 | 同城两枚棋子不重叠、定位同城玩家、关闭地理卡后视野与已选票保留 | 用 CN64 或 QA-harbor 构造同城（V7 夹具爸爸/小满同在南京 C10） |

## 6. 结论与限制

- 规则层、controller、构建隔离与评审注入入口已由自动化测试覆盖（80 + 19 + 15 全部通过），产物可复现构建；本机可用评审包完成 Q47 全程回放与覆盖确认、减少动态效果路径。
- 未完成：真机 Safari/iPad 触控与屏幕旋转实测、PWA 在 HTTPS 下的离线安装实测、正式 64 城底图/故事/插画（数据缺口，见 `docs/MAP-LIMITATIONS.md`）。
- 截图仅用于静态对照；真机验收时请按 05-Acceptance 逐项留存证据。
