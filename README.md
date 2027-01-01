# Ten Thousand Miles（万里行）v1.2 — 规则引擎 / 通用地图加载 / 离线存档 / 离线 HTML 界面

纯静态 ES5/ES2015 兼容的 vanilla JavaScript（UMD：`require()` 与浏览器 `<script>` 均可，挂到 `window.MFJ`），
无构建工具、无 npm 依赖、无网络请求，可在 `file://` 与 Node 下运行。

- 版本 `1.2.0` · 规则 `1.2` · 构建 `mfj-1.2.0-rule-engine`
- 交付说明与测试入口：**`docs/USAGE.md`**
- 与 V8 画稿的差异：`docs/UI-DIFFS.md`　界面验证记录：`docs/UI-VERIFY.md`　地图数据缺口：`docs/MAP-LIMITATIONS.md`

## 直接打开（离线）

| 包 | 路径 | 说明 |
|---|---|---|
| 正式发行包 | `dist/万里行.html`（= `dist/release/index.html`） | Mac 双击；仅 CN64 正式图；无任何测试入口 |
| 评审包 | `dist/万里行-评审版.html`（= `dist/review/index.html`） | 测试用：设置页右侧“评审工具”折叠面板（固定骰面/手票/牌堆/终点、V7 夹具、QA-harbor、自定义地图 JSON、存档导出导入） |
| iPad 离线安装版（PWA） | `dist/release-pwa/`（index.html + manifest.webmanifest + sw.js + icon-192/512.png） | 放到同源 HTTPS 目录，Safari 打开见“已可离线使用”后添加到主屏幕 |
| GitHub Pages 在线版 | https://michaeldick1776.github.io/ten-thousand-miles/ | 由 `gh-pages` 分支发布（即 `dist/release-pwa` 的内容），iPad Safari 打开后可添加到主屏幕 |
| 构建清单 | `dist/build-manifest.json` | buildId、sha256、gzip、地图包清单、PWA 缓存名 |

## 目录

```
src/
  version.js                版本 / 构建元数据与通用规则参数（RULES_VERSION = "1.2"）
  content/
    map-loader.js           loadMapPackage / validateMapPackage：严格校验 + 双向邻接索引 next[cityId][color]
    packs.js                地图包注册表：CN64 / QA-harbor / V7-partial，loadKnown / loadExact，registerRawPack / removeRawPack
    packs/
      cn64.json             CN64 生产中国地图（candidate，见 docs/MAP-LIMITATIONS.md）
      qa-harbor.json        QA-harbor 晴港测试图（testOnly，来源 09-Harbor.json）
      v7.json               V7-partial 9 城 11 边夹具（testOnly，供规则测试 / 复盘）
    node-providers.js       Node 端读取地图 JSON（不内联进浏览器产物）
  rules/
    engine.js               reduce(state, action, ctx) -> {ok, state, effects} | {ok:false, error, reason}
                            纯函数；选择器：selectPublicView / selectHint / selectRevealGoal / selectCity
    random.js               可注入随机源（种子 / 固定骰面 / 固定牌堆与终点顺序）
    session.js              离线存档：快照校验、保存点、精确地图版本恢复、导入导出、localStorage/内存回退
  ui/
    controller.js           界面状态机：开局/回合/规划/动画/揭示/存档/切图/按档位帧号
    app.js                  界面渲染与事件：设置页、地图（拖动/滚轮/双指缩放/定位）、悬赏栏、玩家栏、票夹、规划区、提示、模态、B 模式按住查看、减少动态效果、PWA 就绪提示
    style.css               三档设备样式（V8 颜色与尺寸）
    plugin.css              评审面板样式（仅评审构建内联）
    review-tools.js         评审工具（仅评审构建内联；正式包不含）
  review/
    v7-fixture.js           V7 复盘夹具（仅评审/测试环境）
test/
  run-node-tests.js         Node 9+ 规则/地图/存档/模拟测试（80 PASS）
  ui-controller-tests.js    controller 测试（19 PASS）
  ui-build-tests.js         构建隔离 + headless Chrome DOM 级测试 + CDP 真实鼠标测试（16 PASS）
  support/map-click-cdp.js  D-1 回归：CDP 真实鼠标单击城市标签/圆点、拖动、触摸（无 npm 依赖）
  fixtures/harbor-replay.json  Q47 固定回放（同 10-Harbor-Replay.json）
tools/
  build.js                  node tools/build.js [--check]：生成/校验 review、release、release-pwa 与 manifest
  screenshots.js            node tools/screenshots.js：用本机 headless Chrome 生成 docs/screenshots/（22 张）
docs/
  USAGE.md                  交付与使用说明：版本、Mac/iPad 打开方式、评审测试入口、Q 用例索引、已知限制
  UI-DIFFS.md               与 V8 静态画稿的差异/待补稿记录
  UI-VERIFY.md              自动化结果、静态检查、截图与真机复测清单
  MAP-LIMITATIONS.md        地图数据缺口（CN64 坐标/故事/插画等）
  screenshots/              22 张界面状态截图（M/H/P 三档）
dist/                       构建产物（见上）
```

