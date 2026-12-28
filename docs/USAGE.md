# 山河之旅 · MyFirstJourney v1.2 使用与测试交付说明

- **版本**：`1.2.0`　**规则版本**：`1.2`　**构建标识**：`mfj-1.2.0-rule-engine`
- 手册依据：`MFJ-Handoff-1.2`（01-Gameplay / 02-UI-Rules / 04-Technical / 05-Acceptance Q01–Q56 / 07-QA）

## 1. 交付物（打开的包）

| 包 | 路径 | 大小 | 用途 |
|---|---|---:|---|
| 正式发行包（单文件） | `dist/山河之旅.html` | 287967 B | Mac 双击直接打开；发给家庭 |
| 正式发行包（目录版） | `dist/release/index.html` | 287967 B | 与单文件内容一致（字节相同） |
| 评审包（单文件） | `dist/山河之旅-评审版.html` | 323111 B | **测试用**：多出评审工具面板、QA-harbor 晴港、V7-partial 夹具 |
| 评审包（目录版） | `dist/review/index.html` | 323111 B | 与评审单文件字节相同 |
| iPad 同源 HTTPS 离线安装版（PWA） | `dist/release-pwa/`（index.html + manifest.webmanifest + sw.js + icon-192.png + icon-512.png） | 288256 B | iPad 添加到主屏幕后离线使用（基于正式包内容，不含任何测试入口） |
| 构建清单 | `dist/build-manifest.json` | — | buildId、版本、sha256、gzip、包清单、PWA 缓存名 |

- 正式包 sha256：`a3840fe58d01aca8d73d3aab7cadf21dac9e332a9517b09d1ff5525b61ba5a4f`（gzip 73713 B）
- 评审包 sha256：`7c70a12f07e3b4fd7293554cc3fba2e472978dd51fba9c347f58812d58834a5a`（gzip 84595 B）
- PWA 缓存名：`mfj-1.2.0-a3c05c327f`
- 重新构建：`node tools/build.js`；只校验不重写：`node tools/build.js --check`

### 两包差异（Q45 / Q56）

| 项目 | 正式包 `dist/release/*` / `dist/山河之旅.html` | 评审包 `dist/review/*` / `dist/山河之旅-评审版.html` |
|---|---|---|
| 地图数据 | 仅 `CN64`（revision `candidate-3`） | `CN64` + `QA-harbor`（`test-1`）+ `V7-partial`（`v7-1`） |
| 评审工具面板（`#pluginPanel`）、固定骰面/手票/牌堆/终点注入 | **无**（已用 grep 验证 0 处：`MFJ_REVIEW_TOOLS` / `parseDiceGroups` / `rvDice` / `pluginPanel` / `injectTickets` / `QA-harbor` / `V7-partial`） | 有：设置页右侧“评审工具（仅评审版…）”折叠面板，默认折叠 |
| V7 复盘夹具按钮、自定义地图 JSON 装载 | 无 | 有 |
| 存档导出/导入/删除、保存点显示 | 无界面入口（存档仍自动写入 localStorage，刷新后可“继续上一局”） | 有（面板内“存档”区） |
| 脚本/样式 | 全部内联，无外链、无 fetch/XHR/eval | 同左 + `src/review/v7-fixture.js`、`src/ui/review-tools.js`、`src/ui/plugin.css` 内联 |

> 正式包与评审包共用同一份规则与界面源码，仅编译期开关（`window.MFJ_BUILD_REVIEW`）与内联数据不同；换地图不改业务代码（Q45）。

## 2. Mac 双击打开方式

1. 在 Finder 中双击 `dist/山河之旅.html`（正式包）或 `dist/山河之旅-评审版.html`（评审包），用 Chrome / Safari / Edge 打开即可，无需本地服务器。
2. 首次加载后设置页应显示标题“山河之旅 · 单机离线版”与版本行：`版本 v1.2.0 · 规则 1.2 · 构建 mfj-1.2.0-rule-engine`。
3. `file://` 下的存档写入浏览器 `localStorage`（键 `mfj.v1.save.<mapId>`，正式图 `mfj.v1.save.CN64`；测试地图分别为 `mfj.v1.save.QA-harbor`、`mfj.v1.save.V7-partial`）。若浏览器禁止 `file://` 存储，`createSession` 自动回退内存存储：评审面板“上次写入 / 存储”会显示 `memory`（回退提示记录在 `controller.view.savedInfo.warning`，不弹出对话框）；写入主存储失败时界面提示 `存档未写入：…`。内存副本刷新后会丢失，请用评审面板的“导出当前存档 JSON”手动保存。
4. 若要在 `file://` 下手动模拟中断/恢复（Q16、Q33、Q40、Q43、Q51、Q52）：使用评审包 → 评审工具 → 存档 → 导出/导入。
5. 系统开启“减弱动态效果”时，出发后直接到结算（U05.3 / Q36）。

