/*
 * MyFirstJourney v1.2 — 地图回归测试（第 2 小批）
 * 运行: node test/ui-map-tests.js
 *   A. 纯 Node：三档细节纯函数（src/ui/lod.js）阈值/滞回/数量上限/公开标志
 *   B. 浏览器 DOM 级（本机 headless Chrome + CDP 真实鼠标/滚轮/触摸；无 npm 依赖；MFJ_SKIP_CHROME=1 可跳过）
 * 覆盖：
 *   1. 底图与节点同步平移缩放（普通滚轮只平移；Ctrl+滚轮以光标为锚点缩放；底图/节点/标签/路线同一变换）
 *   2. 拖动结束不误点城市（从城市标签起手拖动不开卡；拖出地图松手后单击仍开卡且不跳动；单击标签开卡 D-1）
 *   3. 双指缩放（捏合以中点为锚点缩放并跟随中点平移；捏合后点城正常）
 *   4. 三档细节与路线编号（global/region/close 与滞回；各档标签/地标数量；全档规划线/顺序编号可见且位于节点之上）
 *   5. 秘密终点不泄露（B 模式玩家栏/回合区/地图 DOM 无 goalCityId/goalCityName/目标城市；赢家仅 WON 后显示；终局面板不泄露未获胜者）
 */
'use strict';

var path = require('path');
var assert = require('assert');
var ROOT = path.join(__dirname, '..');
var lod = require(path.join(ROOT, 'src/ui/lod.js'));
var build = require(path.join(ROOT, 'tools/build.js'));
var passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name); console.log('      ' + (e && e.message ? e.message : e)); if (process.env.STACK) console.log(e.stack); }
}

function assertTrue(cond, msg) { if (!cond) throw new Error(msg); }
function eq(actual, expected, msg) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(msg + '：期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual));
}
function includes(text, sub, msg) {
  if (String(text === null || text === undefined ? '' : text).indexOf(sub) === -1) throw new Error(msg + '：' + JSON.stringify(text) + ' 不含 ' + JSON.stringify(sub));
}
function approx(actual, expected, tol, msg) {
  if (!(Math.abs(actual - expected) <= tol)) throw new Error(msg + '：期望 ' + expected + ' ±' + tol + '，实际 ' + actual);
}

console.log('== A. 三档细节纯函数（Node）');

test('A1 levelFor：CN64 阈值 1.35 / 2.3 / 滞回 0.12；每次最多换一档（大跳分两次）', function () {
  var map = { lod: { regionAt: 1.35, closeAt: 2.3, hysteresis: 0.12 } };
  eq(lod.LEVELS, ['global', 'region', 'close'], '三档顺序');
  eq(lod.levelFor(1.0, 'global', map), 'global', '1.0 全局');
  eq(lod.levelFor(1.46, 'global', map), 'global', '区域阈值+缓冲以内不升档');
  eq(lod.levelFor(1.48, 'global', map), 'region', '超过区域阈值+缓冲升区域档');
  eq(lod.levelFor(1.4, 'region', map), 'region', '区域降档缓冲带内保持');
  eq(lod.levelFor(1.22, 'region', map), 'global', '低于区域阈值−缓冲回全局档');
  eq(lod.levelFor(3.0, 'global', map), 'region', '一步大跳只升一档');
  eq(lod.levelFor(2.41, 'region', map), 'region', '近景阈值+缓冲以内不升档');
  eq(lod.levelFor(2.43, 'region', map), 'close', '超过近景阈值+缓冲升近景档');
  eq(lod.levelFor(2.2, 'close', map), 'close', '近景降档缓冲带内保持');
  eq(lod.levelFor(2.1, 'close', map), 'region', '低于近景阈值−缓冲回区域档');
  eq(lod.levelFor(NaN, 'region', map), 'region', '非法比例保持原档');
  eq(lod.levelFor(1.0, 'bogus', map), 'global', '未知原档按全局档起算');
});

test('A2 各档数量上限：map.labelRules 覆盖默认；缺省回退默认（全局/区域/近景）', function () {
  var cn64 = { labelRules: { maxExtraLabels: { global: 5, region: 20, close: 64 }, maxLandmarks: { region: 0, close: 12 } } };
  eq(lod.maxExtraLabels('global', cn64), 5, 'CN64 全局额外标签上限');
  eq(lod.maxExtraLabels('region', cn64), 20, 'CN64 区域额外标签上限');
  eq(lod.maxExtraLabels('close', cn64), 64, 'CN64 近景额外标签上限');
  eq(lod.maxLandmarks('region', cn64), 0, '区域档不显示地标');
  eq(lod.maxLandmarks('close', cn64), 12, 'CN64 近景地标上限');
  eq(lod.maxExtraLabels('global', {}), 6, '缺省全局额外标签');
  eq(lod.maxExtraLabels('region', {}), 22, '缺省区域额外标签');
  eq(lod.maxExtraLabels('close', {}), 64, '缺省近景额外标签');
  eq(lod.maxLandmarks('close', {}), 14, '缺省近景地标上限');
});

test('A3 labelPriority：只按公开标志加权（当前/悬赏/起点/规划/聚焦），未知秘密字段不参与', function () {
  var map = { labelPriority: { default: { global: 40, region: 40, close: 50 }, boost: { start: 60, offer: 90, current: 80, planned: 70 } } };
  var city = { labelPriority: { global: 30, region: 44, close: 30 } };
  eq(lod.labelPriority(city, 'global', map, {}), 30, '无标志时用城市自身优先级');
  eq(lod.labelPriority(city, 'global', map, { planned: true }), 100, '规划城加权 +70');
  eq(lod.labelPriority(city, 'global', map, { current: true }), 110, '当前城加权 +80');
  eq(lod.labelPriority(city, 'global', map, { offer: true }), 120, '悬赏加权 +90');
  eq(lod.labelPriority(city, 'close', map, {}), 30, '近景档城市自身优先级');
  eq(lod.labelPriority(city, 'close', map, { goal: true, goalCityId: 'C06', goalCityName: '重庆', atGoal: true }), 30, '秘密终点标志不得影响标签优先级');
  eq(lod.labelPriority(null, 'region', map, {}), 40, '缺省按档默认优先级');
});