## 构建与测试

```sh
node tools/build.js             # 生成 dist/review、dist/release、dist/release-pwa 与 dist/build-manifest.json
node tools/build.js --check     # 只校验产物与源码一致（不重写）
node test/run-node-tests.js     # 规则引擎/地图/存档/模拟：PASS 80 FAIL 0
node test/ui-controller-tests.js # controller：PASS 19 FAIL 0
node test/ui-build-tests.js     # 构建隔离 + headless Chrome DOM 级 + CDP 真实鼠标：PASS 16 FAIL 0
node tools/screenshots.js       # 可选：重新生成 docs/screenshots/（需要本机 Chrome）
```

## 浏览器使用（手工内联）

按顺序加载脚本并把地图 JSON 内联为 `window.MFJ.rawPacks`（键为 mapId）；或直接用 `dist/*.html`（已内联）：

```html
<script>window.MFJ = { rawPacks: {} };</script>
<script src="src/version.js"></script>
<script src="src/content/map-loader.js"></script>
<script src="src/rules/random.js"></script>
<script src="src/rules/engine.js"></script>
<script src="src/content/packs.js"></script>
<script src="src/rules/session.js"></script>
<!-- 仅评审/测试环境加载；正式发行包不包含 review/ 与 review-tools -->
<script src="src/review/v7-fixture.js"></script>
<script>
  MFJ.rawPacks['CN64'] = /* 内联 cn64.json */;
  var map = MFJ.packs.loadKnown('CN64');
  var rng = MFJ.random.createSystemRng();
  var game = MFJ.engine.createGame(map, { players: ['小雨', '爸爸'], mode: 'A', rng: rng });
  var view = MFJ.engine.selectPublicView(game.state, map);
</script>
```

## 核心 API 速查

- `MFJ.mapLoader.loadMapPackage(pkg, opts?)`：失败抛出 `MapValidationError`（`errors[]` 含 `package/field/city/color/message`）；`tryLoadMapPackage` 返回 `{ok, map|errors}`。
- `MFJ.engine.reduce(state, action, ctx)`，`ctx = { map, rng? }`；动作：`START_GAME / ROLL_DICE / CHOOSE_COLOR /
  PICK_COLOR / UNDO / CLEAR / DEPART / PASS / FINISH_ANIMATION / SKIP / NEXT_PLAYER / NEW_GAME`。
  动作可带 `gameId / turnId / revision / phase / activeIndex` 守卫字段，过期即拒绝且无副作用。
- `MFJ.engine.selectPublicView(state, map, { hintLevel?, focusCityId? })`：B 模式剔除 `goalCityId / atGoal`，
  未获胜前绝不泄露；获胜后仅公开赢家终点。
- `MFJ.engine.selectHint(state, map, 0..3, { focusCityId? })`：0 关闭；1 只问方向（不报答案）；2 合法票色；3 合法下一站。
- `MFJ.session.createSession({ storage?, loadMap?, prefix?, allowReview? })`：
  `save(state, map?) / load(mapId) / apply(state, action, ctx) / exportSave / importSave / restoreSnapshot`。
  存档键 `mfj.v1.save.<mapId>`；恢复先按 `mapId + mapRevision` 精确取图，缺包/版本不符返回 `requiredMapId / requiredRevision`，
  原档保留、绝不静默换图。`MOVING` 且已提交的快照恢复为预计算的 `RESULT / WON / DRAW`，不重掷、不重抽。
- `MFJ.controller.create({ review?, storage?, loadMap?, now?, rngFactory?, initialMapId? })`：界面状态机（`boot / newGame / roll / pickColor / chooseColor / undo / clearPlan / depart / tick / skipAnimation / nextPlayer / requestStop / confirmStop / openReveal / revealPressStart / revealRelease / revealTick / closeReveal / exportSave / importSaveText / switchMap / continueSaved / restart / backToSetup` 等）。
- `window.MFJ_UI_PLUGIN`：可选 UI 扩展点（`rngFactory / afterStart / onSetup / deviceOverride`），仅评审包内联 `review-tools.js` 提供；正式包无此对象。
- `MFJ.review.createV7ReviewState(map)` / `reviewWithTicketsAndOffers(map, patch)`：仅评审/测试环境（`review: true`）。

规则文档依据：`MFJ-Handoff-1.2/01-Gameplay.md`（G02–G07）、`04-Technical.md`（T01–T07）、`02-UI-Rules.md`（U05.2）、
`05-Acceptance.md`（Q01–Q56）、`06-Map-Notes.md`、`09-Harbor.json`、`10-Harbor-Replay.json`、`05-V7-Cases.json`。
界面素材依据：`/Users/siu/.orca/bots/ui/MFJ_V8_Delivery/`（`COMPONENTS.md` / `ASSETS.md` / `DIFFS.md` / `frames/`）。