## 3. iPad 离线安装方式（同源 HTTPS PWA）

1. 将 `dist/release-pwa/` 整个目录原样放到 **同一 HTTPS 源的目录** 下（例如 `https/<站点>/mfj/`，5 个文件同级：`index.html`、`manifest.webmanifest`、`sw.js`、`icon-192.png`、`icon-512.png`）。`file://` 或跨文件直接打开不会启用 Service Worker，请用正式单文件 `dist/山河之旅.html` 代替。
2. 用 iPad Safari 打开 `https://<站点>/mfj/index.html`，等待首次缓存完成：页面底部出现 **“已可离线使用”** 提示（`navigator.serviceWorker.ready` 后显示）。
3. 点 Safari 分享 → “添加到主屏幕” → 添加。之后从主屏幕图标启动即为全屏独立应用（`display: standalone`，`orientation: any`）。
4. 断网验证（Q29 / Q55）：打开飞行模式 → 从后台彻底关闭应用 → 从主屏幕冷启动 → 应完整进入设置页并可完成整局；运行期间无任何外网请求（全部脚本、样式、地图数据内联在 `index.html`）。
5. 更新版本：替换同目录全部 5 个文件（`sw.js` 内缓存名会随构建变化）；新版本在全部资源预缓存成功后才启用，失败时仍使用旧版缓存；旧缓存激活时自动清理。**更新不会覆盖旧存档**（存档在浏览器 origin 的 `localStorage`，键含 `mapId`）。
6. 缓存被系统清理时：断网冷启动将无法加载（页面仍可尝试从缓存取 `index.html`；若缓存整包都不存在则显示系统网络错误）→ 联网重新打开一次即可恢复，存档不受影响。
7. 已知限制：iPad 上首次安装需要一次联网 HTTPS 加载；无法在“首次安装”时完全离线（手册 T01 说明需另行评估本地应用包与签名分发）。

## 4. 测试入口（仅评审包可见）

打开 `dist/山河之旅-评审版.html` → 在设置页右侧找到折叠面板 **“评审工具（仅评审版：固定骰面 / 手票 / 测试地图 / 存档注入）”**，点开。面板固定在设置页；进入对局后不再显示（回到设置页或终局“回到设置”后可见）。评审工具只存在于评审包；正式包与 PWA 包中没有任何注入入口（Q56）。

### 4.1 固定骰面（`#rvDice`）

- 格式：每回合一组，**每组恰好 2 个面**，用 `,`（或空格/`，`/`、`）分隔；多回合用 `;` `；` `/` `|` 或换行分隔。
  - 例：`blue,yellow; purple,purple; red,green; purple,purple; blue,yellow`（Q47 晴港五回合）
  - 单组如 `red,red`：每回合都得到同一组（重复）。
  - 面值可用中文或英文：`红/蓝/黄/紫/绿/GO` 或 `red/blue/yellow/purple/green/GO`（也接受 `r/b/y/p/g`）。
- 取用规则：每回合掷骰依次取下一组；**用尽后循环最后一组**；回合之间修改输入，从下一回合起按新序列、从第一组重新开始；输入无效时回退系统随机并在面板下方显示格式错误提示。
- 生效时机：点“开始旅行”（或“再来一局”）开新局时锁定当前输入；整局共用同一固定随机源，恢复存档后的新回合继续按队列消耗。
- GO 处理：`GO,GO` 或 `蓝,GO` 会出现逐次选色界面，按界面选色即视为该次固定结果，不走随机。
- 快捷自检：`红,红` → Q02；`蓝,GO` → Q03；`GO,GO` → Q04；`蓝,GO; 蓝,GO` → Q03+Q04。

### 4.2 固定手票（`#rvTickets`）

