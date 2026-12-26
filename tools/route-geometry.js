#!/usr/bin/env node
/*
 * MyFirstJourney v1.2 — 路线显示几何生成工具（离线、确定性、无外部依赖、无随机）
 *
 *   node tools/route-geometry.js            为 CN64 生成 edgeGeometry 并写回 src/content/packs/cn64.json
 *   node tools/route-geometry.js --dry      只打印统计与残留问题，不写文件
 *
 * 只改地图包的显示字段 edgeGeometry（折线，地图坐标，从 from 到 to）；城市坐标、边邻接与票色不变。
 * 端点：每条正式边的首尾点恰为 from / to 城市的 position（贝塞尔与绕行曲线均保证端点不变）。
 * 候选 C65 台北的 status=candidate-pending 边不生成几何，渲染器退回城市坐标之间的直线。
 *
 * 算法（7C2，确定性）：
 *   1. 起点：所有正式边取直线。
 *   2. 只对仍有违规（交叉 / 近平行 / 压点 / 共享端点夹角过小）的边，按固定顺序在候选中取代价最小者，
 *      候选 = 法向弯曲 -8..+8 档 + 绕过某中转点的二次曲线（两圈 × 16 方向）。
 *   3. 至多 MAX_PASSES 轮扫描，某轮无改动即停止。无随机种子、无多起点重启。
 * 代价：非共享端点交叉、折线过近、共享端点夹角过小、经过其他城市点（<DOT_CLEAR）；绕行越远代价越高。
 * 无法安全绕行的边保留最优结果；残留交叉 / 压点由测试 test/ui-map-tests.js（A9）逐条记录。
 */
'use strict';
var fs = require('fs');
var path = require('path');
var RG = require(path.join(__dirname, '..', 'src', 'ui', 'route-geometry.js'));

var PACK = path.join(__dirname, '..', 'src', 'content', 'packs', 'cn64.json');
var DRY = process.argv.indexOf('--dry') !== -1;
var BEND_UNIT = 0.07;      // 法向弯曲每档占边长比例
var MAX_BEND = 8;          // 弯曲档位 -8..+8（0 档即直线）
var MIN_ANGLE = 20;        // 共享端点最小出射夹角（度）
var MIN_SEP = 6;           // 非共享端点折线最小间距（地图单位）
var DOT_CLEAR = 20;        // 路线与他城圆点最小距离（地图单位）；与 A9 测试阈值一致
var MAX_PASSES = 8;

var pack = JSON.parse(fs.readFileSync(PACK, 'utf8'));
var pos = {};
pack.cities.forEach(function (c) { pos[c.id] = c.position.slice(); });
var edges = pack.edges.filter(function (e) { return e.status !== 'candidate-pending'; })
  .map(function (e) { return { from: e.from, to: e.to }; });
edges.sort(function (x, y) { var a = x.from + '-' + x.to, b = y.from + '-' + y.to; return a < b ? -1 : (a > b ? 1 : 0); });

function quad(a, c, b) {
  var out = [];
  for (var i = 0; i <= 16; i++) {
    var t = i / 16, u = 1 - t;
    out.push([Math.round((u * u * a[0] + 2 * u * t * c[0] + t * t * b[0]) * 10) / 10, Math.round((u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]) * 10) / 10]);
  }
  out[0] = [a[0], a[1]]; out[16] = [b[0], b[1]];
  return out;
}

/** 候选列表：[{ id, path, penalty }]；顺序固定，b0 为直线。 */
function candidatesFor(e) {
  var a = pos[e.from], b = pos[e.to];
  var L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  var list = [];
  for (var k = -MAX_BEND; k <= MAX_BEND; k++) {
    list.push({ id: 'b' + k, path: RG.bezierPath(a, b, k * BEND_UNIT * L, 16), penalty: 0.5 * Math.abs(k) });
  }
  var ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
  [0.6, 0.9].forEach(function (rf, ri) {
    for (var s = 0; s < 16; s++) {
      var ang = s * Math.PI / 8;
      // 围绕中点的圆环上取中转点（以边方向为参照，覆盖两侧）
      var dx = Math.cos(ang) * ux - Math.sin(ang) * uy, dy = Math.cos(ang) * uy + Math.sin(ang) * ux;
      list.push({ id: 'w' + ri + '_' + s, path: quad(a, [mx + dx * rf * L, my + dy * rf * L], b), penalty: 6 + 2 * ri });
    }
  });
  return list;
}

var CANDS = edges.map(candidatesFor);
var STRAIGHT = CANDS.map(function (list) { return list.findIndex(function (c) { return c.id === 'b0'; }); });

