# MyFirstJourney v1.2 — 规则引擎 / 地图加载 / 离线存档

纯静态 ES5/ES2015 兼容的 vanilla JavaScript（UMD：`require()` 与浏览器 `<script>` 均可，挂到 `window.MFJ`），
无构建工具、无 npm 依赖、无网络请求，可在 `file://` 与 Node 下运行。

## 目录

```
src/
  version.js                版本 / 构建元数据与通用规则参数（RULES_VERSION = "1.2"）
  content/
    map-loader.js           loadMapPackage / validateMapPackage：严格校验 + 双向邻接索引 next[cityId][color]
    packs.js                已知地图包注册表：CN64 / QA-harbor / V7-partial，loadKnown / loadExact
    packs/
      cn64.json             CN64 生产中国地图（candidate，见 docs/MAP-LIMITATIONS.md）
      qa-harbor.json        QA-harbor 测试图（testOnly）
      v7.json               V7-partial 9 城 11 边夹具（testOnly，供规则测试 / 复盘）
  rules/
    engine.js               reduce(state, action, ctx) -> {ok, state, effects} | {ok:false, error, reason}
                            纯函数；选择器：selectPublicView / selectHint / selectRevealGoal / selectCity
    random.js               可注入随机源（种子 / 固定骰面 / 固定牌堆与终点顺序）
    session.js              离线存档：快照校验、保存点、精确地图版本恢复、导入导出、localStorage/内存回退
  review/
    v7-fixture.js           V7 复盘夹具（4 人、模式 A、小雨北京 4 分…）与测试注入
test/
  run-node-tests.js         Node 9+ 测试入口（无外部依赖）
  fixtures/harbor-replay.json  Q47 固定回放
docs/
  MAP-LIMITATIONS.md        地图数据缺口（CN64 坐标/故事/插画等）
```

## 运行测试

```sh
node test/run-node-tests.js     # 打印 PASS/FAIL 与模拟回合数；失败时退出码非 0
```

## 浏览器使用（构建内联）

按顺序加载脚本并把地图 JSON 内联为 `window.MFJ.rawPacks`（键为 mapId）：

```html
<script>window.MFJ = { rawPacks: {} };</script>
<script src="src/version.js"></script>
<script src="src/content/map-loader.js"></script>
<script src="src/rules/random.js"></script>
<script src="src/rules/engine.js"></script>
<script src="src/content/packs.js"></script>
<script src="src/rules/session.js"></script>
<!-- 仅评审/测试环境加载；正式发行包不包含 review/ -->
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

- `MFJ.mapLoader.loadMapPackage(pkg, opts?)`：失败抛出 `MapValidationError`（`errors[]` 含 `package/field/city/color/message`）。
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
- `MFJ.review.createV7ReviewState(map)` / `reviewWithTicketsAndOffers(map, patch)`：仅评审/测试环境（`review: true`）。

规则文档依据：`MFJ-Handoff-1.2/01-Gameplay.md`（G02–G07）、`04-Technical.md`（T01–T07）、`02-UI-Rules.md`（U05.2）、
`05-Acceptance.md`（Q01–Q56）、`06-Map-Notes.md`、`09-Harbor.json`、`10-Harbor-Replay.json`、`05-V7-Cases.json`。