- 格式：按 **红、蓝、黄、紫、绿** 顺序的 5 个非负整数：`2,2,1,1,1`；或 `red:2,blue:2,yellow:1,purple:1,green:1`（颜色可写红/蓝/黄/紫/绿或英文，分隔符 `,` 或空格）。
- 生效时机：开新局后立即覆盖 **1 号座位（当前玩家）** 的手票并写存档（保存点 `review-tickets`）；不改变骰面、悬赏、终点。为 0 时无手票。
- 面板提示“已注入固定手票（评审）：2/2/1/1/1”。
- 说明：Q05/Q06/Q07–Q14 的“7 张手票、开局仅红黄”等状态通过此入口 + V7 夹具/固定牌堆构造；一局中途需要改手票时，可导出存档 JSON 修改 `players[i].tickets` 后再导入（导入只做数据校验，不执行脚本）。

### 4.3 固定牌堆 / 终点（`#rvDeck` / `#rvGoals`）

- `#rvDeck`：按顺序写可发卡地点的 `cityId`（空格或逗号分隔）。**先列出的 3 个进入三张公开悬赏槽（从左到右），其余按顺序补牌**；留空 = 按当前地图的可发卡地点随机洗牌。可用“填入当前地图可发卡地点到‘牌堆’”一键填入当前地图全部可发卡地点（CN64 为除起点外的 65 城；QA-harbor 为 `park books C01 stage clock`）。
- `#rvGoals`：按座位顺序的个人终点 `cityId`，例：`C01 stage`（晴港 2 人：小雨=灯塔、爸爸=剧场）；不足人数时其余座位随机（从可发卡地点中抽，且不与已有终点重复）。留空 = 全部随机（与公开牌堆独立抽取，D03）。
- 牌堆必须是**当前地图可发卡地点的一个排列**，否则开新局被拒并给出 `DEAL_INVALID` 原因；终点必须在可发卡地点且互不重复。
- 切换地图时面板自动清空这四项输入（地图专属 ID 不沿用）。

### 4.4 V7 复盘夹具（Q10–Q12）

- 按钮 **“载入 V7 复盘夹具”**：载入 `V7-partial`（9 城 11 边）夹具局面并保存（保存点 `review-v7`）：
  - 4 人 · 家庭公开（A）· 小雨 · 北京（C01）· 4 分 · 个人终点 重庆（C06）
  - 手票 红2 蓝2 黄1 紫1 绿1（7 张）
  - 公开悬赏 西安（C07,2）/ 成都（C10,4）/ 武汉（C11,3）· 补牌 南京（C05,2）
  - 其他三人分数：爸爸 6、妈妈 3、小满 5（仅作为夹具基线，`initialPoints` 仅 `review:true` 快照允许；正式环境拒绝载入此类快照）
- 载入后处于规划阶段（可直接点票排路线并出发；`turn.roll = null`，若要点“掷骰”请改用正式开局或固定骰面）。它等同于 Q05–Q14 的“固定复测输入”。
- 复核记录：`node test/run-node-tests.js` 中 Q05–Q14、Q25、Q34 均据此夹具验证。

### 4.5 测试地图的加载与移除（Q46–Q52、Q54、Q55）

- 面板“地图包”区列出当前包内全部地图：
  - `CN64`（中国候选图，66 城 102 边，revision `candidate-3`，正式）— 仅正式地图，不可移除
  - `QA-harbor`（晴港，6 城 7 边，revision `test-1`，测试包）— 来自 `09-Harbor.json`（已规范城市数组顺序为 `pier, park, books, C01, stage, clock`，起点仍为 `startId: "pier"`）
  - `V7-partial`（9 城 11 边夹具，revision `v7-1`，测试包）
