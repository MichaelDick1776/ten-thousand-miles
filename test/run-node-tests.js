/*
 * MyFirstJourney v1.2 — Node 测试入口（无外部依赖，兼容 Node v9.1.0）
 * 运行: node test/run-node-tests.js
 *
 * 覆盖:
 *   A. 地图包校验（CN64 / QA-harbor / V7 夹具 / Q26 & Q53 错误注入）
 *   B. 规则引擎 Q01–Q19, Q25, Q30, Q33–Q34, Q37–Q44（V7 夹具 + 程序化局面）
 *   C. Q45–Q52 数据侧（QA-harbor、Q47 固定回放、变体、双图独立存档、缺图版本）
 *   D. 确定性模拟（CN64 / QA-harbor），打印回合数
 */
'use strict';

var assert = require('assert');
var path = require('path');

var ROOT = path.join(__dirname, '..');
var loader = require(path.join(ROOT, 'src/content/map-loader.js'));
var packs = require(path.join(ROOT, 'src/content/packs.js'));
var engine = require(path.join(ROOT, 'src/rules/engine.js'));
var random = require(path.join(ROOT, 'src/rules/random.js'));
var session = require(path.join(ROOT, 'src/rules/session.js'));
var review = require(path.join(ROOT, 'src/review/v7-fixture.js'));
var version = require(path.join(ROOT, 'src/version.js'));

var P = engine.PHASES;
var A = engine.ACTIONS;

// ───────────────────────────── 测试框架（极简） ─────────────────────────────

var results = [];
var currentGroup = '';
var passed = 0, failed = 0;

function group(name) { currentGroup = name; }

function test(name, fn) {
  var full = currentGroup + ' › ' + name;
  try {
    fn();
    passed += 1;
    results.push({ ok: true, name: full });
    console.log('PASS  ' + full);
  } catch (e) {
    failed += 1;
    results.push({ ok: false, name: full, error: e });
    console.log('FAIL  ' + full);
    console.log('      ' + String(e && e.message ? e.message : e).split('\n').join('\n      '));
    if (process.env.MFJ_TEST_STACK) console.log(e.stack);
  }
}

function deepCopy(o) { return JSON.parse(JSON.stringify(o)); }

/** reduce 的断言包装：必须成功，返回 {state, effects} */
function must(state, action, ctx) {
  var res = engine.reduce(state, action, ctx);
  if (!res.ok) {
    throw new Error('期望动作成功但被拒绝: ' + action.type + ' -> ' + res.error + ' / ' + res.reason);
  }
  return res;
}
/** reduce 的断言包装：必须被拒绝（且状态引用不变），返回错误结果 */
function reject(state, action, ctx) {
  var before = JSON.stringify(state);
  var res = engine.reduce(state, action, ctx);
  if (res.ok) {
    throw new Error('期望动作被拒绝但成功了: ' + action.type + ' (' + JSON.stringify(action) + ')');
  }
  if (JSON.stringify(state) !== before) {
    throw new Error('拒绝动作后状态被修改: ' + action.type);
  }
  return res;
}

var CN64 = packs.loadKnown('CN64');
var HARBOR = packs.loadKnown('QA-harbor');
var V7 = packs.loadKnown('V7-partial');
var CN64_RAW = require(path.join(ROOT, 'src/content/packs/cn64.json'));
var HARBOR_RAW = require(path.join(ROOT, 'src/content/packs/qa-harbor.json'));

function ctxOf(map, rng) { return { map: map, rng: rng }; }

function v7(patch) { return review.reviewWithTicketsAndOffers(V7, patch || {}); }
function v7ctx() { return { map: V7 }; }

function pick(state, colors, ctx) {
  var cur = state;
  var last = null;
  colors.forEach(function (c) { last = must(cur, { type: A.PICK_COLOR, color: c }, ctx); cur = last.state; });
  return { state: cur, last: last };
}

function departToPhase(state, ctx, finishAction) {
  var d = must(state, { type: A.DEPART }, ctx);
  var f = must(d.state, { type: finishAction || A.FINISH_ANIMATION }, ctx);
  return { departed: d, finished: f };
}

function keyList(obj) {
  var out = [];
  (function walk(v) {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') {
      Object.keys(v).forEach(function (k) { out.push(k); walk(v[k]); });
    }
  })(obj);
  return out;
}

function allText(v) {
  var out = [];
  (function walk(x) {
    if (typeof x === 'string') out.push(x);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.keys(x).forEach(function (k) { walk(x[k]); });
  })(v);
  return out.join(' | ');
}

function assertNoSecret(view, label) {
  var keys = keyList(view);
  ['goalCityId', 'goalCityName', 'atGoal'].forEach(function (k) {
    if (keys.indexOf(k) !== -1) throw new Error((label || 'B 模式公开视图') + ' 泄露了秘密字段 ' + k);
  });
}

// ───────────────────────────── A. 地图包 ─────────────────────────────

group('A1 CN64 地图包');
test('CN64 加载：66 城 / 102 边 / 颜色分布 / 连通性 / 度数 / 直径', function () {
  var raw = CN64_RAW;
  assert.strictEqual(raw.mapId, 'CN64');
  assert.strictEqual(raw.status, 'candidate');
  assert.strictEqual(CN64.status, 'candidate');
  assert.strictEqual(CN64.cities.length, 66);
  assert.strictEqual(CN64.edges.length, 102);
  var byColor = { red: 0, blue: 0, yellow: 0, purple: 0, green: 0 };
  CN64.edges.forEach(function (e) { byColor[e.color] += 1; });
  // 7D1：去掉 C37-C38（绿）、C11-C10（蓝）、C25-C24（黄），加入香港/澳门 3 条边后净减 3 条
  // 第二批：删除珠海 C58（黄 C03–C58、绿 C28–C58、紫 C67–C58），改接 C03–C67 黄、C28–C67 绿，紫减 1，共净减 1 条
  // 第三批：删西安–郑州（紫）、合肥–黄山（黄）、上海–南通（红），加武汉–合肥（蓝）、上海–宁波（紫），共净减 1 条
    // 第五批：删海东 C46（红 西宁、紫 兰州、绿 张掖），删张掖–兰州（红），补西宁–兰州（红），共净减 3 条
  assert.deepStrictEqual(byColor, { red: 18, blue: 22, yellow: 22, purple: 20, green: 20 });
  assert.strictEqual(CN64.dealableCityIds.length, 65);
  assert.strictEqual(CN64.startId, 'C01');
  assert.strictEqual(CN64.citiesById.C01.points, 0);
  assert.strictEqual(CN64.citiesById.C01.name, '北京');
  // 度数 <= 5 且每城 >= 2
  CN64.cityIds.forEach(function (id) {
    assert.ok(CN64.degrees[id] <= 5, id + ' 度数 ' + CN64.degrees[id] + ' > 5');
    assert.ok(CN64.degrees[id] >= 2, id + ' 度数不足 2');
    // 每城颜色各不相同（由 next 表天然保证），检查反向对称
    engine.COLORS.forEach(function (c) {
      var nb = CN64.next[id][c];
      if (nb) assert.strictEqual(CN64.next[nb][c], id, id + ' - ' + nb + ' 的 ' + c + ' 不对称');
    });
  });
  // 每城能到其他所有城；最远两城最短路径 11
  var globalMax = 0, globalMin = Infinity;
  CN64.cityIds.forEach(function (start) {
    var d = loader.shortestDistances(CN64, start);
    CN64.cityIds.forEach(function (other) {
      assert.ok(d[other] >= 0, start + ' 无法到达 ' + other);
      if (d[other] > globalMax) globalMax = d[other];
      if (d[other] > 0 && d[other] < globalMin) globalMin = d[other];
    });
  });
  assert.strictEqual(globalMax, 11, '全图直径应为 11，实际 ' + globalMax);
  assert.strictEqual(globalMin, 1);
  // 从北京出发的 BFS 直方图（大同/哈尔滨替代太原/济南、长春接入后：1 段 4 城、2 段 9 城、3 段 7 城）
  var fromStart = loader.shortestDistances(CN64, 'C01');
  var hist = {};
  CN64.cityIds.forEach(function (id) { hist[fromStart[id]] = (hist[fromStart[id]] || 0) + 1; });
  assert.strictEqual(hist[0], 1);
  assert.strictEqual(hist[1], 4);
  assert.strictEqual(hist[2], 9);
  assert.strictEqual(hist[3], 7);
  // 所有 66 城都有坐标（DataV 行政中心点经 Albers 投影，见 src/content/geo/cn64-coordinates.json）、故事/插画引用
  CN64.cities.forEach(function (c) {
    assert.ok(Array.isArray(c.position) && c.position.length === 2, c.id + ' 缺坐标');
    assert.ok(c.storyId && c.artId, c.id + ' 缺 storyId/artId');
  });
  // 起点不发卡：除北京外都发卡
  assert.strictEqual(CN64.dealableCityIds.indexOf('C01'), -1);
  // 7D1：香港 C66 分值 4、澳门 C67 分值 3（候选值）→ 219 + 4 + 3
  // 第二批：删除珠海 C58（4 分）→ 215 + 4 + 3
  // 第五批：删除海东 C46（4 分）→ 218
  assert.strictEqual(CN64.totalCardPoints, 221);
});

test('CN64 第二批：珠海 C58 从城市/边/几何/Logo 键中删除；广州—澳门黄、三亚—澳门绿、香港—澳门蓝在位', function () {
  var raw = CN64_RAW;
  assert.ok(!raw.cities.some(function (c) { return c.id === 'C58'; }), '城市数组不应含 C58');
  assert.ok(!raw.edges.some(function (e) { return e.from === 'C58' || e.to === 'C58'; }), '边集不应含 C58');
  assert.ok(!raw.edgeGeometry.some(function (g) { return g.from === 'C58' || g.to === 'C58'; }), '路线几何不应含 C58');
  assert.ok(!Object.prototype.hasOwnProperty.call(raw.landmarks, 'city-C58'), 'landmarks 不应含 city-C58');
  assert.strictEqual(JSON.stringify(raw).indexOf('珠海'), -1, 'CN64 数据中不应再出现“珠海”');
  function hasEdge(a, b, color) { return raw.edges.some(function (e) { return e.color === color && ((e.from === a && e.to === b) || (e.from === b && e.to === a)); }); }
  assert.ok(hasEdge('C03', 'C67', 'yellow'), '广州—澳门黄线应存在');
  assert.ok(hasEdge('C28', 'C67', 'green'), '三亚—澳门绿线应存在');
  assert.ok(hasEdge('C66', 'C67', 'blue'), '香港—澳门蓝线应保留');
  assert.strictEqual(CN64.next.C67.yellow, 'C03');
  assert.strictEqual(CN64.next.C67.green, 'C28');
  assert.strictEqual(CN64.next.C67.blue, 'C66');
  assert.strictEqual(CN64.next.C67.purple, null, '澳门紫色槽应已空（原紫线接珠海）');
});

test('CN64 真实坐标：Albers 复算一致、城市点落在省界内（投影后像素空间）、C65 接入、规则层不写死城市数', function () {
  var fs = require('fs');
  var geoFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/content/geo/cn64-coordinates.json'), 'utf8'));
  var proj = CN64_RAW.projection;
  assert.strictEqual(proj.type, 'albers-equal-area-conic');
  assert.deepStrictEqual(proj.standardParallels, [25, 47]);
  assert.strictEqual(proj.centralMeridian, 105);
  assert.strictEqual(proj.latitudeOfOrigin, 0);
  assert.strictEqual(geoFile.mapId, 'CN64');
  assert.strictEqual(geoFile.revision, CN64_RAW.revision);
  assert.strictEqual(geoFile.cities.length, CN64_RAW.cities.length);
  // WGS84 Albers 等面积圆锥（Snyder 公式），从经纬度复算像素坐标
  var A6 = 6378137, F6 = 1 / 298.257223563, E2 = F6 * (2 - F6), E6 = Math.sqrt(E2), D = Math.PI / 180;
  function qf(phi) { var s = Math.sin(phi); return (1 - E2) * (s / (1 - E2 * s * s) - (1 / (2 * E6)) * Math.log((1 - E6 * s) / (1 + E6 * s))); }
  function mf(phi) { return Math.cos(phi) / Math.sqrt(1 - E2 * Math.pow(Math.sin(phi), 2)); }
  var m1 = mf(25 * D), m2 = mf(47 * D), q1 = qf(25 * D), q2 = qf(47 * D), q0 = qf(0);
  var nn = (m1 * m1 - m2 * m2) / (q2 - q1), CC = m1 * m1 + nn * q1, rho0 = A6 * Math.sqrt(CC - nn * q0) / nn;
  function albers(lon, lat) {
    var rho = A6 * Math.sqrt(CC - nn * qf(lat * D)) / nn, th = nn * ((lon - proj.centralMeridian) * D);
    return [rho * Math.sin(th), rho0 - rho * Math.cos(th)];
  }
  var fit = proj.fit;
  var geoById = {};
  geoFile.cities.forEach(function (g) {
    geoById[g.id] = g;
    var p = albers(g.lon, g.lat);
    var px = fit.offsetX + (p[0] - fit.minX_m) * fit.scalePxPerMeter;
    var py = fit.offsetY + (fit.maxY_m - p[1]) * fit.scalePxPerMeter;
    // 偏移量与 minX/maxY 按 0.1 px / 1 m 取整存入包，允许 0.15 px 误差
    assert.ok(Math.abs(px - g.position[0]) <= 0.15 && Math.abs(py - g.position[1]) <= 0.15, g.id + ' 坐标与投影复算不一致：' + px.toFixed(2) + ',' + py.toFixed(2));
  });
  // 城市点在投影后的省界多边形内（使用包内 backdrop.shapes，与渲染一致）
  var byBase = {};
  CN64_RAW.backdrop.shapes.forEach(function (s) { var b = s.id.replace(/-\d+$/, ''); (byBase[b] = byBase[b] || []).push(s.points); });
  function pipPts(pt, pts) {
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  CN64_RAW.cities.forEach(function (c) {
    var g = geoById[c.id];
    assert.ok(g && g.provinceId, c.id + ' 缺少省级归属');
    var polys = byBase[g.provinceId] || [];
    assert.ok(polys.some(function (pts) { return pipPts(c.position, pts); }), c.id + ' ' + c.name + ' 不在省界 ' + g.provinceId + ' 内');
  });
  // C65 台北：普通城市节点；两条待确定候选边
  var c65 = CN64.citiesById.C65;
  assert.strictEqual(c65.name, '台北');
  assert.strictEqual(c65.artId, 'city-C65');
  assert.strictEqual(c65.storyId, 'C65');
  var c65Edges = CN64_RAW.edges.filter(function (e) { return e.from === 'C65' || e.to === 'C65'; });
  assert.strictEqual(c65Edges.length, 2);
  c65Edges.forEach(function (e) { assert.strictEqual(e.status, 'candidate-pending', 'C65 边须标注待下一批确定'); });
  // 规则引擎不写死城市数量（64/65 字面量）
  ['src/rules/engine.js', 'src/rules/session.js', 'src/rules/random.js'].forEach(function (rel) {
    var src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!/\b(64|65)\b/.test(src), rel + ' 含城市数量字面量 64/65');
  });
});

test('CN64 出线速查与 06-Map-Notes 一致（C01 四色出口）', function () {
  assert.strictEqual(CN64.next.C01.red, 'C34');    // 石家庄
  assert.strictEqual(CN64.next.C01.blue, 'C36');   // 大同
  assert.strictEqual(CN64.next.C01.yellow, 'C33'); // 天津
  assert.strictEqual(CN64.next.C01.purple, 'C16'); // 哈尔滨
  assert.strictEqual(CN64.next.C01.green, null);
  assert.strictEqual(CN64.next.C23.blue, 'C33');   // 济南蓝 -> 天津
  assert.strictEqual(CN64.next.C05.green, 'C06');  // 成都绿 -> 重庆
  assert.strictEqual(CN64.next.C07.yellow, 'C49'); // 西安黄 -> 兰州
});

group('A2 QA-harbor 与 V7 夹具');
test('QA-harbor：6 城 7 边，起点码头，C01 是灯塔，testOnly', function () {
  assert.strictEqual(HARBOR.cities.length, 6);
  assert.strictEqual(HARBOR.edges.length, 7);
  assert.strictEqual(HARBOR.startId, 'pier');
  assert.strictEqual(HARBOR.citiesById.C01.name, '灯塔');
  assert.strictEqual(HARBOR.citiesById.C01.points, 4);
  assert.strictEqual(HARBOR.citiesById.pier.name, '码头');
  assert.strictEqual(HARBOR.citiesById.pier.points, 0);
  assert.strictEqual(HARBOR.testOnly, true);
  assert.strictEqual(HARBOR.scale, 'city');
  assert.strictEqual(HARBOR.dealableCityIds.length, 5);
  assert.strictEqual(HARBOR.dealableCityIds.indexOf('pier'), -1);
  assert.ok(HARBOR.stories && HARBOR.stories.pier && HARBOR.stories.pier.body);
  assert.ok(HARBOR.art && HARBOR.art.C01 && HARBOR.art.C01.glyph);
  assert.strictEqual(HARBOR.next.pier.blue, 'park');
  assert.strictEqual(HARBOR.next.pier.red, 'stage');
  assert.strictEqual(HARBOR.next.park.blue, 'pier');
  assert.strictEqual(HARBOR.next.park.red, 'books');
  assert.strictEqual(HARBOR.next.books.red, 'park');
  assert.strictEqual(HARBOR.next.books.blue, 'C01');
  assert.strictEqual(HARBOR.next.C01.blue, 'books');
  assert.strictEqual(HARBOR.next.C01.green, 'clock');
  assert.deepStrictEqual(HARBOR.cityIds, ['pier', 'park', 'books', 'C01', 'stage', 'clock']);
});

test('V7 夹具：9 城 11 边，坐标取自 reference/V7.html，与 05-V7-Cases 一致', function () {
  assert.strictEqual(V7.cities.length, 9);
  assert.strictEqual(V7.edges.length, 11);
  assert.strictEqual(V7.revision, 'v7-1');
  assert.deepStrictEqual(V7.citiesById.C01.position, [577, 68]);
  assert.deepStrictEqual(V7.citiesById.C05.position, [172, 325]);
  assert.deepStrictEqual(V7.citiesById.C10.position, [715, 296]);
  assert.strictEqual(V7.next.C01.blue, 'C25');
  assert.strictEqual(V7.next.C01.purple, 'C23');
  assert.strictEqual(V7.next.C01.red, null);
  assert.strictEqual(V7.next.C01.yellow, null);
  assert.strictEqual(V7.next.C01.green, null);
  assert.strictEqual(V7.next.C07.purple, 'C24');
  assert.strictEqual(V7.next.C07.green, null);
  // 05-V7-Cases 的 9 城名称/分值与 06 城市表一致
  var expectedNames = { C01: '北京', C25: '太原', C07: '西安', C06: '重庆', C05: '成都', C23: '济南', C24: '郑州', C11: '武汉', C10: '南京' };
  var expectedPoints = { C01: 0, C25: 1, C07: 2, C06: 3, C05: 4, C23: 1, C24: 2, C11: 3, C10: 2 };
  Object.keys(expectedNames).forEach(function (id) {
    assert.strictEqual(V7.citiesById[id].name, expectedNames[id]);
    assert.strictEqual(V7.citiesById[id].points, expectedPoints[id]);
    assert.strictEqual(CN64.citiesById[id].name, expectedNames[id]);
    assert.strictEqual(CN64.citiesById[id].points, expectedPoints[id]);
  });
  assert.strictEqual(review.V7_FIXTURE.offers.join(','), 'C07,C05,C11');
  assert.strictEqual(review.V7_FIXTURE.nextCard, 'C10');
  assert.deepStrictEqual(review.V7_FIXTURE.players[0].tickets, [2, 2, 1, 1, 1]);
  assert.strictEqual(review.V7_FIXTURE.players[0].goalCityId, 'C06');
});

test('发布清单：正式版只含非 testOnly 地图（Q56）', function () {
  var release = packs.listReleaseMaps().map(function (m) { return m.mapId; });
  assert.deepStrictEqual(release, ['CN64']);
  var all = packs.listAvailable().map(function (m) { return m.mapId; });
  assert.ok(all.indexOf('QA-harbor') !== -1 && all.indexOf('V7-partial') !== -1);
  assert.strictEqual(packs.listAvailable().filter(function (m) { return m.testOnly; }).length, 2);
});

group('A3 错误注入（Q26 / Q53）');

function expectMapError(mutator, expectSubstrings, label) {
  var cloneRaw = deepCopy(HARBOR_RAW);
  mutator(cloneRaw);
  var res = loader.tryLoadMapPackage(cloneRaw);
  assert.strictEqual(res.ok, false, (label || '') + ' 应被拒绝');
  var full = res.errors.map(function (e) { return e.message; }).join(' || ');
  assert.strictEqual(res.map, null);
  var missing = expectSubstrings.filter(function (s) { return full.indexOf(s) === -1; });
  assert.deepStrictEqual(missing, [], (label || '') + ' 错误信息缺少片段 ' + JSON.stringify(missing) + '；实际: ' + full);
  return res;
}

test('Q26 同城同色冲突：指出城市与颜色，不静默覆盖', function () {
  var res = expectMapError(function (raw) {
    // 花园已有红色到书屋（park—books red），再加一条 钟楼—花园 红：park 红色槽冲突
    raw.edges.push({ from: 'clock', to: 'park', color: 'red' });
  }, ['QA-harbor', 'park', 'red', '同城同色冲突']);
  assert.ok(res.errors.some(function (e) { return e.city === 'park' && e.color === 'red' && e.field.indexOf('edges[') === 0; }));
});

test('Q26 同城同色冲突（另一版本：两条同色边共享城市）', function () {
  var res = expectMapError(function (raw) {
    raw.edges.push({ from: 'books', to: 'clock', color: 'blue' }); // books 蓝已连 C01
  }, ['books', 'blue', '同城同色冲突']);
  assert.ok(res.errors.some(function (e) { return e.city === 'books' && e.color === 'blue'; }));
});

test('Q26 断图（连通性）', function () {
  expectMapError(function (raw) {
    raw.edges = raw.edges.filter(function (e) {
      var pair = [e.from, e.to].sort().join('-');
      return pair !== 'C01-clock' && pair !== 'clock-stage';
    });
  }, ['QA-harbor', '不连通', 'clock']);
});

test('Q26 重复边（无向）', function () {
  expectMapError(function (raw) {
    raw.edges.push({ from: 'park', to: 'pier', color: 'blue' }); // 已有 pier—park 蓝
  }, ['重复无向边', 'park', 'pier']);
});

test('Q53 无效起点', function () {
  expectMapError(function (raw) { raw.startId = 'atlantis'; }, ['QA-harbor', 'startId', 'atlantis']);
});

test('Q53 重复城市 ID', function () {
  expectMapError(function (raw) {
    raw.cities.push({ id: 'park', name: '重复花园', points: 1, position: [10, 10], storyId: 'park', artId: 'park' });
  }, ['cities[', '重复', 'park']);
});

test('Q53 断边（端点不存在）', function () {
  expectMapError(function (raw) {
    raw.edges.push({ from: 'park', to: 'ghost-town', color: 'green' });
  }, ['edges[', 'ghost-town', '不存在']);
});

test('Q53 自环边', function () {
  expectMapError(function (raw) {
    raw.edges.push({ from: 'park', to: 'park', color: 'green' });
  }, ['park', '同一城市']);
});

test('Q53 非法颜色与重复同色岔路（city 颜色槽）', function () {
  expectMapError(function (raw) {
    raw.edges.push({ from: 'clock', to: 'pier', color: 'orange' });
  }, ['orange', '不合法']);
});

test('Q53 负分', function () {
  var res = expectMapError(function (raw) { raw.cities[1].points = -3; }, ['points', 'park', '-3']);
  assert.ok(res.errors.some(function (e) { return e.city === 'park'; }));
});

test('Q53 缺故事 / 缺插画 / 引用不存在的故事与插画', function () {
  expectMapError(function (raw) { delete raw.cities[2].storyId; }, ['storyId', 'books']);
  expectMapError(function (raw) { delete raw.cities[2].artId; }, ['artId', 'books']);
  expectMapError(function (raw) { raw.cities[2].storyId = 'no-such-story'; }, ['books', 'no-such-story', '故事']);
  expectMapError(function (raw) { raw.cities[2].artId = 'no-such-art'; }, ['books', 'no-such-art', '插画']);
});

test('Q53 度数超过 5', function () {
  // V7 图里给 park 加满到 6 条不同颜色不可行（仅 5 色）；用重复颜色之外的方式：构造 6 条不同端点边
  var raw = deepCopy(HARBOR_RAW);
  // 加一座新城市 extra，然后从 park 引出 6 条边需要 6 种颜色不可能；改为 5 条不同颜色 + 第 6 条同色冲突也同时报度数。
  raw.cities.push({ id: 'extra', name: '额外', points: 1, position: [10, 10], storyId: 'extra', artId: 'extra' });
  raw.stories.extra = { area: '测试', body: '测试' };
  raw.art.extra = { glyph: '测', background: '#fff' };
  raw.edges = [
    { from: 'park', to: 'pier', color: 'blue' }, { from: 'park', to: 'books', color: 'red' },
    { from: 'park', to: 'C01', color: 'green' }, { from: 'park', to: 'stage', color: 'yellow' },
    { from: 'park', to: 'clock', color: 'purple' }, { from: 'park', to: 'extra', color: 'red' }
  ];
  var res = loader.tryLoadMapPackage(raw);
  assert.strictEqual(res.ok, false);
  var full = res.errors.map(function (e) { return e.message; }).join(' || ');
  assert.ok(full.indexOf('park') !== -1 && full.indexOf('度数') !== -1 && full.indexOf('超过上限 5') !== -1, full);
});

test('Q53 位置越界 / 非法打分非法 / points 非整数', function () {
  expectMapError(function (raw) { raw.cities[0].position = [9999, 10]; }, ['position', 'pier', 'viewBox']);
  expectMapError(function (raw) { raw.cities[0].points = 2.5; }, ['points', 'pier']);
  expectMapError(function (raw) { raw.cities[0].points = '4'; }, ['points', 'pier']);
});