test('A4 layoutLabels：must 标签优先保留；非 must 超出 maxExtra 被裁掉；全部结果含锚点与矩形', function () {
  var items = [
    { id: 'a', x: 100, y: 100, w: 40, h: 20, priority: 10 },
    { id: 'b', x: 300, y: 100, w: 40, h: 20, priority: 90 },
    { id: 'c', x: 500, y: 100, w: 40, h: 20, priority: 50, must: true },
    { id: 'd', x: 700, y: 100, w: 40, h: 20, priority: 60 }
  ];
  var placed = lod.layoutLabels(items, { maxExtra: 2, bounds: { x0: 0, y0: 0, x1: 1000, y1: 700 } });
  assertTrue(!!placed.c, 'must 标签必须保留');
  assertTrue(!!placed.b && !!placed.d, '高优先级非 must 先保留');
  assertTrue(!placed.a, '低优先级非 must 超出额度被裁');
  ['b', 'c', 'd'].forEach(function (k) {
    var p = placed[k];
    assertTrue(p && p.rect && p.rect.x1 > p.rect.x0 && p.rect.y1 > p.rect.y0, k + ' 应含合法矩形');
    assertTrue(!!p.anchor, k + ' 应含锚点');
  });
});

test('A5 省名显隐：近景档全部隐藏；全局档只显示屏幕面积够大的省；区域档阈值更低', function () {
  eq(lod.regionLabelVisible('close', 1e9), false, '近景档隐藏省名');
  eq(lod.regionLabelVisible('global', 5999), false, '全局档低于面积阈值隐藏');
  eq(lod.regionLabelVisible('global', 6000), true, '全局档达到面积阈值显示');
  eq(lod.regionLabelVisible('region', 1499), false, '区域档低于阈值隐藏');
  eq(lod.regionLabelVisible('region', 1500), true, '区域档达到阈值显示');
  approx(lod.polygonArea([[0, 0], [10, 0], [10, 10], [0, 10]]), 100, 1e-9, '正方形面积（鞋带公式）');
  approx(lod.polygonArea([[0, 0], [10, 0]]), 0, 1e-9, '不足 3 点面积为 0');
});

test('A6 省名避让：高优先级先放；与障碍/已放置标签相交则跳过；越出视口则跳过', function () {
  var placed = lod.placeRegionLabels([
    { id: 'a', x: 50, y: 50, w: 40, h: 20, priority: 10 },
    { id: 'b', x: 55, y: 52, w: 40, h: 20, priority: 5 },
    { id: 'c', x: 200, y: 50, w: 40, h: 20, priority: 1 },
    { id: 'd', x: -5, y: 5, w: 10, h: 10, priority: 99 }
  ], { bounds: { x0: 0, y0: 0, x1: 300, y1: 300 }, obstructions: [{ x0: 190, y0: 40, x1: 210, y1: 60 }] });
  assertTrue(!!placed.a, '高优先级省名应放置');
  assertTrue(!placed.b, '与已放置省名相交应跳过');
  assertTrue(!placed.c, '与障碍相交应跳过');
  assertTrue(!placed.d, '越出视口应跳过');
});

