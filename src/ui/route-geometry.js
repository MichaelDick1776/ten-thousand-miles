/*
 * MyFirstJourney v1.2 — 路线显示几何（纯函数，无 DOM / 无网络 / 不读取规则引擎）
 *
 * 只描述“怎么画”：每条规则边在地图包 edgeGeometry 里对应一条折线（地图坐标，从 from 到 to）。
 * 规则边的邻接、票色与移动规则由规则引擎决定，本模块不改变它们。
 *   - bezierPath(a, b, bend, samples)     二次贝塞尔折线：端点不变，中点沿法向偏移 bend
 *   - segmentsCross(p1, p2, p3, p4)       两线段是否真实相交（端点重合不计）
 *   - polylineCrossings(P, Q)             两折线之间的相交段数（跳过共享端点的线段对）
 *   - polylineMinDistance(P, Q)           两折线之间的最近距离
 *   - pointPolylineDistance(p, P)         点到折线的最近距离
 *   - sharedEndAngle(P, Q, node)          共享端点 node 处，两条折线出射方向的夹角（度）
 *   - pathLength(P) / pathMidpoint(P)     折线长度与弧长中点（规划编号放置）
 *   - checkRouteGeometry(map, opts)       对地图包做几何检查，返回违规列表（测试与工具共用）
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api = factory();
  if (isNode) module.exports = api; else mfj.routeGeometry = api;
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function () {
  'use strict';

  var EPS = 1e-9;

  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  function samePoint(a, b) { return Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6; }

  /** 二次贝塞尔折线：a→b，法向偏移量 bend（apex 偏离中点的距离，地图单位）；bend=0 为直线。 */
  function bezierPath(a, b, bend, samples) {
    samples = samples || 16;
    if (!bend) return [[a[0], a[1]], [b[0], b[1]]];
    var dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    var nx = -dy / L, ny = dx / L;
    var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    var cx = mx + nx * 2 * bend, cy = my + ny * 2 * bend; // 二次曲线 apex = (a+2c+b)/4 = 中点 + c偏移/2
    var out = [];
    for (var i = 0; i <= samples; i++) {
      var t = i / samples, u = 1 - t;
      out.push([
        Math.round((u * u * a[0] + 2 * u * t * cx + t * t * b[0]) * 10) / 10,
        Math.round((u * u * a[1] + 2 * u * t * cy + t * t * b[1]) * 10) / 10
      ]);
    }
    out[0] = [a[0], a[1]];
    out[out.length - 1] = [b[0], b[1]];
    return out;
  }

  function orient(a, b, c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); }

  /** 两线段是否真实相交（共享端点视为不相交；与端点重合的接触不计）。 */
  function segmentsCross(p1, p2, p3, p4) {
    if (samePoint(p1, p3) || samePoint(p1, p4) || samePoint(p2, p3) || samePoint(p2, p4)) return false;
    var d1 = orient(p3, p4, p1), d2 = orient(p3, p4, p2), d3 = orient(p1, p2, p3), d4 = orient(p1, p2, p4);
    return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS));
  }

  /** 两折线相交段数；跳过与对方端点重合的线段（共享节点附近的接触不算交叉）。 */
  function polylineCrossings(P, Q) {
    var n = 0;
    for (var i = 0; i + 1 < P.length; i++) for (var j = 0; j + 1 < Q.length; j++) {
      if (segmentsCross(P[i], P[i + 1], Q[j], Q[j + 1])) n++;
    }
    return n;
  }

  function pointSegDist(p, a, b) {
    var dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    var t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
  }

  function pointPolylineDistance(p, P) {
    var best = Infinity;
    for (var i = 0; i + 1 < P.length; i++) best = Math.min(best, pointSegDist(p, P[i], P[i + 1]));
    if (P.length === 1) best = dist(p, P[0]);
    return best;
  }

  /** 两折线最近距离（顶点到对方线段；足够用于检查“几乎重合”）。 */
  function polylineMinDistance(P, Q) {
    var best = Infinity;
    P.forEach(function (p) { best = Math.min(best, pointPolylineDistance(p, Q)); });
    Q.forEach(function (q) { best = Math.min(best, pointPolylineDistance(q, P)); });
    return best;
  }

  /** 共享端点 node 处两条折线出射方向夹角（0–180 度）；任一折线不以 node 为端点时返回 null。 */
  function sharedEndAngle(P, Q, node) {
    function dirFrom(R) {
      if (samePoint(R[0], node)) return [R[1][0] - node[0], R[1][1] - node[1]];
      if (samePoint(R[R.length - 1], node)) return [R[R.length - 2][0] - node[0], R[R.length - 2][1] - node[1]];
      return null;
    }
    var u = dirFrom(P), v = dirFrom(Q);
    if (!u || !v) return null;
    var c = (u[0] * v[0] + u[1] * v[1]) / ((Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1])) || 1);
    return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
  }

  function pathLength(P) {
    var L = 0;
    for (var i = 0; i + 1 < P.length; i++) L += dist(P[i], P[i + 1]);
    return L;
  }

  /** 弧长中点（规划编号放在路线中段）。 */
  function pathMidpoint(P) {
    var half = pathLength(P) / 2, acc = 0;
    for (var i = 0; i + 1 < P.length; i++) {
      var s = dist(P[i], P[i + 1]);
      if (acc + s >= half && s > 0) {
        var t = (half - acc) / s;
        return [P[i][0] + (P[i + 1][0] - P[i][0]) * t, P[i][1] + (P[i + 1][1] - P[i][1]) * t];
      }
      acc += s;
    }
    return [P[P.length - 1][0], P[P.length - 1][1]];
  }

  /**
   * 对地图包做几何检查（只读）。
   * 返回 { problems: [...], stats: {...} }；problems 每项 { kind, a, b, value }。
   * opts: { minSharedAngle=20, minSeparation=6, dotClearance=14 }
   */
  function checkRouteGeometry(map, opts) {
    opts = opts || {};
    var minAngle = opts.minSharedAngle === undefined ? 20 : opts.minSharedAngle;
    var minSep = opts.minSeparation === undefined ? 6 : opts.minSeparation;
    var dotClear = opts.dotClearance === undefined ? 14 : opts.dotClearance;
    var pos = {};
    map.cities.forEach(function (c) { pos[c.id] = c.position; });
    var geo = {};
    (map.edgeGeometry || []).forEach(function (g) { geo[g.from + '\u0000' + g.to] = g.path; geo[g.to + '\u0000' + g.from] = g.path.slice().reverse(); });
    var edges = map.edges.map(function (e) { return { from: e.from, to: e.to, path: geo[e.from + '\u0000' + e.to] || null }; });
    var problems = [], stats = { edges: edges.length, missing: 0, crossings: 0, closeParallel: 0, sharedAngleMin: Infinity, dotHits: 0 };
    edges.forEach(function (e) {
      if (!e.path || e.path.length < 2) { stats.missing++; problems.push({ kind: 'missing', a: e.from, b: e.to }); return; }
      if (!samePoint(e.path[0], pos[e.from]) || !samePoint(e.path[e.path.length - 1], pos[e.to])) problems.push({ kind: 'endpoint', a: e.from, b: e.to });
      map.cities.forEach(function (c) {
        if (c.id === e.from || c.id === e.to) return;
        var d = pointPolylineDistance(c.position, e.path);
        if (d < dotClear) { stats.dotHits++; problems.push({ kind: 'dot', a: e.from + '-' + e.to, b: c.id, value: Math.round(d * 10) / 10 }); }
      });
    });
    for (var i = 0; i < edges.length; i++) for (var j = i + 1; j < edges.length; j++) {
      var A = edges[i], B = edges[j];
      if (!A.path || !B.path) continue;
      var shared = [A.from, A.to].filter(function (x) { return x === B.from || x === B.to; });
      var label = A.from + '-' + A.to + ' x ' + B.from + '-' + B.to;
      if (shared.length === 0) {
        var cr = polylineCrossings(A.path, B.path);
        if (cr > 0) { stats.crossings += cr; problems.push({ kind: 'cross', a: label, value: cr }); }
        var md = polylineMinDistance(A.path, B.path);
        if (md < minSep) { stats.closeParallel++; problems.push({ kind: 'parallel', a: label, value: Math.round(md * 10) / 10 }); }
      } else {
        var node = pos[shared[0]];
        var ang = sharedEndAngle(A.path, B.path, node);
        if (ang !== null) {
          stats.sharedAngleMin = Math.min(stats.sharedAngleMin, ang);
          if (ang < minAngle) problems.push({ kind: 'overlap', a: label, value: Math.round(ang * 10) / 10 });
        }
        // 共享端点的两条线之间，除了贴着节点的部分，不得再相交
        var cr2 = polylineCrossings(A.path, B.path);
        if (cr2 > 0) { stats.crossings += cr2; problems.push({ kind: 'cross', a: label, value: cr2 }); }
      }
    }
    return { problems: problems, stats: stats };
  }

  return {
    bezierPath: bezierPath,
    segmentsCross: segmentsCross,
    polylineCrossings: polylineCrossings,
    polylineMinDistance: polylineMinDistance,
    pointPolylineDistance: pointPolylineDistance,
    sharedEndAngle: sharedEndAngle,
    pathLength: pathLength,
    pathMidpoint: pathMidpoint,
    checkRouteGeometry: checkRouteGeometry
  };
});