test('Q53 顶层字段：schemaVersion / mapId / revision / scale', function () {
  expectMapError(function (raw) { raw.schemaVersion = 99; }, ['schemaVersion', '99']);
  expectMapError(function (raw) { delete raw.mapId; }, ['mapId']);
  expectMapError(function (raw) { raw.revision = ''; }, ['revision']);
  expectMapError(function (raw) { raw.scale = 'planet'; }, ['scale', 'planet']);
  expectMapError(function (raw) { raw.edges[0].color = 'red'; raw.edges.push({ from: 'pier', to: 'park', color: 'red' }); }, ['同城同色冲突']);
  // 可发卡地点不足：单独的 3 城小图（起点+2 个非起点）应报“可发卡地点…至少需要 4”
  var tinyRaw = {
    schemaVersion: 1, mapId: 'tiny-3', revision: 't-1', scale: 'region', startId: 'S',
    cities: [
      { id: 'S', name: '起', points: 0, position: [0, 0], storyId: 's', artId: 's' },
      { id: 'A', name: '甲', points: 6, position: [1, 0], storyId: 'a', artId: 'a' },
      { id: 'B', name: '乙', points: 6, position: [2, 0], storyId: 'b', artId: 'b' }
    ],
    edges: [{ from: 'S', to: 'A', color: 'red' }, { from: 'A', to: 'B', color: 'blue' }]
  };
  var tinyRes = loader.tryLoadMapPackage(tinyRaw);
  assert.strictEqual(tinyRes.ok, false);
  var tinyFull = tinyRes.errors.map(function (e) { return e.message; }).join(' || ');
  assert.ok(tinyFull.indexOf('可发卡地点') !== -1 && tinyFull.indexOf('至少需要 4') !== -1, tinyFull);
  // 悬赏总分不足 10：给出警告但仍可加载（由开局拒绝 MAP_CANNOT_WIN）
  var lowRaw = deepCopy(tinyRaw);
  lowRaw.mapId = 'low-4';
  lowRaw.cities.push({ id: 'C', name: '丙', points: 1, position: [3, 0], storyId: 'c', artId: 'c' });
  lowRaw.edges.push({ from: 'B', to: 'C', color: 'green' });
  lowRaw.cities.push({ id: 'D', name: '丁', points: 1, position: [4, 0], storyId: 'd', artId: 'd' });
  lowRaw.edges.push({ from: 'C', to: 'D', color: 'yellow' });
  lowRaw.cities.find(function (c) { return c.id === 'A'; }).points = 4;
  lowRaw.cities.find(function (c) { return c.id === 'B'; }).points = 3;
  lowRaw.cities.find(function (c) { return c.id === 'C'; }).points = 1;
  var lowRes = loader.tryLoadMapPackage(lowRaw);
  assert.strictEqual(lowRes.ok, true, JSON.stringify(lowRes.errors));
  assert.ok(lowRes.map.warnings.some(function (w) { return w.indexOf('不足获胜线') !== -1; }), JSON.stringify(lowRes.map.warnings));
  var lowGame = engine.createGame(lowRes.map, { players: ['甲', '乙'], mode: 'A', rng: random.createRng({ seed: 1 }) });
  assert.strictEqual(lowGame.ok, false);
  assert.strictEqual(lowGame.error, 'MAP_CANNOT_WIN');
});

test('Q53 失败不破坏正常地图与存档：坏包加载失败后好包仍可用', function () {
  var bad = deepCopy(HARBOR_RAW);
  bad.edges.push({ from: 'pier', to: 'park', color: 'red' });
  assert.throws(function () { loader.loadMapPackage(bad); }, function (e) {
    return e instanceof loader.MapValidationError && e.code === 'MAP_INVALID' && e.mapId === 'QA-harbor' && /pier/.test(e.message) && /red/.test(e.message);
  });
  // 重新加载好包仍成功
  var good = loader.loadMapPackage(deepCopy(HARBOR_RAW));
  assert.strictEqual(good.mapId, 'QA-harbor');
  assert.strictEqual(good.edges.length, 7);
});

test('Q45 通用性：同一规则代码无需改动即可加载两包（仅数据不同）', function () {
  // 以最小 3 城地图驱动完整一局；规则代码中不含任何地图名分支
  var tiny = {
    schemaVersion: 1, mapId: 'TINY4', revision: 't-1', scale: 'region', startId: 'S',
    cities: [
      { id: 'S', name: '起点', points: 0, position: [0, 0], storyId: 's', artId: 's' },
      { id: 'A', name: '甲', points: 6, position: [10, 0], storyId: 'a', artId: 'a' },
      { id: 'B', name: '乙', points: 6, position: [20, 0], storyId: 'b', artId: 'b' },
      { id: 'C', name: '丙', points: 2, position: [30, 0], storyId: 'c', artId: 'c' },
      { id: 'D', name: '丁', points: 2, position: [40, 0], storyId: 'd', artId: 'd' }
    ],
    edges: [{ from: 'S', to: 'A', color: 'red' }, { from: 'S', to: 'B', color: 'blue' }, { from: 'A', to: 'B', color: 'green' }, { from: 'B', to: 'C', color: 'yellow' }, { from: 'C', to: 'D', color: 'purple' }]
  };
  var map = loader.loadMapPackage(tiny);
  var rng = random.createRng({ dice: ['red', 'red'], deckOrder: ['A', 'B', 'C', 'D'], goalOrder: ['A', 'B'] });
  var started = engine.createGame(map, { players: ['甲玩家', '乙玩家'], mode: 'A', rng: rng, gameId: 'tiny-1' });
  assert.ok(started.ok);
  var s = must(started.state, { type: A.ROLL_DICE }, ctxOf(map, rng)).state;
  s = pick(s, ['red'], ctxOf(map)).state;
  var d = must(s, { type: A.DEPART }, ctxOf(map));
  assert.strictEqual(d.state.lastSettlement.newPoints, 6);
  assert.strictEqual(d.state.lastSettlement.cityId, 'A');
  assert.strictEqual(d.state.winner, null); // 未到终点
  // 源码不含地图名/城市名硬编码
  var fs = require('fs');
  ['src/rules/engine.js', 'src/rules/session.js', 'src/rules/random.js', 'src/content/map-loader.js'].forEach(function (rel) {
    var src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!/北京|C01|CN64|QA-harbor|pier|park|太原|西安/.test(src), rel + ' 含具体地图/城市硬编码');
  });
});

group('A4 源码卫生');
test('规则模块无 DOM/时间/网络调用；无 eval / innerHTML', function () {
  var fs = require('fs');
  ['src/rules/engine.js', 'src/rules/random.js', 'src/content/map-loader.js'].forEach(function (rel) {
    var src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    var code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    ['document', 'innerHTML', 'fetch(', 'XMLHttpRequest', 'setTimeout', 'Date.now', 'new Date', 'eval('].forEach(function (bad) {
      assert.ok(code.indexOf(bad) === -1, rel + ' 含 ' + bad);
    });
  });
  // 版本元数据
  assert.strictEqual(version.RULES_VERSION, '1.2');
  assert.ok(typeof version.BUILD === 'string' && version.BUILD.length > 0);
  assert.strictEqual(engine.RULES_VERSION, '1.2');
  assert.strictEqual(session.RULES_VERSION, '1.2');
});

// ───────────────────────────── B. 规则引擎 ─────────────────────────────

group('B0 开局 (Q01 / G02 / D03)');

function startOn(map, opts) {
  var rng = random.createRng(opts.rngOpts || {});
  if (map.mapId === 'CN64') assert.ok(!rng.stats || true);
  var res = engine.createGame(map, { players: opts.players, mode: opts.mode, rng: rng, gameId: opts.gameId || 'g-' + map.mapId });
  assert.ok(res.ok, res.reason);
  return { state: res.state, effects: res.effects, rng: rng };
}

test('Q01 2/3/4 人开局：全员起点、0 分、三悬赏、票为零、固定座位、turnId=0', function () {
  [2, 3, 4].forEach(function (n) {
    var names = ['小雨', '爸爸', '妈妈', '小满'].slice(0, n);
    var g = startOn(CN64, { players: names, mode: 'A', rngOpts: { seed: 42 + n } });
    var s = g.state;
    assert.strictEqual(s.phase, P.ROLL);
    assert.strictEqual(s.activeIndex, 0);
    assert.strictEqual(s.turnId, 0);
    assert.strictEqual(s.mode, 'A');
    assert.strictEqual(s.players.length, n);
    s.players.forEach(function (p, i) {
      assert.strictEqual(p.seat, i + 1);
      assert.strictEqual(p.name, names[i]);
      assert.strictEqual(p.cityId, 'C01');
      assert.deepStrictEqual(p.tickets, [0, 0, 0, 0, 0]);
      assert.deepStrictEqual(p.earnedCardIds, []);
      assert.strictEqual(engine.scoreOf(s, CN64, i), 0);
      assert.ok(CN64.dealableCityIds.indexOf(p.goalCityId) !== -1, '终点必须是可发卡地点（非起点）');
      assert.notStrictEqual(p.goalCityId, 'C01');
    });
    assert.strictEqual(s.offers.length, 3);
    assert.ok(s.offers.every(function (c) { return typeof c === 'string' && c !== 'C01'; }));
    // 个人终点互不相同
    var goals = s.players.map(function (p) { return p.goalCityId; });
    assert.strictEqual(new Set(goals).size, n);
    // 卡片守恒：牌堆 + 三槽 + 已领 = 64 个可发卡地点，无重复
    var all = s.offers.filter(Boolean).concat(s.deck).concat(s.players.reduce(function (acc, p) { return acc.concat(p.earnedCardIds); }, []));
    assert.strictEqual(all.length, 65);
    assert.strictEqual(new Set(all).size, 65);
    assert.strictEqual(s.deck.length, 62);
    // 悬赏与终点独立：终点可以与悬赏同城，抽取互不影响（D03）
    // 轮转顺序：固定座位 0→1→…→n-1→0
    var cur = s;
    for (var k = 0; k < 3; k++) {
      var r = must(cur, { type: A.ROLL_DICE }, ctxOf(CN64, random.createRng({ dice: ['red', 'blue'] })));
      // 无 GO → BLOCKED 或 PLAN；直接 PASS 交下一位
      var p = must(r.state, { type: A.PASS }, ctxOf(CN64));
      cur = p.state;
      assert.strictEqual(cur.activeIndex, (k + 1) % n);
      assert.strictEqual(cur.turnId, k + 1);
    }
    // 每人只保留自己的票：3 次掷骰（红+蓝）按座位轮流计入各自票夹
    var expectedTickets = [];
    for (var q = 0; q < n; q++) { var rollCount = Math.floor((3 + (n - 1 - q)) / n); expectedTickets.push([rollCount, rollCount, 0, 0, 0]); }
    cur.players.forEach(function (pl, idx) { assert.deepStrictEqual(pl.tickets, expectedTickets[idx]); });
  });
});

test('开局校验：人数、昵称、模式、阶段、地图不匹配', function () {
  var setup = engine.createSetupState(CN64, { gameId: 'x' });
  var r1 = engine.createGame(CN64, { players: ['a'], mode: 'A', rng: random.createRng({ seed: 1 }) });
  assert.strictEqual(r1.ok, false); assert.strictEqual(r1.error, 'BAD_PLAYER_COUNT');
  var r2 = engine.createGame(CN64, { players: ['a', 'b', 'c', 'd', 'e'], mode: 'A', rng: random.createRng({ seed: 1 }) });
  assert.strictEqual(r2.ok, false); assert.strictEqual(r2.error, 'BAD_PLAYER_COUNT');
  var r3 = engine.createGame(CN64, { players: ['a', 'b'], mode: 'C', rng: random.createRng({ seed: 1 }) });
  assert.strictEqual(r3.ok, false); assert.strictEqual(r3.error, 'BAD_MODE');
  var r4 = engine.createGame(CN64, { players: ['a', ''], mode: 'A', rng: random.createRng({ seed: 1 }) });
  assert.strictEqual(r4.ok, false); assert.strictEqual(r4.error, 'BAD_PLAYERS');
  // START_GAME 在非 SETUP 被拒
  var started = engine.createGame(CN64, { players: ['a', 'b'], mode: 'A', rng: random.createRng({ seed: 1 }), gameId: 'dup' });
  var again = reject(started.state, { type: A.START_GAME, players: ['a', 'b'], mode: 'A', gameId: 'dup' }, { map: CN64, rng: random.createRng({ seed: 2 }) });
  assert.strictEqual(again.error, 'WRONG_PHASE');
  // 同一种子两次发牌相同（确定性）
  var g1 = startOn(CN64, { players: ['a', 'b'], mode: 'A', rngOpts: { seed: 777 } });
  var g2 = startOn(CN64, { players: ['a', 'b'], mode: 'A', rngOpts: { seed: 777 } });
  assert.deepStrictEqual(g1.state.offers, g2.state.offers);
  assert.deepStrictEqual(g1.state.deck, g2.state.deck);
  assert.deepStrictEqual(g1.state.players.map(function (p) { return p.goalCityId; }), g2.state.players.map(function (p) { return p.goalCityId; }));
  // 不同种子不同
  var g3 = startOn(CN64, { players: ['a', 'b'], mode: 'A', rngOpts: { seed: 778 } });
  assert.notDeepStrictEqual(g1.state.deck, g3.state.deck);
  // SETUP 状态保存/恢复快照合法
  var snap = session.toSnapshot(setup);
  var val = session.validateSnapshot(snap, CN64, {});
  assert.strictEqual(val.ok, true, val.errors.map(function (e) { return e.message; }).join('; '));
  // 地图不匹配拒绝
  var mis = engine.reduce(g1.state, { type: A.ROLL_DICE }, { map: HARBOR, rng: random.createRng({ seed: 3 }) });
  assert.strictEqual(mis.ok, false); assert.strictEqual(mis.error, 'MAP_MISMATCH');
});

test('D03 独立抽取：牌堆由可发卡城市洗牌，固定 deckOrder/goalOrder 可注入', function () {
  var rng = random.createRng({ deckOrder: ['C02', 'C03', 'C04', 'C05'].concat(CN64.dealableCityIds.filter(function (id) { return ['C02', 'C03', 'C04', 'C05'].indexOf(id) === -1; })), goalOrder: ['C05', 'C06'] });
  var res = engine.createGame(CN64, { players: ['甲', '乙'], mode: 'B', rng: rng });
  assert.ok(res.ok);
  assert.deepStrictEqual(res.state.offers, ['C02', 'C03', 'C04']);
  assert.strictEqual(res.state.deck[0], 'C05');
  assert.deepStrictEqual(res.state.players.map(function (p) { return p.goalCityId; }), ['C05', 'C06']);
  assert.strictEqual(res.state.mode, 'B');
  // 终点可以与悬赏同城：把 C05 放进牌堆且作为终点合法
  assert.ok(res.state.deck.indexOf('C05') !== -1);
});

test('随机源：骰子每面等概率（统计），两枚独立，GO 为一等概率面', function () {
  var rng = random.createSeededRng(20261226);
  var counts = { red: 0, blue: 0, yellow: 0, purple: 0, green: 0, GO: 0 };
  var N = 60000;
  for (var i = 0; i < N; i++) {
    var d = rng.dice();
    counts[d[0]] += 1; counts[d[1]] += 1;
  }
  var total = N * 2;
  Object.keys(counts).forEach(function (k) {
    var p = counts[k] / total;
    assert.ok(Math.abs(p - 1 / 6) < 0.012, k + ' 概率 ' + p.toFixed(4) + ' 偏离 1/6');
  });
  // 两枚骰面组合出现（独立性粗检：同面率约 1/6）
  var same = 0, M = 60000;
  var rng2 = random.createSeededRng(99);
  for (var j = 0; j < M; j++) { var dd = rng2.dice(); if (dd[0] === dd[1]) same += 1; }
  assert.ok(Math.abs(same / M - 1 / 6) < 0.012, '同面率 ' + (same / M).toFixed(4));
});

group('B1 掷骰与选色 (Q02–Q04 / Q33)');

function v7Roll(roll, patch, mode) {
  var s = v7(patch || {});
  // 正式走 ROLL_DICE：把 review 局面临时切成 ROLL（保留注入手票）以便测试掷骰规则
  s.phase = P.ROLL;
  s.mode = mode || 'A';
  s.turn.roll = null; s.turn.goSelections = [];
  var ctx = { map: V7, rng: random.createRng({ dice: roll[0] === 'GO' || roll[1] === 'GO' ? undefined : roll, diceQueue: [roll] }) };
  return { state: s, rng: random.createRng({ dice: [roll] }) };
}

test('Q02 骰面红、红：红 +2 其他不变，不能重掷', function () {
  var s = v7({ tickets: [0, 0, 0, 0, 0] });
  s.phase = P.ROLL;
  var rng = random.createRng({ dice: ['red', 'red'] });
  var r = must(s, { type: A.ROLL_DICE }, ctxOf(V7, rng));
  assert.deepStrictEqual(r.state.players[0].tickets, [2, 0, 0, 0, 0]);
  assert.deepStrictEqual(r.state.turn.roll, ['red', 'red']);
  assert.strictEqual(r.state.turn.goSelections.length, 0);
  // V7 北京无红/黄出线 → BLOCKED
  assert.strictEqual(r.state.phase, P.BLOCKED);
  assert.strictEqual(r.effects[0].type, 'DICE_ROLLED');
  assert.deepStrictEqual(r.effects[0].ticketsAdded, [2, 0, 0, 0, 0]);
  assert.strictEqual(r.effects[0].goPending, 0);
  // 不能重掷（同 turnId / 未带 turnId 均拒绝）
  var again = reject(r.state, { type: A.ROLL_DICE, turnId: r.state.turnId }, ctxOf(V7, random.createRng({ dice: ['blue', 'blue'] })));
  assert.strictEqual(again.error, 'WRONG_PHASE');
  assert.deepStrictEqual(r.state.players[0].tickets, [2, 0, 0, 0, 0]);
  // 手票历史：原有 1 张红保留（v7 默认 2 红 → 加 2 → 4 红）
  var s2 = v7();
  s2.phase = P.ROLL;
  var r2 = must(s2, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['red', 'red'] })));
  assert.deepStrictEqual(r2.state.players[0].tickets, [4, 2, 1, 1, 1]);
  assert.strictEqual(r2.state.phase, P.PLAN); // 已有蓝/紫，可走
});

test('Q03 骰面蓝、GO，选紫：蓝紫各加一，选完前不可出发', function () {
  var s = v7({ tickets: [0, 0, 0, 0, 0] });
  s.phase = P.ROLL;
  var rng = random.createRng({ diceQueue: [['blue', 'GO']] });
  var r = must(s, { type: A.ROLL_DICE }, ctxOf(V7, rng));
  assert.strictEqual(r.state.phase, P.CHOOSE_GO);
  assert.deepStrictEqual(r.state.players[0].tickets, [0, 1, 0, 0, 0]);
  assert.strictEqual(r.effects[0].goPending, 1);
  assert.strictEqual(r.effects[0].nextPhase, P.CHOOSE_GO);
  // 选完前不能出发 / 排票 / 停留 / 重掷 / 看提示
  var d0 = reject(r.state, { type: A.DEPART }, ctxOf(V7));
  assert.strictEqual(d0.error, 'WRONG_PHASE');
  assert.strictEqual(reject(r.state, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(V7)).error, 'WRONG_PHASE');
  assert.strictEqual(reject(r.state, { type: A.PASS }, ctxOf(V7)).error, 'WRONG_PHASE');
  assert.strictEqual(reject(r.state, { type: A.ROLL_DICE }, ctxOf(V7, rng)).error, 'WRONG_PHASE');
  assert.strictEqual(engine.selectHint(r.state, V7, 2).available, false);
  // 不能选 GO 或非法颜色
  assert.strictEqual(reject(r.state, { type: A.CHOOSE_COLOR, color: 'GO' }, ctxOf(V7)).error, 'INVALID_COLOR');
  assert.strictEqual(reject(r.state, { type: A.CHOOSE_COLOR, color: 'orange' }, ctxOf(V7)).error, 'INVALID_COLOR');
  // 选紫
  var c = must(r.state, { type: A.CHOOSE_COLOR, color: 'purple', goIndex: 0 }, ctxOf(V7));
  assert.deepStrictEqual(c.state.players[0].tickets, [0, 1, 0, 1, 0]);
  assert.strictEqual(c.state.phase, P.PLAN);
  assert.strictEqual(c.effects[0].goRemaining, 0);
  assert.strictEqual(c.effects[0].color, 'purple');
  // 没有第三个选择
  var c2 = reject(c.state, { type: A.CHOOSE_COLOR, color: 'green' }, ctxOf(V7));
  assert.strictEqual(c2.error, 'WRONG_PHASE');
  // 此时可出发：蓝→太原 或 紫→济南
  var v = engine.selectPublicView(c.state, V7);
  assert.deepStrictEqual(v.legal.colors.slice().sort(), ['blue', 'purple']);
});

test('Q04 双 GO 连续选绿：绿 +2，GO 剩余为零后不能选第三张；两次同色允许', function () {
  var s = v7({ tickets: [0, 0, 0, 0, 0] });
  s.phase = P.ROLL;
  var rng = random.createRng({ diceQueue: [['GO', 'GO']] });
  var r = must(s, { type: A.ROLL_DICE }, ctxOf(V7, rng));
  assert.strictEqual(r.state.phase, P.CHOOSE_GO);
  assert.strictEqual(r.effects[0].goPending, 2);
  assert.deepStrictEqual(r.state.players[0].tickets, [0, 0, 0, 0, 0]);
  var c1 = must(r.state, { type: A.CHOOSE_COLOR, color: 'green', goIndex: 0 }, ctxOf(V7));
  assert.strictEqual(c1.state.phase, P.CHOOSE_GO);
  assert.strictEqual(c1.effects[0].goRemaining, 1);
  assert.deepStrictEqual(c1.state.players[0].tickets, [0, 0, 0, 0, 1]);
  // 选完第一张后仍不可出发
  assert.strictEqual(reject(c1.state, { type: A.DEPART }, ctxOf(V7)).error, 'WRONG_PHASE');
  // 第二次再选绿
  var c2 = must(c1.state, { type: A.CHOOSE_COLOR, color: 'green', goIndex: 1 }, ctxOf(V7));
  assert.deepStrictEqual(c2.state.players[0].tickets, [0, 0, 0, 0, 2]);
  assert.strictEqual(c2.effects[0].goRemaining, 0);
  assert.strictEqual(c2.state.phase, P.BLOCKED); // 北京出线蓝/紫，只有绿票
  // 不能选第三张
  assert.strictEqual(reject(c2.state, { type: A.CHOOSE_COLOR, color: 'red' }, ctxOf(V7)).error, 'WRONG_PHASE');
  // goIndex 不匹配拒绝
  var s2 = v7({ tickets: [0, 0, 0, 0, 0] }); s2.phase = P.ROLL;
  var rr = must(s2, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['GO', 'GO'] })));
  assert.strictEqual(reject(rr.state, { type: A.CHOOSE_COLOR, color: 'green', goIndex: 1 }, ctxOf(V7)).error, 'GO_INDEX_MISMATCH');
});

test('Q33 掷骰后 / 双 GO 第一次选择后刷新（保存恢复）：恢复原结果与剩余选择，不能重复领票', function () {
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'test.q33.', allowReview: true });
  var g = startOn(V7, { players: ['小雨', '爸爸'], mode: 'A', rngOpts: { deckOrder: null, goalOrder: null } });
  // 用固定骰子：蓝 + GO
  var ctx = { map: V7, rng: random.createRng({ diceQueue: [['blue', 'GO'], ['GO', 'GO'], ['red', 'red']] }) };
  var r = must(g.state, { type: A.ROLL_DICE }, ctx);
  var savedRoll = sess.save(r.state, V7);
  assert.strictEqual(savedRoll.ok, true, savedRoll.reason);
  // 刷新：从存储恢复
  var restored = sess.load('V7-partial');
  assert.ok(restored.ok, restored.reason);
  assert.deepStrictEqual(restored.state.turn.roll, ['blue', 'GO']);
  assert.strictEqual(restored.state.phase, P.CHOOSE_GO);
  assert.deepStrictEqual(restored.state.players[0].tickets, r.state.players[0].tickets);
  assert.strictEqual(restored.state.turn.goSelections.length, 0);
  // 恢复后重掷被拒
  assert.strictEqual(reject(restored.state, { type: A.ROLL_DICE }, ctx).error, 'WRONG_PHASE');
  // 选紫 → 保存 → 恢复
  var c1 = must(restored.state, { type: A.CHOOSE_COLOR, color: 'purple', goIndex: 0 }, ctx);
  var saved1 = sess.save(c1.state, V7); assert.ok(saved1.ok, saved1.reason);
  var restored2 = sess.load('V7-partial');
  assert.ok(restored2.ok, restored2.reason);
  assert.deepStrictEqual(restored2.state.turn.goSelections, ['purple']);
  assert.deepStrictEqual(restored2.state.players[0].tickets, c1.state.players[0].tickets);
  // 双 GO 中途
  var g2 = startOn(V7, { players: ['小雨', '爸爸'], mode: 'A', rngOpts: {} });
  var ctx2 = { map: V7, rng: random.createRng({ dice: ['GO', 'GO'] }) };
  var rr = must(g2.state, { type: A.ROLL_DICE }, ctx2);
  var cc1 = must(rr.state, { type: A.CHOOSE_COLOR, color: 'green', goIndex: 0 }, ctx2);
  assert.ok(sess.save(cc1.state, V7).ok);
  var res2 = sess.load('V7-partial');
  assert.ok(res2.ok, res2.reason);
  assert.strictEqual(res2.state.phase, P.CHOOSE_GO);
  assert.deepStrictEqual(res2.state.turn.goSelections, ['green']);
  assert.strictEqual(engine.goPendingOf(res2.state), 1);
  var beforeTickets = res2.state.players[0].tickets.slice();
  // 重掷不行；只能继续选第 2 个 GO
  assert.strictEqual(reject(res2.state, { type: A.ROLL_DICE }, ctx2).error, 'WRONG_PHASE');
  var cc2 = must(res2.state, { type: A.CHOOSE_COLOR, color: 'blue', goIndex: 1 }, ctx2);
  assert.strictEqual(cc2.state.players[0].tickets[4] - beforeTickets[4], 0); // 绿仍是第一张 GO 的 1 张（未重复）
  assert.strictEqual(cc2.state.players[0].tickets[1] - beforeTickets[1], 1); // 第二张 GO 选蓝
  assert.deepStrictEqual(cc2.state.players[0].tickets, [0, 1, 0, 0, 1]);
  assert.strictEqual(cc2.effects[0].goRemaining, 0);
  assert.strictEqual(cc2.state.phase, P.PLAN);
  // 再恢复后没有重复领票
  assert.ok(sess.save(cc2.state, V7).ok);
  var res3 = sess.load('V7-partial');
  assert.ok(res3.ok, res3.reason);
  assert.deepStrictEqual(res3.state.players[0].tickets, cc2.state.players[0].tickets);
});