- 点击某地图行的 **“使用”** 切到该地图（只能在设置页/终局后切换；对局中拒绝并提示）。切图后设置页显示地图名、城市数/起点，例如 `晴港 · 6 城 / 从码头出发`。
- 点击测试图行的 **“移除”** 运行时移除该测试包（从内存注册表移除，不修改 HTML 文件）；若要恢复，刷新页面即可（测试图数据是内联的）。**“重置为默认”** 移除全部运行时注册/测试地图并切回 `CN64`。
- **加载 09-Harbor.json / 10-Harbor-Replay.json**：
  - `QA-harbor` 已内联于评审包，**无需再导入 09-Harbor.json**；“使用 QA-harbor”即可。
  - 若要加载自己改过的 09 变体（Q48 倒序/改名/改坐标、Q49 改线色、Q50 设 `region` 换标签/底图、Q52 缺包或版本不符）或 Q53 的异常包：展开“加载自定义地图 JSON（粘贴文本或选择文件）”，把 JSON 粘贴到 `#rvJson`（或 `#rvFile` 选本地 `.json` 文件）→ 点 **“校验并加载”**。
    - 校验通过：注册并立即切换到该地图，设置页提示“已加载自定义地图 <mapId>（<name>，revision <r>）”。
    - 校验失败（Q26/Q53）：在面板下方红色提示逐条列出包名、字段、问题地点/边/颜色（`errors[].message`），**不切换地图、不影响已加载地图与存档**。
  - `10-Harbor-Replay.json` 是 **Q47 的测试数据表**（不是地图包，不能导入地图区）。它给出：玩家 小雨/爸爸、模式 A、终点 `C01 stage`、牌堆 `park books C01 stage clock`、五回合骰面 `blue,yellow / purple,purple / red,green / purple,purple / blue,yellow`，以及预期：三次到站得 3、3、4 分，第 5 回合在灯塔（C01）以 10 分获胜，最终悬赏槽 `stage, clock, null`。评测时把其中骰面/牌堆/终点直接填入 4.1–4.3 三项即可（仓库副本 `test/fixtures/harbor-replay.json` 同内容）。

### 4.6 Q47 晴港固定两人局操作卡（评审包）

1. 评审工具点 **使用 QA-harbor**。
2. 固定输入：骰面 `blue,yellow; purple,purple; red,green; purple,purple; blue,yellow`；牌堆 `park books C01 stage clock`；终点 `C01 stage`；手票留空。
3. 设置：2 人，昵称 小雨 / 爸爸，模式 家庭公开（A）→ 点 **开始旅行 →** 开局后悬赏应为 `park, books, C01`（花园/书屋/灯塔），二人均在码头（pier）、0 分、0 票。
4. 回合 1 小雨：掷骰（蓝、黄）→ 点蓝票 → 出发 → 跳过（或等动画结束）→ 到花园 park，+3 分，余黄票，第一槽补舞台 stage → 点“下一位”。
5. 回合 2 爸爸：掷骰（紫、紫）→ 无法起步（码头无紫线）→ 点“结束回合”（原地停留，余紫 2 张，0 分）→ 下一位。
6. 回合 3 小雨：掷骰（红、绿）→ 点红票 → 出发 → 跳过 → 到书屋 books，6 分，余黄、绿，第二槽补钟楼 clock → 下一位。
7. 回合 4 爸爸：掷骰（紫、紫）→ 停留（余紫 4 张，0 分）→ 下一位。
8. 回合 5 小雨：掷骰（蓝、黄）→ 点蓝票 → 出发 → 跳过 → 到灯塔 C01，6+4=10 分，触发 **获胜**（终点额外得分 0；第三槽已领完 → 空槽显示“已领完/null”），余黄 2、绿 1；终局应显示“再来一局 / 回到设置”。
9. 同一条路径有 DOM 级自动化回放：`node test/ui-build-tests.js` 中用例“评审工具：固定骰面按回合序列取用 —— QA-harbor 晴港 Q47 全程回放（DOM 级）”。

### 4.7 存档导出 / 导入 / 保存点（Q16、Q33、Q40、Q43、Q51、Q52）

- **导出当前存档 JSON**：把当前局面（`MFJ v1.2 存档快照` 文本）写入面板 `#rvSave` 文本框；可 **复制** 或 **下载**（文件名 `mfj-save-<mapId>.json`）。仅在已开局（`state` 存在）时可用。
- **导入存档**：先把 JSON 粘贴/写入 `#rvSave`，点“导入存档”。只按数据解析并严格校验：`schemaVersion`、`mapId`、`mapRevision`、`rulesVersion`、`gameId`、`turnId`、`revision`、`phase`、`mode`、`activeIndex`、`players`（含票数/分数/终点/已领卡）、`offers[3]`（含 null 空槽）、`deck`、`turn`（`startCityId`/`roll`/`goSelections`/`planColors`/`confirmedPath`/`committedTurnId`）、`winner`、`lastSettlement`；校验失败给出中文原因并保留当前存档与对局不变。正式环境会拒绝 `review:true` 夹具快照。
- **删除该地图存档**：移除当前地图的 `localStorage` 记录（不影响其他地图）。
- 自动保存时机（保存点标签显示在面板 `#rvSaveInfo` 的“保存点”与“上次写入”中）：
  - `start` 开局、`roll` 掷骰后、`go` 每次 GO 选色后、`plan` 每排一张票、`plan-undo` 撤回、`plan-clear` 清空、`depart` 出发提交、`pass` 原地结束、`finish` 到站结算完成、`skip` 跳过动画、`handoff` 交接下一位、`new-game` 新局、`review-tickets` 注入固定手票、`review-v7` 载入 V7 夹具。
  - 未提交的规划（`planColors` 每步）也保存，刷新后可恢复到相同路线与余票。
