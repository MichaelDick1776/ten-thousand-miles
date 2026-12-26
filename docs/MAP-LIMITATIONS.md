# 地图数据限制与发布缺口（v1.2 规则层交付）

> 本文件对应 T07 / Q31 / Q56 的“发布缺口”记录。规则、事件、加载器与存档代码均与具体地图无关；
> 下列缺口只在**地图数据与资源**层面，不阻塞规则引擎与测试。

## 1. CN64（生产中国地图，`mapId: "CN64"`，`revision: "candidate-2"`）

- **状态标记**：`status: "candidate"`（候选）。路网拓扑来自 `06-China64-Candidate.json`；7C1 起加入 C65 台北（见下），重新通过加载器校验：65 城 / 108 边；红 23、蓝 21、黄 22、紫 21、绿 21；全图连通；最大度数 5；任意两城最短路最长 11 段。
- **坐标（7C1，candidate-2）**：65 城 `position` 为各城行政中心点经纬度（阿里云 DataV 行政区划数据，2026-12-27 在线获取，未与官方原始数据逐点核实），经 WGS84 Albers 等面积圆锥投影（标准纬线 25°N/47°N，中央经线 105°E，纬度原点 0°）后拟合到 `viewBox: 0 0 1000 700`。来源、参数、逐城省界检查与未核实项见 `src/content/geo/cn64-coordinates.json`。未核实或不确定：海东（C46）、台北（C65）；另有 33 城仅有单一在线来源（清单见该文件）。坐标不参与任何移动判定（规则只用邻接表）。
- **路线几何待下一批重算**：`edgeGeometry` 仍是旧示意坐标下的手工折线，端点与新城市位置已不一致，渲染器会按旧折线绘制，直到下一批重算。`test/ui-map-tests.js` 的 A9 端点与残留交叉/压点检查在此期间暂停（`ROUTE_GEOMETRY_PENDING`）。
- **C65 台北（7C1 接入）**：普通城市节点（`artId: city-C65`，分值 3 为候选值，待平衡）。为满足连通性加入两条候选邻接边 C65–C21 福州（红）、C65–C60 泉州（黄），均标注 `status: candidate-pending`，待下一批确定。
- **缺少故事与插画资源**：`cities[].storyId` / `cities[].artId`（如 `C01` / `city-C01`）引用已保留，但**没有**
  `stories` 与 `art` 内容表（未随候选包提供）。加载器允许缺表（候选模式），UI 需在正式资源包补齐后显示；
  正式发行前必须以 `stories` / `art` 全量表再次校验（`loadMapPackage(raw, { requireStoryBodies: true, requireArtEntries: true })`）。
- **分值**：D06 建议使用候选分值做平衡验证；`C01` 北京 0 分且不发卡，其余 64 城各一张（总分 219，含 C65 台北候选分值 3）。正式平衡可能调整。
- **未验证**：Q29/Q32/Q54/Q55/Q56 等真机、截图与发行包打包验证不在本次规则层交付范围。

## 2. QA-harbor（验收测试图，`mapId: "QA-harbor"`，`revision: "test-1"`，`testOnly: true`）

- 来源 `09-Harbor.json`，6 城 7 边（码头 `pier` 起点，`C01` 为灯塔），`scale: "city"`；为对齐 07-QA 与
  `10-Harbor-Replay.json` 的回放顺序，`cities` 数组已规范为 `pier, park, books, C01, stage, clock`
  （起点仍以 `startId: "pier"` 声明，不依赖数组首项）。**仅评审/测试环境加载**，正式发行清单不包含（Q56）。
- 城市、故事、插画均为虚构测试资料。

## 3. V7-partial（V7 复测夹具，`mapId: "V7-partial"`，`revision: "v7-1"`，`testOnly: true`，`status: "testFixture"`）

- 9 城 11 边，取自 `05-V7-Cases.json` 与 `reference/V7.html` 的显示坐标（`viewBox: 0 0 900 440`）；
  名称、编号、分值与 `06-Map-Notes.md` 城市表一致。仅作规则测试与“复盘/Review”夹具，不能当作正式存档地图。
- 夹具中的玩家分数通过 `players[].initialPoints`（仅 `review: true` 快照允许，且正式环境拒绝载入复盘快照）表达；
  只有小雨一回合，其他三人的手票/终点为示例占位。

## 4. 非中文地图

- 加载器与规则支持任意 `scale` 为 `country / region / city` 的地图；Q48–Q50 变体测试证明倒序城市数组、重命名、
  改坐标、改边色、改区域标签与底图均只改数据。新增地图只需注册包数据（`src/content/packs/` + `packs.js` 清单），
  无需改动规则代码。

## 5. 与文档编号的对应

- T05 校验顺序：版本与引用 → 结构/边/颜色/连通/度数/位置/分值/可发卡数量 → 构建邻接索引 `next[cityId][color]`。
- T07 建议数据约定：`version.RULES` 是五色、骰面、人数、悬赏槽数、获胜线等参数的单一来源，地图不改写这些参数。