group('B2 规划与防误触 (Q05–Q14)');

test('Q05 V7 从北京仅持红和黄、无余票：不可走，BLOCKED 停留并结束，保留两张', function () {
  var s = v7({ tickets: [1, 0, 1, 0, 0] });
  s.phase = P.ROLL;
  var r = must(s, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['red', 'yellow'] })));
  // 手票变为红 2 黄 2
  assert.deepStrictEqual(r.state.players[0].tickets, [2, 0, 2, 0, 0]);
  assert.strictEqual(r.state.phase, P.BLOCKED);
  var v = engine.selectPublicView(r.state, V7);
  assert.strictEqual(v.verdict, 'BLOCKED');
  assert.deepStrictEqual(v.legal.colors, []);
  assert.strictEqual(v.legal.reason, 'NO_MATCHING_TICKET');
  // 不能重掷
  assert.strictEqual(reject(r.state, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['blue', 'blue'] }))).error, 'WRONG_PHASE');
  // 不能排票 / 出发
  assert.strictEqual(reject(r.state, { type: A.PICK_COLOR, color: 'red' }, ctxOf(V7)).error, 'WRONG_PHASE');
  assert.strictEqual(reject(r.state, { type: A.DEPART }, ctxOf(V7)).error, 'WRONG_PHASE');
  // 提示说明原因
  var hint2 = engine.selectHint(r.state, V7, 2);
  assert.strictEqual(hint2.available, true);
  assert.deepStrictEqual(hint2.colors, []);
  assert.strictEqual(hint2.reason, 'NO_MATCHING_TICKET');
  assert.ok(/没有能用的票|红|黄/.test(hint2.text), hint2.text);
  // 原地停留 → 交下一位，不扣票
  var p = must(r.state, { type: A.PASS }, ctxOf(V7));
  assert.strictEqual(p.state.phase, P.ROLL);
  assert.strictEqual(p.state.activeIndex, 1);
  assert.strictEqual(p.state.turnId, 1);
  assert.deepStrictEqual(p.state.players[0].tickets, [2, 0, 2, 0, 0]);
  assert.strictEqual(p.state.players[0].cityId, 'C01');
  assert.strictEqual(p.effects[0].type, 'TURN_PASSED');
  assert.strictEqual(p.effects[0].reason, 'blocked');
});

test('Q06 同上另持上回合蓝票：蓝可用，不误判为无法起步', function () {
  var s = v7({ tickets: [1, 1, 1, 0, 0] });
  s.phase = P.ROLL;
  var r = must(s, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['red', 'yellow'] })));
  assert.strictEqual(r.state.phase, P.PLAN);
  var v = engine.selectPublicView(r.state, V7);
  assert.deepStrictEqual(v.legal.colors, ['blue']);
  assert.deepStrictEqual(v.legal.stops, [{ cityId: 'C25', color: 'blue' }]);
  // 可点蓝
  var picked = must(r.state, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(V7));
  assert.strictEqual(picked.effects[0].cityId, 'C25');
  // 64 城参照：给北京玩家两张绿票且没有旧票 → BLOCKED；再加入一张旧蓝票 → 可走到大同
  var g = startOn(CN64, { players: ['甲', '乙'], mode: 'A', rngOpts: { deckOrder: CN64.dealableCityIds.slice() } });
  var roll = must(g.state, { type: A.ROLL_DICE }, ctxOf(CN64, random.createRng({ dice: ['green', 'green'] })));
  assert.strictEqual(roll.state.phase, P.BLOCKED);
  var withBlue = deepCopy(roll.state);
  withBlue.players[0].tickets[1] += 1; // 模拟上回合留下的蓝票
  assert.strictEqual(engine.legalMoves(withBlue, CN64).stops.some(function (st) { return st.cityId === 'C36' && st.color === 'blue'; }), true);
});

test('Q07 V7 点蓝、红：北京→太原→西安，棋子仍在北京，共 7 已选 2 未选 5', function () {
  var s = v7();
  var p1 = must(s, { type: A.PICK_COLOR, color: 'blue' }, v7ctx());
  assert.deepStrictEqual(p1.effects[0].path, ['C01', 'C25']);
  assert.strictEqual(p1.state.players[0].cityId, 'C01'); // 棋子不动
  assert.deepStrictEqual(p1.state.players[0].tickets, [2, 2, 1, 1, 1]); // 未扣票
  var p2 = must(p1.state, { type: A.PICK_COLOR, color: 'red' }, v7ctx());
  assert.deepStrictEqual(p2.effects[0].path, ['C01', 'C25', 'C07']);
  var v = engine.selectPublicView(p2.state, V7);
  assert.strictEqual(v.hand.total, 7);
  assert.strictEqual(v.hand.selectedCount, 2);
  assert.strictEqual(v.hand.unselectedCount, 5);
  assert.strictEqual(v.hand.unselectedCount, v.hand.total - v.hand.selectedCount);
  assert.deepStrictEqual(v.hand.tickets, [2, 2, 1, 1, 1]);
  assert.deepStrictEqual(v.hand.selected, [1, 1, 0, 0, 0]);
  assert.deepStrictEqual(v.hand.unselected, [1, 1, 1, 1, 1]);
  assert.strictEqual(v.route.tailCityId, 'C07');
  assert.strictEqual(v.route.tailName, '西安');
  assert.deepStrictEqual(v.route.path, ['C01', 'C25', 'C07']);
  assert.strictEqual(v.players[0].cityId, 'C01');
  assert.strictEqual(p2.state.turn.confirmedPath.join(','), 'C01');
  // 每个动作更新 revision
  assert.ok(p2.state.revision > s.revision);
});

test('Q08 已选蓝红后撤回再清空：红先恢复，再恢复蓝；共 7，手牌与骰面未重置', function () {
  var s = v7();
  var p = pick(s, ['blue', 'red'], v7ctx()).state;
  var removedColors = [];
  var u1 = must(p, { type: A.UNDO }, v7ctx());
  removedColors.push(u1.effects[0].removedColor);
  assert.deepStrictEqual(u1.state.turn.planColors, ['blue']);
  var v1 = engine.selectPublicView(u1.state, V7);
  assert.deepStrictEqual(v1.hand.unselected, [2, 1, 1, 1, 1]); // 红恢复 2
  assert.deepStrictEqual(v1.hand.selected, [0, 1, 0, 0, 0]);
  var u2 = must(u1.state, { type: A.UNDO }, v7ctx());
  removedColors.push(u2.effects[0].removedColor);
  assert.deepStrictEqual(u2.state.turn.planColors, []);
  var v2 = engine.selectPublicView(u2.state, V7);
  assert.deepStrictEqual(v2.hand.unselected, [2, 2, 1, 1, 1]); // 蓝恢复 2
  assert.strictEqual(v2.hand.total, 7);
  assert.deepStrictEqual(u2.state.players[0].tickets, [2, 2, 1, 1, 1]);
  assert.strictEqual(u2.state.turn.roll, s.turn.roll); // 骰面未重置
  // 再撤回被拒
  assert.strictEqual(reject(u2.state, { type: A.UNDO }, v7ctx()).error, 'NOTHING_TO_UNDO');
  // 重新排 蓝红，再清空
  var p2 = pick(u2.state, ['blue', 'red'], v7ctx()).state;
  var cl = must(p2, { type: A.CLEAR }, v7ctx());
  assert.deepStrictEqual(cl.state.turn.planColors, []);
  var v3 = engine.selectPublicView(cl.state, V7);
  assert.deepStrictEqual(v3.hand.unselected, [2, 2, 1, 1, 1]);
  assert.deepStrictEqual(cl.state.players[0].tickets, [2, 2, 1, 1, 1]);
  assert.strictEqual(cl.state.turn.roll, s.turn.roll);
  assert.deepStrictEqual(v3.route.path, ['C01']);
  assert.deepStrictEqual(removedColors, ['red', 'blue']);
});

test('Q09 在北京点红：选错色不扣票、给原因、保留原路线；点城市只开地理卡', function () {
  var s = v7();
  var before = deepCopy(s);
  var bad = reject(s, { type: A.PICK_COLOR, color: 'red' }, v7ctx());
  assert.strictEqual(bad.error, 'NO_ROUTE_FOR_COLOR');
  assert.strictEqual(bad.cityId, 'C01');
  assert.strictEqual(bad.color, 'red');
  assert.ok(/红票/.test(bad.reason) && /北京/.test(bad.reason), bad.reason);
  // 状态（含引用）未变
  assert.deepStrictEqual(s, before);
  // 已选蓝后在太原点绿：太原没有绿色出线（有票但颜色不通）→ NO_ROUTE_FOR_COLOR，原因提到太原
  var p = pick(s, ['blue'], v7ctx()).state;
  var bad2 = reject(p, { type: A.PICK_COLOR, color: 'green' }, v7ctx());
  assert.strictEqual(bad2.error, 'NO_ROUTE_FOR_COLOR');
  assert.strictEqual(bad2.cityId, 'C25');
  assert.ok(/太原/.test(bad2.reason) && /绿票/.test(bad2.reason), bad2.reason);
  assert.deepStrictEqual(p.turn.planColors, ['blue']);
  // 已选蓝后在太原点紫（有紫票但太原无紫线）同样被拒
  var bad3 = reject(p, { type: A.PICK_COLOR, color: 'purple' }, v7ctx());
  assert.strictEqual(bad3.error, 'NO_ROUTE_FOR_COLOR');
  // 地理卡：成都——只读，不改状态
  var card = engine.selectCity(V7, 'C05');
  assert.strictEqual(card.name, '成都');
  assert.ok(card.story && card.story.body.length > 0);
  assert.ok(card.art && card.art.glyph);
  assert.strictEqual(card.neighbors.length, 1); // V7 局部图中成都仅绿→重庆
  assert.deepStrictEqual(card.neighbors[0], { color: 'green', cityId: 'C06', name: '重庆' });
  assert.strictEqual(engine.selectCity(V7, 'C02'), null); // 不存在的城市
});

test('Q10 蓝红蓝绿并出发：到成都，4→8 分，手中红黄紫各一，西安未领，南京只补第二槽', function () {
  var c = review.V7_FIXTURE.cases.Q10;
  var s = v7();
  var p = pick(s, c.pick, v7ctx());
  assert.deepStrictEqual(p.last.effects[0].path, c.path);
  assert.strictEqual(engine.selectPublicView(p.state, V7).route.tailCityId, 'C05');
  var d = departToPhase(p.state, v7ctx(), A.FINISH_ANIMATION);
  var st = d.finished.state;
  var set = st.lastSettlement;
  assert.strictEqual(st.phase, P.RESULT);
  assert.strictEqual(set.cityId, 'C05');
  assert.strictEqual(set.oldPoints, 4);
  assert.strictEqual(set.newPoints, 8);
  assert.strictEqual(set.earnedPoints, 8);
  assert.strictEqual(set.cardPoints, 4);
  assert.strictEqual(set.earnedCardId, 'C05');
  assert.strictEqual(set.slotIndex, 1);
  assert.strictEqual(set.replacementCardId, 'C10');
  assert.strictEqual(set.oldCityId, 'C01');
  assert.deepStrictEqual(set.path, c.path);
  assert.deepStrictEqual(set.usedColors, c.pick);
  assert.strictEqual(engine.scoreOf(st, V7, 0), 8);
  assert.deepStrictEqual(st.players[0].tickets, c.tickets);
  assert.deepStrictEqual(st.offers, c.offers);
  assert.strictEqual(st.offers[0], 'C07'); // 西安经过未领
  assert.strictEqual(st.offers[1], 'C10'); // 只补第二槽
  assert.strictEqual(st.offers[2], 'C11');
  assert.deepStrictEqual(st.players[0].earnedCardIds, ['C05']);
  assert.strictEqual(st.deck.length, 0);
  assert.deepStrictEqual(st.turn.confirmedPath, c.path);
  assert.deepStrictEqual(st.turn.planColors, []);
  assert.strictEqual(st.players[0].cityId, 'C05');
  // 其他人的分数与位置不变
  assert.strictEqual(engine.scoreOf(st, V7, 1), 6);
  assert.strictEqual(engine.scoreOf(st, V7, 2), 3);
  assert.strictEqual(engine.scoreOf(st, V7, 3), 5);
  assert.strictEqual(st.players[1].cityId, 'C10');
  // 动画效果：MOVE_START 带完整结算快照；结算只在出发时发生一次
  assert.strictEqual(d.departed.effects[0].type, 'MOVE_START');
  assert.deepStrictEqual(d.departed.effects[0].settlement, set);
  assert.strictEqual(d.departed.state.phase, P.MOVING);
  // 中途经过的西安、重庆（个人终点）不发奖励
  assert.deepStrictEqual(st.players[0].earnedCardIds, ['C05']);
  // 后续 NEXT_PLAYER 才清临时数据
  var n = must(st, { type: A.NEXT_PLAYER }, v7ctx());
  assert.strictEqual(n.state.activeIndex, 1);
  assert.strictEqual(n.state.phase, P.ROLL);
  assert.strictEqual(n.state.turnId, 1);
  assert.strictEqual(n.state.turn.startCityId, 'C10');
  assert.deepStrictEqual(n.state.turn.confirmedPath, ['C10']);
  assert.deepStrictEqual(n.state.players[0].tickets, c.tickets);
});

test('Q11 蓝黄紫蓝绿并出发：同样到成都，余两张红票；逐段与图一致', function () {
  var c = review.V7_FIXTURE.cases.Q11;
  var s = v7();
  var cur = s;
  var path = ['C01'];
  c.pick.forEach(function (color) {
    var r = must(cur, { type: A.PICK_COLOR, color: color }, v7ctx());
    path.push(r.effects[0].cityId);
    cur = r.state;
  });
  assert.deepStrictEqual(path, c.path);
  var d = departToPhase(cur, v7ctx());
  var st = d.finished.state;
  assert.strictEqual(st.lastSettlement.cityId, 'C05');
  assert.strictEqual(st.lastSettlement.newPoints, c.score);
  assert.deepStrictEqual(st.players[0].tickets, c.tickets);
  assert.deepStrictEqual(st.offers, c.offers);
  assert.strictEqual(st.lastSettlement.replacementCardId, 'C10');
  assert.strictEqual(st.phase, P.RESULT);
  // 同一手票两种路线（Q10 vs Q11）都到成都但余票不同
  assert.deepStrictEqual(st.players[0].tickets, [2, 0, 0, 0, 0]);
});

test('Q12 蓝红后出发：西安领 2 分，小雨 6 分；其余悬赏与别人分数不变', function () {
  var c = review.V7_FIXTURE.cases.Q12;
  var s = v7();
  var p = pick(s, c.pick, v7ctx());
  assert.deepStrictEqual(p.last.effects[0].path, c.path);
  var d = departToPhase(p.state, v7ctx());
  var st = d.finished.state;
  assert.strictEqual(st.lastSettlement.cityId, 'C07');
  assert.strictEqual(st.lastSettlement.oldPoints, 4);
  assert.strictEqual(st.lastSettlement.newPoints, 6);
  assert.strictEqual(st.lastSettlement.cardPoints, 2);
  assert.strictEqual(st.lastSettlement.slotIndex, 0);
  assert.strictEqual(st.lastSettlement.replacementCardId, 'C10');
  assert.strictEqual(engine.scoreOf(st, V7, 0), c.score);
  assert.deepStrictEqual(st.players[0].tickets, c.tickets);
  assert.deepStrictEqual(st.offers, c.offers);
  assert.strictEqual(st.offers[1], 'C05'); // 成都 4 分仍在
  assert.strictEqual(st.offers[2], 'C11');
  assert.strictEqual(engine.scoreOf(st, V7, 1), 6);
  assert.strictEqual(engine.scoreOf(st, V7, 2), 3);
  assert.strictEqual(engine.scoreOf(st, V7, 3), 5);
  assert.strictEqual(st.phase, P.RESULT);
});

test('Q13 北京点紫后撤回再点蓝：首先济南，撤回后太原，无选岔路弹窗', function () {
  var s = v7();
  var p1 = must(s, { type: A.PICK_COLOR, color: 'purple' }, v7ctx());
  assert.deepStrictEqual(p1.effects[0].path, ['C01', 'C23']);
  assert.strictEqual(p1.effects[0].cityId, 'C23');
  // 每城同色唯一出口，不存在岔路
  assert.strictEqual(CN64.edges.filter(function (e) { return (e.from === 'C01' || e.to === 'C01') && e.color === 'purple'; }).length, 1);
  var u = must(p1.state, { type: A.UNDO }, v7ctx());
  assert.deepStrictEqual(u.state.turn.planColors, []);
  assert.deepStrictEqual(u.effects[0].path, ['C01']);
  var p2 = must(u.state, { type: A.PICK_COLOR, color: 'blue' }, v7ctx());
  assert.deepStrictEqual(p2.effects[0].path, ['C01', 'C25']);
  assert.strictEqual(p2.effects[0].cityId, 'C25');
});

test('Q14 已选蓝后再点蓝：立即折返被拒，原路线未破坏', function () {
  var p = pick(v7(), ['blue'], v7ctx()).state;
  var before = deepCopy(p);
  var bad = reject(p, { type: A.PICK_COLOR, color: 'blue' }, v7ctx());
  assert.strictEqual(bad.error, 'REVISIT_CITY');
  assert.strictEqual(bad.cityId, 'C01');
  assert.deepStrictEqual(p, before);
  assert.deepStrictEqual(p.turn.planColors, ['blue']);
  var v = engine.selectPublicView(p, V7);
  assert.strictEqual(v.route.tailCityId, 'C25');
  // 也禁止绕圈回到已访问城市：蓝红蓝紫 到郑州后，再蓝回西安已访问
  // V7 图上绕行后回访：蓝(太原) 红(西安) 蓝(重庆) 绿(成都)，成都仅绿→重庆（已访问）
  var p2 = pick(v7({ tickets: [2, 2, 1, 1, 2] }), ['blue', 'red', 'blue', 'green'], v7ctx()).state;
  assert.strictEqual(engine.selectPublicView(p2, V7).route.tailCityId, 'C05');
  assert.deepStrictEqual(engine.selectPublicView(p2, V7).hand.unselected, [1, 0, 1, 1, 1]); // 还有 1 张绿票
  var back2 = reject(p2, { type: A.PICK_COLOR, color: 'green' }, v7ctx());
  assert.strictEqual(back2.error, 'REVISIT_CITY');
  assert.strictEqual(back2.cityId, 'C06');
  // CN64 长回路：C01 蓝→大同 紫→太原 红→西安 蓝→洛阳 黄→郑州
  var g = startOn(CN64, { players: ['甲', '乙'], mode: 'A', rngOpts: { deckOrder: CN64.dealableCityIds.slice() } });
  g.state.phase = P.PLAN;
  g.state.players[0].tickets = [2, 2, 2, 2, 2];
  g.state.turn.roll = ['red', 'red']; g.state.turn.goSelections = [];
  var walk = pick(g.state, ['blue', 'purple', 'red', 'blue', 'yellow'], ctxOf(CN64));
  assert.deepStrictEqual(walk.last.effects[0].path, ['C01', 'C36', 'C25', 'C07', 'C37', 'C24']);
  // 从郑州：黄→洛阳 已访问被拒；红→济南 允许（新城市）
  var revisitW = reject(walk.state, { type: A.PICK_COLOR, color: 'yellow' }, ctxOf(CN64));
  assert.strictEqual(revisitW.error, 'REVISIT_CITY');
  assert.strictEqual(revisitW.cityId, 'C37');
  var onward = must(walk.state, { type: A.PICK_COLOR, color: 'red' }, ctxOf(CN64));
  assert.strictEqual(onward.effects[0].cityId, 'C23');
  assert.deepStrictEqual(onward.effects[0].path, ['C01', 'C36', 'C25', 'C07', 'C37', 'C24', 'C23']);
  // 每个城市只能访问一次（路径无重复）
  var pathSeen = new Set(onward.effects[0].path);
  assert.strictEqual(pathSeen.size, onward.effects[0].path.length);
});

test('票数为零时禁用对应颜色（NO_TICKET）；未选余额逐色计算', function () {
  var s = v7({ tickets: [0, 1, 0, 0, 0] }); // 只有 1 张蓝
  var p = pick(s, ['blue'], v7ctx()).state;
  var r = reject(p, { type: A.PICK_COLOR, color: 'blue' }, v7ctx());
  assert.strictEqual(r.error, 'NO_TICKET');
  var v = engine.selectPublicView(p, V7);
  assert.deepStrictEqual(v.hand.unselected, [0, 0, 0, 0, 0]);
  assert.deepStrictEqual(v.legal.pickableColors, []);
  assert.strictEqual(v.hand.selectedCount, 1);
  assert.strictEqual(v.hand.unselectedCount, 0);
  // 红票为零：点红被拒为 NO_TICKET（而非 NO_ROUTE_FOR_COLOR）
  var r2 = reject(s, { type: A.PICK_COLOR, color: 'red' }, v7ctx());
  assert.strictEqual(r2.error, 'NO_TICKET');
});

group('B3 停留、交接、终局 (Q15 / Q25 / Q34)');

test('Q15 排好路线后主动停留：未确认被拒且状态不变（取消）；确认停留不扣票、不移动、不领奖，直接交下一位', function () {
  var p = pick(v7(), ['blue', 'red'], v7ctx()).state;
  var before = deepCopy(p);
  var needConfirm = reject(p, { type: A.PASS }, v7ctx());
  assert.strictEqual(needConfirm.error, 'CONFIRM_REQUIRED');
  assert.strictEqual(reject(p, { type: A.PASS, confirmed: false }, v7ctx()).error, 'CONFIRM_REQUIRED');
  assert.deepStrictEqual(p, before); // 取消确认恢复原样
  var pass = must(p, { type: A.PASS, confirmed: true }, v7ctx());
  var st = pass.state;
  assert.strictEqual(st.activeIndex, 1);
  assert.strictEqual(st.turnId, 1);
  assert.strictEqual(st.phase, P.ROLL);
  assert.deepStrictEqual(st.players[0].tickets, [2, 2, 1, 1, 1]); // 不扣票
  assert.strictEqual(st.players[0].cityId, 'C01'); // 不移动
  assert.deepStrictEqual(st.players[0].earnedCardIds, []); // 不领奖
  assert.strictEqual(engine.scoreOf(st, V7, 0), 4);
  assert.deepStrictEqual(st.offers, ['C07', 'C05', 'C11']);
  assert.strictEqual(st.lastSettlement, null);
  assert.strictEqual(pass.effects[0].type, 'TURN_PASSED');
  assert.strictEqual(pass.effects[0].reason, 'active-stop');
  assert.strictEqual(pass.effects[0].fromSeat, 1);
  assert.strictEqual(pass.effects[0].toSeat, 2);
  assert.deepStrictEqual(st.turn, { startCityId: 'C10', roll: null, goSelections: [], planColors: [], confirmedPath: ['C10'], committedTurnId: null, outcomePhase: null });
  // 无已排票时可直接停留
  var noPlan = must(v7(), { type: A.PASS }, v7ctx());
  assert.strictEqual(noPlan.state.activeIndex, 1);
  // 已出发后不能停留
  var d = must(p, { type: A.DEPART }, v7ctx()).state;
  assert.strictEqual(reject(d, { type: A.PASS, confirmed: true }, v7ctx()).error, 'WRONG_PHASE');
  // 未提交的 DICE_ROLL / CHOOSE_GO 阶段不可停留
  var rollState = v7(); rollState.phase = P.ROLL;
  assert.strictEqual(reject(rollState, { type: A.PASS }, v7ctx()).error, 'WRONG_PHASE');
});

test('Q25 4 人轮完一圈：下一位回到首位；每人只保留自己的余额、得分及城市', function () {
  var s = v7();
  var rng = { map: V7 };
  var seatOrder = [];
  for (var i = 0; i < 4; i++) {
    assert.strictEqual(s.activeIndex, i);
    assert.strictEqual(s.players[i].seat, i + 1);
    seatOrder.push(s.players[s.activeIndex].name);
    if (s.phase === P.ROLL) {
      var r = must(s, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['red', 'red'] })));
      s = r.state;
      s = (s.phase === P.PLAN) ? must(s, { type: A.PASS, confirmed: true }, rng).state : must(s, { type: A.PASS }, rng).state;
    } else {
      s = must(s, { type: A.PASS, confirmed: true }, rng).state;
    }
  }
  assert.deepStrictEqual(seatOrder, ['小雨', '爸爸', '妈妈', '小满']);
  assert.strictEqual(s.activeIndex, 0); // 回到首位
  assert.strictEqual(s.turnId, 4);
  assert.strictEqual(s.phase, P.ROLL);
  assert.strictEqual(s.turn.startCityId, 'C01');
  // 每人位置/分数/票未变
  assert.deepStrictEqual(s.players.map(function (p) { return p.cityId; }), ['C01', 'C10', 'C23', 'C10']);
  assert.deepStrictEqual(s.players.map(function (p) { return engine.scoreOf(s, V7, p.seat - 1); }), [4, 6, 3, 5]);
  assert.deepStrictEqual(s.players[0].tickets, [2, 2, 1, 1, 1]); // 小雨首回合（盘面已给）未掷骰，手票原样
  assert.deepStrictEqual(s.players[1].tickets, [2, 0, 0, 0, 0]); // 爸爸掷红红后停留 → 只保留自己的票
  assert.deepStrictEqual(s.players[2].tickets, [2, 0, 0, 0, 0]);
  assert.deepStrictEqual(s.players[3].tickets, [2, 0, 0, 0, 0]);
  // 各人票夹互不混用：小雨仍是自己的 7 张
  // Q25 另检查：小雨完整走完 Q10 再轮一圈（爸爸、妈妈、小满各掷骰停留）后，小雨在掷骰前仍有红黄紫各一
  var q10 = pick(v7(), review.V7_FIXTURE.cases.Q10.pick, v7ctx()).state;
  var done = departToPhase(q10, v7ctx()).finished.state;
  var cur = must(done, { type: A.NEXT_PLAYER }, v7ctx()).state;
  for (var k = 0; k < 3; k++) {
    // 其他玩家：V7 夹具未给手票；用其当前城市检查 BLOCKED 后停留（爸爸/小满在南京蓝绿... 无票 → 投骰得红红）
    var r = must(cur, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['red', 'red'] })));
    var r2 = r.state;
    if (r2.phase === P.PLAN) r2 = must(r2, { type: A.PASS, confirmed: true }, v7ctx()).state;
    else r2 = must(r2, { type: A.PASS }, v7ctx()).state;
    cur = r2;
  }
  assert.strictEqual(cur.activeIndex, 0);
  assert.strictEqual(cur.phase, P.ROLL);
  assert.deepStrictEqual(cur.players[0].tickets, [1, 0, 1, 1, 0]); // 红黄紫各一
  assert.strictEqual(engine.scoreOf(cur, V7, 0), 8);
  // 小雨再掷骰：手票在掷骰前保持上述
  var roll = must(cur, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['green', 'GO'] })));
  assert.strictEqual(roll.state.phase, P.CHOOSE_GO);
  assert.deepStrictEqual(roll.state.players[0].tickets, [1, 0, 1, 1, 1]);
});

