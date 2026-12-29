# 界面与 V8 静态画稿的差异记录（v1.2 UI 集成）

对照基准：UI小弟交付 `/Users/siu/.orca/bots/ui/MFJ_V8_Delivery/`（`COMPONENTS.md`、`ASSETS.md`、`DIFFS.md`、`frames/M|H|P-00..21.svg` 共 66 张）与实施手册 1.2（`02-UI-Rules.md`、`03-UI-Design.md`）。

## 1. 已按 V8 实现

| 项目 | 实现位置 |
|---|---|
| 三端画布与分区 M 1440×900（左 1092 = 132/664/104，右 348）、H 1180×820（左 850 = 120/600/100，右 330）、P 768×1024（顶 120/地图 516/玩家 100/回合 288） | `src/ui/app.js` `DEVICES` + `src/ui/style.css` `.stage[data-device=…]` |
| 悬赏三槽固定、空槽显示“已领完”、可点定位/取消 | `renderOffers` |
| 五色票顺序 红蓝黄紫绿、符号 ◆ ● ★ ■ ▲、×N 常驻、零张置灰、已选票序 chip、共/未选/已选计数 | 票夹与规划区 |
| 骰子两枚结果、GO 逐次选色、双 GO 进度 | `go-color` 遮罩 |
| 规划区：点票自动连站、撤回/清空/提示（0→1→2→3→0）/原地结束确认/出发 | 回合区与模态 |
| 提示三级：问方向 / 合法票色 / 高亮合法下一站，不自动移动；B 模式不从个人终点推导 | `renderHint` + `engine.selectHint` |
| B 模式按住查看：先“请其他玩家回避”，满 2 秒显示“我的终点 · <城市>”，松手/移出/取消/失焦/切后台/转屏/换座立即隐藏，连续显示 ≤3 秒、首次按下起 ≤5 秒强制隐藏 | `renderReveal` + `bindRevealEvents` + `controller.reveal*` |
| 到站/领赏/普通到站/获胜/平局反馈；经停不领卡；终局“再来一局 / 回到设置” | `renderArrival` / `renderWon` / `renderDraw` |
| 交接“轮到 X”清空上人规划/提示/位置圈/私密层 | `handoff` 模态 |
| 颜色 token（主色、五色路线、玩家 1–4 色）、苹方/系统字体回退、触控热区 ≥44 CSS px | `src/ui/style.css` |
| 地图：拖动/滚轮/双指缩放（Pointer Events，按两指中点）、不误点城市（移动 >7px 或第二触点取消点击）、放大 ±（×1.25 / ×0.8，适配全图 0.85–4×）、复位、点城市开地理卡 | `onMapPointer*` / `onMapWheel` / `zoomMapBy` |

## 2. 与 V8 画稿的差异 / 未覆盖部分

| 项目 | V8 状态 | 当前实现 | 说明 / 待补 |
|---|---|---|---|
| 64 城正式中国底图（地形、水系、行政线、标签避让、远景/中景/近景） | 未画（`DIFFS.md` 记录） | 数据驱动示意底图：`viewBox` + `background` 底色 + 城市点/五色折线/标签/星标/旗标/棋子；`CN64` 坐标为手调示意坐标 | 待公司经理提供正式地图包（投影/底图/素材），接入只换数据，不改组件 |
| 城市地标插画、悬赏卡插画、城市故事 | 未交付独立资源；仅样例 | QA-harbor / V7 有包内 `stories`/`art` 文本与 `glyph` 字符；CN64 无 `stories`/`art`，悬赏卡画位显示城市名首字字形，城市卡显示“这座城市的故事资料尚未提供…” | 待正式资源包补齐；加载器支持 `requireStoryBodies`/`requireArtEntries` 严格校验 |
| 动效（移动逐段、领奖、补卡、回避倒计时、减少动态效果） | 无动效稿（`DIFFS.md`） | 自定：逐段棋子移动（`controller.MOVE_STEP_MS = 230` ms/段，rAF 驱动，可“跳过动画”）；系统 `prefers-reduced-motion: reduce` 时出发直接到结算 | 待经理补动效依据后复核 |
| 设置页右侧“评审工具”面板、覆盖确认框、平局/落败对话框、错误/恢复提示、加载失败、地图资源缺失等状态 | V8 无对应画面编号（`DIFFS.md` 记录） | 按 1.2 手册 U01/U05/T05/T07 文字实现（覆盖确认“新开一局会覆盖上一局记录？”、评审面板默认折叠） | 不自行增画；如需统一风格待经理决定 |
| 设备档位强制按钮（Mac / iPad 横 / iPad 竖） | 无 | 仅评审面板提供，便于同屏对照三档；正式包按窗口宽高自动判定 | 评审专用 |
| 设置页“开始旅行”文案 | 画稿为“开始新旅程”（U01） | 保留“开始旅行 →”（手册 2.0 与 V7 既有文案）；流程一致 | 文案差异 P2，待 UI 确认 |
| 声音/语音 | 未提供音频 | 无音频，音效默认关闭 | 手册 U05.3 |
| 平板/手机安全区、真机字体栅格化 | 未验证 | 仅 headless Chrome 验证（见 `docs/UI-VERIFY.md`） | 需真机复测 |
| 同城棋子并排不重叠、定位同城玩家 | V8 M-20 示意 | 同城按座位偏移并排；玩家栏点名字定位、再点返回原视野 | 已实现，待真机看触控精度 |

## 3. 实现取舍（代码层）

- 构建为单文件自包含 HTML：脚本、样式、地图 JSON 全部内联；不引用 `frames/` 参考图（评审包检查确认无 `frames/M|H|P-xx.svg` 引用）。
- 地图数据与规则完全分离：规则层 `src/rules/**` 无 DOM/时间/网络访问、无具体地名或城市数硬编码（`test/run-node-tests.js` Q45 与隔离检查验证）；`next[cityId][color]` 邻接索引、`startId` 配置起点，不依赖城市数组首项。
- 评审工具（`src/ui/review-tools.js`、`src/review/v7-fixture.js`、`src/ui/plugin.css`）只在评审构建中内联；主程序通过通用扩展点 `window.MFJ_UI_PLUGIN`（`rngFactory` / `applyFixedTickets` / `afterStart` / `onSetup` / `deviceOverride`）发现，正式构建中该全局对象不存在。
- 存档：`localStorage` 键按 `mfj.v1.save.<mapId>` 隔离（手册 T06 建议 IndexedDB；当前实现为 `localStorage` + 内存回退，`file://` 与 PWA 同源均可用）；快照含 `mapId/mapRevision/rulesVersion/gameId/turnId/revision` 等 T03 字段。
- 无障碍：模态层 `role="dialog" aria-modal="true"`、关键按钮 `aria-label`；B 模式遮蔽期间 `#revealSecret` 文本不含城市名，DOM 安全兜底（`app.js` `updateRevealDom`）在非 shown 状态强制清空含“我的终点”的文本。