test('A7 CN64 省名数据：每个省名都有对应底图形状；锚点位于该省内部；名称唯一', function () {
  var pack = JSON.parse(require('fs').readFileSync(path.join(ROOT, 'src/content/packs/cn64.json'), 'utf8'));
  var labels = pack.backdrop.regionLabels || [];
  assertTrue(labels.length >= 30, '省名数量应覆盖各省，实际 ' + labels.length);
  var names = {};
  function inside(pt, ring) {
    var c = false;
    for (var i = 0, k = ring.length - 1; i < ring.length; k = i++) {
      var a = ring[i], b = ring[k];
      if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }
  labels.forEach(function (rl) {
    assertTrue(!names[rl.name], '省名重复：' + rl.name);
    names[rl.name] = true;
    var rings = pack.backdrop.shapes.filter(function (sh) { return sh.id === rl.id || sh.id.indexOf(rl.id + '-') === 0; });
    assertTrue(rings.length > 0, '省名 ' + rl.name + ' 缺少底图形状 ' + rl.id);
    assertTrue(rings.some(function (sh) { return inside([rl.x, rl.y], sh.points); }), '省名 ' + rl.name + ' 锚点不在该省内部');
  });
});

test('A8 路线几何纯函数：贝塞尔端点不变；直线不弯；交叉判定；共享端点夹角；弧长中点', function () {
  var RG = require(path.join(ROOT, 'src/ui/route-geometry.js'));
  var P = RG.bezierPath([0, 0], [100, 0], 0, 8);
  eq(P.length, 2, 'bend=0 为直线（两点）');
  var Q = RG.bezierPath([0, 0], [100, 0], 20, 16);
  eq(Q[0], [0, 0], '弯曲路线起点不变');
  eq(Q[Q.length - 1], [100, 0], '弯曲路线终点不变');
  assertTrue(Math.max.apply(null, Q.map(function (q) { return Math.abs(q[1]); })) > 5, '弯曲路线确实偏离直线');
  assertTrue(RG.segmentsCross([0, 0], [10, 10], [0, 10], [10, 0]), '十字交叉应判为相交');
  assertTrue(!RG.segmentsCross([0, 0], [10, 0], [10, 0], [10, 10]), '共享端点不算交叉');
  assertTrue(!RG.segmentsCross([0, 0], [10, 0], [0, 5], [10, 5]), '平行不相交');
  approx(RG.sharedEndAngle([[0, 0], [10, 0]], [[0, 0], [0, 10]], [0, 0]), 90, 1e-6, '共享端点正交夹角 90 度');
  approx(RG.sharedEndAngle([[0, 0], [10, 0]], [[0, 0], [10, 0.01]], [0, 0]), 0.0573, 0.01, '近乎重合的夹角接近 0');
  eq(RG.sharedEndAngle([[0, 0], [10, 0]], [[5, 5], [10, 5]], [0, 0]), null, '不以该节点为端点时返回 null');
  var mid = RG.pathMidpoint([[0, 0], [10, 0], [10, 10]]);
  approx(mid[0], 10, 1e-9, '弧长中点 x'); approx(mid[1], 0, 1e-9, '弧长中点 y');
});

test("A9 CN64 路线显示几何（7D1 验收）：正式边端点与城市坐标精确一致；无孤立/重复路径；路线在视窗内；台北候选直线计入；0 交叉；压点与近平行均为端点结构性", function () {
  var RG = require(path.join(ROOT, "src/ui/route-geometry.js"));
  // 7C2：edgeGeometry 由 tools/route-geometry.js 按真实城市坐标确定性重算（直线起点 + 有界绕行，无随机搜索）。
  // 端点检查恒开启；残留交叉/压点只允许下方 KNOWN_CROSS / KNOWN_DOT 登记的项。
  var pack = JSON.parse(require("fs").readFileSync(path.join(ROOT, "src/content/packs/cn64.json"), "utf8"));
  assertTrue(Array.isArray(pack.edgeGeometry), "cn64.json 缺少 edgeGeometry");
  eq(pack.edgeGeometry.length, pack.edges.filter(function (e) { return e.status !== "candidate-pending"; }).length, "edgeGeometry 条数应等于已定边数（候选边无几何）");
  var pos = {};
  pack.cities.forEach(function (c) { pos[c.id] = c.position; });
  var geo = {};
  pack.edgeGeometry.forEach(function (g) {
    assertTrue(!geo[g.from + "\u0000" + g.to], "edgeGeometry 重复条目 " + g.from + "-" + g.to);
    geo[g.from + "\u0000" + g.to] = g.path;
  });
  pack.edges.forEach(function (e) {
    var P = geo[e.from + "\u0000" + e.to];
    if (e.status === "candidate-pending") return; // 待下一批确定的候选边无显示几何，渲染器退回直线
    assertTrue(P && P.length >= 2, "边 " + e.from + "-" + e.to + " 缺少显示路径");
    eq(P[0], pos[e.from], "边 " + e.from + "-" + e.to + " 起点应为 from 城市坐标");
    eq(P[P.length - 1], pos[e.to], "边 " + e.from + "-" + e.to + " 终点应为 to 城市坐标");
  });
  var formalKeys = {};
  pack.edges.forEach(function (e) { if (e.status !== "candidate-pending") formalKeys[e.from + "\u0000" + e.to] = true; });
  pack.edgeGeometry.forEach(function (g) {
    assertTrue(formalKeys[g.from + "\u0000" + g.to], "edgeGeometry 含非正式边（孤立几何）：" + g.from + "-" + g.to);
  });
  var seen = {};
  pack.edges.forEach(function (e) {
    if (e.status === "candidate-pending") return;
    var key = JSON.stringify(geo[e.from + "\u0000" + e.to]);
    assertTrue(!seen[key], "边 " + e.from + "-" + e.to + " 与其他边路径完全相同");
    seen[key] = true;
  });
  pack.edgeGeometry.forEach(function (g) {
    g.path.forEach(function (p) {
      assertTrue(p[0] >= 0 && p[0] <= pack.viewBox[2] && p[1] >= 0 && p[1] <= pack.viewBox[3], "路线越出视窗：" + g.from + "-" + g.to);
    });
  });

  // 7D1 几何验收（边集改动见 docs/MAP-LIMITATIONS.md 7D1）。
  // 计入绘制的全部直线：正式边的 edgeGeometry 折线 + 台北两条候选边（无几何，渲染器退回城市坐标直线）。
  // 1) 非共享端点交叉必须为 0（本批不再登记 KNOWN_CROSS）。
  // 2) 少于 14 单位的压点必须是结构性的：边 A–B 的折线经过端点 A、B，城市 X 到折线的距离不大于 min(|AX|,|BX|)；
  //    若 min(|AX|,|BX|) >= 14 仍压点，即为可消除压点，测试失败。
  // 3) 少于 6 单位的近平行同样判据（端点间距 < 6 才允许）。
  var DOT_CLEAR = 14, PAR_CLEAR = 6;
  var drawn = pack.edges.map(function (e) {
    var P = geo[e.from + "\u0000" + e.to] || [pos[e.from], pos[e.to]];
    return { from: e.from, to: e.to, path: P, pending: e.status === "candidate-pending" };
  });
  function cityDist(a, b) { return Math.hypot(pos[a][0] - pos[b][0], pos[a][1] - pos[b][1]); }
  var dotHits = 0, dotForced = 0, parHits = 0, parForced = 0, crossHits = 0;
  drawn.forEach(function (A) {
    pack.cities.forEach(function (c) {
      if (c.id === A.from || c.id === A.to) return;
      var d = RG.pointPolylineDistance(c.position, A.path);
      if (d >= DOT_CLEAR) return;
      dotHits++;
      var gap = Math.min(cityDist(A.from, c.id), cityDist(A.to, c.id));
      if (gap < DOT_CLEAR) dotForced++;
      assertTrue(gap < DOT_CLEAR, "可消除压点（端点到该城 >= 14）：" + A.from + "-" + A.to + " 距 " + c.id + " " + d.toFixed(2));
    });
  });
  for (var i = 0; i < drawn.length; i++) for (var j = i + 1; j < drawn.length; j++) {
    var P = drawn[i], Q = drawn[j];
    var shared = [P.from, P.to].some(function (x) { return x === Q.from || x === Q.to; });
    var cr = RG.polylineCrossings(P.path, Q.path);
    if (cr) { crossHits += cr; assertTrue(false, "路线交叉（须为 0）：" + P.from + "-" + P.to + " x " + Q.from + "-" + Q.to + (shared ? "（共享端点）" : "")); }
    if (shared) continue;
    var md = RG.polylineMinDistance(P.path, Q.path);
    if (md >= PAR_CLEAR) continue;
    parHits++;
    var gap2 = Math.min(cityDist(P.from, Q.from), cityDist(P.from, Q.to), cityDist(P.to, Q.from), cityDist(P.to, Q.to));
    if (gap2 < PAR_CLEAR) parForced++;
    assertTrue(gap2 < PAR_CLEAR, "可消除近平行（端点间距 >= 6）：" + P.from + "-" + P.to + " / " + Q.from + "-" + Q.to + " " + md.toFixed(2));
  }
  console.log("      几何验收（含台北候选直线）：交叉 " + crossHits + "；压点<14 共 " + dotHits + " 项，结构性 " + dotForced + "；近平行<6 共 " + parHits + " 对，结构性 " + parForced);
});

// ───────────── B. 浏览器 DOM 级（headless Chrome + CDP 真实输入） ─────────────

test('A10 放大上限：CN64 地图包 zoom.maxRatio = 16（相对全图）；其他地图包与通用默认（界面缺省 8 倍）不变', function () {
  var ml = require(path.join(ROOT, 'src/content/map-loader.js'));
  var fs = require('fs');
  var pack = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/content/packs/cn64.json'), 'utf8'));
  var cn = ml.loadMapPackage(pack);
  assertTrue(cn.zoom && cn.zoom.maxRatio === 16, 'CN64 放大上限应为全图的 16 倍，实际 ' + JSON.stringify(cn.zoom));
  var bare = JSON.parse(JSON.stringify(pack));
  delete bare.zoom;
  eq(ml.loadMapPackage(bare).zoom, null, '未声明 zoom 的地图包应保持 null（通用默认）');
  ['qa-harbor.json', 'v7.json'].forEach(function (f) {
    var other = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/content/packs', f), 'utf8'));
    eq(ml.loadMapPackage(other).zoom, null, f + ' 不得声明放大上限（应保持通用默认）');
  });
  var appSrc = fs.readFileSync(path.join(ROOT, 'src/ui/app.js'), 'utf8');
  includes(appSrc, 'var ratio = (zc && zc.maxRatio) || 8;', '界面通用默认放大倍数应仍为 8');
  includes(appSrc, 'return fitScale() * ratio;', '最大缩放应按全图缩放 × 倍数计算');
});

console.log('\n== B. 浏览器 DOM 级（headless Chrome + CDP）');

var cdp = require(path.join(ROOT, 'test/support/cdp.js'));
var CHROME = process.env.MFJ_CHROME && require('fs').existsSync(process.env.MFJ_CHROME) ? process.env.MFJ_CHROME : cdp.findChrome();
var skipChrome = process.env.MFJ_SKIP_CHROME === '1' || !CHROME;

function checkDomResult(d) {
  assertTrue(!d.__err, 'CDP 驱动异常: ' + d.__err);

  // ── 1) 底图与节点同步平移（正式包 CN64：普通滚轮只平移，不缩放） ──
  var pan = d.pan;
  approx(pan.after.st.scale, pan.before.st.scale, 1e-9, '普通滚轮平移不得改变缩放');
  approx(pan.after.st.tx - pan.before.st.tx, 25, 0.01, '滚轮 deltaX=-25 → 横向平移 +25');
  approx(pan.after.st.ty - pan.before.st.ty, 40, 0.01, '滚轮 deltaY=-40 → 纵向平移 +40');
  eq(pan.after.st.lod, 'global', '平移不换档');
  approx(pan.after.st.attrTx, pan.after.st.tx, 0.01, '#mapViewport transform tx 与 mapState 同步');
  approx(pan.after.st.attrTy, pan.after.st.ty, 0.01, '#mapViewport transform ty 与 mapState 同步');
  approx(pan.after.st.attrScale, pan.after.st.scale, 0.0001, '#mapViewport transform scale 与 mapState 同步');
  ['C28', 'C16'].forEach(function (id) {
    approx(pan.after.dots[id].x - pan.before.dots[id].x, 25, 0.01, '节点 ' + id + ' 随平移横向 +25');
    approx(pan.after.dots[id].y - pan.before.dots[id].y, 40, 0.01, '节点 ' + id + ' 随平移纵向 +40');
    approx(pan.after.dots[id].w, pan.before.dots[id].w, 1e-6, '节点 ' + id + ' 直径不随平移变化');
  });
  var pe = pan.before.edges, qe = pan.after.edges;
  ['C34-C01'].forEach(function (k) {
    approx(qe[k].x - pe[k].x, 25, 0.01, '路线 ' + k + ' 随平移横向 +25');
    approx(qe[k].y - pe[k].y, 40, 0.01, '路线 ' + k + ' 随平移纵向 +40');
  });
  approx(pan.after.backdrop.x - pan.before.backdrop.x, 25, 0.01, '底图随平移横向 +25');
  approx(pan.after.backdrop.y - pan.before.backdrop.y, 40, 0.01, '底图随平移纵向 +40');
  approx(pan.after.backdrop.w, pan.before.backdrop.w, 0.01, '底图尺寸不随平移变化');

  // ── 1b) Ctrl+滚轮：以光标为锚点缩放；底图/节点/路线按同一比例放大 ──
  var z = d.zoom;
  var zb = z.before.st, za = z.after.st, cur = z.cursor, rc = z.before.rect;
  assertTrue(za.scale > zb.scale * 1.3 && za.scale < zb.scale * 1.4, 'Ctrl+滚轮 deltaY=-30 应放大约 1.35 倍，实际 ' + (za.scale / zb.scale));
  approx(za.attrScale, za.scale, 0.0001, '缩放后 #mapViewport transform scale 与 mapState 同步');
  approx(za.attrTx, za.tx, 0.01, '缩放后 transform tx 同步');
  approx(za.attrTy, za.ty, 0.01, '缩放后 transform ty 同步');
  var mapBefore = { x: (cur.x - rc.x - zb.tx) / zb.scale, y: (cur.y - rc.y - zb.ty) / zb.scale };
  var mapAfter = { x: (cur.x - rc.x - za.tx) / za.scale, y: (cur.y - rc.y - za.ty) / za.scale };
  approx((mapAfter.x - mapBefore.x) * za.scale, 0, 0.5, '锚点光标下的地图点横向不漂移（px）');
  approx((mapAfter.y - mapBefore.y) * za.scale, 0, 0.5, '锚点光标下的地图点纵向不漂移（px）');
  var k = za.scale / zb.scale;
  // 城市点/标记为屏幕固定尺寸：缩放后直径保持不变（位置仍随地图移动，由下方坐标断言覆盖）
  ['C28', 'C16'].forEach(function (id) {
    approx(z.after.dots[id].w / z.before.dots[id].w, 1, 0.002, '节点 ' + id + ' 屏幕直径缩放后保持不变');
  });
  approx(z.after.backdrop.w / z.before.backdrop.w, k, 0.002, '底图宽度随缩放比例放大');
  approx(z.after.backdrop.h / z.before.backdrop.h, k, 0.002, '底图高度随缩放比例放大');
  approx(z.after.edges['C34-C01'].w / z.before.edges['C34-C01'].w, k, 0.002, '路线框随缩放比例放大');
  // 节点坐标与 transform 一致（底图 / 节点 / 标签同一视口变换）
  var c28 = z.after.dots.C28;
  var c28Pos = JSON.parse(require('fs').readFileSync(path.join(ROOT, 'src/content/packs/cn64.json'), 'utf8')).cities.filter(function (c) { return c.id === 'C28'; })[0].position;
  var expX = rc.x + za.tx + c28Pos[0] * za.scale, expY = rc.y + za.ty + c28Pos[1] * za.scale;
  approx(c28.x - expX, 0, 0.6, '放大后节点 C28 坐标 = 视口变换(包内 C28 位置)');
  approx(c28.y - expY, 0, 0.6, '放大后节点 C28 坐标 = 视口变换(包内 C28 位置)');

  // ── 4) 正式包 CN64 三档细节 ──
  var L = {};
  d.lod.forEach(function (s) { L[s.tag] = s; });
  eq(L.fit.level, 'global', '适配全图 = 全局档');
  eq(L.fit.chip, '全局档', '档位徽标文案');
  eq(L.fit.dataLevel, 'global', '#mapSvg data-level 同步');
  eq(L.fit.dots, 66, '全图节点 66（7D1 含香港 C66、澳门 C67；第二批删珠海 C58 后为 66）');
  eq(L.fit.edges, 107, '全图路线 107（第二批删珠海后；含台北两条候选直线）');
  assertTrue(L.fit.backdrop >= 3, 'CN64 底图形状存在');
  eq(L.fit.landmarks, 0, '全局档不显示近景地标');
  eq(L.fit.edgeOpacity, '0.34', '全局档路网淡化');
  eq(L['zoom1.3'].level, 'global', '1.3 倍仍在全局档（阈值+缓冲 1.47）');
  eq(L['region1.6'].level, 'region', '1.6 倍进入区域档');
  eq(L['region1.6'].chip, '区域档', '区域档徽标');
  eq(L['region1.6'].dataLevel, 'region', '区域档 data-level');
  eq(L['region1.6'].landmarks, 0, '区域档不显示地标');
  eq(L['region1.6'].edgeOpacity, '0.72', '区域档路网加深');
  assertTrue(L['region1.6'].labels > L.fit.labels, '区域档标签数应多于全局档（实际 ' + L['region1.6'].labels + ' vs ' + L.fit.labels + '）');
  assertTrue(L['region1.6'].labels <= 66, '区域档标签不超过城市总数');
  assertTrue(L['region1.6'].forks > 0, '区域档显示分岔节点');
  eq(L.close.level, 'close', '2.56 倍进入近景档');
  eq(L.close.chip, '近景档', '近景档徽标');
  eq(L.close.dataLevel, 'close', '近景档 data-level');
  assertTrue(L.close.landmarks > 0, '近景档显示地标');
  assertTrue(L.close.landmarks <= 12, '近景档地标不超过 maxLandmarks(12)，实际 ' + L.close.landmarks);
  // 香港 C66、澳门 C67 的正式 Logo 已接入（src/assets/city-logos）；近景不再有回退占位，回退占位数应为 0。
  eq(L.close.placeholders, 0, 'C01–C67（不含已删除的 C58）均有正式城市 Logo；近景回退占位数为 0');
  eq(L.close.assets, L.close.landmarks - L.close.placeholders, '近景地标中正式城市 Logo 数 = 地标数 − 回退占位数（来自 city-logos 清单）');
  eq(L.close.edgeOpacity, '0.95', '近景档路网清晰');
  assertTrue(L.close.labels >= 1 && L.close.labels <= 66, '近景档显示视口内城市名（实际 ' + L.close.labels + '，不超过 66）');
  eq(L.close4.level, 'close', '最大缩放仍为近景档');
  assertTrue(L.close4.landmarks > 0 && L.close4.landmarks <= 12, '最大缩放近景档地标仍受上限约束');
  eq(L.close4.dots, 66, '三档都保留全部 66 节点（点层不裁）');
  eq(L.close4.edges, 107, '三档都保留完整 107 路线');
  assertTrue(L.fit.provinceLabels >= 1, '全局档显示大省名称（实际 ' + L.fit.provinceLabels + '）');
  assertTrue(L['region1.6'].provinceLabels > L.fit.provinceLabels, '区域档省名多于全局档（实际 ' + L['region1.6'].provinceLabels + ' vs ' + L.fit.provinceLabels + '）');
  eq(L.close.provinceLabels, 0, '近景档隐藏省名（避免遮挡城市点与路线）');
  eq(L.close4.provinceLabels, 0, '最大缩放近景档仍隐藏省名');
  // ── 4c) 城市名：各档不重叠；区域/近景档视口内城市名可读（不被 LOD 或避让误丢）──
  ['fit', 'zoom1.3', 'region1.6', 'close', 'close4'].forEach(function (k) {
    eq(L[k].labelOverlaps, 0, '城市名与城市点/他名/规划编号/省名互不重叠（' + k + '）: ' + JSON.stringify(L[k].labelOverlapList));
  });
  ['region1.6', 'close', 'close4'].forEach(function (k) {
    var need = Math.max(1, Math.floor(L[k].cityDotsInView * 0.5));
    assertTrue(L[k].cityLabelsInView >= need, k + ' 档视口内城市名应可读（名 ' + L[k].cityLabelsInView + ' / 点 ' + L[k].cityDotsInView + '）');
  });

  // ── 4b) 滞回（通过真实缩放函数驱动） ──
  var H = d.hysteresis;
  eq(H.fit, 'global', '复位 = 全局档');
  eq(H.at1_46, 'global', '1.46 在区域缓冲带内不升档');
  eq(H.at1_48, 'region', '1.48 升区域档');
  eq(H.at1_4, 'region', '1.4 在缓冲带内保持区域档');
  eq(H.at1_22, 'global', '1.22 回全局档');
  eq(H.jump3, 'region', '一步放大到 3 倍只升一档（先到区域）');
  eq(H.at2_41, 'region', '2.41 在近景缓冲带内不升档');
  eq(H.at2_43, 'close', '2.43 升近景档');
  eq(H.at2_2, 'close', '2.2 在缓冲带内保持近景档');
  eq(H.at2_1, 'region', '2.1 回区域档');
  eq(H.resetFromRegionOnce, 'global', '区域档复位到 1 倍 → 只降一档回全局档');

  // ── 4c) 三档规划线 / 路线顺序编号（V7：蓝→红 两段） ──
  eq(d.v7Phase, 'PLAN', 'V7 夹具进入规划阶段');
  ['global', 'region', 'close'].forEach(function (lv) {
    var o = d.plan[lv];
    eq(o.level, lv, lv + ' 档位');
    eq(o.dataLevel, lv, lv + ' data-level');
    eq(o.planSteps, 2, lv + ' 档规划编号数 = 2');
    eq(o.planSegs, 2, lv + ' 档规划线段数 = 2');
    eq(o.path, ['C01', 'C25', 'C07'], lv + ' 档规划路径');
    eq(o.colors, ['blue', 'red'], lv + ' 档规划颜色');
    eq(o.steps.map(function (s) { return s.text; }), ['1', '2'], lv + ' 档编号文本按顺序 1、2');
    o.steps.forEach(function (s) {
      assertTrue(s.inView, lv + ' 档规划编号 ' + s.step + ' 应位于视口内');
      assertTrue(s.w > 16 && s.w < 30, lv + ' 档规划编号屏幕大小恒定（实际 ' + s.w + ' px）');
      assertTrue(s.h > 16 && s.h < 30, lv + ' 档规划编号屏幕高度恒定（实际 ' + s.h + ' px）');
    });
    eq(o.segs.map(function (s) { return s.step; }), ['1', '2'], lv + ' 档规划线段顺序');
    eq(o.segs.map(function (s) { return s.color; }), ['blue', 'red'], lv + ' 档规划线段颜色按票序');
    var iEdge = o.order[1], iPiece = o.order[8], iPlan = o.order[9], iSpot = o.order[10];
    assertTrue(iEdge >= 0 && iPiece >= 0 && iPlan >= 0 && iSpot >= 0, lv + ' 档图层齐全');
    assertTrue(iPlan > iPiece && iPlan > iEdge, lv + ' 档规划线位于路网与棋子之上');
    assertTrue(iPlan < iSpot, lv + ' 档规划线位于点击热区之下（不挡点城）');
  });

  // ── 2) 拖动结束不误点城市（真实鼠标） ──
  eq(d.clickBeforeDrag.modal, 'city', '拖动前单击成都标签打开地理卡');
  eq(d.clickBeforeDrag.card, 'C05', '拖动前单击成都标签 → C05');
  eq(d.dragFromLabel.modal, null, '从城市标签起手拖动不得打开地理卡');
  eq(d.dragFromLabel.card, null, '从城市标签起手拖动不得打开地理卡');
  approx(d.dragFromLabel.after.tx - d.dragFromLabel.before.tx, 70, 1.5, '从成都标签拖动 (70,26) → 横向平移约 70');
  approx(d.dragFromLabel.after.ty - d.dragFromLabel.before.ty, 26, 1.5, '从成都标签拖动 (70,26) → 纵向平移约 26');
  eq(d.clickAfterDrag.modal, 'city', '拖动后单击同一标签仍能打开地理卡');
  eq(d.clickAfterDrag.card, 'C05', '拖动后单击成都标签 → C05');
  eq(d.dragOut.modal, null, '拖到地图外（玩家栏上方）松手不得误开城市卡');
  assertTrue(Math.abs(d.dragOut.after.tx - d.dragOut.before.tx) > 5 || Math.abs(d.dragOut.after.ty - d.dragOut.before.ty) > 5, '拖出地图仍应有平移');
  eq(d.clickAfterDragOut.modal, 'city', '拖出地图松手后单击城市标签正常开卡');
  eq(d.clickAfterDragOut.card, 'C25', '拖出地图松手后单击太原标签 → C25');
  approx(d.clickAfterDragOut.after.tx, d.clickAfterDragOut.before.tx, 0.01, '拖出地图后的单击不得引起平移跳动（tx）');
  approx(d.clickAfterDragOut.after.ty, d.clickAfterDragOut.before.ty, 0.01, '拖出地图后的单击不得引起平移跳动（ty）');
  eq(d.dragEmptyEnd.modal, null, '拖动松手在空地图处（无 click 或补发 click）不得开卡');

  // ── 3) 双指捏合（QA-harbor 触摸）：以中点为锚点缩放并跟随中点平移；捏合后点城正常 ──
  var pi = d.pinch;
  approx(pi.s0.scale, 1.092, 0.01, 'QA-harbor 初始适配缩放');
  eq(pi.s0.lod, 'global', '初始全局档');
  var mid0 = pi.spread.mapAtMid;
  assertTrue(pi.spread.st.scale > pi.s0.scale * 1.9 && pi.spread.st.scale < pi.s0.scale * 2.1, '两指间距 80→160 应放大约 2 倍，实际 ' + (pi.spread.st.scale / pi.s0.scale));
  eq(pi.spread.st.lod, 'region', '捏合放大后进入区域档');
  approx(pi.spread.mapAtMid.x, 480, 0.5, '捏合以两指中点为锚点：中点下地图点 x 不漂移');
  approx(pi.spread.mapAtMid.y, 240, 0.5, '捏合以两指中点为锚点：中点下地图点 y 不漂移');
  approx(pi.midmove.mapAtMid.x, mid0.x, 0.5, '中点移动 (+25,-10) 后地图点跟随中点（x）');
  approx(pi.midmove.mapAtMid.y, mid0.y, 0.5, '中点移动 (+25,-10) 后地图点跟随中点（y）');
  approx(pi.midmove.st.tx - pi.spread.st.tx, 25, 0.5, '捏合跟随中点平移 tx +25');
  approx(pi.midmove.st.ty - pi.spread.st.ty, -10, 0.5, '捏合跟随中点平移 ty -10');
  approx(pi.midmove.st.scale, pi.spread.st.scale, 1e-6, '仅平移中点不改变缩放');
  approx(pi.end.st.tx, pi.midmove.st.tx, 0.01, '松手后视野保持');
  approx(pi.end.st.ty, pi.midmove.st.ty, 0.01, '松手后视野保持');
  assertTrue(!!d.pinchTarget, '捏合后视口内应有可点标签');
  eq(d.tapAfterPinch.modal, 'city', '捏合后单击（tap）城市正常打开地理卡');
  eq(d.tapAfterPinch.card, d.pinchTarget.id, '捏合后 tap 打开被点的城市（' + d.pinchTarget.id + '）');

  // ── 5) B 模式秘密终点不泄露（QA-harbor 全流程 + CN64 正式包起步） ──
  var rb = d.releaseB;
  eq(rb.mode, 'B', '正式包 B 模式开局');
  eq(rb.phase, 'ROLL', '正式包 B 模式起步阶段');
  assertTrue(rb.goalNames.length === 4 && rb.goalNames.every(function (n) { return n && n.length > 0; }), 'CN64 四人各有个人终点');
  rb.where.forEach(function (w) {
    assertTrue(w.indexOf('终点保密') !== -1, '正式包 B 模式玩家栏应显示“终点保密”：' + w);
    rb.goalNames.forEach(function (n) { assertTrue(w.indexOf(n) === -1, '玩家栏不得出现任何个人终点名（' + n + '）：' + w); });
  });
  eq(rb.dockGoalRow, '查看个人终点', '正式包 B 模式回合区仅显示查看入口');
  eq(rb.appHasGoalKey, false, '正式包 B 模式开局 DOM 不得出现 goalCityId/goalCityName');
  eq(rb.svgHasGoal, false, '正式包 B 模式开局地图 DOM 不得含 goal/终点 关联');
  eq(rb.pvGoalKeys, [[], [], [], []], 'B 模式 publicView 玩家不得含 goalCityId/goalCityName/atGoal');

  var bs = d.bmodeStart;
  eq(bs.mode, 'B', 'QA-harbor B 模式');
  eq(bs.goalIds, ['C01', 'stage'], 'QA-harbor 固定终点：1 号灯塔 C01、2 号剧场 stage');
  eq(bs.offers, ['park', 'books', 'C01'], '公开悬赏槽');
  assertTrue(bs.labels.indexOf('stage') === -1, '目标城剧场（非悬赏/非起点）不得因是目标而被显示在全局档标签里');
  eq(d.bmodeStages.map(function (s) { return s.tag; }), ['start', 'afterReveal', 't1_plan', 't1_picked', 't1_moving', 't1_result', 't2_done', 't3_result', 't5_moving_preWon', 't5_won'], 'B 模式流程阶段齐全');
  d.bmodeStages.forEach(function (s) {
    eq(s.mode, 'B', s.tag + ' 模式 B');
    if (s.phase === 'WON') return;
    eq(s.pvGoalKeyCounts, [0, 0], s.tag + '（' + s.phase + '）publicView 不得含秘密终点字段');
    eq(s.whereHasGoalName, false, s.tag + ' 玩家栏不得泄露目标城市名（当前位置城市名除外）');
    eq(s.whereAllSecret, true, s.tag + ' 玩家栏每格结尾应为“终点保密”');
    assertTrue(s.wheres.every(function (w) { return w.indexOf('个人终点') === -1; }), s.tag + ' 玩家栏不得出现“个人终点”');
    eq(s.barHasGoalRowText, false, s.tag + ' 玩家栏不得出现“个人终点”行');
    eq(s.appHasGoalKey, false, s.tag + ' 页面 DOM 不得出现 goalCityId/goalCityName');
    eq(s.mapHasGoalAttr, false, s.tag + ' 地图 DOM 不得含 goal/secret 属性');
    eq(s.mapHasGoalText, false, s.tag + ' 地图 DOM 不得含 goal/secret 目标标记');
    eq(s.pvWinnerGoal, null, s.tag + ' 未获胜时 publicView 不得公开任何赢家终点');
    assertTrue(s.goalRow === '查看个人终点' || s.goalRow === '个人终点 · 保密', s.tag + ' 回合区终点行只能是入口或“保密”，实际：' + s.goalRow);
  });
  var preWon = d.bmodeStages.filter(function (s) { return s.tag === 't5_moving_preWon'; })[0];
  eq(preWon.phase, 'MOVING', '停在目标城但尚未结算（MOVING）仍不泄露');
  eq(preWon.goalRow, '个人终点 · 保密', 'MOVING 阶段回合区仍保密');

  // 长按查看：未按住/按住未满 2 秒不含目标名；满 2 秒显示“我的终点 · 灯塔”（1 号小雨终点 C01）；松手立即隐藏
  eq(d.revealIdle.modal, 'reveal', '打开查看遮罩');
  eq(d.revealIdle.layerHasName, false, '遮罩未按住不得显示目标城市名');
  assertTrue(d.revealIdle.secret.indexOf('灯塔') === -1, '未按住时提示文本不含目标名');
  eq(d.revealHolding.layerHasName, false, '按住未满 2 秒不得显示目标城市名');
  assertTrue(d.revealHolding.secret.indexOf('灯塔') === -1, '按住未满 2 秒提示文本不含目标名');
  eq(d.revealShown.phase, 'shown', '按住满 2 秒进入 shown');
  includes(d.revealShown.secret, '我的终点 · 灯塔', '按住满 2 秒显示个人终点');
  eq(d.revealShown.data.cityName, '灯塔', 'revealGoalData 仅 shown 时存在');
  eq(d.revealReleased.phase, 'idle', '松手立即回到 idle');
  eq(d.revealReleased.layerHasName, false, '松手后不再显示目标名');
  eq(d.revealReleased.data, null, '松手后 revealGoalData 清空');
  assertTrue(d.revealReleased.secret.indexOf('灯塔') === -1, '松手后提示文本不含目标名');

  // 赢家：仅在 WON 后显示其个人终点（且只显示赢家，不显示未获胜玩家的终点）
  var won = d.bmodeWonUi;
  includes(won.barText, '个人终点 · 灯塔', 'WON 后赢家（1 号小雨）玩家栏显示个人终点');
  includes(won.barText, '爸爸码头 → 终点保密', 'WON 后未获胜玩家仍显示“终点保密”');
  assertTrue(won.barText.indexOf('剧场') === -1, 'WON 后玩家栏不得出现未获胜玩家的目标城（剧场）');
  eq(won.dockGoalRow, '个人终点 · 灯塔', 'WON 后回合区显示赢家个人终点');
  eq(won.where, ['灯塔 → 个人终点 · 灯塔', '码头 → 终点保密'], 'WON 后仅赢家座位显示个人终点');
  var wonStage = d.bmodeStages.filter(function (s) { return s.tag === 't5_won'; })[0];
  eq(wonStage.phase, 'WON', '第 5 回合抵达个人终点灯塔并达到 10 分 → WON');
  eq(wonStage.pvGoalKeyCounts, [3, 0], 'WON 后 publicView 只公开赢家的 goal 字段');
  eq(wonStage.pvWinnerGoal, '灯塔', 'WON 后 publicView.winner 公开赢家终点');
  assertTrue(wonStage.whereAllSecret === false && won.where[0].indexOf('个人终点 · 灯塔') !== -1, 'WON 后仅赢家座位不再显示“终点保密”，改为显示个人终点');
  includes(wonStage.wonDialog, '小雨赢啦', '胜利对话框显示赢家');
  includes(wonStage.wonDialog, '抵达个人终点  ·  灯塔', '胜利对话框显示赢家终点');
  includes(wonStage.wonDialog, '共 10 分', '胜利对话框显示赢家总分');

  // 提前结束（B 模式、无赢家）：终局面板不得泄露任何人的个人终点
  var ee = d.bmodeEarlyEnded;
  eq(d.earlyEndConfirm, true, '确认结束本局');
  eq(ee.mode, 'B', '提前结束仍为 B 模式');
  eq(ee.phase, 'DRAW', '无人达到 10 分 → DRAW');
  eq(ee.modal, 'ended', '进入终局面板');
  eq(ee.pvGoalKeyCounts, [0, 0], '终局 publicView 仍不含秘密终点字段');
  eq(ee.whereHasGoalName, false, '终局玩家栏不显示目标城名');
  eq(ee.barHasGoalRowText, false, '终局玩家栏不显示个人终点行');
  eq(ee.goalRow, '个人终点 · 保密', '终局回合区显示保密');
  eq(ee.appHasGoalKey, false, '终局 DOM 不含 goalCityId/goalCityName');
  eq(ee.endedHasGoalName, false, '终局面板不得出现任何人的目标城市名（' + ee.goalNames.join('/') + '）');
  includes(ee.endedText, '保密（轮流查看模式，仅本人可查看）', '终局面板对 B 模式未获胜玩家显示保密说明');
  eq(ee.goalNames, ['钟楼', '剧场'], '确认扫描的目标名有效');
}

function runDomTests() {
  if (skipChrome) {
    console.log('SKIP  Chrome 不可用或 MFJ_SKIP_CHROME=1，跳过浏览器 DOM 级地图回归测试');
    return Promise.resolve();
  }
  // 先确认 dist 产物与源码一致（只校验不重写，避免测试改动构建清单）
  var ok = build.check();
  if (!ok) {
    failed++;
    console.log('FAIL  dist 产物与源码不一致：请先运行 node tools/build.js');
    return Promise.resolve();
  }
  var cp = require('child_process');
  var script = path.join(__dirname, 'support', 'map-regression-cdp.js');
  return new Promise(function (resolve) {
    var done = false;
    function finish() { if (done) return; done = true; resolve(); }
    var child;
    try {
      child = cp.spawn(process.execPath, [script, build.OUT.releaseSingle, build.OUT.reviewSingle], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      failed++;
      console.log('FAIL  DOM 级地图回归（启动 CDP 驱动失败）: ' + (e && e.message ? e.message : e));
      finish();
      return;
    }
    var stdout = '', stderr = '';
    child.stdout.on('data', function (d) { stdout += d.toString('utf8'); });
    child.stderr.on('data', function (d) { stderr += d.toString('utf8'); });
    child.on('error', function (e) {
      failed++;
      console.log('FAIL  DOM 级地图回归（CDP 驱动错误）: ' + (e && e.message ? e.message : e));
      finish();
    });
    child.on('close', function () {
      var line = String(stdout).trim().split('\n').pop();
      var data = null;
      try { data = JSON.parse(line); } catch (e) { /* fallthrough */ }
      test('DOM 浏览器级：地图回归 5 项（平移缩放同步 / 拖动不误点 / 双指捏合 / 三档与规划编号 / B 模式秘密终点）', function () {
        if (!data) throw new Error('CDP 驱动输出解析失败: stdout=' + String(stdout).slice(-300) + ' stderr=' + String(stderr).slice(-300));
        if (data.__skip) throw new Error('Chrome 不可用（__skip）');
        checkDomResult(data);
      });
      finish();
    });
  });
}

runDomTests().then(function () {
  console.log('');
  console.log('UI map tests: PASS ' + passed + '  FAIL ' + failed);
  if (failed > 0) process.exit(1);
});