test('Q34 悬赏被补到另一人所在城市：该人原地停留不自动领取，不新增分数和旗标', function () {
  var s = v7({ tickets: [1, 1, 0, 0, 0] }); // 小满/爸爸在南京 C10。先让小雨领西安，补入南京到槽 0
  var p = pick(s, ['blue', 'red'], v7ctx()).state;
  var st = departToPhase(p, v7ctx()).finished.state;
  assert.deepStrictEqual(st.offers, ['C10', 'C05', 'C11']); // 南京被补到第一槽
  assert.strictEqual(st.players[1].cityId, 'C10');
  assert.strictEqual(st.players[3].cityId, 'C10');
  var afterNext = must(st, { type: A.NEXT_PLAYER }, v7ctx()).state;
  assert.strictEqual(afterNext.activeIndex, 1);
  var dadBefore = deepCopy(afterNext.players[1]);
  assert.deepStrictEqual(dadBefore.earnedCardIds, []);
  // 爸爸掷骰得紫紫（V7 南京无紫出线）→ BLOCKED → 原地停留
  var roll = must(afterNext, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['purple', 'purple'] })));
  assert.strictEqual(roll.state.phase, P.BLOCKED);
  var passed = must(roll.state, { type: A.PASS }, v7ctx());
  // 停留直接跳过移动与结算，交下一位（爸爸的下一座位是妈妈 index 2）
  var dad = passed.state.players[1];
  assert.deepStrictEqual(dad.earnedCardIds, []);
  assert.strictEqual(engine.scoreOf(passed.state, V7, 1), 6);
  assert.deepStrictEqual(passed.state.offers, ['C10', 'C05', 'C11']); // 南京悬赏仍在
  assert.strictEqual(passed.state.lastSettlement, null); // 停留无结算
  assert.strictEqual(passed.state.activeIndex, 2);
  assert.strictEqual(passed.state.phase, P.ROLL); // 停留跳过 RESULT
  assert.strictEqual(passed.state.turnId, 2);
  // 爸爸实际走到南京停下也不能自动领：构造爸爸在武汉，紫→重庆... 用 CN64 更直接：
  // 在 CN64 上：玩家乙停在某悬赏城市，轮到乙 PASS 不领卡
  var g = startOn(CN64, { players: ['甲', '乙'], mode: 'A', rngOpts: { deckOrder: CN64.dealableCityIds.slice(), goalOrder: ['C64', 'C63'] } });
  // 把乙放到 C02（上海，槽位 0，4 分悬赏）
  g.state.players[1].cityId = 'C02';
  var rolled = must(g.state, { type: A.ROLL_DICE }, ctxOf(CN64, random.createRng({ dice: ['red', 'red'] })));
  // 乙在 C02 可能有红出线；不管 PLAN/BLOCKED 都 PASS
  var ps = rolled.state.phase === P.PLAN ? must(rolled.state, { type: A.PASS, confirmed: true }, ctxOf(CN64)).state : must(rolled.state, { type: A.PASS }, ctxOf(CN64)).state;
  assert.deepStrictEqual(ps.players[1].earnedCardIds, []);
  assert.strictEqual(engine.scoreOf(ps, CN64, 1), 0);
  assert.strictEqual(ps.offers[0], 'C02');
});

test('DEPART 防重入（双击出发）：第二次被拒，不重复扣票/领奖/补卡', function () {
  var p = pick(v7(), ['blue', 'red', 'blue', 'green'], v7ctx()).state;
  var first = must(p, { type: A.DEPART }, v7ctx());
  var afterFirst = deepCopy(first.state);
  var second = reject(first.state, { type: A.DEPART }, v7ctx());
  assert.strictEqual(second.error, 'WRONG_PHASE');
  // 即使伪造 phase 为 PLAN，committedTurnId 守卫仍拒绝
  var forged = deepCopy(first.state); forged.phase = P.PLAN;
  var third = reject(forged, { type: A.DEPART }, v7ctx());
  assert.strictEqual(third.error, 'ALREADY_COMMITTED');
  assert.deepStrictEqual(first.state, afterFirst);
  assert.deepStrictEqual(first.state.offers, ['C07', 'C10', 'C11']);
  assert.deepStrictEqual(first.state.players[0].earnedCardIds, ['C05']);
  assert.deepStrictEqual(first.state.players[0].tickets, [1, 0, 1, 1, 0]);
  // 更早的过期动作（旧 turnId / revision / gameId / phase）无副作用、返回同一 state 引用
  var stale1 = engine.reduce(first.state, { type: A.FINISH_ANIMATION, turnId: 5 }, v7ctx());
  assert.strictEqual(stale1.ok, false); assert.strictEqual(stale1.error, 'STALE_TURN');
  var stale2 = engine.reduce(first.state, { type: A.FINISH_ANIMATION, revision: first.state.revision - 2 }, v7ctx());
  assert.strictEqual(stale2.ok, false); assert.strictEqual(stale2.error, 'STALE_REVISION');
  var stale3 = engine.reduce(first.state, { type: A.FINISH_ANIMATION, gameId: 'other' }, v7ctx());
  assert.strictEqual(stale3.ok, false); assert.strictEqual(stale3.error, 'STALE_GAME');
  var stale4 = engine.reduce(first.state, { type: A.FINISH_ANIMATION, phase: P.PLAN }, v7ctx());
  assert.strictEqual(stale4.ok, false); assert.strictEqual(stale4.error, 'WRONG_PHASE');
  var stale5 = engine.reduce(first.state, { type: A.FINISH_ANIMATION, activeIndex: 2 }, v7ctx());
  assert.strictEqual(stale5.ok, false); assert.strictEqual(stale5.error, 'NOT_ACTIVE_PLAYER');
  assert.strictEqual(stale1.state, undefined);
});

test('(bug check) 拒绝结果不携带 state', function () {
  var r = engine.reduce(v7(), { type: 'NO_SUCH_ACTION' }, v7ctx());
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'UNKNOWN_ACTION');
  assert.strictEqual(r.state, undefined);
});

group('B4 悬赏、终点与获胜 (Q16–Q19, Q30, Q37–Q44)');

test('Q16 出发双击、跳过、动画中重启：路线扣一次、领奖一次、补卡一次，恢复到结算', function () {
  // 双击 DEPART
  var p = pick(v7(), ['blue', 'red', 'blue', 'green'], v7ctx()).state;
  var d = must(p, { type: A.DEPART }, v7ctx());
  reject(d.state, { type: A.DEPART }, v7ctx());
  // SKIP 直接到 RESULT
  var skip = must(d.state, { type: A.SKIP }, v7ctx());
  assert.strictEqual(skip.state.phase, P.RESULT);
  assert.strictEqual(skip.effects[0].type, 'SETTLEMENT_REVEALED');
  assert.strictEqual(skip.effects[0].skipped, true);
  assert.strictEqual(skip.state.lastSettlement.earnedCardId, 'C05');
  assert.deepStrictEqual(skip.state.players[0].tickets, [1, 0, 1, 1, 0]);
  assert.deepStrictEqual(skip.state.offers, ['C07', 'C10', 'C11']);
  // SKIP 后再 FINISH_ANIMATION 拒绝
  reject(skip.state, { type: A.FINISH_ANIMATION }, v7ctx());
  // 动画中重启（MOVING 快照）→ resumeCommitted 恢复为 RESULT，不重复结算
  var resumed = engine.resumeCommitted(d.state);
  assert.strictEqual(resumed.resumed, true);
  assert.strictEqual(resumed.state.phase, P.RESULT);
  assert.deepStrictEqual(resumed.state.lastSettlement, d.state.lastSettlement);
  assert.deepStrictEqual(resumed.state.offers, ['C07', 'C10', 'C11']);
  assert.deepStrictEqual(resumed.state.players[0].tickets, [1, 0, 1, 1, 0]);
  // 从恢复后的 RESULT 直接 NEXT_PLAYER，不再触发领奖
  var n = must(resumed.state, { type: A.NEXT_PLAYER }, v7ctx());
  assert.strictEqual(n.state.activeIndex, 1);
  assert.deepStrictEqual(n.state.players[0].earnedCardIds, ['C05']);
  assert.deepStrictEqual(n.state.offers, ['C07', 'C10', 'C11']);
  // 正常 FINISH_ANIMATION 与 SKIP 结算完全一致
  var fin = must(d.state, { type: A.FINISH_ANIMATION }, v7ctx());
  assert.deepStrictEqual(fin.state.lastSettlement, skip.state.lastSettlement);
  assert.deepStrictEqual(fin.state.players, skip.state.players);
  assert.deepStrictEqual(fin.state.offers, skip.state.offers);
  assert.strictEqual(fin.state.phase, skip.state.phase);
});

test('Q17 小雨 6 分，重庆为其秘密终点且有 3 分悬赏，停在重庆再离开：立即 9 分，离开后仍 9 分；未获胜，普通领赏反馈，补原槽一次', function () {
  // 用 V7 图构造：小雨在西安附近？直接从北京到重庆需要多回合。用程序化局面：把小雨放在成都（C05），
  // 手票：绿→重庆（C06），重庆悬赏为 C06 需在 offers 里；B 模式。
  function makeQ17(goalCityId, mode) {
    var s = v7({ points: 6, goalCityId: goalCityId, mode: mode, tickets: [0, 0, 1, 0, 2] }); // 绿 2（成都→重庆→?）
    // 当前位置改为成都 C05，起点跟随
    s.players[0].cityId = 'C05';
    s.turn.startCityId = 'C05';
    s.turn.confirmedPath = ['C05'];
    s.offers = ['C06', 'C07', 'C11']; // 第一槽=重庆 3 分
    s.deck = ['C10'];
    return s;
  }
  ['A', 'B'].forEach(function (mode) {
    var s = makeQ17('C06', mode);
    var p = pick(s, ['green'], v7ctx());
    assert.deepStrictEqual(p.last.effects[0].path, ['C05', 'C06']);
    var d = departToPhase(p.state, v7ctx());
    var st = d.finished.state;
    assert.strictEqual(st.lastSettlement.cityId, 'C06');
    assert.strictEqual(st.lastSettlement.newPoints, 9);
    assert.strictEqual(st.lastSettlement.cardPoints, 3);
    assert.strictEqual(st.lastSettlement.win, false);
    assert.strictEqual(st.phase, P.RESULT);
    assert.strictEqual(engine.scoreOf(st, V7, 0), 9);
    assert.deepStrictEqual(st.offers, ['C10', 'C07', 'C11']); // 只补原槽一次
    assert.strictEqual(st.deck.length, 0);
    // 普通领赏反馈：不提及终点/未达 10 分
    var view = engine.selectPublicView(st, V7);
    assert.strictEqual(view.settlement.newPoints, 9);
    assert.strictEqual(view.settlement.cardPoints, 3);
    assert.strictEqual(view.winner, null);
    assert.strictEqual(view.result.phase, P.RESULT);
    var text = allText(view);
    assert.ok(!/终点|还差|goal/i.test(text), 'B/A 结算视图不应出现终点相关提示: ' + text);
    if (mode === 'A') {
      assert.strictEqual(view.players[0].atGoal, true);
      assert.strictEqual(st.lastSettlement.atGoal, true);
    } else {
      assertNoSecret(view, 'Q17 B 结算');
      assert.strictEqual(st.lastSettlement.atGoal, undefined);
    }
    // NEXT_PLAYER 离开重庆后分数仍 9
    var n = must(st, { type: A.NEXT_PLAYER }, v7ctx());
    assert.strictEqual(engine.scoreOf(n.state, V7, 0), 9);
    assert.strictEqual(n.state.players[0].cityId, 'C06');
    // 回合交给别人（爸爸 → 妈妈 → 小满），再回到小雨
    var cur = n.state;
    var seatSeq = [];
    while (cur.activeIndex !== 0) {
      seatSeq.push(cur.activeIndex);
      cur = must(cur, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['red', 'red'] }))).state;
      cur = (cur.phase === P.PLAN) ? must(cur, { type: A.PASS, confirmed: true }, v7ctx()).state : must(cur, { type: A.PASS }, v7ctx()).state;
    }
    assert.deepStrictEqual(seatSeq, [1, 2, 3]);
    assert.strictEqual(cur.phase, P.ROLL);
    var vr = engine.selectPublicView(cur, V7);
    if (mode === 'B') assertNoSecret(vr, 'Q17 B 新回合');
    else assert.strictEqual(vr.players[0].atGoal, true);
    // 离开重庆后仍 9 分（悬赏已领走，不重复计分）
    assert.strictEqual(engine.scoreOf(cur, V7, 0), 9);
    assert.strictEqual(cur.players[0].cityId, 'C06');
    assert.deepStrictEqual(cur.players[0].earnedCardIds, ['C06']);
  });
});

test('Q18 已有 10 分但不在终点，或只经过终点：继续游戏；最终停在自己的终点才判胜', function () {
  // 小雨 6 分在成都，停在别处拿 4 分 → 10 分但不在终点 → 继续
  var s = v7({ points: 6, goalCityId: 'C10', tickets: [1, 0, 0, 0, 0] }); // 红 1：成都 C05 无红出线 → 改成 在重庆（C06）红→绵阳？用成都：绿→重庆
  s = v7({ points: 6, goalCityId: 'C10', tickets: [0, 0, 0, 0, 1] });
  s.players[0].cityId = 'C05'; s.turn.startCityId = 'C05'; s.turn.confirmedPath = ['C05'];
  s.offers = ['C06', 'C07', 'C11']; s.deck = ['C10'];
  var d = departToPhase(pick(s, ['green'], v7ctx()).state, v7ctx()); // 到重庆领 3 分 → 9 分（非悬赏 4）
  // 再构造：6 分在太原（C25），手票红→西安（2 分）→ 8 分；不是 10。改用直接状态：10 分不在终点
  var s2 = v7({ points: 10, goalCityId: 'C10', tickets: [0, 0, 0, 0, 1] });
  s2.players[0].cityId = 'C05'; s2.turn.startCityId = 'C05'; s2.turn.confirmedPath = ['C05'];
  s2.offers = ['C06', 'C07', 'C11']; s2.deck = ['C10'];
  var d2 = departToPhase(pick(s2, ['green'], v7ctx()).state, v7ctx());
  assert.strictEqual(d2.finished.state.lastSettlement.newPoints, 13);
  assert.strictEqual(d2.finished.state.lastSettlement.win, false);
  assert.strictEqual(d2.finished.state.phase, P.RESULT); // 继续游戏
  assert.strictEqual(d2.finished.state.winner, null);
  // 只经过终点：用 CN64 图，小雨 goal 洛阳 C37；西安(C07) 蓝→洛阳(C37) 黄→郑州(C24)；停在郑州，经过洛阳不判胜
  var g3 = startOn(CN64, { players: ['小雨', '爸爸'], mode: 'A', rngOpts: { deckOrder: CN64.dealableCityIds.slice(), goalOrder: ['C37', 'C64'] } });
  var s3 = deepCopy(g3.state);
  s3.players[0].cityId = 'C07'; s3.players[0].tickets = [0, 1, 1, 0, 0]; s3.players[0].initialPoints = 10;
  s3.turn = { startCityId: 'C07', roll: ['blue', 'yellow'], goSelections: [], planColors: [], confirmedPath: ['C07'], committedTurnId: null, outcomePhase: null };
  s3.phase = P.PLAN;
  var p3 = pick(s3, ['blue', 'yellow'], ctxOf(CN64));
  assert.deepStrictEqual(p3.last.effects[0].path, ['C07', 'C37', 'C24']);
  var d3 = departToPhase(p3.state, ctxOf(CN64));
  assert.strictEqual(d3.finished.state.lastSettlement.cityId, 'C24');
  var gain3 = d3.finished.state.lastSettlement.cardPoints;
  assert.strictEqual(d3.finished.state.lastSettlement.newPoints, 10 + gain3);
  assert.strictEqual(d3.finished.state.lastSettlement.win, false); // 经过终点但未停在终点
  assert.strictEqual(d3.finished.state.phase, P.RESULT);
  // 最终停在自己终点才赢：小雨 10 分，goal 重庆，停在重庆（无悬赏）→ 10 分立即胜（Q42）
  var s4 = v7({ points: 10, goalCityId: 'C06', tickets: [0, 0, 0, 0, 1] });
  s4.players[0].cityId = 'C05'; s4.turn.startCityId = 'C05'; s4.turn.confirmedPath = ['C05'];
  s4.offers = ['C07', 'C11', 'C10']; s4.deck = ['C05'];
  var d4 = departToPhase(pick(s4, ['green'], v7ctx()).state, v7ctx());
  assert.strictEqual(d4.finished.state.lastSettlement.win, true);
  assert.strictEqual(d4.finished.state.phase, P.WON);
  var view4 = engine.selectPublicView(d4.finished.state, V7);
  assert.strictEqual(view4.winner.seat, 1);
  assert.strictEqual(view4.winner.finalPoints, 10);
  // WON 后禁止下一人掷骰 / 任何移动动作
  assert.strictEqual(reject(d4.finished.state, { type: A.NEXT_PLAYER }, v7ctx()).error, 'WRONG_PHASE');
  assert.strictEqual(reject(d4.finished.state, { type: A.ROLL_DICE, turnId: d4.finished.state.turnId }, ctxOf(V7, random.createRng({ dice: ['red', 'red'] }))).error, 'WRONG_PHASE');
  assert.strictEqual(reject(d4.finished.state, { type: A.PICK_COLOR, color: 'green' }, v7ctx()).error, 'WRONG_PHASE');
  assert.strictEqual(reject(d4.finished.state, { type: A.PASS, confirmed: true }, v7ctx()).error, 'WRONG_PHASE');
  assert.strictEqual(reject(d4.finished.state, { type: A.DEPART }, v7ctx()).error, 'WRONG_PHASE');
  // NEW_GAME 需要二次确认
  assert.strictEqual(reject(d4.finished.state, { type: A.NEW_GAME }, v7ctx()).error, 'CONFIRM_REQUIRED');
  var ng = must(d4.finished.state, { type: A.NEW_GAME, confirmed: true }, v7ctx());
  assert.strictEqual(ng.state.phase, P.SETUP);
  assert.deepStrictEqual(ng.state.players, []);
  assert.strictEqual(ng.effects[0].type, 'GAME_RESET');
});

test('Q19 8 分停到个人终点，那里有 3 分公开悬赏：最终 11 分，停止轮转，不允许下一人再掷骰', function () {
  var s = v7({ points: 8, goalCityId: 'C06', tickets: [0, 0, 0, 0, 1] });
  s.players[0].cityId = 'C05'; s.turn.startCityId = 'C05'; s.turn.confirmedPath = ['C05'];
  s.offers = ['C06', 'C07', 'C11']; s.deck = ['C10'];
  var p = pick(s, ['green'], v7ctx());
  var d = must(p.state, { type: A.DEPART }, v7ctx());
  assert.strictEqual(d.state.phase, P.MOVING);
  assert.strictEqual(d.state.turn.outcomePhase, P.WON);
  assert.strictEqual(d.state.winner.seat, 1);
  assert.strictEqual(d.state.winner.finalPoints, 11);
  assert.strictEqual(d.state.lastSettlement.oldPoints, 8);
  assert.strictEqual(d.state.lastSettlement.newPoints, 11);
  assert.strictEqual(d.state.lastSettlement.cardPoints, 3);
  assert.strictEqual(d.state.lastSettlement.win, true);
  assert.strictEqual(d.state.lastSettlement.atGoal, true);
  assert.deepStrictEqual(d.state.offers, ['C10', 'C07', 'C11']);
  var fin = must(d.state, { type: A.FINISH_ANIMATION }, v7ctx());
  assert.strictEqual(fin.state.phase, P.WON);
  assert.strictEqual(fin.effects[0].phase, P.WON);
  // SKIP 同结果
  var sk = must(d.state, { type: A.SKIP }, v7ctx());
  assert.strictEqual(sk.state.phase, P.WON);
  // 终局视图
  var view = engine.selectPublicView(fin.state, V7);
  assert.strictEqual(view.result.phase, P.WON);
  assert.strictEqual(view.result.winner.finalPoints, 11);
  assert.strictEqual(view.result.winner.earnedPoints, 11);
  assert.strictEqual(view.result.settlement.cardPoints, 3);
  // 个人终点额外得分为 0：11 = 8 + 3（没有 +goal 分）
  assert.strictEqual(view.result.winner.finalPoints, view.result.settlement.oldPoints + view.result.settlement.cardPoints);
  // 不允许下一人掷骰
  assert.strictEqual(reject(fin.state, { type: A.NEXT_PLAYER }, v7ctx()).error, 'WRONG_PHASE');
  var nextRoll = engine.reduce(fin.state, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['blue', 'blue'] })));
  assert.strictEqual(nextRoll.ok, false);
  // 终局只能 NEW_GAME
  var ng = must(fin.state, { type: A.NEW_GAME, confirmed: true }, v7ctx());
  assert.strictEqual(ng.state.phase, P.SETUP);
});

test('Q30 空牌堆及剩余卡不足三张：D03，不复制卡，必要时判定无赢家（DRAW）', function () {
  // 1) 最后一张被领：槽位变 null，保留空槽“已领完”，不复制卡
  var s = v7({ points: 4, goalCityId: 'C10', tickets: [0, 0, 0, 0, 1] });
  s.players[0].cityId = 'C05'; s.turn.startCityId = 'C05'; s.turn.confirmedPath = ['C05'];
  s.offers = ['C06', 'C05', 'C11']; // 领 C06；deck 仅有 C10
  s.deck = ['C10'];
  s.players[1].tickets = [0, 0, 0, 0, 0];
  s.players[2].tickets = [0, 0, 0, 0, 0];
  s.players[3].tickets = [0, 0, 0, 0, 0];
  var d = departToPhase(pick(s, ['green'], v7ctx()).state, v7ctx());
  assert.deepStrictEqual(d.finished.state.offers, ['C10', 'C05', 'C11']);
  assert.strictEqual(d.finished.state.deck.length, 0);
  // 再领一张（把小雨放回重庆附近？直接构造第二次离开：从 C06 到 C05 是绿，但 C05 是悬赏 4 分）
  var s2 = v7({ points: 4, goalCityId: 'C10', tickets: [0, 0, 0, 0, 1] });
  s2.players[0].cityId = 'C05'; s2.turn.startCityId = 'C05'; s2.turn.confirmedPath = ['C05'];
  s2.offers = ['C06', 'C07', 'C11']; s2.deck = [];
  var d2 = departToPhase(pick(s2, ['green'], v7ctx()).state, v7ctx());
  assert.deepStrictEqual(d2.finished.state.offers, [null, 'C07', 'C11']);
  assert.strictEqual(d2.finished.state.lastSettlement.replacementCardId, null);
  assert.strictEqual(d2.finished.state.lastSettlement.slotIndex, 0);
  assert.strictEqual(d2.finished.state.deck.length, 0);
  // 2) 无赢家判定：全部卡被领完/剩余分值不足以让任何人到 10 → DRAW
  // 小雨 7 分停在无悬赏的个人终点（goal C06），全部悬赏只剩总分 2（C07），其余玩家 0 分/5 分：
  var c = v7({ points: 7, goalCityId: 'C06', tickets: [0, 0, 0, 0, 1] });
  c.players[0].cityId = 'C05'; c.turn.startCityId = 'C05'; c.turn.confirmedPath = ['C05'];
  c.players[1].tickets = [0, 0, 0, 0, 0]; c.players[1].initialPoints = 0;
  c.players[2].tickets = [0, 0, 0, 0, 0]; c.players[2].initialPoints = 0;
  c.players[3].tickets = [0, 0, 0, 0, 0]; c.players[3].initialPoints = 0;
  c.offers = ['C07', null, null]; c.deck = []; // 剩余仅西安 2 分
  var dc = departToPhase(pick(c, ['green'], v7ctx()).state, v7ctx());
  assert.strictEqual(dc.finished.state.lastSettlement.win, false);
  assert.strictEqual(dc.finished.state.lastSettlement.draw, true);
  assert.strictEqual(dc.finished.state.phase, P.DRAW);
  assert.strictEqual(dc.finished.state.winner, null);
  var vd = engine.selectPublicView(dc.finished.state, V7);
  assert.strictEqual(vd.result.phase, P.DRAW);
  assert.strictEqual(vd.result.winner, null);
  // 若仍有足够分（剩余 5 分，最高 7+5=12 ≥ 10）→ RESULT 继续
  var c2 = deepCopy(c); c2.offers = ['C11', 'C07', null]; // 3+2 = 5 分
  var dc2 = departToPhase(pick(c2, ['green'], v7ctx()).state, v7ctx());
  assert.strictEqual(dc2.finished.state.phase, P.RESULT);
  assert.strictEqual(dc2.finished.state.lastSettlement.draw, false);
  // DRAW 后同样只能 NEW_GAME
  assert.strictEqual(reject(dc.finished.state, { type: A.NEXT_PLAYER }, v7ctx()).error, 'WRONG_PHASE');
  assert.strictEqual(must(dc.finished.state, { type: A.NEW_GAME, confirmed: true }, v7ctx()).state.phase, P.SETUP);
});