- 刷新/中断恢复：刷新或重新打开页面 → 设置页出现 **“找到上一局记录”** 卡片（摘要：玩家 · 第 N 回合 · 阶段 · 模式）→ 点 **“继续上一局”** 恢复；或点“新开一局”丢弃当前记录后开新局。
  - 若在 **MOVING（已提交出发、动画中）** 中断：恢复后直接进入该次移动的预计算结果（RESULT / WON / DRAW），**不重掷、不重抽、不重复领奖/补卡**（`committedTurnId === turnId`）。
  - 若在双 GO 选到一半中断：恢复后保留已选颜色与剩余 GO 次数，不能重复领票（Q33）。
- 模拟“重启”的两种做法：① 直接刷新页面（F5 / Cmd-R）；② 导出 JSON → 点击“删除该地图存档”或开新局 → 再“导入存档”（或直接把 JSON 写入 `localStorage['mfj.v1.save.<mapId>']` 后刷新）。
- 存储：默认 `localStorage`（键 `mfj.v1.save.<mapId>`，按 `mapId` 隔离，Q51：CN64 的 C01=北京 与 QA-harbor 的 C01=灯塔 各存各的）；不可用或写入失败时回退内存并提示；面板“存储：localStorage/memory”显示当前存储类型。
- 缺图 / 版本不符（Q52）：存档指向的 `mapId` 未注册或 `revision` 不同且无迁移规则时，设置页显示“存档无法恢复：缺少地图包 … / 版本不一致 …（原存档已保留，未切换地图）”；**不会静默切换地图或改读其他版本**；放回正确包/版本后刷新即可继续。

### 4.8 设备档位按钮（评审专用）

面板“构建 / 版本”区的 `Mac 1440×900` / `iPad 横 1180×820` / `iPad 竖 768×1024` 按钮会强制布局档位（`window.MFJ_DEVICE_OVERRIDE`），便于在同一显示器对照三种画布；真实浏览器窗口尺寸仍按 `window.innerWidth/innerHeight` 自动判定档位。

### 4.9 用例入口索引（Q01–Q56 快速对照）

| 用例 | 入口 / 操作 |
|---|---|
| Q01 2/3/4 人开局 | 设置页人数切换；固定输入留空（正式随机）或自定义；开局后核对全员起点、0 分、三悬赏、座位顺序 |
| Q02–Q04 骰面/GO | `#rvDice` 填 `红,红` / `蓝,GO`（随后选紫）/ `GO,GO`（随后连续选绿） |
| Q05–Q14、Q25、Q34 | “载入 V7 复盘夹具”（或 `#rvDice` 序列 + 固定输入） |
| Q15–Q19、Q37–Q44 | 可进入对局走常规界面；需要精确局面时用 `#rvDeck`/`#rvGoals`/`#rvTickets` 或导出的 JSON 构造（`initialPoints` 等夹具字段仅评审快照允许） |
| Q16、Q33、Q43 | 出发/双 GO 后刷新或导出→删除→导入（见 4.7） |
| Q20–Q24、Q27–Q28、Q32、Q35–Q36、Q54 | 真机/浏览器交互；见 `docs/UI-VERIFY.md` 与截图 `docs/screenshots/` |
| Q26、Q53 | “加载自定义地图 JSON”粘贴异常包 → 红色错误提示 |
| Q29、Q55 | 正式包 / PWA 断网冷启动；评审包 QA-harbor 离线（全部内联） |
| Q30 | 固定牌堆只列少量地点 / 常规对局看空槽与 DRAW |
| Q31 | `docs/MAP-LIMITATIONS.md`（发布缺口：坐标/故事/插画） |
| Q45 | 见上方“两包差异”；`node test/run-node-tests.js` Q45 用例 |
| Q46–Q50 | 评审工具“使用 QA-harbor”；Q48–Q50 用自定义 JSON 载入变体；Q47 见 4.6 |
| Q51–Q52 | 见 4.7（双图存档隔离 / 缺图与版本不符） |
| Q56 | 用 `dist/release/index.html` 或 `dist/山河之旅.html` 断网开新局 |

