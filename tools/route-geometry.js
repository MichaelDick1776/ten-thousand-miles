#!/usr/bin/env node
/*
 * MyFirstJourney v1.2 — 路线显示几何生成工具（离线、确定性、无外部依赖）
 *
 *   node tools/route-geometry.js            为 CN64 生成 edgeGeometry 并写回 src/content/packs/cn64.json
 *   node tools/route-geometry.js --dry      只打印统计，不写文件
 *
 * 只改地图包的显示字段 edgeGeometry（折线，地图坐标，从 from 到 to）；城市坐标、边邻接与票色不变。
 * 候选：每条边 = 直线 / 法向弯曲（-8..+8 档）/ 绕过某个中转点的二次曲线（两圈 × 16 方向）。
 * 搜索：固定种子的多起点坐标下降，每条边选代价最小的候选，直至稳定；取违规最少、弯曲最少的结果。
 * 代价：非共享端点交叉、折线过近、共享端点夹角过小、经过其他城市点；绕行越远代价越高。
 */
'use strict';
var fs = require('fs');
var path = require('path');
var RG = require(path.join(__dirname, '..', 'src', 'ui', 'route-geometry.js'));

var PACK = path.join(__dirname, '..', 'src', 'content', 'packs', 'cn64.json');
var DRY = process.argv.indexOf('--dry') !== -1;
var BEND_UNIT = 0.07;      // 法向弯曲每档占边长比例
var MAX_BEND = 8;          // 弯曲档位 -8..+8
var MIN_ANGLE = 20;        // 共享端点最小出射夹角（度）
var MIN_SEP = 6;           // 非共享端点折线最小间距（地图单位）
var DOT_CLEAR = 14;        // 路线与他城圆点最小距离（地图单位）
var RESTARTS = 4;
var SEED = 20260101;

var raw = fs.readFileSync(PACK, 'utf8');
var pack = JSON.parse(raw);
var pos = {};
pack.cities.forEach(function (c) { pos[c.id] = c.position.slice(); });
var edges = pack.edges.map(function (e) { return { from: e.from, to: e.to, color: e.color }; });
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

/** 候选列表：[{ id, path, penalty }]；id 决定可复现的顺序。 */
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
      var w = [mx + dx * rf * L, my + dy * rf * L];
      list.push({ id: 'w' + ri + '_' + s, path: quad(a, w, b), penalty: 6 + 2 * ri });
    }
  });
  return list;
}

function sharedNode(e, f) {
  if (e.from === f.from || e.from === f.to) return pos[e.from];
  if (e.to === f.from || e.to === f.to) return pos[e.to];
  return null;
}

function cost(e, P, penalty, paths) {
  var c = penalty;
  edges.forEach(function (f, fi) {
    if (f === e) return;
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

var CANDS = edges.map(candidatesFor);
var seed = SEED;
function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }

function descend(choice) {
  var paths = edges.map(function (e, i) { return CANDS[i][choice[i]].path; });
  var changed = true, passes = 0;
  while (changed && passes < 12) {
    changed = false; passes++;
    edges.forEach(function (e, i) {
      var best = choice[i], bestCost = cost(e, paths[i], CANDS[i][choice[i]].penalty, paths);
      CANDS[i].forEach(function (cd, ci) {
        var c = cost(e, cd.path, cd.penalty, paths);
        if (c < bestCost - 1e-9) { best = ci; bestCost = c; }
      });
      if (best !== choice[i]) { choice[i] = best; paths[i] = CANDS[i][best].path; changed = true; }
    });
  }
  return { choice: choice, paths: paths, passes: passes };
}

function violations(paths) {
  var m = { cities: pack.cities.map(function (c) { return { id: c.id, position: c.position }; }), edges: edges, edgeGeometry: edges.map(function (e, i) { return { from: e.from, to: e.to, path: paths[i] }; }) };
  var r = RG.checkRouteGeometry(m, { minSharedAngle: MIN_ANGLE, minSeparation: MIN_SEP, dotClearance: DOT_CLEAR });
  var score = 0;
  r.problems.forEach(function (q) {
    if (q.kind === 'cross') score += 10 * (q.value || 1);
    else if (q.kind === 'missing') score += 1000;
    else score += 3;
  });
  return { score: score, report: r };
}

var best = null;
for (var rs = 0; rs < RESTARTS; rs++) {
  var init = edges.map(function (e, i) { return rs === 0 ? CANDS[i].findIndex(function (c) { return c.id === 'b0'; }) : Math.floor(rnd() * CANDS[i].length); });
  var run = descend(init);
  var v = violations(run.paths);
  run.score = v.score; run.report = v.report;
  run.bends = run.choice.filter(function (ci, i) { return CANDS[i][ci].id !== 'b0'; }).length;
  if (!best || run.score < best.score || (run.score === best.score && run.bends < best.bends)) best = run;
}

var geometry = edges.map(function (e, i) { return { from: e.from, to: e.to, path: best.paths[i] }; });
var rep = best.report;
console.log('restarts', RESTARTS, 'best score', best.score, 'edges', edges.length, 'reshaped', best.bends, 'straight', edges.length - best.bends);
console.log('stats', JSON.stringify(rep.stats));
console.log('problems', rep.problems.length, JSON.stringify(rep.problems.slice(0, 12)));

if (!DRY) {
  pack.edgeGeometry = geometry;
  fs.writeFileSync(PACK, JSON.stringify(pack, null, 2) + '\n');
  console.log('written', PACK);
}