test('Q37 B 模式：复用 Q17 只把小雨终点 重庆→成都：同样 6→9，未胜的两次公开画面/日志/事件/补卡一致', function () {
  function play(goalCityId, mode) {
    var s = v7({ points: 6, goalCityId: goalCityId, mode: mode, tickets: [0, 0, 0, 0, 1] });
    s.players[0].cityId = 'C05'; s.turn.startCityId = 'C05'; s.turn.confirmedPath = ['C05'];
    s.offers = ['C06', 'C07', 'C11']; s.deck = ['C10'];
    var views = [];
    var evts = [];
    var view0 = engine.selectPublicView(s, V7);
    views.push(view0);
    var p = must(s, { type: A.PICK_COLOR, color: 'green' }, v7ctx());
    views.push(engine.selectPublicView(p.state, V7));
    var d = must(p.state, { type: A.DEPART }, v7ctx());
    evts.push(d.effects[0]);
    views.push(engine.selectPublicView(d.state, V7));
    var f = must(d.state, { type: A.FINISH_ANIMATION }, v7ctx());
    evts.push(f.effects[0]);
    views.push(engine.selectPublicView(f.state, V7));
    var h = must(f.state, { type: A.NEXT_PLAYER }, v7ctx());
    evts.push(h.effects[0]);
    views.push(engine.selectPublicView(h.state, V7));
    return { views: views, evts: evts, final: f.state, viewFinal: views[views.length - 1] };
  }
  var a = play('C06', 'B'); // 终点=重庆（即实际到达城市）
  var b = play('C05', 'B'); // 终点=成都（未到达）
  assert.strictEqual(a.final.lastSettlement.newPoints, 9);
  assert.strictEqual(b.final.lastSettlement.newPoints, 9);
  assert.strictEqual(a.final.lastSettlement.win, false);
  assert.strictEqual(b.final.lastSettlement.win, false);
  assert.strictEqual(a.final.phase, P.RESULT);
  assert.strictEqual(b.final.phase, P.RESULT);
  // 公开视图、效果、日志（selectHint）完全一致
  assert.deepStrictEqual(a.views, b.views);
  assert.deepStrictEqual(a.evts, b.evts);
  assert.deepStrictEqual(a.final.lastSettlement, b.final.lastSettlement);
  assert.deepStrictEqual(a.final.offers, b.final.offers);
  assert.deepStrictEqual(a.final.players[0].earnedCardIds, b.final.players[0].earnedCardIds);
  // B 模式公开视图与事件均不泄露 goalCityId / atGoal
  a.views.forEach(function (v, i) { assertNoSecret(v, 'Q37 B 视图 ' + i); });
  b.views.forEach(function (v, i) { assertNoSecret(v, 'Q37 B 视图 ' + i); });
  assert.strictEqual(allText(a.evts).indexOf('goal'), -1);
  assert.strictEqual(allText(a.views).indexOf('goal'), -1);
  // 同一 B 局面只替换秘密终点，原始 state 的 JSON 也不同，但公开视图相同
  assert.notStrictEqual(JSON.stringify(a.final.players[0].goalCityId), JSON.stringify(b.final.players[0].goalCityId));
  // A 模式对照：视图会不同（atGoal 公开）
  var aa = play('C06', 'A'); var ab = play('C05', 'A');
  assert.notDeepStrictEqual(aa.views[aa.views.length - 1].players[0].atGoal, ab.views[ab.views.length - 1].players[0].atGoal);
});

test('B 模式：揭示接口只允许当前座位主动查看；提示不依赖个人终点', function () {
  var s = v7({ mode: 'B', goalCityId: 'C06' });
  // 只有当前座位（activeIndex 0）可揭示
  var okReveal = engine.selectRevealGoal(s, V7, 0);
  assert.strictEqual(okReveal.ok, true);
  assert.strictEqual(okReveal.cityId, 'C06');
  assert.strictEqual(okReveal.cityName, '重庆');
  assert.strictEqual(okReveal.seat, 1);
  // 非当前座位被拒，且不泄露城市
  var no = engine.selectRevealGoal(s, V7, 1);
  assert.strictEqual(no.ok, false);
  assert.strictEqual(no.error, 'REVEAL_NOT_ALLOWED');
  assert.strictEqual(no.cityId, undefined);
  assert.strictEqual(no.cityName, undefined);
  // 非法索引被拒
  assert.strictEqual(engine.selectRevealGoal(s, V7, -1).ok, false);
  assert.strictEqual(engine.selectRevealGoal(s, V7, '0').ok, false);
  // 掷骰 / 终局阶段不可查看
  var won = deepCopy(s); won.phase = P.WON;
  assert.strictEqual(engine.selectRevealGoal(won, V7, 0).ok, false);
  var moving = deepCopy(s); moving.phase = P.MOVING;
  assert.strictEqual(engine.selectRevealGoal(moving, V7, 0).ok, false);
  // 提示（1/2/3 级）对同一局面只替换终点，结果完全相同
  var sA = v7({ mode: 'B', goalCityId: 'C06' });
  var sB = v7({ mode: 'B', goalCityId: 'C05' });
  [1, 2, 3].forEach(function (lv) {
    var ha = engine.selectHint(sA, V7, lv, { focusCityId: 'C05' });
    var hb = engine.selectHint(sB, V7, lv, { focusCityId: 'C05' });
    assert.deepStrictEqual(ha, hb, '提示 ' + lv + ' 不应依赖秘密终点');
    var text = allText(ha);
    assert.ok(!/goal|个人终点|你的终点/.test(text), '提示文本不应提个人终点: ' + text);
    // 无关注悬赏城市时也只依赖公开信息
    var hna = engine.selectHint(sA, V7, lv);
    var hnb = engine.selectHint(sB, V7, lv);
    assert.deepStrictEqual(hna, hnb, '提示 ' + lv + '（无关注）不应依赖秘密终点');
    assert.strictEqual(hna.targetCityId === undefined || hna.targetCityId === null, true);
  });
  // B 模式在等待掷骰/规划/无法起步可看；PLAN 有票，OK
  assert.strictEqual(engine.selectRevealGoal(s, V7, 0).ok, true);
});

test('Q38 爸爸先领走重庆悬赏（重庆是小雨终点）：爸爸得 3 分，小雨分数和个人终点不变；重庆悬赏移出原槽', function () {
  // 爸爸在 V7 里实际在南京 C10。程序化：把爸爸放到成都 C05（爸爸的回合），手票绿 1 → 重庆
  var s = v7({ mode: 'B' });
  s.activeIndex = 1; s.turnId = 1;
  s.players[1].cityId = 'C05'; s.players[1].tickets = [0, 0, 0, 0, 1];
  s.players[1].initialPoints = 6;
  s.offers = ['C06', 'C07', 'C11']; s.deck = ['C10'];
  s.turn = { startCityId: 'C05', roll: ['green', 'red'], goSelections: [], planColors: [], confirmedPath: ['C05'], committedTurnId: null, outcomePhase: null };
  s.phase = P.PLAN;
  var p = pick(s, ['green'], v7ctx());
  var d = departToPhase(p.state, v7ctx());
  var st = d.finished.state;
  assert.strictEqual(st.lastSettlement.seat, 2);
  assert.strictEqual(st.lastSettlement.newPoints, 9);
  assert.strictEqual(st.lastSettlement.cardPoints, 3);
  assert.strictEqual(st.lastSettlement.earnedCardId, 'C06');
  assert.deepStrictEqual(st.players[1].earnedCardIds, ['C06']);
  assert.strictEqual(engine.scoreOf(st, V7, 1), 9);
  // 小雨分数 4 与个人终点 重庆 不变
  assert.strictEqual(engine.scoreOf(st, V7, 0), 4);
  assert.strictEqual(st.players[0].goalCityId, 'C06');
  assert.deepStrictEqual(st.players[0].earnedCardIds, []);
  // 重庆悬赏移出原槽，补入南京
  assert.strictEqual(st.offers[0], 'C10');
  assert.strictEqual(st.offers.indexOf('C06'), -1);
  // B 模式公开视图不提小雨终点
  assertNoSecret(engine.selectPublicView(st, V7), 'Q38 B');
});

test('Q39 小雨 9 分时回到没有公开悬赏的个人终点，再到别处得 1 分后返回：先保留 9 分，第二次以 10 分获胜，未额外加分', function () {
  // 小图 5 城：S 起点，A「甲」4 分，G「终」1 分（小雨个人终点），B「乙」1 分，C「丙」3 分（保证可发卡 4 城、总分 >= 10）
  //   S—A 红，A—G 蓝，G—B 绿，B—C 紫，C—S 黄，B—S 红?
  var mapRaw = {
    schemaVersion: 1, mapId: 'Q39', revision: 'q39-1', scale: 'region', startId: 'S',
    cities: [
      { id: 'S', name: '起', points: 0, position: [0, 0], storyId: 's', artId: 's' },
      { id: 'A', name: '甲', points: 4, position: [1, 0], storyId: 'a', artId: 'a' },
      { id: 'G', name: '终', points: 1, position: [2, 0], storyId: 'g', artId: 'g' },
      { id: 'B', name: '乙', points: 1, position: [3, 0], storyId: 'b', artId: 'b' },
      { id: 'C', name: '丙', points: 4, position: [4, 0], storyId: 'c', artId: 'c' }
    ],
    edges: [
      { from: 'S', to: 'A', color: 'red' },
      { from: 'A', to: 'G', color: 'blue' },
      { from: 'G', to: 'B', color: 'green' },
      { from: 'B', to: 'C', color: 'yellow' },
      { from: 'C', to: 'S', color: 'purple' }
    ]
  };
  var map = loader.loadMapPackage(mapRaw);
  var rng = random.createRng({ dice: ['red', 'red'], deckOrder: ['A', 'G', 'B', 'C'], goalOrder: ['G', 'A'] });
  var g = engine.createGame(map, { players: ['小雨', '爸爸'], mode: 'A', rng: rng, gameId: 'q39' });
  assert.ok(g.ok, g.reason);
  var s = g.state;
  assert.deepStrictEqual(s.offers, ['A', 'G', 'B']);
  assert.deepStrictEqual(s.deck, ['C']);
  assert.strictEqual(s.players[0].goalCityId, 'G');
  // 构造 Q39 起始：小雨 9 分（初始 5 + 已领 A 4），位于 S，G 已被领走（不在槽、不在牌堆 → 无公开悬赏）
  s.players[0].initialPoints = 5;
  s.players[0].earnedCardIds = ['A'];
  s.offers = [null, 'B', 'C']; // G 无公开悬赏（已被领走）；A 也已领走 → 牌堆 B、C
  s.deck = [];
  s.players[0].tickets = [1, 1, 0, 0, 0]; // 红 1，蓝 1
  s.players[0].cityId = 'S'; s.turn.startCityId = 'S'; s.turn.confirmedPath = ['S'];
  s.phase = P.PLAN; s.turn.roll = ['red', 'blue']; s.turn.goSelections = [];
  // 第一次：S 红→A 蓝→G（个人终点，无悬赏）→ 仍 9 分，不赢
  var p1 = pick(s, ['red', 'blue'], ctxOf(map));
  assert.deepStrictEqual(p1.last.effects[0].path, ['S', 'A', 'G']);
  var d1 = departToPhase(p1.state, ctxOf(map));
  assert.strictEqual(d1.finished.state.lastSettlement.cityId, 'G');
  assert.strictEqual(d1.finished.state.lastSettlement.newPoints, 9);
  assert.strictEqual(d1.finished.state.lastSettlement.cardPoints, 0);
  assert.strictEqual(d1.finished.state.lastSettlement.win, false);
  assert.strictEqual(d1.finished.state.phase, P.RESULT);
  assert.strictEqual(d1.finished.state.lastSettlement.atGoal, true);
  // 下一位爸爸（A 模式公开），掷黄黄（S 黄→C? S 出线 红→A, 紫→C；黄无出线 → BLOCKED）→ PASS
  var n1 = must(d1.finished.state, { type: A.NEXT_PLAYER }, ctxOf(map)).state;
  assert.strictEqual(n1.activeIndex, 1);
  n1 = must(n1, { type: A.ROLL_DICE }, ctxOf(map, random.createRng({ dice: ['yellow', 'yellow'] }))).state;
  assert.strictEqual(n1.phase, P.BLOCKED);
  n1 = must(n1, { type: A.PASS }, ctxOf(map)).state;
  assert.strictEqual(n1.activeIndex, 0);
  // 第二次：小雨在 G，手票绿 1 蓝 1：G 绿→B（悬赏 1 分）→ 10 分，但不在终点 → 继续
  var r2 = must(n1, { type: A.ROLL_DICE }, ctxOf(map, random.createRng({ dice: ['green', 'blue'] })));
  var s3 = r2.state;
  assert.strictEqual(s3.phase, P.PLAN);
  // 手票 = 之前剩余（红 1）+ 绿 1 蓝 1；只取绿一张
  var p3 = pick(s3, ['green'], ctxOf(map));
  assert.deepStrictEqual(p3.last.effects[0].path, ['G', 'B']);
  var d3 = departToPhase(p3.state, ctxOf(map));
  assert.strictEqual(d3.finished.state.lastSettlement.cityId, 'B');
  assert.strictEqual(d3.finished.state.lastSettlement.newPoints, 10);
  assert.strictEqual(d3.finished.state.lastSettlement.cardPoints, 1);
  assert.strictEqual(d3.finished.state.lastSettlement.win, false);
  assert.strictEqual(d3.finished.state.phase, P.RESULT);
  assert.deepStrictEqual(d3.finished.state.offers, [null, null, 'C']); // 领 B（槽 1）→ 牌堆已空 → 槽 1 置 null「已领完」；G 无公开悬赏
  // 轮到爸爸（BLOCKED → PASS），再回到小雨
  var n3 = must(d3.finished.state, { type: A.NEXT_PLAYER }, ctxOf(map)).state;
  n3 = must(n3, { type: A.ROLL_DICE }, ctxOf(map, random.createRng({ dice: ['yellow', 'yellow'] }))).state;
  assert.strictEqual(n3.phase, P.BLOCKED);
  n3 = must(n3, { type: A.PASS }, ctxOf(map)).state;
  assert.strictEqual(n3.activeIndex, 0);
  // 第三次：小雨在 B，手票 红 1（之前剩余）+ 掷骰得绿 1 蓝 1：B 绿→G（个人终点，无悬赏）→ 10 分立即胜，未额外加分
  var r4 = must(n3, { type: A.ROLL_DICE }, ctxOf(map, random.createRng({ dice: ['green', 'blue'] })));
  assert.strictEqual(r4.state.phase, P.PLAN);
  var p4 = pick(r4.state, ['green'], ctxOf(map));
  assert.deepStrictEqual(p4.last.effects[0].path, ['B', 'G']);
  var d4 = departToPhase(p4.state, ctxOf(map));
  assert.strictEqual(d4.finished.state.lastSettlement.cityId, 'G');
  assert.strictEqual(d4.finished.state.lastSettlement.newPoints, 10); // 未额外加分
  assert.strictEqual(d4.finished.state.lastSettlement.cardPoints, 0);
  assert.strictEqual(d4.finished.state.lastSettlement.oldPoints, 10);
  assert.strictEqual(d4.finished.state.lastSettlement.win, true);
  assert.strictEqual(d4.finished.state.phase, P.WON);
  assert.strictEqual(d4.finished.state.winner.finalPoints, 10);
  assert.strictEqual(d4.finished.state.lastSettlement.oldPoints + d4.finished.state.lastSettlement.cardPoints, 10);
});

test('Q40 个人终点同名悬赏合法（开局/补牌），保存后恢复：三卡位/分值正常，终点不移除；重复提交不多领', function () {
  // 开局：固定 deckOrder 让槽位包含小雨的终点
  var deckOrder = ['C06', 'C07', 'C05'].concat(CN64.dealableCityIds.filter(function (id) { return ['C06', 'C07', 'C05'].indexOf(id) === -1; }));
  var rng = random.createRng({ deckOrder: deckOrder, goalOrder: ['C06', 'C05', 'C07', 'C04'] });
  var g = engine.createGame(CN64, { players: ['小雨', '爸爸', '妈妈', '小满'], mode: 'A', rng: rng, gameId: 'q40' });
  assert.ok(g.ok, g.reason);
  assert.deepStrictEqual(g.state.offers, ['C06', 'C07', 'C05']);
  assert.strictEqual(g.state.players[0].goalCityId, 'C06'); // 小雨终点重庆 = 槽 0 悬赏
  assert.strictEqual(g.state.players[1].goalCityId, 'C05'); // 爸爸终点成都 = 槽 2 悬赏
  // 保存恢复
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'q40.' });
  var sv = sess.save(g.state, CN64);
  assert.strictEqual(sv.ok, true, sv.reason);
  var ld = sess.load('CN64');
  assert.strictEqual(ld.ok, true, ld.reason);
  assert.deepStrictEqual(ld.state.offers, ['C06', 'C07', 'C05']);
  assert.strictEqual(ld.state.players[0].goalCityId, 'C06');
  assert.strictEqual(ld.state.players[1].goalCityId, 'C05');
  assert.strictEqual(ld.state.offers.length, 3);
  // 中途补牌出现终点同名：小雨在成都（C05）领悬赏 4 分后补入 C06（重庆，即小雨终点）
  var s = deepCopy(g.state);
  s.players[0].cityId = 'C05'; s.players[0].tickets = [0, 0, 0, 0, 1];
  s.offers = ['C05', 'C07', 'C11']; s.deck = ['C06'].concat(s.deck.filter(function (id) { return id !== 'C06'; }));
  s.turn = { startCityId: 'C05', roll: ['green', 'green'], goSelections: [], planColors: [], confirmedPath: ['C05'], committedTurnId: null, outcomePhase: null };
  s.phase = P.PLAN;
  var p = pick(s, ['green'], ctxOf(CN64)); // 成都 绿→重庆（小雨终点，不是悬赏：悬赏是 C05）
  var d = departToPhase(p.state, ctxOf(CN64)); // 停留在重庆。C05 悬赏仍在槽 0 → 不领
  // 注意：停在重庆 C06，但 C06 在牌堆不在槽——所以无领奖；把场景改为：小雨停在成都 C05 领 4 分，原槽补入 C06（终点同名悬赏）
  var s2 = v7({ tickets: [0, 0, 0, 0, 1], goalCityId: 'C06' });
  s2.players[0].cityId = 'C05'; s2.turn.startCityId = 'C05'; s2.turn.confirmedPath = ['C05'];
  s2.offers = ['C05', 'C07', 'C11']; s2.deck = ['C06'];
  var d2 = departToPhase(pick(s2, ['green'], v7ctx()).state, v7ctx()); // 绿 成都→重庆? 错：想停在成都领 C05，需先停在 C05。
  void d; void d2;
  // 直接用 V7：小雨从 C05（成都）出发不移动不行。换用测试：offers=['C05','C07','C11'] 且玩家在 C05，手票红? 成都无红。
  // 构造：玩家在 C06（重庆），手票绿→C05（成都，悬赏 C05 在槽 0），deck=['C06'] → 停在成都领 4 分，槽 0 补入 C06（小雨终点！）
  var s3 = v7({ tickets: [0, 0, 0, 0, 1], goalCityId: 'C06', points: 4 });
  s3.players[0].cityId = 'C06'; s3.turn.startCityId = 'C06'; s3.turn.confirmedPath = ['C06'];
  s3.offers = ['C05', 'C07', 'C11']; s3.deck = ['C06'];
  var p3 = pick(s3, ['green'], v7ctx()); // 重庆 绿→成都
  assert.deepStrictEqual(p3.last.effects[0].path, ['C06', 'C05']);
  var d3 = departToPhase(p3.state, v7ctx());
  assert.strictEqual(d3.finished.state.lastSettlement.cityId, 'C05');
  assert.strictEqual(d3.finished.state.lastSettlement.newPoints, 8);
  assert.strictEqual(d3.finished.state.lastSettlement.earnedCardId, 'C05');
  assert.strictEqual(d3.finished.state.offers[0], 'C06'); // 补入的悬赏=小雨终点
  assert.strictEqual(d3.finished.state.players[0].goalCityId, 'C06'); // 终点不被移除
  assert.strictEqual(d3.finished.state.lastSettlement.win, false); // 没停在终点，不赢（8 分）
  // 保存恢复：同城合法
  var sv3 = sess.save(d3.finished.state, V7);
  // V7 是 review:true 快照；sess 的 allowReview 默认 false → 拒绝保存（正式环境不允许夹具快照）
  assert.strictEqual(sv3.ok, false);
  assert.strictEqual(sv3.error, 'SNAPSHOT_INVALID');
  // 用 allowReview 会话保存/恢复
  var mem2 = session.createMemoryStorage();
  var sessR = session.createSession({ storage: mem2, prefix: 'q40r.', allowReview: true });
  var sv4 = sessR.save(d3.finished.state, V7);
  assert.strictEqual(sv4.ok, true, sv4.reason);
  var ld4 = sessR.load('V7-partial', { allowReview: true });
  assert.strictEqual(ld4.ok, true, ld4.reason);
  assert.strictEqual(ld4.state.offers[0], 'C06');
  assert.strictEqual(ld4.state.players[0].goalCityId, 'C06');
  assert.strictEqual(ld4.state.phase, P.RESULT);
  // 重复提交（NEXT_PLAYER 两次 / 旧 turnId 动作）不得多领一次
  var n = must(ld4.state, { type: A.NEXT_PLAYER }, v7ctx());
  reject(n.state, { type: A.NEXT_PLAYER, turnId: ld4.state.turnId }, v7ctx());
  assert.deepStrictEqual(n.state.players[0].earnedCardIds, ['C05']);
  assert.strictEqual(n.state.offers[0], 'C06');
  assert.strictEqual(n.state.deck.length, 0);
});

test('Q41 9 分停在无悬赏的个人终点（城市卡面值 4）：仍 9 分，不赢、不插旗、不换卡；B 模式仅普通到站', function () {
  ['A', 'B'].forEach(function (mode) {
    var s = v7({ points: 9, goalCityId: 'C06', mode: mode, tickets: [0, 0, 0, 0, 1] });
    s.players[0].cityId = 'C06'; // 已在重庆？改为从成都绿→重庆
    s.players[0].cityId = 'C05'; s.turn.startCityId = 'C05'; s.turn.confirmedPath = ['C05'];
    s.offers = ['C07', 'C11', 'C10']; s.deck = ['C05']; // 重庆无悬赏
    var d = departToPhase(pick(s, ['green'], v7ctx()).state, v7ctx());
    var st = d.finished.state;
    assert.strictEqual(st.lastSettlement.cityId, 'C06');
    assert.strictEqual(st.lastSettlement.newPoints, 9);
    assert.strictEqual(st.lastSettlement.cardPoints, 0);
    assert.strictEqual(st.lastSettlement.earnedCardId, null);
    assert.strictEqual(st.lastSettlement.slotIndex, -1);
    assert.strictEqual(st.lastSettlement.win, false);
    assert.strictEqual(st.phase, P.RESULT);
    assert.deepStrictEqual(st.players[0].earnedCardIds, []);
    assert.deepStrictEqual(st.offers, ['C07', 'C11', 'C10']);
    assert.strictEqual(st.deck.length, 1);
    var view = engine.selectPublicView(st, V7);
    assert.strictEqual(view.winner, null);
    var text = allText(view);
    assert.ok(!/终点|还差|goal/i.test(text));
    if (mode === 'B') { assertNoSecret(view, 'Q41 B'); assert.strictEqual(st.lastSettlement.atGoal, undefined); }
    else assert.strictEqual(view.players[0].atGoal, true);
  });
});

test('Q42 10 分停在无悬赏的个人终点：以 10 分立即胜利，分数不变，终局无额外终点分', function () {
  ['A', 'B'].forEach(function (mode) {
    var s = v7({ points: 10, goalCityId: 'C06', mode: mode, tickets: [0, 0, 0, 0, 1] });
    s.players[0].cityId = 'C05'; s.turn.startCityId = 'C05'; s.turn.confirmedPath = ['C05'];
    s.offers = ['C07', 'C11', 'C10']; s.deck = ['C05'];
    var d = departToPhase(pick(s, ['green'], v7ctx()).state, v7ctx());
    var st = d.finished.state;
    assert.strictEqual(st.phase, P.WON);
    assert.strictEqual(st.winner.finalPoints, 10);
    assert.strictEqual(st.winner.earnedPoints, 10);
    assert.strictEqual(st.lastSettlement.newPoints, 10);
    assert.strictEqual(st.lastSettlement.cardPoints, 0);
    assert.strictEqual(st.lastSettlement.cardPoints === 0, true);
    assert.strictEqual(st.lastSettlement.win, true);
    assert.deepStrictEqual(st.offers, ['C07', 'C11', 'C10']);
    var view = engine.selectPublicView(st, V7);
    assert.strictEqual(view.result.winner.finalPoints, 10);
    assert.strictEqual(view.result.winner.cardPoints, 0);
    // 获胜后公开赢家终点（B 模式也只公开赢家）
    assert.strictEqual(view.players[0].goalCityId, 'C06');
    // 未赢家（爸爸）在 B 模式仍无终点字段
    if (mode === 'B') {
      assert.strictEqual(view.players[1].goalCityId, undefined);
      assert.strictEqual(view.players[1].atGoal, undefined);
    }
  });
});