## 5. 已知限制

- **交付范围**：本次为 1.2 规则引擎 + 离线 HTML 界面 + 评审/正式/PWA 三份构建；**正式全国底图（64 城正式投影坐标、远近景、标签避让、城市故事与地标插画）未交付**，当前 `CN64` 是候选拓扑 + 行政中心点经 Albers 投影的坐标（来源与未核实项见 `src/content/geo/cn64-coordinates.json`；路线几何待下一批重算，见 `docs/MAP-LIMITATIONS.md`）。城市卡在 CN64 上显示“这座城市的故事资料尚未提供…”。正式发行前需由公司经理提供正式地图包与资料；两者为数据层替换，不改规则代码。
- **视觉与 V8 静态稿的差异**：见 `docs/UI-DIFFS.md`（数据驱动示意底图、样例插画/占位、动效自定等）。
- **真机未验证**：本环境仅有本机 Chrome headless，未在 Mac Safari 真实鼠标/触控板、iPad Safari 真机横竖屏/双指缩放/主屏幕冷启动上测试（见 `docs/UI-VERIFY.md`“需真机复测项”）。
- **PWA 首次安装需一次联网 HTTPS 加载**；`file://` 下不启用 Service Worker；缓存被清理后需联网恢复一次（存档不受影响）。
- **`file://` 存储**依赖浏览器允许本地文件 `localStorage`；被禁时回退内存并提示，请用评审面板导出/导入 JSON 手动保存。
- **B 模式隐私**：仅 UI 层遮罩/按住机制，不防旁观或设备所有者直接读 `localStorage`（手册 T05 已声明）。
- **CN64 平衡性**：候选分值（C01 北京 0 分不发卡，其余 65 城各一张，总 221，含 C65 台北 3、C66 香港 4、C67 澳门 3、C68 长春 3 候选分值；第二批删珠海 C58 后，第六批加长春 C68）仅用于试算，尚未经真实家庭局调平衡。
- **性能**：`dist/*.html` 单文件约 280–320 KB，无压缩资源；首次打开 `file://` 即时可用。
- **测试地图**：`QA-harbor`、`V7-partial` 均为 `testOnly: true`，正式包与 PWA 包中不存在（Q56 已验证）。
- **评审固定输入**：固定骰面“用尽后循环最后一组”；固定牌堆必须是当前地图可发卡地点的排列；固定终点必须在可发卡地点且互不重复；手票仅注入 1 号座位。
- **无音效/语音**（默认关闭且未提供音频资源）；无远程字体、无网络请求、无分析统计。

## 6. 已修复缺陷

- **D-1（P1，测试小弟 1.2.0 / c8d2083 报告）**：鼠标单击地图城市标签/圆点打不开地理卡。
  - 原因：`svg.setPointerCapture(e.pointerId)` 生效后，随后的 `pointerup` 与 `click` 的 target 被重定向为 `#mapSvg`，`onMapClick` 里 `e.target.closest('[data-city]')` 取不到城市。
  - 修复（`src/ui/app.js`）：`onMapPointerDown` 记录按下时命中的 `[data-city]` 元素与时间（`mapClickCity` / `mapClickCityAt`）；`onMapClick` 在 `e.target` 不是城市时回退到该命中（须为 1.5 秒内同一次按压）；拖动（超过 7px，或双指）会清空记录并抑制随后的 click，不会误开卡。
  - 回归：`test/ui-build-tests.js` 新增 CDP 真实鼠标输入用例（`test/support/map-click-cdp.js`）：正式包 CN64 单击北京标签、统一评审包 QA-harbor 6 城标签 + 灯塔圆点、触摸 tap 后仅移动鼠标不开卡、触摸后鼠标单击、从城市起手拖动平移且不开卡、V7 夹具单击成都标签且关闭后规划/手票不变。