function sharedNode(e, f) {
  if (e.from === f.from || e.from === f.to) return pos[e.from];
  if (e.to === f.from || e.to === f.to) return pos[e.to];
  return null;
}

/** 边 i 取折线 P 时的局部代价（与其余边 paths[] 比较）。 */
function cost(i, P, penalty, paths) {
  var e = edges[i];
  var c = penalty;
  edges.forEach(function (f, fi) {
    if (fi === i) return;
    var Q = paths[fi];
    var cr = RG.polylineCrossings(P, Q);
    if (cr) c += 1000 * cr;
    var node = sharedNode(e, f);
    if (node) {
      var ang = RG.sharedEndAngle(P, Q, node);
      if (ang !== null && ang < MIN_ANGLE) c += 400 * (MIN_ANGLE - ang) / MIN_ANGLE + 50;
    } else {
      var md = RG.polylineMinDistance(P, Q);
      if (md < MIN_SEP) c += 300 * (MIN_SEP - md) / MIN_SEP + 60;
    }
  });
  Object.keys(pos).forEach(function (id) {
    if (id === e.from || id === e.to) return;
    var d = RG.pointPolylineDistance(pos[id], P);
    if (d < DOT_CLEAR) c += 500 * (DOT_CLEAR - d) / DOT_CLEAR + 100;
  });
  return c;
}

/** 边 i 的折线是否仍有违规（交叉 / 近平行 / 共享端点夹角过小 / 压点）。 */
function hasViolation(i, P, paths) {
  var e = edges[i];
  for (var fi = 0; fi < edges.length; fi++) {
    if (fi === i) continue;
    var f = edges[fi], Q = paths[fi];
    if (RG.polylineCrossings(P, Q)) return true;
    var node = sharedNode(e, f);
    if (node) {
      var ang = RG.sharedEndAngle(P, Q, node);
      if (ang !== null && ang < MIN_ANGLE) return true;
    } else if (RG.polylineMinDistance(P, Q) < MIN_SEP) return true;
  }
  return Object.keys(pos).some(function (id) {
    return id !== e.from && id !== e.to && RG.pointPolylineDistance(pos[id], P) < DOT_CLEAR;
  });
}

// 1. 起点：全部直线
var choice = STRAIGHT.slice();
function pathsNow() { return edges.map(function (e, i) { return CANDS[i][choice[i]].path; }); }

// 2. 有界扫描：只对仍有违规的边换候选；每次只接受严格更优者
var passes = 0, reshaped = 0;
for (passes = 1; passes <= MAX_PASSES; passes++) {
  var changed = false;
  edges.forEach(function (e, i) {
    var paths = pathsNow();
    var cur = paths[i];
    if (!hasViolation(i, cur, paths)) return;
    var best = choice[i];
    var bestCost = cost(i, cur, CANDS[i][choice[i]].penalty, paths);
    CANDS[i].forEach(function (cd, ci) {
      var c = cost(i, cd.path, cd.penalty, paths);
      if (c < bestCost - 1e-9) { best = ci; bestCost = c; }
    });
    if (best !== choice[i]) { choice[i] = best; changed = true; }
  });
  if (!changed) break;
}
if (passes > MAX_PASSES) passes = MAX_PASSES;

var finalPaths = pathsNow();
var geometry = edges.map(function (e, i) { return { from: e.from, to: e.to, path: finalPaths[i] }; });
edges.forEach(function (e, i) { if (CANDS[i][choice[i]].id !== 'b0') reshaped++; });

// 3. 报告（残留问题逐条打印，供测试登记）
var rep = RG.checkRouteGeometry({ cities: pack.cities, edges: pack.edges, edgeGeometry: geometry }, { minSharedAngle: MIN_ANGLE, minSeparation: MIN_SEP, dotClearance: DOT_CLEAR });
var kinds = {};
rep.problems.forEach(function (q) { if (q.kind !== 'missing') kinds[q.kind] = (kinds[q.kind] || 0) + 1; });
console.log('passes', passes, 'formal edges', edges.length, 'reshaped', reshaped, 'straight', edges.length - reshaped);
console.log('stats', JSON.stringify(rep.stats));
console.log('residual', JSON.stringify(kinds));
rep.problems.filter(function (q) { return q.kind === 'cross' || q.kind === 'dot' || q.kind === 'parallel' || q.kind === 'endpoint'; })
  .forEach(function (q) { console.log('  ' + q.kind + ' ' + q.a + (q.b ? ' 距 ' + q.b : '') + (q.value !== undefined ? ' ' + q.value : '')); });

if (!DRY) {
  pack.edgeGeometry = geometry;
  fs.writeFileSync(PACK, JSON.stringify(pack, null, 2) + '\n');
  console.log('written', PACK);
}