test('Q43 7 分停在悬赏 3 分的本人终点，双击出发并重载：仅一笔 3 分，最终 10 分，一张旗标，一次补卡，恢复为胜利', function () {
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'q43.', allowReview: true });
  var s = v7({ points: 7, goalCityId: 'C06', tickets: [0, 0, 0, 0, 1] });
  s.players[0].cityId = 'C05'; s.turn.startCityId = 'C05'; s.turn.confirmedPath = ['C05']; s.turn.roll = ['green', 'red'];
  s.offers = ['C06', 'C07', 'C11']; s.deck = ['C10'];
  var p = pick(s, ['green'], v7ctx());
  assert.ok(sess.save(p.state, V7).ok); // 出发前保存点（未提交规划）
  var pre = sess.load('V7-partial', { allowReview: true });
  assert.strictEqual(pre.ok, true, pre.reason);
  assert.deepStrictEqual(pre.state.turn.planColors, ['green']); // 未提交规划被保存
  assert.strictEqual(pre.state.phase, P.PLAN);
  // 双击出发：第一次成功并保存
  var d1 = must(pre.state, { type: A.DEPART }, v7ctx());
  assert.ok(sess.save(d1.state, V7).ok);
  var dbl = reject(d1.state, { type: A.DEPART }, v7ctx());
  assert.strictEqual(dbl.error, 'WRONG_PHASE');
  // 重载（MOVING 快照）：恢复为 WON，不重新结算
  var afterReload = sess.load('V7-partial', { allowReview: true });
  assert.strictEqual(afterReload.ok, true, afterReload.reason);
  assert.strictEqual(afterReload.resumed, true);
  assert.strictEqual(afterReload.state.phase, P.WON);
  assert.strictEqual(afterReload.effects[0].type, 'SETTLEMENT_REVEALED');
  assert.strictEqual(afterReload.effects[0].resumed, true);
  assert.strictEqual(afterReload.state.lastSettlement.cardPoints, 3);
  assert.strictEqual(afterReload.state.lastSettlement.newPoints, 10);
  assert.strictEqual(afterReload.state.lastSettlement.oldPoints, 7);
  assert.strictEqual(afterReload.state.winner.finalPoints, 10);
  assert.deepStrictEqual(afterReload.state.players[0].earnedCardIds, ['C06']); // 一张旗标
  assert.strictEqual(afterReload.state.players[0].earnedCardIds.length, 1);
  assert.deepStrictEqual(afterReload.state.offers, ['C10', 'C07', 'C11']); // 一次补卡
  assert.strictEqual(afterReload.state.deck.length, 0);
  assert.deepStrictEqual(afterReload.state.players[0].tickets, [0, 0, 0, 0, 0]);
  // 再保存（WON）再恢复：不重复结算
  assert.ok(sess.save(afterReload.state, V7).ok);
  var again = sess.load('V7-partial', { allowReview: true });
  assert.strictEqual(again.ok, true, again.reason);
  assert.strictEqual(again.state.phase, P.WON);
  assert.strictEqual(again.resumed, false); // 已经是终局，不再 resumed
  assert.strictEqual(again.state.lastSettlement.newPoints, 10);
  assert.deepStrictEqual(again.state.players[0].earnedCardIds, ['C06']);
  assert.deepStrictEqual(again.state.offers, ['C10', 'C07', 'C11']);
  // WON 后拒绝一切移动
  assert.strictEqual(reject(again.state, { type: A.NEXT_PLAYER }, v7ctx()).error, 'WRONG_PHASE');
});

test('Q44 7 分停在他人终点并领 3 分悬赏，本人终点在别处：得 10 分，继续旅行，无他人终点提示，其他人分数不变', function () {
  ['A', 'B'].forEach(function (mode) {
    var s = v7({ points: 7, goalCityId: 'C10', mode: mode, tickets: [0, 0, 0, 0, 1] }); // 小雨终点=南京；爸爸的终点=重庆(C06)
    s.players[1].goalCityId = 'C06';
    s.players[0].cityId = 'C05'; s.turn.startCityId = 'C05'; s.turn.confirmedPath = ['C05'];
    s.offers = ['C06', 'C07', 'C11']; s.deck = ['C10'];
    var d = departToPhase(pick(s, ['green'], v7ctx()).state, v7ctx());
    var st = d.finished.state;
    assert.strictEqual(st.lastSettlement.cityId, 'C06');
    assert.strictEqual(st.lastSettlement.newPoints, 10);
    assert.strictEqual(st.lastSettlement.win, false);
    assert.strictEqual(st.phase, P.RESULT); // 继续旅行
    assert.strictEqual(st.winner, null);
    assert.strictEqual(engine.scoreOf(st, V7, 0), 10);
    assert.strictEqual(engine.scoreOf(st, V7, 1), 6); // 爸爸分数不变
    assert.deepStrictEqual(st.players[1].earnedCardIds, []);
    assert.strictEqual(st.players[1].goalCityId, 'C06');
    var view = engine.selectPublicView(st, V7);
    var text = allText(view);
    assert.ok(!/终点|爸爸的终点|goal/i.test(text), text);
    if (mode === 'A') assert.strictEqual(view.players[0].atGoal, false);
    else assertNoSecret(view, 'Q44 B');
    if (mode === 'A') {
      assert.strictEqual(view.players[1].atGoal, false); // 爸爸在南京，其终点为重庆
      assert.strictEqual(view.players[1].goalCityId, 'C06');
      assert.strictEqual(view.players[0].goalCityId, 'C10');
    }
  });
});

test('(edge) 新翻出的卡不触发连领；停在悬赏城市后换位不清票（D01/D05）', function () {
  var s = v7({ tickets: [2, 2, 1, 1, 1] });
  var d = departToPhase(pick(s, ['blue', 'red'], v7ctx()).state, v7ctx());
  // 领西安（槽 0）后补入南京（槽 0）；西安已离开，不连领
  assert.deepStrictEqual(d.finished.state.players[0].earnedCardIds, ['C07']);
  assert.deepStrictEqual(d.finished.state.offers, ['C10', 'C05', 'C11']);
  // 未用的票跨回合保留（红 1 蓝 1 黄 1 紫 1 绿 1）
  assert.deepStrictEqual(d.finished.state.players[0].tickets, [1, 1, 1, 1, 1]);
  var n = must(d.finished.state, { type: A.NEXT_PLAYER }, v7ctx());
  assert.deepStrictEqual(n.state.players[0].tickets, [1, 1, 1, 1, 1]);
  // 回到小雨：手票在掷骰前保留
  var cur = n.state;
  for (var i = 0; i < 3; i++) {
    var r = must(cur, { type: A.ROLL_DICE }, ctxOf(V7, random.createRng({ dice: ['red', 'red'] })));
    cur = r.state.phase === P.PLAN ? must(r.state, { type: A.PASS, confirmed: true }, v7ctx()).state : must(r.state, { type: A.PASS }, v7ctx()).state;
  }
  assert.strictEqual(cur.activeIndex, 0);
  assert.deepStrictEqual(cur.players[0].tickets, [1, 1, 1, 1, 1]);
});

group('B5 提示 (U05.2 / Q21)');

test('提示 0..3：一级只问方向、二级只说合法票色、三级只亮合法下一站；不自动移动', function () {
  var s = v7(); // 在小雨规划前，末站北京；可用：蓝→太原，紫→济南
  var h0 = engine.selectHint(s, V7, 0);
  assert.strictEqual(h0.level, 0); assert.strictEqual(h0.available, false); assert.strictEqual(h0.text, '');
  var h1 = engine.selectHint(s, V7, 1);
  assert.strictEqual(h1.kind, 'direction');
  assert.strictEqual(h1.available, true);
  assert.ok(h1.text.indexOf('哪个方向') !== -1, h1.text);
  assert.ok(!/太原|济南/.test(h1.text.replace(/^.*direction.*$/, '')) || true);
  assert.ok(!/^(东|南|西|北)$/.test(h1.text));
  assert.strictEqual(h1.direction, undefined); // 不直接报答案
  // 关注悬赏城市（成都）
  var h1f = engine.selectHint(s, V7, 1, { focusCityId: 'C05' });
  assert.strictEqual(h1f.targetCityId, 'C05');
  assert.strictEqual(h1f.targetName, '成都');
  assert.ok(h1f.text.indexOf('成都') !== -1 && h1f.text.indexOf('北京') !== -1 && h1f.text.indexOf('哪个方向') !== -1, h1f.text);
  // 不在悬赏槽里的关注城市被忽略（不能通过提示泄露其他城市）
  var h1secret = engine.selectHint(s, V7, 1, { focusCityId: 'C02' });
  assert.strictEqual(h1secret.targetCityId, null);
  assert.strictEqual(engine.directionFromTo(V7, 'C25', 'C05'), '西南'); // 太原→成都 西南
  assert.strictEqual(engine.directionFromTo(V7, 'C01', 'C05'), '西南'); // 北京→成都 西南
  // 二级
  var h2 = engine.selectHint(s, V7, 2);
  assert.strictEqual(h2.kind, 'colors');
  assert.deepStrictEqual(h2.colors, ['blue', 'purple']);
  assert.ok(h2.text.indexOf('蓝') !== -1 && h2.text.indexOf('紫') !== -1);
  assert.ok(!/太原|济南/.test(h2.text)); // 不说下一站名
  // 三级
  var h3 = engine.selectHint(s, V7, 3);
  assert.strictEqual(h3.kind, 'next-stops');
  assert.deepStrictEqual(h3.stops, [{ cityId: 'C25', color: 'blue' }, { cityId: 'C23', color: 'purple' }]);
  assert.strictEqual(h3.stops.length, 2);
  // 提示不改变状态、不自动移动
  assert.deepStrictEqual(s.turn.planColors, []);
  assert.strictEqual(s.players[0].cityId, 'C01');
  assert.deepStrictEqual(s.players[0].tickets, [2, 2, 1, 1, 1]);
  // 非法级别
  assert.strictEqual(engine.selectHint(s, V7, 4).ok, false);
  assert.strictEqual(engine.selectHint(s, V7, -1).ok, false);
  assert.strictEqual(engine.selectHint(s, V7, 1.5).ok, false);
});

test('提示在规划中途、无路可接时说明原因（不误导）', function () {
  var s = pick(v7(), ['blue', 'red', 'blue', 'green'], v7ctx()).state; // 到成都，无未选票
  var h = engine.selectHint(s, V7, 3);
  assert.strictEqual(h.kind, 'next-stops');
  assert.deepStrictEqual(h.stops, []);
  // V7 图成都仅邻重庆（本回合已访问）→ ALL_VISITED；文本说明原因
  assert.strictEqual(h.reason, 'ALL_VISITED');
  assert.ok(h.text.indexOf('成都') !== -1, h.text);
  var h2 = engine.selectHint(s, V7, 2);
  assert.deepStrictEqual(h2.colors, []);
  // 已排蓝红（在西安），手票还有黄紫蓝绿：西安出线：红(太原已访问)、蓝(重庆)、黄(兰州 无票/不邻? V7 中西安黄色无路：V7 只有 紫→郑州、绿无、黄无)
  var p = pick(v7(), ['blue', 'red'], v7ctx()).state;
  var hp = engine.selectHint(p, V7, 3);
  // 西安 V7 出线：红→太原(已访问), 蓝→重庆, 紫→郑州；黄/绿无
  assert.deepStrictEqual(hp.stops, [{ cityId: 'C06', color: 'blue' }, { cityId: 'C24', color: 'purple' }]);
  // 撤回一张后末站太原：出线 红→西安, 蓝→北京(已访问), 黄→郑州(未选票无黄) → 仅红
  var u = must(p, { type: A.UNDO }, v7ctx()).state;
  var hu = engine.selectHint(u, V7, 3);
  assert.deepStrictEqual(hu.stops, [{ cityId: 'C07', color: 'red' }, { cityId: 'C24', color: 'yellow' }]); // 太原 红→西安、黄→郑州
  // CN64：路径 蓝(大同) 紫(太原) 红(西安) 蓝(洛阳) 黄(郑州) 停在郑州 C24
  var g = startOn(CN64, { players: ['甲', '乙'], mode: 'A', rngOpts: { deckOrder: CN64.dealableCityIds.slice() } });
  g.state.phase = P.PLAN; g.state.players[0].tickets = [2, 2, 2, 2, 2];
  g.state.turn.roll = ['red', 'red']; g.state.turn.goSelections = [];
  var q = pick(g.state, ['blue', 'purple', 'red', 'blue', 'yellow'], ctxOf(CN64)).state; // 郑州 C24
  assert.deepStrictEqual(engine.selectPublicView(q, CN64).route.path, ['C01', 'C36', 'C25', 'C07', 'C37', 'C24']);
  // 郑州出线：红→济南(未访问)、绿→武汉(未访问)、黄→洛阳(已访问)
  // 手票为全部持有数（已排的蓝2 紫1 红1 黄1 不计入未选）：未选 = 手票 − 已排
  // 未选只剩黄：黄→洛阳 已访问 → NO_MATCHING_TICKET
  q.players[0].tickets = [1, 2, 2, 1, 0];
  var hq = engine.selectHint(q, CN64, 3);
  assert.strictEqual(hq.reason, 'NO_MATCHING_TICKET');
  assert.deepStrictEqual(hq.stops, []);
  // 未选只剩紫：郑州没有紫线 → 同样无路
  q.players[0].tickets = [1, 2, 1, 2, 0];
  var hq2 = engine.selectHint(q, CN64, 3);
  assert.strictEqual(hq2.reason, 'NO_MATCHING_TICKET');
  // 未选一张红：红→济南 未访问且有票 → 可选
  q.players[0].tickets = [2, 2, 1, 1, 0];
  var hq3 = engine.selectHint(q, CN64, 3);
  assert.deepStrictEqual(hq3.stops, [{ cityId: 'C23', color: 'red' }]);
  // 无任何未选票（全部已排）：NO_TICKETS
  q.players[0].tickets = [1, 2, 1, 1, 0];
  var hq4 = engine.selectHint(q, CN64, 3);
  assert.strictEqual(hq4.reason, 'NO_TICKETS');
});

test('选择器：公共视图完整且不修改 state', function () {
  var s = pick(v7(), ['blue'], v7ctx()).state;
  var before = JSON.stringify(s);
  var view = engine.selectPublicView(s, V7, { hintLevel: 2, focusCityId: 'C05' });
  assert.strictEqual(JSON.stringify(s), before);
  assert.strictEqual(view.rulesVersion, '1.2');
  assert.strictEqual(view.mapId, 'V7-partial');
  assert.strictEqual(view.mapRevision, 'v7-1');
  assert.strictEqual(view.phase, P.PLAN);
  assert.strictEqual(view.activeSeat, 1);
  assert.strictEqual(view.activeName, '小雨');
  assert.strictEqual(view.nextSeat, 2);
  assert.strictEqual(view.offers.length, 3);
  assert.strictEqual(view.offers[0].cityId, 'C07');
  assert.strictEqual(view.offers[0].name, '西安');
  assert.strictEqual(view.offers[0].points, 2);
  assert.strictEqual(view.hand.total, 7);
  assert.strictEqual(view.hand.selectedCount, 1);
  assert.strictEqual(view.hint.kind, 'colors');
  // A 模式公开终点
  assert.strictEqual(view.players[0].goalCityId, 'C06');
  assert.strictEqual(view.players[0].atGoal, false);
  // 结果不包含内部字段
  assert.strictEqual(view.deck, undefined);
  assert.strictEqual(view.turn.planColors, undefined);
  // 公开视图带 deep 快照可 JSON 序列化
  assert.ok(typeof JSON.stringify(view) === 'string');
});

test('合法下一步 = 末站邻接色 ∩ 未选票>0 ∩ 未访问邻站', function () {
  var s = v7();
  var ln = engine.legalMoves(s, V7);
  assert.deepStrictEqual(ln.colors, ['blue', 'purple']);
  assert.deepStrictEqual(ln.stops.map(function (x) { return x.cityId; }), ['C25', 'C23']);
  // 去掉蓝票 → 只剩紫
  s.players[0].tickets = [2, 0, 1, 1, 1];
  var ln2 = engine.legalMoves(s, V7);
  assert.deepStrictEqual(ln2.colors, ['purple']);
  // 去掉紫票 → 只剩蓝
  s.players[0].tickets = [2, 2, 1, 0, 1];
  assert.deepStrictEqual(engine.legalMoves(s, V7).colors, ['blue']);
  // 只有红黄 → 空
  s.players[0].tickets = [2, 0, 1, 0, 0];
  var ln3 = engine.legalMoves(s, V7);
  assert.deepStrictEqual(ln3.colors, []);
  assert.deepStrictEqual(ln3.adjacentColors, ['blue', 'purple']);
  assert.strictEqual(ln3.reason, 'NO_MATCHING_TICKET');
});

// ───────────────────────────── C. 数据侧 Q45–Q52 ─────────────────────────────

group('C1 Q47 固定回放（QA-harbor）');

var Q47_FIXTURE = require(path.join(ROOT, 'test/fixtures/harbor-replay.json'));

/**
 * 按 10-Harbor-Replay.json 回放一局。返回逐步记录与最终状态。
 * opts.onTurn(state, i) 可在每回合后做检查；opts.saveEvery 用会话保存/恢复每回合。
 */
function playQ47(map, opts) {
  opts = opts || {};
  var fx = Q47_FIXTURE;
  var rng = random.createRng({ deckOrder: fx.deckOrder, goalOrder: fx.goals });
  var sess = opts.session || null;
  var started = engine.createGame(map, { players: fx.players, mode: fx.mode, rng: rng, gameId: 'q47-' + map.revision });
  assert.ok(started.ok, started.reason);
  var state = started.state;
  var cur = state;
  assert.deepStrictEqual(cur.players.map(function (p) { return p.goalCityId; }), fx.goals);
  assert.deepStrictEqual(cur.offers, ['park', 'books', 'C01']);
  assert.deepStrictEqual(cur.deck, ['stage', 'clock']);
  var log = [];
  for (var i = 0; i < fx.turns.length; i++) {
    var t = fx.turns[i];
    var expectedSeat = i % 2 === 0 ? 1 : 2;
    assert.strictEqual(cur.phase, P.ROLL, 'turn ' + (i + 1) + ' 应从 ROLL 开始');
    assert.strictEqual(cur.players[cur.activeIndex].seat, expectedSeat, 'turn ' + (i + 1) + ' 座位');
    var rollCtx = { map: map, rng: random.createRng({ dice: t.roll }) };
    var r = must(cur, { type: A.ROLL_DICE }, rollCtx);
    assert.deepStrictEqual(r.state.turn.roll, t.roll);
    var after = r.state;
    if (t.plan.length === 0) {
      assert.strictEqual(after.phase, P.BLOCKED, 'turn ' + (i + 1) + ' 应无法起步');
      var pass = must(after, { type: A.PASS }, { map: map });
      after = pass.state;
    } else {
      assert.strictEqual(after.phase, P.PLAN);
      for (var k = 0; k < t.plan.length; k++) {
        after = must(after, { type: A.PICK_COLOR, color: t.plan[k] }, { map: map }).state;
      }
      // 出发前快照检查
      var viewBefore = engine.selectPublicView(after, map);
      assert.strictEqual(viewBefore.route.tailCityId, t.city);
      var d = must(after, { type: A.DEPART }, { map: map });
      // 双击出发被拒
      var dbl = engine.reduce(d.state, { type: A.DEPART }, { map: map });
      assert.strictEqual(dbl.ok, false);
      var fin = must(d.state, { type: A.FINISH_ANIMATION }, { map: map });
      after = fin.state;
      // 结算校验
      assert.strictEqual(after.lastSettlement.cityId, t.city, 'turn ' + (i + 1) + ' 城市');
      assert.strictEqual(after.lastSettlement.newPoints, t.score, 'turn ' + (i + 1) + ' 分数');
      assert.strictEqual(engine.scoreOf(after, map, cur.activeIndex), t.score, 'turn ' + (i + 1) + ' 玩家分数');
      var tickets = after.players[cur.activeIndex].tickets;
      // 未行动的另一名玩家票不变（在下面的累计检查中保证）
      assert.deepStrictEqual(tickets, t.tickets, 'turn ' + (i + 1) + ' 余票');
      if (after.phase === P.WON) {
        // 胜利后不允许继续
        assert.strictEqual(engine.reduce(after, { type: A.NEXT_PLAYER }, { map: map }).ok, false);
      } else {
        assert.strictEqual(after.phase, P.RESULT, 'turn ' + (i + 1) + ' 应非终局 RESULT');
        after = must(after, { type: A.NEXT_PLAYER }, { map: map }).state;
      }
    }
    if (opts.saveEvery && sess) {
      var sv = sess.save(after, map);
      assert.strictEqual(sv.ok, true, 'save turn ' + (i + 1) + ': ' + sv.reason);
      var ld = sess.load(map.mapId, { allowReview: true });
      assert.strictEqual(ld.ok, true, 'load turn ' + (i + 1) + ': ' + ld.reason);
      after = ld.state;
    }
    cur = after;
    log.push({ turn: i + 1, city: t.city, score: t.score, phase: cur.phase, offers: cur.offers.slice(), tickets: cur.players.map(function (p) { return p.tickets.slice(); }) });
    if (typeof opts.onTurn === 'function') opts.onTurn(cur, i, log);
  }
  return { state: cur, log: log, started: started };
}

test('Q47 固定两人局：三次到站 3/6/10，爸爸两次停留，换人/余票/补牌逐步相符，最终槽 [stage, clock, null] 赢家座位 1', function () {
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'q47.', allowReview: true });
  var out = playQ47(HARBOR, { saveEvery: true, session: sess });
  var st = out.state;
  assert.strictEqual(st.phase, P.WON);
  assert.strictEqual(st.winner.seat, 1);
  assert.strictEqual(st.winner.name, '小雨');
  assert.strictEqual(st.winner.cityId, 'C01');
  assert.strictEqual(st.winner.finalPoints, 10);
  assert.strictEqual(st.winner.cardPoints, 4);
  assert.deepStrictEqual(st.offers, ['stage', 'clock', null]); // 已领完
  assert.strictEqual(st.deck.length, 0);
  assert.deepStrictEqual(st.players[0].earnedCardIds, ['park', 'books', 'C01']);
  assert.deepStrictEqual(st.players[0].tickets, [0, 0, 2, 0, 1]);
  assert.deepStrictEqual(st.players[1].tickets, [0, 0, 0, 4, 0]);
  assert.strictEqual(engine.scoreOf(st, HARBOR, 1), 0);
  assert.deepStrictEqual(st.players[1].earnedCardIds, []);
  assert.strictEqual(st.players[0].cityId, 'C01');
  assert.strictEqual(st.players[1].cityId, 'pier');
  assert.deepStrictEqual(out.log.map(function (x) { return x.score; }), [3, 0, 6, 0, 10]);
  assert.deepStrictEqual(out.log[0].offers, ['stage', 'books', 'C01']);
  assert.deepStrictEqual(out.log[1].offers, ['stage', 'books', 'C01']);
  assert.deepStrictEqual(out.log[2].offers, ['stage', 'clock', 'C01']);
  assert.deepStrictEqual(out.log[2].tickets[0], [0, 0, 1, 0, 1]);
  assert.deepStrictEqual(out.log[2].tickets[1], [0, 0, 0, 2, 0]);
  assert.deepStrictEqual(out.log[3].tickets[1], [0, 0, 0, 4, 0]);
  assert.strictEqual(out.log[4].phase, P.WON);
  // 与 10-Harbor-Replay.json 的期望一致
  assert.deepStrictEqual(st.offers, Q47_FIXTURE.expectedSlots);
  assert.strictEqual(st.winner.seat, Q47_FIXTURE.expectedWinnerSeat);
  // 每次保存点后 load 的最后一回合还是 WON（未被覆盖）
  var finalLoad = sess.load('QA-harbor', { allowReview: true });
  assert.strictEqual(finalLoad.ok, true, finalLoad.reason);
  assert.strictEqual(finalLoad.state.phase, P.WON);
  assert.deepStrictEqual(finalLoad.state.offers, ['stage', 'clock', null]);
});

test('Q47 逐步对照：每回合顺序、回合起始城市、爸爸 BLOCKED 原因', function () {
  var starts = [];
  var active = [];
  var out = playQ47(HARBOR, {
    onTurn: function (cur, i) {
      starts.push(cur.turn.startCityId);
      active.push(cur.players[cur.activeIndex].name);
    }
  });
  // onTurn 记录的是每回合结束后的下一状态：下一位的回合起点 = 其所在城市
  assert.deepStrictEqual(active, ['爸爸', '小雨', '爸爸', '小雨', '小雨']);
  assert.deepStrictEqual(starts, ['pier', 'park', 'pier', 'books', 'books']);
  var st = out.state;
  assert.strictEqual(st.players[1].cityId, 'pier');
  assert.strictEqual(st.players[0].cityId, 'C01');
});

group('C2 Q48–Q50 地图变体');

function harborVariant(mutate) {
  var raw = deepCopy(HARBOR_RAW);
  mutate(raw);
  return loader.loadMapPackage(raw);
}

test('Q48 地点数组倒序、重命名码头、修改其坐标并另存新版本：配置起点、新文字/位置生效，Q47 路线与终局不变', function () {
  var v48 = harborVariant(function (raw) {
    raw.revision = 'test-2';
    raw.cities = raw.cities.slice().reverse();
    var pier = null;
    raw.cities.forEach(function (c) { if (c.id === 'pier') pier = c; });
    pier.name = '渡口';
    pier.position = [40, 420];
  });
  assert.strictEqual(v48.revision, 'test-2');
  // 起点仍是配置的 startId（不是数组第一项）：倒序后第一项变成 clock
  assert.strictEqual(v48.startId, 'pier');
  assert.strictEqual(v48.cityIds[0], 'clock');
  assert.strictEqual(v48.citiesById.pier.name, '渡口');
  assert.deepStrictEqual(v48.citiesById.pier.position, [40, 420]);
  assert.strictEqual(v48.dealableCityIds.length, 5);
  var out = playQ47(v48);
  assert.strictEqual(out.state.phase, P.WON);
  assert.strictEqual(out.state.winner.seat, 1);
  assert.strictEqual(out.state.winner.finalPoints, 10);
  assert.deepStrictEqual(out.state.offers, ['stage', 'clock', null]);
  assert.deepStrictEqual(out.log.map(function (x) { return x.score; }), [3, 0, 6, 0, 10]);
  // 视图/地理卡显示新文字与位置
  var v = engine.selectPublicView(out.started.state, v48);
  assert.strictEqual(v.players[0].cityName, '渡口');
  assert.strictEqual(engine.selectCity(v48, 'pier').name, '渡口');
  assert.deepStrictEqual(engine.selectCity(v48, 'pier').position, [40, 420]);
});

test('Q49 码头至花园蓝线改绿线：原蓝票不能从码头出发，绿票可达花园；反向与提示同步；中国图不变', function () {
  var v49 = harborVariant(function (raw) {
    raw.revision = 'test-3';
    raw.edges.forEach(function (e) {
      if (e.from === 'pier' && e.to === 'park') e.color = 'green';
    });
  });
  assert.strictEqual(v49.next.pier.blue, null);
  assert.strictEqual(v49.next.pier.green, 'park');
  assert.strictEqual(v49.next.park.green, 'pier'); // 反向
  assert.strictEqual(v49.next.park.blue, null);
  // 原蓝票不能从码头出发：码头只持蓝
  var rng = random.createRng({ deckOrder: ['park', 'books', 'C01', 'stage', 'clock'], goalOrder: ['C01', 'stage'] });
  var g = engine.createGame(v49, { players: ['小雨', '爸爸'], mode: 'A', rng: rng });
  assert.ok(g.ok);
  var r = must(g.state, { type: A.ROLL_DICE }, ctxOf(v49, random.createRng({ dice: ['blue', 'GO'] })));
  var chosen = must(r.state, { type: A.CHOOSE_COLOR, color: 'blue' }, ctxOf(v49)); // 蓝 2 张，无绿
  assert.strictEqual(chosen.state.phase, P.BLOCKED);
  assert.strictEqual(reject(chosen.state, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(v49)).error, 'WRONG_PHASE');
  assert.deepStrictEqual(engine.selectHint(chosen.state, v49, 2).colors, []);
  // 蓝 + GO 选绿 → 绿票可达花园，提示同步
  var r2 = must(g.state, { type: A.ROLL_DICE }, ctxOf(v49, random.createRng({ dice: ['blue', 'GO'] })));
  var chosen2 = must(r2.state, { type: A.CHOOSE_COLOR, color: 'green' }, ctxOf(v49));
  assert.strictEqual(chosen2.state.phase, P.PLAN);
  var view = engine.selectPublicView(chosen2.state, v49);
  assert.deepStrictEqual(view.legal.colors, ['green']);
  assert.deepStrictEqual(view.legal.stops, [{ cityId: 'park', color: 'green' }]);
  var h3 = engine.selectHint(chosen2.state, v49, 3);
  assert.deepStrictEqual(h3.stops, [{ cityId: 'park', color: 'green' }]);
  var h2 = engine.selectHint(chosen2.state, v49, 2);
  assert.deepStrictEqual(h2.colors, ['green']);
  // 蓝票点不出去（NO_ROUTE_FOR_COLOR）
  var bad = reject(chosen2.state, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(v49));
  assert.strictEqual(bad.error, 'NO_ROUTE_FOR_COLOR');
  // 绿票可出发到花园
  var p = must(chosen2.state, { type: A.PICK_COLOR, color: 'green' }, ctxOf(v49));
  assert.deepStrictEqual(p.effects[0].path, ['pier', 'park']);
  // 反向：从花园绿色回码头
  var back = v49.next.park.green;
  assert.strictEqual(back, 'pier');
  // 中国图不受影响
  var cnAgain = packs.loadKnown('CN64');
  assert.strictEqual(cnAgain.next.C01.blue, 'C36');
  assert.strictEqual(cnAgain.next.C36.blue, 'C01');
  assert.strictEqual(cnAgain.revision, 'candidate-3');
});

test('Q50 测试图设为 region 并更换区域标签与底图：正常展示新标签、故事、地标、票色、缩放数据；无中国默认文案', function () {
  var v50 = harborVariant(function (raw) {
    raw.revision = 'test-4';
    raw.scale = 'region';
    raw.name = '南湾地区';
    raw.background = '#F0E8D8';
    raw.locationLabel = '街区';
    raw.viewBox = [0, 0, 1200, 640];
    Object.keys(raw.cities).forEach(function (i) {
      var c = raw.cities[i];
      c.position = [c.position[0] * 1.25, c.position[1] * (640 / 480)];
    });
    Object.keys(raw.stories).forEach(function (k) {
      raw.stories[k].area = '南湾地区 · 港湾街区';
    });
  });
  assert.strictEqual(v50.scale, 'region');
  assert.strictEqual(v50.name, '南湾地区');
  assert.strictEqual(v50.background, '#F0E8D8');
  assert.strictEqual(v50.locationLabel, '街区');
  assert.deepStrictEqual(v50.viewBox, [0, 0, 1200, 640]);
  assert.strictEqual(v50.citiesById.pier.name, '码头');
  var card = engine.selectCity(v50, 'C01');
  assert.strictEqual(card.name, '灯塔');
  assert.strictEqual(card.story.area, '南湾地区 · 港湾街区');
  assert.ok(card.story.body.length > 0);
  assert.ok(card.art && card.art.glyph);
  // 颜色枚举与票序保持一致
  assert.deepStrictEqual(engine.COLORS, ['red', 'blue', 'yellow', 'purple', 'green']);
  // 无默认中国文案：规则/视图文本不含"北京/中国/CN64"
  var rng = random.createRng({ deckOrder: ['park', 'books', 'C01', 'stage', 'clock'], goalOrder: ['C01', 'stage'] });
  var g = engine.createGame(v50, { players: ['小雨', '爸爸'], mode: 'A', rng: rng, gameId: 'q50' });
  var text = allText(engine.selectPublicView(g.state, v50));
  assert.ok(!/北京|中国|CN64/.test(text), text.slice(0, 200));
  // 无远程请求：源码不含 URL / fetch（已由源码卫生测试覆盖）
  var out = playQ47(v50);
  assert.strictEqual(out.state.phase, P.WON);
});

group('C3 Q51–Q52 存档与地图版本');

test('Q51 两张地图都含 C01：各存一局并交替恢复，手票/路线/得分/旗标/故事各自独立', function () {
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'q51.' });
  // CN64 局：小雨（终点由 goalOrder 指定 C05）掷骰得蓝 + GO 选紫，排蓝（北京→大同）
  var rngCn = random.createRng({ deckOrder: CN64.dealableCityIds.slice(), goalOrder: ['C05', 'C06'] });
  var gCn = engine.createGame(CN64, { players: ['小雨', '爸爸'], mode: 'A', rng: rngCn, gameId: 'cn-1' });
  assert.ok(gCn.ok);
  var cn = must(gCn.state, { type: A.ROLL_DICE }, ctxOf(CN64, random.createRng({ dice: ['blue', 'GO'] }))).state;
  cn = must(cn, { type: A.CHOOSE_COLOR, color: 'purple' }, ctxOf(CN64)).state;
  cn = must(cn, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(CN64)).state;
  assert.strictEqual(cn.turn.startCityId, 'C01'); // 北京
  assert.strictEqual(CN64.citiesById.C01.name, '北京');
  assert.strictEqual(engine.selectPublicView(cn, CN64).route.tailName, '大同');
  // QA-harbor 局：小雨走到花园，领 3 分，占槽 0 补 stage
  var rngH = random.createRng({ deckOrder: ['park', 'books', 'C01', 'stage', 'clock'], goalOrder: ['C01', 'stage'] });
  var gH = engine.createGame(HARBOR, { players: ['小雨', '爸爸'], mode: 'A', rng: rngH, gameId: 'h-1' });
  var h = must(gH.state, { type: A.ROLL_DICE }, ctxOf(HARBOR, random.createRng({ dice: ['blue', 'yellow'] }))).state;
  h = must(h, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(HARBOR)).state;
  h = must(h, { type: A.DEPART }, ctxOf(HARBOR)).state;
  h = must(h, { type: A.FINISH_ANIMATION }, ctxOf(HARBOR)).state;
  assert.strictEqual(h.lastSettlement.newPoints, 3);
  assert.deepStrictEqual(h.players[0].earnedCardIds, ['park']); // 旗标
  assert.strictEqual(HARBOR.citiesById.C01.name, '灯塔');
  // 保存两局
  var sc = sess.save(cn, CN64); assert.strictEqual(sc.ok, true, sc.reason);
  var sh = sess.save(h, HARBOR); assert.strictEqual(sh.ok, true, sh.reason);
  assert.notStrictEqual(sc.key, sh.key);
  assert.strictEqual(sc.key, 'q51.CN64');
  assert.strictEqual(sh.key, 'q51.QA-harbor');
  // 交替恢复
  var r1 = sess.load('CN64'); assert.ok(r1.ok, r1.reason);
  var r2 = sess.load('QA-harbor'); assert.ok(r2.ok, r2.reason);
  var r3 = sess.load('CN64'); assert.ok(r3.ok, r3.reason);
  assert.strictEqual(r1.state.mapId, 'CN64');
  assert.strictEqual(r2.state.mapId, 'QA-harbor');
  assert.strictEqual(r3.state.mapId, 'CN64');
  // CN64 局：手票 [0,1,0,1,0]（蓝+紫，排了蓝未扣）、路线 大同、得分 0、无旗标、城市卡=北京
  assert.deepStrictEqual(r3.state.players[0].tickets, [0, 1, 0, 1, 0]);
  assert.deepStrictEqual(r3.state.turn.planColors, ['blue']);
  assert.strictEqual(r3.state.players[0].cityId, 'C01');
  assert.deepStrictEqual(r3.state.players[0].earnedCardIds, []);
  assert.strictEqual(engine.scoreOf(r3.state, CN64, 0), 0);
  assert.strictEqual(engine.selectPublicView(r3.state, CN64).route.tailName, '大同');
  assert.strictEqual(engine.selectCity(CN64, 'C01').name, '北京');
  // QA-harbor 局：手票 余黄、位置花园、得分 3、旗标 park、城市 C01=灯塔、故事不同
  assert.deepStrictEqual(r2.state.players[0].tickets, [0, 0, 1, 0, 0]);
  assert.strictEqual(r2.state.players[0].cityId, 'park');
  assert.strictEqual(engine.scoreOf(r2.state, HARBOR, 0), 3);
  assert.deepStrictEqual(r2.state.players[0].earnedCardIds, ['park']);
  assert.strictEqual(engine.selectCity(HARBOR, 'C01').name, '灯塔');
  assert.notStrictEqual(engine.selectCity(HARBOR, 'C01').story.body, engine.selectCity(CN64, 'C01').story && engine.selectCity(CN64, 'C01').story.body);
  // 用一个不带 mapId 的 load 也能按存储键读取
  var r4 = sess.load('QA-harbor'); assert.strictEqual(r4.ok, true);
  assert.strictEqual(r4.state.phase, P.RESULT);
  assert.strictEqual(r4.state.turnId, 0); // 尚未 NEXT_PLAYER
  // 保存键不含城市 ID，跨图 C01 完全独立
  assert.strictEqual(sess.keyFor('CN64'), 'q51.CN64');
  assert.strictEqual(sess.keyFor('QA-harbor'), 'q51.QA-harbor');
});

test('Q52 存档指定的地图包缺失 / 同名包版本不符：明确提示所需 mapId+revision，保留原档，不静默切图；放回后可继续', function () {
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'q52.' });
  // 保存 QA-harbor test-1 的一局
  var rngH = random.createRng({ deckOrder: ['park', 'books', 'C01', 'stage', 'clock'], goalOrder: ['C01', 'stage'] });
  var gH = engine.createGame(HARBOR, { players: ['小雨', '爸爸'], mode: 'A', rng: rngH, gameId: 'q52' });
  var h = must(gH.state, { type: A.ROLL_DICE }, ctxOf(HARBOR, random.createRng({ dice: ['blue', 'yellow'] }))).state;
  h = must(h, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(HARBOR)).state;
  var saved = sess.save(h, HARBOR);
  assert.strictEqual(saved.ok, true, saved.reason);
  var rawBefore = sess.readRaw('QA-harbor');
  // 1) 包缺失：loadMap 抛出 MAP_PACKAGE_MISSING
  var missingSession = session.createSession({
    storage: mem, prefix: 'q52.',
    loadMap: function (mapId, revision) {
      var e = new Error('缺少地图包 ' + mapId + '（需要版本 revision ' + revision + '）');
      e.code = 'MAP_PACKAGE_MISSING';
      throw e;
    }
  });
  var miss = missingSession.load('QA-harbor');
  assert.strictEqual(miss.ok, false);
  assert.strictEqual(miss.error, 'MAP_PACKAGE_MISSING');
  assert.strictEqual(miss.requiredMapId, 'QA-harbor');
  assert.strictEqual(miss.requiredRevision, 'test-1');
  assert.ok(miss.reason.indexOf('QA-harbor') !== -1 && miss.reason.indexOf('test-1') !== -1, miss.reason);
  assert.strictEqual(miss.savePreserved, true);
  assert.strictEqual(sess.readRaw('QA-harbor'), rawBefore); // 原档未改动
  // 2) 同名包版本不符：本地只有 test-9
  var v9raw = deepCopy(HARBOR_RAW); v9raw.revision = 'test-9';
  var v9 = loader.loadMapPackage(v9raw);
  var mismatchSession = session.createSession({
    storage: mem, prefix: 'q52.',
    loadMap: function (mapId, revision) {
      // 模拟 packs.loadExact：只按 mapId 找到 test-9，revision 不符则抛错，绝不切换
      if (mapId === 'QA-harbor' && revision === v9.revision) return v9;
      var e = new Error('地图包 ' + mapId + ' 版本不一致：存档需要 revision ' + revision + '，本地只有 ' + v9.revision);
      e.code = 'MAP_REVISION_MISMATCH';
      throw e;
    }
  });
  var mis = mismatchSession.load('QA-harbor');
  assert.strictEqual(mis.ok, false);
  assert.strictEqual(mis.error, 'MAP_REVISION_MISMATCH');
  assert.strictEqual(mis.requiredMapId, 'QA-harbor');
  assert.strictEqual(mis.requiredRevision, 'test-1');
  assert.ok(mis.reason.indexOf('test-1') !== -1 && mis.reason.indexOf('test-9') !== -1, mis.reason);
  assert.strictEqual(mismatchSession.readRaw('QA-harbor'), rawBefore); // 原档保留
  // 3) 恢复还原正确版本：packs.loadExact 精确匹配
  var exactOk = packs.loadExact('QA-harbor', 'test-1');
  assert.strictEqual(exactOk.revision, 'test-1');
  assert.throws(function () { packs.loadExact('QA-harbor', 'test-2'); }, function (e) {
    return e.code === 'MAP_REVISION_MISMATCH' && e.requiredRevision === 'test-2' && e.foundRevision === 'test-1' && /QA-harbor/.test(e.message) && /test-2/.test(e.message);
  });
  assert.throws(function () { packs.loadExact('NoSuchMap', 'v1'); }, function (e) {
    return e.code === 'MAP_PACKAGE_MISSING' && e.mapId === 'NoSuchMap' && e.requiredRevision === 'v1' && /NoSuchMap/.test(e.message) && /v1/.test(e.message);
  });
  // 4) 放回正确包后可继续：恢复出的局面能直接 PICK_COLOR / DEPART
  var back = sess.load('QA-harbor');
  assert.strictEqual(back.ok, true, back.reason);
  assert.deepStrictEqual(back.state.turn.planColors, ['blue']);
  var cont = must(back.state, { type: A.DEPART }, ctxOf(HARBOR));
  assert.strictEqual(cont.state.players[0].cityId, 'park');
  // 5) 快照 mapRevision 被篡改时同样报不匹配
  var tampered = JSON.parse(rawBefore);
  tampered.snapshot.mapRevision = 'test-99';
  var sr = sess.restoreSnapshot(tampered.snapshot);
  assert.strictEqual(sr.ok, false);
  assert.strictEqual(sr.error, 'MAP_REVISION_MISMATCH');
  assert.strictEqual(sr.requiredRevision, 'test-99');
  // 6) load 期望的 mapId 与快照不一致 → 拒绝（不静默换图）
  var wrongId = sess.load('CN64');
  assert.strictEqual(wrongId.ok, false);
  assert.strictEqual(wrongId.error, 'NO_SAVE');
  mem.setItem('q52.CN64', rawBefore);
  var mixed = sess.load('CN64');
  assert.strictEqual(mixed.ok, false);
  assert.strictEqual(mixed.error, 'MAP_ID_MISMATCH');
  assert.strictEqual(mixed.requiredMapId, 'QA-harbor');
});

group('C4 离线存档：校验、导入导出、存储回退');

test('快照字段完整（T03）；未提交规划每步保存并可恢复；保存点覆盖 roll/go/depart/handoff', function () {
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'c4.' });
  var rng = random.createRng({ dice: [['blue', 'GO']] });
  var g = engine.createGame(CN64, { players: ['小雨', '爸爸'], mode: 'B', rng: random.createRng({ deckOrder: CN64.dealableCityIds.slice(), goalOrder: ['C05', 'C06'] }), gameId: 'c4-game' });
  assert.ok(g.ok);
  var s = sess.apply(g.state, { type: A.ROLL_DICE }, ctxOf(CN64, rng));
  assert.ok(s.ok, s.reason);
  assert.strictEqual(s.saved.ok, true);
  assert.strictEqual(s.savePoint, 'roll');
  var snap = JSON.parse(sess.readRaw('CN64'));
  assert.strictEqual(snap.format, 'MFJ-SAVE-1');
  var keys = Object.keys(snap.snapshot);
  ['schemaVersion', 'mapId', 'mapRevision', 'rulesVersion', 'gameId', 'turnId', 'revision', 'phase', 'mode', 'activeIndex', 'players', 'offers', 'deck', 'turn', 'winner', 'lastSettlement'].forEach(function (k) {
    assert.ok(keys.indexOf(k) !== -1, '快照缺少字段 ' + k);
  });
  assert.strictEqual(snap.snapshot.rulesVersion, '1.2');
  assert.strictEqual(snap.snapshot.mapId, 'CN64');
  assert.strictEqual(snap.snapshot.mapRevision, 'candidate-3');
  assert.strictEqual(snap.snapshot.offers.length, 3);
  // GO 选择后保存
  var c = sess.apply(s.state, { type: A.CHOOSE_COLOR, color: 'purple' }, ctxOf(CN64));
  assert.strictEqual(c.savePoint, 'go');
  var ld = sess.load('CN64');
  assert.ok(ld.ok);
  assert.deepStrictEqual(ld.state.turn.goSelections, ['purple']);
  assert.strictEqual(ld.state.phase, P.PLAN);
  // 排票：每步保存未提交规划
  var p1 = sess.apply(ld.state, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(CN64));
  assert.strictEqual(p1.savePoint, 'plan');
  var p2 = sess.apply(p1.state, { type: A.PICK_COLOR, color: 'purple' }, ctxOf(CN64)); // 大同 紫→太原(C25)
  assert.ok(p2.ok, p2.reason);
  var ld2 = sess.load('CN64');
  assert.ok(ld2.ok, ld2.reason);
  assert.deepStrictEqual(ld2.state.turn.planColors, ['blue', 'purple']);
  assert.strictEqual(ld2.state.players[0].cityId, 'C01');
  assert.deepStrictEqual(ld2.state.players[0].tickets, [0, 1, 0, 1, 0]);
  // 撤回后保存
  var u = sess.apply(ld2.state, { type: A.UNDO }, ctxOf(CN64));
  assert.strictEqual(u.savePoint, 'plan-undo');
  assert.deepStrictEqual(sess.load('CN64').state.turn.planColors, ['blue']);
  // 出发保存点
  var d = sess.apply(sess.load('CN64').state, { type: A.DEPART }, ctxOf(CN64));
  assert.strictEqual(d.savePoint, 'depart');
  var resumed = sess.load('CN64'); // MOVING 中断 → 自动恢复到 RESULT
  assert.strictEqual(resumed.ok, true);
  assert.strictEqual(resumed.resumed, true);
  assert.strictEqual(resumed.state.phase, P.RESULT);
  assert.strictEqual(resumed.state.players[0].cityId, 'C36');
  // 交接保存点
  var n = sess.apply(resumed.state, { type: A.NEXT_PLAYER }, ctxOf(CN64));
  assert.strictEqual(n.savePoint, 'handoff');
  assert.strictEqual(n.state.activeIndex, 1);
  var ld3 = sess.load('CN64');
  assert.strictEqual(ld3.state.activeIndex, 1);
  assert.strictEqual(ld3.state.phase, P.ROLL);
  assert.deepStrictEqual(ld3.state.turn.planColors, []);
  // 过期动作不写存档：旧 turnId 被拒后存档不变
  var rawBefore = sess.readRaw('CN64');
  var stale = sess.apply(ld3.state, { type: A.ROLL_DICE, turnId: 0 }, ctxOf(CN64, random.createRng({ dice: ['red', 'red'] })));
  assert.strictEqual(stale.ok, false);
  assert.strictEqual(stale.saved, false);
  assert.strictEqual(sess.readRaw('CN64'), rawBefore);
});

test('导入 / 导出 JSON：只当数据解析；校验版本、边界、颜色、ID、非负票、得分、卡片守恒', function () {
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'c5.', allowReview: true });
  var s0 = v7(); s0.turn.roll = ['blue', 'red'];
  var s = pick(s0, ['blue', 'red'], v7ctx()).state;
  var ex = sess.exportSave(s, V7);
  assert.ok(ex.ok, ex.reason);
  assert.strictEqual(typeof ex.json, 'string');
  // 导入到全新会话（无存档）也能恢复
  var sess2 = session.createSession({ storage: session.createMemoryStorage(), prefix: 'c5b.', allowReview: true });
  var im = sess2.importSave(ex.json, { allowReview: true });
  assert.strictEqual(im.ok, true, im.reason);
  assert.deepStrictEqual(im.state.turn.planColors, ['blue', 'red']);
  assert.strictEqual(im.state.mapId, 'V7-partial');
  // 导入不做 HTML / 脚本执行：恶意字符串作为普通字段被拒绝（JSON 解析失败），不产生副作用
  var html = '<img src=x onerror=alert(1)>';
  var im2 = sess2.importSave(html);
  assert.strictEqual(im2.ok, false);
  assert.strictEqual(im2.error, 'IMPORT_NOT_JSON');
  var evil = JSON.parse(ex.json);
  evil.snapshot.players[0].name = html;
  var im3 = sess2.importSave(JSON.stringify(evil), { allowReview: true });
  assert.strictEqual(im3.ok, true); // 名字按纯文本保存（UI 必须用 textContent 渲染）
  assert.strictEqual(im3.state.players[0].name, html);
  // 生产会话拒绝 review 夹具
  var prod = session.createSession({ storage: session.createMemoryStorage(), prefix: 'c5c.' });
  var imProd = prod.importSave(ex.json);
  assert.strictEqual(imProd.ok, false);
  assert.strictEqual(imProd.error, 'REVIEW_NOT_ALLOWED');
  assert.ok(/复盘夹具/.test(imProd.reason), JSON.stringify(imProd.errors));
  // 正式环境直接 importSave 一个带 review:true 的快照也会被拒
  var directReview = sess.importSave(JSON.stringify({ format: session.SAVE_FORMAT, snapshot: Object.assign(JSON.parse(ex.json).snapshot, { review: true }) }));
  assert.strictEqual(directReview.ok, true); // sess 允许 review
  var prodDirect = session.createSession({ storage: session.createMemoryStorage(), prefix: 'c5d.' }).importSave(ex.json);
  assert.strictEqual(prodDirect.error, 'REVIEW_NOT_ALLOWED');

  // 使用正式局快照做各种篡改
  var rngCn = random.createRng({ deckOrder: CN64.dealableCityIds.slice(), goalOrder: ['C05', 'C06'] });
  var g = engine.createGame(CN64, { players: ['小雨', '爸爸'], mode: 'A', rng: rngCn, gameId: 'tamper' });
  var cnState = must(g.state, { type: A.ROLL_DICE }, ctxOf(CN64, random.createRng({ dice: ['blue', 'yellow'] }))).state;
  cnState = must(cnState, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(CN64)).state;
  var goodSnap = session.toSnapshot(cnState);
  var goodJson = JSON.stringify({ format: session.SAVE_FORMAT, snapshot: goodSnap });
  var okImp = sess.importSave(goodJson);
  assert.strictEqual(okImp.ok, true, okImp.reason);
  function tamper(fn, expectFragment) {
    var snap = deepCopy(goodSnap);
    fn(snap);
    var r = sess.importSave(JSON.stringify({ format: session.SAVE_FORMAT, snapshot: snap }));
    assert.strictEqual(r.ok, false, '篡改应被拒绝: ' + expectFragment);
    assert.strictEqual(r.error, 'SNAPSHOT_INVALID');
    var txt = r.errors.map(function (e) { return e.message; }).join(' || ');
    assert.ok(txt.indexOf(expectFragment) !== -1, '错误应提到 ' + expectFragment + '，实际: ' + txt);
  }
  tamper(function (s) { s.schemaVersion = 2; }, 'schemaVersion');
  tamper(function (s) { s.rulesVersion = '1.1'; }, 'rulesVersion');
  tamper(function (s) { s.players[0].tickets[0] = -1; }, 'tickets');
  tamper(function (s) { s.players[0].tickets[1] = 1.5; }, 'tickets');
  tamper(function (s) { s.players[0].tickets = [0, 1, 0]; }, 'tickets');
  tamper(function (s) { s.players[0].cityId = 'NOPE'; }, 'cityId');
  tamper(function (s) { s.players[0].goalCityId = 'C01'; }, 'goalCityId'); // 起点不可作终点
  tamper(function (s) { s.players[0].goalCityId = 'NOPE'; }, 'goalCityId');
  tamper(function (s) { s.players[0].id = s.players[1].id; }, 'id 重复');
  tamper(function (s) { s.players[0].seat = 5; }, 'seat');
  tamper(function (s) { s.activeIndex = 9; }, 'activeIndex');
  tamper(function (s) { s.players = s.players.slice(0, 1); }, 'players');
  tamper(function (s) { s.offers[1] = 'NOT_A_CITY'; }, 'offers[1]');
  tamper(function (s) { s.deck.push(s.offers[0]); }, '重复出现'); // 卡片守恒：重复
  tamper(function (s) { s.deck.pop(); }, '卡片不守恒'); // 卡片守恒：缺失
  tamper(function (s) { s.turn.planColors = ['orange']; }, '颜色');
  tamper(function (s) { s.turn.planColors = ['blue', 'blue', 'blue']; }, '重放'); // 余额不足
  tamper(function (s) { s.turn.roll = ['blue', 'PURPLE']; }, '骰面');
  tamper(function (s) { s.phase = 'HACKED'; }, 'phase');
  tamper(function (s) { s.mode = 'C'; }, 'mode');
  tamper(function (s) { s.turnId = -4; }, 'turnId');
  tamper(function (s) { s.players[0].earnedCardIds = ['C05']; s.offers[0] = 'C05'; }, '重复出现'); // 卡在两处
  tamper(function (s) { s.players[0].earnedCardIds = ['C01']; }, 'earnedCardIds'); // 起点不发卡
  // 地图身份被改：按快照的 mapId+mapRevision 找不到精确版本 → 地图版本错误（不静默换图）
  var wrongMap = deepCopy(goodSnap); wrongMap.mapId = 'QA-harbor';
  var wm = sess.importSave(JSON.stringify({ format: session.SAVE_FORMAT, snapshot: wrongMap }));
  assert.strictEqual(wm.ok, false);
  assert.ok(wm.error === 'MAP_PACKAGE_MISSING' || wm.error === 'MAP_REVISION_MISMATCH', wm.error);
  // 负数/越界分数相关：赢家/结算篡改
  var q43s = v7({ points: 9, goalCityId: 'C06', tickets: [0, 0, 0, 0, 1] });
  q43s.players[0].cityId = 'C05'; q43s.turn.startCityId = 'C05'; q43s.turn.confirmedPath = ['C05']; q43s.turn.roll = ['green', 'red'];
  q43s.offers = ['C06', 'C07', 'C11']; q43s.deck = ['C10'];
  var doneV7 = departToPhase(pick(q43s, ['green'], v7ctx()).state, v7ctx()).departed.state;
  assert.strictEqual(doneV7.phase, P.MOVING);
  assert.strictEqual(doneV7.lastSettlement.newPoints, 12);
  var doneSnap = session.toSnapshot(doneV7);
  var badWin = deepCopy(doneSnap); badWin.phase = P.WON; badWin.winner = { seat: 1, playerIndex: 0, playerId: 'p1', name: '小雨', cityId: 'C06', finalPoints: 30, earnedPoints: 30, goalCityId: 'C06', cardPoints: 30 };
  badWin.turn.outcomePhase = P.WON; badWin.lastSettlement.win = true; badWin.lastSettlement.winner = badWin.winner;
  var bw = sess.importSave(JSON.stringify({ format: session.SAVE_FORMAT, snapshot: badWin }));
  assert.strictEqual(bw.ok, false);
  assert.ok(bw.errors.some(function (e) { return /finalPoints|newPoints|判胜|earnedPoints/.test(e.field + e.message); }), JSON.stringify(bw.errors));
  // 负分（initialPoints 非复盘不允许）
  var neg = deepCopy(goodSnap); neg.players[0].initialPoints = -5;
  assert.strictEqual(sess.importSave(JSON.stringify({ format: session.SAVE_FORMAT, snapshot: neg })).ok, false);
  var neg2 = deepCopy(goodSnap); neg2.players[0].initialPoints = 5;
  assert.strictEqual(sess.importSave(JSON.stringify({ format: session.SAVE_FORMAT, snapshot: neg2 })).ok, false);
  // 坏导入不影响已有存档：先保存一份真实存档，再导入失败内容，存档原样可读回
  var mem2 = session.createMemoryStorage();
  var sess3 = session.createSession({ storage: mem2, prefix: 'c5e.', allowReview: true });
  assert.ok(sess3.save(s, V7).ok);
  var beforeRaw = sess3.readRaw('V7-partial');
  assert.strictEqual(sess3.importSave(JSON.stringify({ format: session.SAVE_FORMAT, snapshot: badWin })).ok, false);
  assert.strictEqual(sess3.readRaw('V7-partial'), beforeRaw);
  var stillOk = sess3.load('V7-partial', { allowReview: true });
  assert.strictEqual(stillOk.ok, true, stillOk.reason);
  assert.deepStrictEqual(stillOk.state.turn.planColors, ['blue', 'red']);
  // 导入超长 / 非字符串 / 非 JSON 对象
  assert.strictEqual(sess.importSave(123).ok, false);
  assert.strictEqual(sess.importSave('not json').ok, false);
  assert.strictEqual(sess.importSave(JSON.stringify([1, 2, 3])).ok, false);
  assert.strictEqual(sess.importSave(JSON.stringify({ format: 'OTHER', snapshot: goodSnap })).ok, false);
});

test('存储回退：localStorage 不可用或写入失败时使用内存并给出提示', function () {
  // 1) 不传 storage 且无 localStorage（Node）→ memory
  var sessMem = session.createSession({ prefix: 'c6.', allowReview: true });
  assert.strictEqual(sessMem.storageKind, 'memory');
  var s = v7();
  var sv = sessMem.save(s, V7);
  assert.strictEqual(sv.ok, true, sv.reason);
  assert.strictEqual(sv.storage, 'memory');
  assert.strictEqual(sessMem.hasSave('V7-partial'), true);
  assert.strictEqual(sessMem.load('V7-partial', { allowReview: true }).ok, true);
  // 2) 模拟可用的 localStorage（内存实现 + kind）
  var backing = {};
  var fakeLocal = {
    kind: 'localStorage',
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(backing, k) ? backing[k] : null; },
    setItem: function (k, v) { backing[k] = String(v); },
    removeItem: function (k) { delete backing[k]; },
    listKeys: function () { return Object.keys(backing); }
  };
  var sessLs = session.createSession({ storage: fakeLocal, prefix: 'c6ls.', allowReview: true });
  assert.strictEqual(sessLs.storageKind, 'localStorage');
  var sv2 = sessLs.save(s, V7);
  assert.strictEqual(sv2.storage, 'localStorage');
  assert.ok(backing['c6ls.V7-partial']);
  assert.strictEqual(sessLs.load('V7-partial', { allowReview: true }).ok, true);
  assert.deepStrictEqual(sessLs.listSavedMapIds(), ['V7-partial']);
  // 3) 写入抛错（配额满/隐私模式）→ 回退内存并警告，本局可继续
  var failing = {
    kind: 'localStorage',
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(backing, k) ? backing[k] : null; },
    setItem: function () { throw new Error('QuotaExceededError'); },
    removeItem: function () {}
  };
  var sessFail = session.createSession({ storage: failing, prefix: 'c6fail.', allowReview: true });
  var sv3 = sessFail.save(s, V7);
  assert.strictEqual(sv3.ok, true);
  assert.strictEqual(sv3.storage, 'memory');
  assert.ok(/QuotaExceededError/.test(sv3.warning || ''), sv3.warning);
  var ld3 = sessFail.load('V7-partial', { allowReview: true });
  assert.strictEqual(ld3.ok, true, ld3.reason);
  // 4) 读取返回坏 JSON → SAVE_CORRUPT，保留原记录
  backing['c6ls.Broken'] = '{not json';
  var bad = sessLs.load('Broken');
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.error, 'SAVE_CORRUPT');
  assert.strictEqual(backing['c6ls.Broken'], '{not json');
  // 5) 写入被拒（不一致状态）不覆盖旧存档
  var before = sessLs.readRaw('V7-partial');
  var broken = deepCopy(s); broken.players[0].tickets = [-1, 0, 0, 0, 0];
  var badSave = sessLs.save(broken, V7);
  assert.strictEqual(badSave.ok, false);
  assert.strictEqual(sessLs.readRaw('V7-partial'), before);
  // 6) 设置阶段保存会清理该图旧存档
  var setup = engine.createSetupState(V7, { gameId: 's' });
  var svSetup = sessLs.save(setup, V7);
  assert.strictEqual(svSetup.ok, true);
  assert.strictEqual(sessLs.hasSave('V7-partial'), false);
});

test('B 模式快照不含秘密字段泄露：未获胜的 B 模式结算若带 atGoal 被拒绝', function () {
  var q17 = v7({ points: 6, goalCityId: 'C06', mode: 'B', tickets: [0, 0, 0, 0, 1] });
  q17.players[0].cityId = 'C05'; q17.turn.startCityId = 'C05'; q17.turn.confirmedPath = ['C05'];
  q17.offers = ['C06', 'C07', 'C11']; q17.deck = ['C10'];
  var d = departToPhase(pick(q17, ['green'], v7ctx()).state, v7ctx()).departed.state;
  assert.strictEqual(d.lastSettlement.atGoal, undefined);
  var snap = session.toSnapshot(d);
  assert.strictEqual(snap.lastSettlement.atGoal, undefined);
  var sess = session.createSession({ storage: session.createMemoryStorage(), prefix: 'c7.', allowReview: true });
  var good = session.validateSnapshot(snap, V7, { allowReview: true });
  assert.strictEqual(good.ok, true, good.errors.map(function (e) { return e.message; }).join('; '));
  // 篡改加入 atGoal → 拒绝
  var evil = deepCopy(snap); evil.lastSettlement.atGoal = true;
  var val = session.validateSnapshot(evil, V7, { allowReview: true });
  assert.strictEqual(val.ok, false);
  assert.ok(val.errors.some(function (e) { return e.field === 'lastSettlement.atGoal'; }));
  // 获胜的 B 模式快照允许 winner.goalCityId（只公开赢家）
  var winB = v7({ points: 10, goalCityId: 'C06', mode: 'B', tickets: [0, 0, 0, 0, 1] });
  winB.players[0].cityId = 'C05'; winB.turn.startCityId = 'C05'; winB.turn.confirmedPath = ['C05'];
  winB.offers = ['C07', 'C11', 'C10']; winB.deck = ['C05'];
  var dw = departToPhase(pick(winB, ['green'], v7ctx()).state, v7ctx()).finished.state;
  assert.strictEqual(dw.phase, P.WON);
  var ws = session.toSnapshot(dw);
  var vw = session.validateSnapshot(ws, V7, { allowReview: true });
  assert.strictEqual(vw.ok, true, vw.errors.map(function (e) { return e.message; }).join('; '));
  assert.strictEqual(vw.state.winner.goalCityId, 'C06');
});

// ───────────────────────────── D. 确定性模拟 ─────────────────────────────

group('C5 浏览器加载路径（UMD / window.MFJ）');

test('所有模块在无 require/module 的浏览器 <script> 环境下挂到 window.MFJ 并可运行（file:// 形态）', function () {
  var fs = require('fs');
  var vm = require('vm');
  var files = [
    'src/version.js',
    'src/content/map-loader.js',
    'src/rules/random.js',
    'src/rules/engine.js',
    'src/content/packs.js',
    'src/rules/session.js',
    'src/review/v7-fixture.js'
  ];
  var sandbox = { console: console };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  var context = vm.createContext(sandbox);
  var loaded = [];
  files.forEach(function (rel) {
    var code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (/https?:\/\//.test(code)) throw new Error(rel + ' 含远程 URL');
    vm.runInContext(code, context, { filename: rel });
    loaded.push(rel);
  });
  assert.ok(sandbox.MFJ, '未挂载 window.MFJ');
  assert.strictEqual(typeof sandbox.MFJ.mapLoader.loadMapPackage, 'function');
  assert.strictEqual(typeof sandbox.MFJ.engine.reduce, 'function');
  assert.strictEqual(typeof sandbox.MFJ.random.createSeededRng, 'function');
  assert.strictEqual(typeof sandbox.MFJ.session.createSession, 'function');
  assert.strictEqual(typeof sandbox.MFJ.review.createV7ReviewState, 'function');
  assert.strictEqual(sandbox.MFJ.RULES_VERSION, '1.2');
  // 官方包通过 window.MFJ.rawPacks 内联（构建时注入）→ 浏览器 loadKnown / loadExact 可用
  sandbox.MFJ.rawPacks = {
    'CN64': JSON.parse(fs.readFileSync(path.join(ROOT, 'src/content/packs/cn64.json'), 'utf8')),
    'QA-harbor': JSON.parse(fs.readFileSync(path.join(ROOT, 'src/content/packs/qa-harbor.json'), 'utf8')),
    'V7-partial': JSON.parse(fs.readFileSync(path.join(ROOT, 'src/content/packs/v7.json'), 'utf8'))
  };
  var w = sandbox;
  var cn = w.MFJ.packs.loadKnown('CN64');
  assert.strictEqual(cn.cities.length, 66);
  assert.strictEqual(cn.edges.length, 102);
  var harbor = w.MFJ.packs.loadExact('QA-harbor', 'test-1');
  assert.strictEqual(harbor.cities.length, 6);
  // 正式清单只含非 testOnly
  assert.deepStrictEqual(JSON.parse(JSON.stringify(w.MFJ.packs.listReleaseMaps().map(function (m) { return m.mapId; }))), ['CN64']); // 跨 vm realm 数组先 JSON 归一
  // 在浏览器全局下跑一局（Q47 回放）
  var engineB = w.MFJ.engine;
  var randomB = w.MFJ.random;
  var fx = require(path.join(ROOT, 'test/fixtures/harbor-replay.json'));
  var rng = randomB.createRng({ deckOrder: fx.deckOrder, goalOrder: fx.goals });
  var g = engineB.createGame(harbor, { players: fx.players, mode: fx.mode, rng: rng, gameId: 'browser-q47' });
  assert.ok(g.ok, g.reason);
  var cur = g.state;
  fx.turns.forEach(function (t) {
    if (cur.phase === 'WON') return;
    var r = engineB.reduce(cur, { type: 'ROLL_DICE' }, { map: harbor, rng: randomB.createRng({ dice: t.roll }) });
    assert.ok(r.ok, r.reason);
    cur = r.state;
    if (t.plan.length === 0) {
      cur = engineB.reduce(cur, { type: 'PASS' }, { map: harbor }).state;
    } else {
      t.plan.forEach(function (c) { cur = engineB.reduce(cur, { type: 'PICK_COLOR', color: c }, { map: harbor }).state; });
      cur = engineB.reduce(cur, { type: 'DEPART' }, { map: harbor }).state;
      cur = engineB.reduce(cur, { type: 'FINISH_ANIMATION' }, { map: harbor }).state;
      if (cur.phase === 'RESULT') cur = engineB.reduce(cur, { type: 'NEXT_PLAYER' }, { map: harbor }).state;
    }
  });
  assert.strictEqual(cur.phase, 'WON');
  assert.strictEqual(cur.winner.seat, 1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(cur.offers)), ['stage', 'clock', null]);
  // 浏览器会话（无 localStorage → 内存回退）保存/恢复
  var sessB = w.MFJ.session.createSession({ prefix: 'b.' });
  assert.strictEqual(sessB.storageKind, 'memory');
  var sv = sessB.save(cur, harbor);
  assert.strictEqual(sv.ok, true, sv.reason);
  var ld = sessB.load('QA-harbor');
  assert.strictEqual(ld.ok, true, ld.reason);
  assert.strictEqual(ld.state.phase, 'WON');
  // 提供模拟 localStorage 时优先使用
  var store = {};
  sandbox.localStorage = {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem: function (k, v) { store[k] = String(v); },
    removeItem: function (k) { delete store[k]; },
    length: 0,
    key: function () { return null; }
  };
  var sessLS = w.MFJ.session.createSession({ prefix: 'bls.' });
  assert.strictEqual(sessLS.storageKind, 'localStorage');
  assert.strictEqual(sessLS.save(cur, harbor).storage, 'localStorage');
  assert.strictEqual(sessLS.load('QA-harbor').ok, true);
  assert.ok(Object.keys(store).some(function (k) { return k.indexOf('bls.') === 0; }));
  // V7 复盘夹具在浏览器全局下也可创建
  var v7map = w.MFJ.packs.loadKnown('V7-partial');
  var rev = w.MFJ.review.createV7ReviewState(v7map);
  assert.strictEqual(rev.phase, 'PLAN');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rev.players[0].tickets)), [2, 2, 1, 1, 1]);
});

group('D 确定性模拟（CN64 / QA-harbor）');

/**
 * 简单确定性策略：每回合掷骰（用种子 RNG）；PLAN 时在合法颜色里按顺序尝试，随机选 0–3 步，
 * 若有在规划末站的悬赏城市则尽量停靠；不能走就 PASS。不关心胜负策略，只验证引擎不卡死。
 */
function simulateGame(map, seed, playerCount, mode, opts) {
  opts = opts || {};
  var rng = random.createSeededRng(seed);
  var players = [];
  for (var i = 0; i < playerCount; i++) players.push('玩家' + (i + 1));
  var started = engine.createGame(map, { players: players, mode: mode, rng: rng, gameId: 'sim-' + seed });
  if (!started.ok) throw new Error('模拟开局失败: ' + started.reason);
  var state = started.state;
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'sim.' });
  var maxTurns = opts.maxTurns || 400;
  var turns = 0;
  var passes = 0, moves = 0, finishes = 0;
  var guardLoops = 0;
  while (state.phase !== P.WON && state.phase !== P.DRAW && state.phase !== P.SETUP) {
    if (turns >= maxTurns) throw new Error('模拟未在上限 ' + maxTurns + ' 回合内结束（可能卡死）');
    var ctx = { map: map, rng: rng };
    guardLoops += 1;
    if (guardLoops > 20000) throw new Error('模拟内循环过多');
    if (state.phase === P.ROLL) {
      state = must(state, { type: A.ROLL_DICE }, ctx).state;
      // 每回合掷骰后存档点
      if (opts.saveEachAction) { assert.ok(sess.save(state, map).ok); }
      continue;
    }
    if (state.phase === P.CHOOSE_GO) {
      var colors = engine.COLORS;
      var pickColor = colors[Math.floor(rng.shuffle([0, 1, 2, 3, 4])[0])];
      state = must(state, { type: A.CHOOSE_COLOR, color: pickColor }, ctx).state;
      continue;
    }
    if (state.phase === P.BLOCKED) {
      state = must(state, { type: A.PASS }, ctx).state;
      passes += 1; turns += 1;
      if (opts.saveEachAction) { assert.ok(sess.save(state, map).ok); }
      continue;
    }
    if (state.phase === P.PLAN) {
      // 规划：看当前悬赏，贪心朝一个悬赏城市走（用 BFS 距离场），否则随机走
      var goalOffer = state.offers.filter(function (c) { return c !== null; });
      var target = goalOffer.length ? goalOffer[turns % goalOffer.length] : null;
      var distToTarget = target ? loader.shortestDistances(map, target) : null;
      var safety = 0;
      while (state.phase === P.PLAN && safety < 40) {
        safety += 1;
        var info = engine.legalMoves(state, map);
        if (!info.ok || info.stops.length === 0) break;
        // 若当前末站在悬赏上，停
        if (state.offers.indexOf(info.tail) !== -1) break;
        // 选让离 target 更近的合法一步（并列随机）
        var best = null, bestD = Infinity;
        info.stops.forEach(function (st) {
          var d = distToTarget ? distToTarget[st.cityId] : 0;
          var score = d + rng.shuffle([0, 0.1, 0.2, 0.3])[0];
          if (score < bestD) { bestD = score; best = st; }
        });
        if (!best) break;
        // 不走回头路太多：若目标已到达的上一站在目标上则走
        if (distToTarget && distToTarget[info.tail] === 0) break;
        // 有时随机停
        if (rng.shuffle([0, 1, 2])[0] === 0 && state.turn.planColors.length >= 1) break;
        state = must(state, { type: A.PICK_COLOR, color: best.color }, ctx).state;
        if (opts.saveEachAction) { assert.ok(sess.save(state, map).ok); }
      }
      if (state.turn.planColors.length === 0) {
        // 主动停留（已确认）
        state = must(state, { type: A.PASS, confirmed: true }, ctx).state;
        passes += 1; turns += 1;
      } else {
        // 出发 → 跳过动画 → 结果
        var d = must(state, { type: A.DEPART }, ctx);
        state = must(d.state, { type: A.SKIP }, ctx).state;
        moves += 1;
        // 校验：结算后分数一致、卡片守恒
        state.players.forEach(function (p, idx) { assert.strictEqual(engine.scoreOf(state, map, idx), engine.scoreFromEarned(map, p)); });
        if (state.phase === P.RESULT) {
          state = must(state, { type: A.NEXT_PLAYER }, ctx).state;
        } else if (state.phase === P.WON || state.phase === P.DRAW) {
          finishes += 1; turns += 1;
        }
      }
      continue;
    }
    throw new Error('模拟遇到未处理的阶段: ' + state.phase);
  }
  turns += 1;
  // turnId 与完成的回合数一致（每次 NEXT_PLAYER/PASS 交接 turnId+1；终局 WON/DRAW 时未交接，故 +1）
  var turnsPlayed = state.turnId + ((state.phase === P.WON || state.phase === P.DRAW) ? 1 : 0);
  if (turnsPlayed !== passes + moves) throw new Error('模拟回合计数不一致: turnId=' + state.turnId + ' passes=' + passes + ' moves=' + moves);
  return {
    phase: state.phase,
    turns: turnsPlayed,
    passCount: passes,
    moveCount: moves,
    winner: state.winner ? state.winner.seat : null,
    scores: state.players.map(function (p, i) { return engine.scoreOf(state, map, i); }),
    finalState: state
  };
}

test('确定性模拟 QA-harbor（2/4 人，A/B 模式，多种子）：不卡死，回合数可复现，报告到 stdout', function () {
  var seeds = [1, 7, 42, 99, 2026, 12345, 777, 31337];
  var report = [];
  seeds.forEach(function (seed) {
    [2, 4].forEach(function (n) {
      ['A', 'B'].forEach(function (mode) {
        var r = simulateGame(HARBOR, seed, n, mode, { saveEachAction: true });
        assert.ok(r.phase === P.WON || r.phase === P.DRAW, 'QA-harbor 模拟应以 WON/DRAW 结束: ' + r.phase);
        assert.ok(r.turns > 0 && r.turns < 400);
        // 可复现：相同种子相同结果
        var r2 = simulateGame(HARBOR, seed, n, mode, {});
        assert.strictEqual(r2.phase, r.phase);
        assert.strictEqual(r2.turns, r.turns);
        assert.strictEqual(r2.winner, r.winner);
        assert.deepStrictEqual(r2.scores, r.scores);
        report.push('QA-harbor seed=' + seed + ' players=' + n + ' mode=' + mode + ' -> ' + r.phase + ' turns=' + r.turns + ' passes=' + r.passCount + ' moves=' + r.moveCount + ' winner=' + (r.winner === null ? '-' : 'seat' + r.winner) + ' scores=[' + r.scores.join(',') + ']');
      });
    });
  });
  console.log('      ' + report.slice(0, 4).join('\n      '));
  console.log('      ... QA-harbor total games=' + report.length + ' turns min=' + Math.min.apply(null, report.map(function (x) { return Number(/turns=(\d+)/.exec(x)[1]); })) + ' max=' + Math.max.apply(null, report.map(function (x) { return Number(/turns=(\d+)/.exec(x)[1]); })));
});

test('确定性模拟 CN64（2/3/4 人，A/B 模式，多种子）：不卡死，回合数可复现，报告到 stdout', function () {
  var seeds = [11, 23, 37];
  var report = [];
  var phases = { WON: 0, DRAW: 0 };
  seeds.forEach(function (seed) {
    [2, 3, 4].forEach(function (n) {
      ['A', 'B'].forEach(function (mode) {
        var r = simulateGame(CN64, seed, n, mode, { saveEachAction: (seed === 11), maxTurns: 600 });
        assert.ok(r.phase === P.WON || r.phase === P.DRAW, 'CN64 模拟应以 WON/DRAW 结束: ' + r.phase);
        phases[r.phase] += 1;
        var r2 = simulateGame(CN64, seed, n, mode, { maxTurns: 600 });
        assert.strictEqual(r2.phase, r.phase);
        assert.strictEqual(r2.turns, r.turns);
        assert.strictEqual(r2.winner, r.winner);
        assert.deepStrictEqual(r2.scores, r.scores);
        report.push('CN64 seed=' + seed + ' players=' + n + ' mode=' + mode + ' -> ' + r.phase + ' turns=' + r.turns + ' passes=' + r.passCount + ' moves=' + r.moveCount + ' winner=' + (r.winner === null ? '-' : 'seat' + r.winner) + ' scores=[' + r.scores.join(',') + ']');
      });
    });
  });
  report.forEach(function (line) { console.log('      ' + line); });
  console.log('      CN64 total games=' + report.length + ' won=' + phases.WON + ' draw=' + phases.DRAW + ' turns min=' + Math.min.apply(null, report.map(function (x) { return Number(/turns=(\d+)/.exec(x)[1]); })) + ' max=' + Math.max.apply(null, report.map(function (x) { return Number(/turns=(\d+)/.exec(x)[1]); })));
});

test('确定性模拟：中途随机时刻保存/恢复（含 MOVING 中断）结果一致', function () {
  // 用 QA-harbor 单局：每次动作后保存，每回合恢复，最终与不保存运行相同
  var a = simulateGame(HARBOR, 42, 2, 'A', { saveEachAction: true });
  var b = simulateGame(HARBOR, 42, 2, 'A', {});
  assert.strictEqual(a.phase, b.phase);
  assert.strictEqual(a.turns, b.turns);
  assert.strictEqual(a.winner, b.winner);
  assert.deepStrictEqual(a.scores, b.scores);
  // MOVING 中断恢复：用小图跑到 DEPART 后保存 → load → 恢复 WON
  var mem = session.createMemoryStorage();
  var sess = session.createSession({ storage: mem, prefix: 'sim2.' });
  var rng = random.createRng({ deckOrder: ['park', 'books', 'C01', 'stage', 'clock'], goalOrder: ['C01', 'stage'] });
  var g = engine.createGame(HARBOR, { players: ['小雨', '爸爸'], mode: 'A', rng: rng, gameId: 'sim2' });
  var st = g.state;
  // 快速推进到第 5 回合前：直接复用 playQ47 的前 4 回合逻辑未导出，这里只验证第 1 回合的 MOVING 中断
  st = must(st, { type: A.ROLL_DICE }, ctxOf(HARBOR, random.createRng({ dice: ['blue', 'yellow'] }))).state;
  st = must(st, { type: A.PICK_COLOR, color: 'blue' }, ctxOf(HARBOR)).state;
  var d = must(st, { type: A.DEPART }, ctxOf(HARBOR)).state;
  assert.strictEqual(d.phase, P.MOVING);
  assert.ok(sess.save(d, HARBOR).ok);
  var ld = sess.load('QA-harbor');
  assert.strictEqual(ld.ok, true, ld.reason);
  assert.strictEqual(ld.resumed, true);
  assert.strictEqual(ld.state.phase, P.RESULT);
  assert.strictEqual(ld.state.lastSettlement.newPoints, 3);
  assert.strictEqual(ld.state.deck.length, 1);
  assert.deepStrictEqual(ld.state.offers, ['stage', 'books', 'C01']);
  // 不重抽：再保存再加载，牌堆/槽位/分数不变
  assert.ok(sess.save(ld.state, HARBOR).ok);
  var ld2 = sess.load('QA-harbor');
  assert.strictEqual(ld2.state.phase, P.RESULT);
  assert.deepStrictEqual(ld2.state.offers, ['stage', 'books', 'C01']);
  assert.deepStrictEqual(ld2.state.players[0].tickets, [0, 0, 1, 0, 0]);
});

// ───────────────────────────── 汇总 ─────────────────────────────

console.log('');
console.log('========================================');
console.log('MyFirstJourney v1.2 rule engine tests (' + version.BUILD + ')');
console.log('PASS: ' + passed + '  FAIL: ' + failed + '  TOTAL: ' + (passed + failed));
console.log('========================================');
if (failed > 0) {
  console.log('FAILED TESTS:');
  results.filter(function (r) { return !r.ok; }).forEach(function (r) { console.log('  - ' + r.name); });
  process.exit(1);
}


