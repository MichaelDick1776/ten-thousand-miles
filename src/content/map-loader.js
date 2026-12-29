/*
 * MyFirstJourney v1.2 — 地图包加载与严格校验 (T03 / T05 / T07)
 *
 * UMD: Node require() 与浏览器 <script> 均可（挂到 window.MFJ.mapLoader）。
 * 完全数据驱动：不出现任何具体城市名/ID/规模常量的分支或常量。
 *
 * 校验顺序（T07【加载顺序】）:
 *   1. 包结构、版本、字段类型
 *   2. 城市（ID 唯一、名称、分值、位置、故事/插画引用）
 *   3. 边（两端存在、不同城、颜色合法、无重复无向边、同城同色槽唯一、度数 <= 5）
 *   4. 连通性、最短路径统计、可发卡地点数量、悬赏总分
 * 错误统一为 MapValidationError：消息中包含包名、字段、问题城市/边/颜色。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var version = isNode ? require('../version.js') : (mfj.version || {});
  var api = factory(version, root);
  if (isNode) {
    module.exports = api;
  } else {
    mfj.mapLoader = api;
  }
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function (version, root) {
  'use strict';

  // 通用规则参数从 version.RULES 读取（单一来源；地图不改写这些参数，T07）
  var RULES = (version && version.RULES) || {};
  var COLORS = RULES.colors || ['red', 'blue', 'yellow', 'purple', 'green'];
  var SCALES = ['country', 'region', 'city'];
  var SCALE_SET = { country: true, region: true, city: true };
  var MAX_DEGREE = RULES.maxDegree || 5;
  var MIN_PLAYERS = RULES.minPlayers || 2;
  var MAX_PLAYERS = RULES.maxPlayers || 4;
  var OFFER_SLOTS = RULES.offerSlots || 3;
  var WIN_POINTS = RULES.winPoints || 10;
  var COLOR_SET = {};
  COLORS.forEach(function (c) { COLOR_SET[c] = true; });

  // ───────────────────────────── 错误类型 ─────────────────────────────

  function describeVal(v) {
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    if (typeof v === 'string') return '"' + v + '"';
    if (typeof v === 'object') {
      try { return JSON.stringify(v); } catch (e) { return String(v); }
    }
    return String(v);
  }

  function MapValidationError(errors, mapLabel) {
    this.name = 'MapValidationError';
    this.code = 'MAP_INVALID';
    this.mapId = mapLabel || '(unknown)';
    this.errors = errors.slice();
    this.message = '地图包校验失败 [' + this.mapId + '] (' + this.errors.length + ' 个问题): ' +
      this.errors.map(function (e) { return e.message; }).join('; ');
    if (typeof Error.captureStackTrace === 'function') {
      Error.captureStackTrace(this, MapValidationError);
    } else {
      this.stack = new Error(this.message).stack;
    }
  }
  MapValidationError.prototype = Object.create(Error.prototype);
  MapValidationError.prototype.constructor = MapValidationError;

  function makeIssue(pkg, field, message, extra) {
    var label = (pkg && typeof pkg === 'object' && typeof pkg.mapId === 'string' && pkg.mapId) ? pkg.mapId : '(unknown)';
    var full = '地图包 ' + label + ' 字段 ' + field + '：' + message;
    var issue = { package: label, field: field, message: full };
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k) && extra[k] !== undefined) issue[k] = extra[k];
      }
    }
    return issue;
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function isNonNegInt(v) {
    return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0;
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function isSafeId(v) {
    return typeof v === 'string' && v.length > 0 && v.length <= 64 && !/[\u0000-\u001f]/.test(v);
  }

  // ───────────────────────────── 校验 ─────────────────────────────

  /**
   * 校验一份地图包（不修改入参）。返回 { ok: true, map, errors: [] } 或 { ok: false, map: null, errors }.
   * opts.playerCountForPool：可选，检查可发卡地点是否够 3 张悬赏 + 该人数终点（默认按 4 人最严格上限）。
   * opts.allowUnresolvedResourceRefs：仅测试/候选包可用（缺 stories/art 表时仍保留引用）。
   */
  function validateMapPackage(pkg, opts) {
    opts = opts || {};
    var errors = [];
    var push = function (field, message, extra) { errors.push(makeIssue(pkg, field, message, extra)); };

    if (!isPlainObject(pkg)) {
      push('(root)', '地图包必须是 JSON 对象，实际为 ' + describeVal(pkg));
      return { ok: false, map: null, errors: errors };
    }

    // ---- 1. 顶层字段 ----
    var supported = (version && version.SUPPORTED_MAP_SCHEMA_VERSIONS) || [1];
    if (typeof pkg.schemaVersion !== 'number' || supported.indexOf(pkg.schemaVersion) === -1) {
      push('schemaVersion', '不支持的 schemaVersion ' + describeVal(pkg.schemaVersion) + '（支持 ' + supported.join(',') + '）', { value: pkg.schemaVersion });
    }
    if (!isSafeId(pkg.mapId)) {
      push('mapId', 'mapId 必须是非空字符串，实际为 ' + describeVal(pkg.mapId), { value: pkg.mapId });
    }
    if (!isSafeId(pkg.revision)) {
      push('revision', 'revision 必须是非空字符串（包版本），实际为 ' + describeVal(pkg.revision), { value: pkg.revision });
    }
    if (typeof pkg.scale !== 'string' || !SCALE_SET[pkg.scale]) {
      push('scale', 'scale 必须是 country、region、city 之一，实际为 ' + describeVal(pkg.scale), { value: pkg.scale });
    }
    if (pkg.testOnly !== undefined && typeof pkg.testOnly !== 'boolean') {
      push('testOnly', 'testOnly 必须是布尔值，实际为 ' + describeVal(pkg.testOnly));
    }
    if (pkg.status !== undefined && typeof pkg.status !== 'string') {
      push('status', 'status 必须是字符串（如 candidate / official / testFixture）');
    }
    if (pkg.name !== undefined && typeof pkg.name !== 'string') {
      push('name', 'name 必须是字符串');
    }
    if (pkg.ticketOrder !== undefined) {
      if (!Array.isArray(pkg.ticketOrder) || pkg.ticketOrder.length !== COLORS.length ||
          pkg.ticketOrder.some(function (c, i) { return c !== COLORS[i]; })) {
        push('ticketOrder', 'ticketOrder 必须固定为 ' + COLORS.join(',') + '，实际为 ' + describeVal(pkg.ticketOrder));
      }
    }
    if (pkg.viewBox !== undefined) {
      var vb = pkg.viewBox;
      if (!Array.isArray(vb) || vb.length !== 4 || !vb.every(isFiniteNumber) || vb[2] <= 0 || vb[3] <= 0) {
        push('viewBox', 'viewBox 必须是 [x, y, width, height] 且宽高为正数，实际为 ' + describeVal(vb));
      }
    }
    if (pkg.labelAnchorDefault !== undefined && typeof pkg.labelAnchorDefault !== 'string') {
      push('labelAnchorDefault', 'labelAnchorDefault 必须是字符串');
    }
    // 可选的三档细节数据（全部数据驱动；缺省时渲染器退回通用示意）
    if (pkg.backdrop !== undefined) {
      if (!isPlainObject(pkg.backdrop) || !Array.isArray(pkg.backdrop.shapes)) {
        push('backdrop', 'backdrop 必须是对象且含 shapes 数组（[{ id, kind, points: [[x,y],...] }]）');
      } else {
        pkg.backdrop.shapes.forEach(function (sh, si) {
          var w = 'backdrop.shapes[' + si + ']';
          if (!isPlainObject(sh)) { push(w, '底图形状必须是对象'); return; }
          if (typeof sh.id !== 'string' || !sh.id) push(w + '.id', '底图形状缺少 id');
          if (typeof sh.kind !== 'string' || !sh.kind) push(w + '.kind', '底图形状缺少 kind');
          if (!Array.isArray(sh.points) || sh.points.length < 3) { push(w + '.points', '底图形状 points 至少需要 3 个 [x,y] 顶点'); return; }
          sh.points.forEach(function (pt, pi) {
            if (!Array.isArray(pt) || pt.length !== 2 || !pt.every(isFiniteNumber)) push(w + '.points[' + pi + ']', '底图顶点必须是 [x,y] 有限数');
          });
        });
      }
    }
    // 省级底图名称（可选）：[{ id, name, x, y }]；id 对应 backdrop.shapes 的省份 id，(x,y) 为标签中心（地图坐标）
    if (pkg.backdrop !== undefined && pkg.backdrop.regionLabels !== undefined) {
      if (!Array.isArray(pkg.backdrop.regionLabels)) {
        push('backdrop.regionLabels', 'backdrop.regionLabels 必须是数组（[{ id, name, x, y }]）');
      } else {
        pkg.backdrop.regionLabels.forEach(function (rl, ri) {
          var w = 'backdrop.regionLabels[' + ri + ']';
          if (!isPlainObject(rl)) { push(w, '省名标签必须是对象'); return; }
          if (typeof rl.id !== 'string' || !rl.id) push(w + '.id', '省名标签缺少 id');
          if (typeof rl.name !== 'string' || !rl.name) push(w + '.name', '省名标签缺少 name');
          if (!isFiniteNumber(rl.x) || !isFiniteNumber(rl.y)) push(w, '省名标签 x/y 必须是有限数');
        });
      }
    }
    if (pkg.lod !== undefined) {
      if (!isPlainObject(pkg.lod)) { push('lod', 'lod 必须是对象 { regionAt, closeAt, hysteresis }'); }
      else {
        ['regionAt', 'closeAt', 'hysteresis'].forEach(function (k) {
          if (pkg.lod[k] !== undefined && (!isFiniteNumber(pkg.lod[k]) || pkg.lod[k] < 0)) push('lod.' + k, 'lod.' + k + ' 必须是非负有限数');
        });
        if (isFiniteNumber(pkg.lod.regionAt) && isFiniteNumber(pkg.lod.closeAt) && pkg.lod.closeAt < pkg.lod.regionAt) push('lod.closeAt', 'lod.closeAt 必须 >= lod.regionAt');
      }
    }
    if (pkg.labelPriority !== undefined) {
      if (!isPlainObject(pkg.labelPriority)) { push('labelPriority', 'labelPriority 必须是对象（default / boost）'); }
      else {
        ['default', 'boost'].forEach(function (tab) {
          if (pkg.labelPriority[tab] === undefined) return;
          if (!isPlainObject(pkg.labelPriority[tab])) { push('labelPriority.' + tab, 'labelPriority.' + tab + ' 必须是对象'); return; }
          Object.keys(pkg.labelPriority[tab]).forEach(function (k) {
            if (!isFiniteNumber(pkg.labelPriority[tab][k])) push('labelPriority.' + tab + '.' + k, '标签优先级必须是有限数');
          });
        });
      }
    }
    if (pkg.labelRules !== undefined) {
      if (!isPlainObject(pkg.labelRules)) { push('labelRules', 'labelRules 必须是对象（maxExtraLabels / maxLandmarks）'); }
      else {
        ['maxExtraLabels', 'maxLandmarks'].forEach(function (tab) {
          var v = pkg.labelRules[tab];
          if (v === undefined) return;
          if (!isPlainObject(v)) { push('labelRules.' + tab, 'labelRules.' + tab + ' 必须是对象（global/region/close -> 非负整数）'); return; }
          ['global', 'region', 'close'].forEach(function (k) {
            if (v[k] !== undefined && (!isFiniteNumber(v[k]) || v[k] < 0)) push('labelRules.' + tab + '.' + k, '必须是 >= 0 的有限数');
          });
        });
      }
    }
    if (pkg.landmarks !== undefined) {
      if (!isPlainObject(pkg.landmarks)) { push('landmarks', 'landmarks 必须是对象（以地标/插画引用为键）'); }
      else {
        Object.keys(pkg.landmarks).forEach(function (k) {
          var lm = pkg.landmarks[k];
          if (!isPlainObject(lm)) { push('landmarks.' + k, '地标条目必须是对象'); return; }
          if (lm.asset !== undefined && typeof lm.asset !== 'string') push('landmarks.' + k + '.asset', 'asset 必须是本地资源名');
          if (lm.glyph !== undefined && typeof lm.glyph !== 'string') push('landmarks.' + k + '.glyph', 'glyph 必须是字符串');
          if (lm.offset !== undefined && (!Array.isArray(lm.offset) || lm.offset.length !== 2 || !lm.offset.every(isFiniteNumber))) push('landmarks.' + k + '.offset', 'offset 必须是 [dx,dy]');
          if (lm.available !== undefined && typeof lm.available !== 'boolean') push('landmarks.' + k + '.available', 'available 必须是布尔值');
        });
      }
    }
    if (pkg.assets !== undefined) {
      if (!isPlainObject(pkg.assets)) { push('assets', 'assets 必须是对象（资源名 -> 本地 data: URI 或 SVG 文本）'); }
      else {
        Object.keys(pkg.assets).forEach(function (k) {
          var v = pkg.assets[k];
          if (typeof v !== 'string' || v.length === 0) push('assets.' + k, '本地资源必须是非空字符串');
          else if (!/^(data:image\/svg\+xml|<svg[\s>])/i.test(v)) push('assets.' + k, '本地资源只允许内联 SVG（data:image/svg+xml 或 <svg> 文本），不得引用网络地址');
        });
      }
    }

    // ---- 2. 城市 ----
    var cities = pkg.cities;
    var cityMap = Object.create(null);
    var cityOrder = [];
    if (!Array.isArray(cities) || cities.length === 0) {
      push('cities', 'cities 必须是非空数组');
      cities = [];
    }
    cities.forEach(function (c, i) {
      var where = 'cities[' + i + ']';
      if (!isPlainObject(c)) {
        push(where, '城市条目必须是对象，实际为 ' + describeVal(c));
        return;
      }
      var idOk = true;
      // 用于错误消息的城市标识：id 可读时用 id，否则用内部序号（即使 id 重复也显示原始 id 便于定位）
      var cityLabel = (typeof c.id === 'string' && c.id.length > 0) ? c.id : ('#' + i);
      if (!isSafeId(c.id)) {
        push(where + '.id', '城市 id 必须是非空字符串，实际为 ' + describeVal(c.id));
        idOk = false;
      } else if (hasOwn(cityMap, c.id)) {
        push(where + '.id', '城市 id 重复：' + c.id + '（首次出现在 cities[' + cityMap[c.id].index + ']）', { city: c.id });
        idOk = false;
      }
      if (typeof c.name !== 'string' || c.name.trim() === '') {
        push(where + '.name', '城市 ' + cityLabel + ' 缺少名称 name', { city: cityLabel });
      }
      if (!isNonNegInt(c.points)) {
        push(where + '.points', '城市 ' + cityLabel + ' 的 points 必须是 >= 0 的整数，实际为 ' + describeVal(c.points), { city: cityLabel });
      }
      // position: [x, y]，可选；若提供必须在 viewBox 范围内（无 viewBox 时只要求非负有限数）
      if (c.position !== undefined) {
        var posOk = Array.isArray(c.position) && c.position.length === 2 && c.position.every(isFiniteNumber);
        if (!posOk) {
          push(where + '.position', '城市 ' + cityLabel + ' 的 position 必须是 [x, y] 有限数数组，实际为 ' + describeVal(c.position), { city: cityLabel });
        } else if (pkg.viewBox && Array.isArray(pkg.viewBox) && pkg.viewBox.length === 4 && pkg.viewBox.every(isFiniteNumber)) {
          var vx = pkg.viewBox[0], vy = pkg.viewBox[1], vw = pkg.viewBox[2], vh = pkg.viewBox[3];
          var px = c.position[0], py = c.position[1];
          if (px < vx || px > vx + vw || py < vy || py > vy + vh) {
            push(where + '.position', '城市 ' + cityLabel + ' 的位置 [' + px + ',' + py + '] 超出 viewBox [' + vx + ',' + vy + ',' + vw + ',' + vh + ']', { city: cityLabel });
          }
        } else if (c.position[0] < 0 || c.position[1] < 0) {
          push(where + '.position', '城市 ' + cityLabel + ' 的位置坐标不能为负', { city: cityLabel });
        }
      }
      // 故事 / 插画引用（必需字段）
      if (typeof c.storyId !== 'string' || c.storyId.trim() === '') {
        push(where + '.storyId', '城市 ' + cityLabel + ' 缺少故事引用 storyId', { city: cityLabel, missing: 'storyId' });
      }
      if (typeof c.artId !== 'string' || c.artId.trim() === '') {
        push(where + '.artId', '城市 ' + cityLabel + ' 缺少插画引用 artId', { city: cityLabel, missing: 'artId' });
      }
      var lp = null;
      if (c.labelPriority !== undefined) {
        if (!isPlainObject(c.labelPriority)) {
          push(where + '.labelPriority', '城市 ' + cityLabel + ' 的 labelPriority 必须是对象（global/region/close 数值）', { city: cityLabel });
        } else {
          ['global', 'region', 'close'].forEach(function (k) {
            if (c.labelPriority[k] !== undefined && !isFiniteNumber(c.labelPriority[k])) {
              push(where + '.labelPriority.' + k, '城市 ' + cityLabel + ' 的 labelPriority.' + k + ' 必须是有限数', { city: cityLabel });
            }
          });
          lp = {
            global: isFiniteNumber(c.labelPriority.global) ? c.labelPriority.global : null,
            region: isFiniteNumber(c.labelPriority.region) ? c.labelPriority.region : null,
            close: isFiniteNumber(c.labelPriority.close) ? c.labelPriority.close : null
          };
        }
      }
      if (idOk) {
        var entry = {
          id: c.id,
          name: c.name,
          points: c.points,
          position: (Array.isArray(c.position) && c.position.length === 2) ? [c.position[0], c.position[1]] : null,
          labelAnchor: (typeof c.labelAnchor === 'string') ? c.labelAnchor : null,
          labelPriority: lp,
          storyId: c.storyId,
          artId: c.artId,
          index: i
        };
        cityMap[c.id] = entry;
        cityOrder.push(c.id);
      }
    });

    // 资源引用可解析性：只有包声明了 stories / art 表时严格检查；否则允许引用外部清单（候选包）。
    var stories = pkg.stories;
    var art = pkg.art;
    if (stories !== undefined && !isPlainObject(stories)) {
      push('stories', 'stories 必须是对象（以 storyId 为键）');
      stories = undefined;
    }
    if (art !== undefined && !isPlainObject(art)) {
      push('art', 'art 必须是对象（以 artId 为键）');
      art = undefined;
    }
    if (stories !== undefined || opts.requireStoryBodies) {
      cityOrder.forEach(function (id) {
        var c = cityMap[id];
        if (typeof c.storyId === 'string' && c.storyId && (!stories || !hasOwn(stories, c.storyId))) {
          push('cities[' + c.index + '].storyId', '城市 ' + id + ' 引用的故事 ' + c.storyId + ' 不存在于 stories 表', { city: id, missing: 'story' });
        }
      });
    }
    if (art !== undefined || opts.requireArtEntries) {
      cityOrder.forEach(function (id) {
        var c = cityMap[id];
        if (typeof c.artId === 'string' && c.artId && (!art || !hasOwn(art, c.artId))) {
          push('cities[' + c.index + '].artId', '城市 ' + id + ' 引用的插画 ' + c.artId + ' 不存在于 art 表', { city: id, missing: 'art' });
        }
      });
    }

    // 起点
    if (!isSafeId(pkg.startId)) {
      push('startId', 'startId 必须是非空字符串，实际为 ' + describeVal(pkg.startId), { value: pkg.startId });
    } else if (!hasOwn(cityMap, pkg.startId)) {
      push('startId', '起点 ' + pkg.startId + ' 不在 cities 中（无效起点）', { city: pkg.startId });
    }

    // ---- 3. 边 ----
    var edges = pkg.edges;
    if (!Array.isArray(edges)) {
      push('edges', 'edges 必须是数组');
      edges = [];
    }
    var adj = Object.create(null);       // cityId -> { color: neighborId }
    var degree = Object.create(null);    // cityId -> number
    cityOrder.forEach(function (id) { adj[id] = Object.create(null); degree[id] = 0; });
    var undirectedSeen = Object.create(null); // "a\u0000b" -> edge index
    var edgeCount = 0;

    edges.forEach(function (e, i) {
      var where = 'edges[' + i + ']';
      if (!isPlainObject(e)) {
        push(where, '边条目必须是对象，实际为 ' + describeVal(e));
        return;
      }
      var fromOk = typeof e.from === 'string' && hasOwn(cityMap, e.from);
      var toOk = typeof e.to === 'string' && hasOwn(cityMap, e.to);
      var desc = describeVal(e.from) + ' -> ' + describeVal(e.to) + ' (' + describeVal(e.color) + ')';
      if (!fromOk) push(where + '.from', '边 ' + desc + ' 的起点城市 ' + describeVal(e.from) + ' 不存在（断边）', { edge: i, city: e.from });
      if (!toOk) push(where + '.to', '边 ' + desc + ' 的终点城市 ' + describeVal(e.to) + ' 不存在（断边）', { edge: i, city: e.to });
      if (fromOk && toOk && e.from === e.to) {
        push(where, '边 ' + desc + ' 两端是同一城市 ' + e.from + '（自环）', { edge: i, city: e.from });
      }
      if (typeof e.color !== 'string' || !COLOR_SET[e.color]) {
        push(where + '.color', '边 ' + desc + ' 的颜色 ' + describeVal(e.color) + ' 不合法（允许 ' + COLORS.join(',') + '）', { edge: i, color: e.color });
      }
      if (!fromOk || !toOk || e.from === e.to) return;
      if (!(typeof e.color === 'string' && COLOR_SET[e.color])) return;

      var a = e.from, b = e.to, color = e.color;
      var key = a < b ? a + '\u0000' + b : b + '\u0000' + a;
      if (hasOwn(undirectedSeen, key)) {
        push(where, '重复无向边：' + a + ' — ' + b + '（与 edges[' + undirectedSeen[key] + '] 重复，颜色 ' + color + '）', { edge: i, city: a, city2: b, color: color, duplicateOf: undirectedSeen[key] });
        return;
      }
      undirectedSeen[key] = i;

      // 同城同色槽唯一（双向都查）
      var conflict = false;
      if (adj[a][color] !== undefined) {
        push(where + '.color', '同城同色冲突：城市 ' + a + ' 的 ' + color + ' 色槽已连到 ' + adj[a][color] + '，又出现边 ' + a + ' — ' + b + '（' + color + '）', { edge: i, city: a, color: color, conflictWith: adj[a][color] });
        conflict = true;
      }
      if (adj[b][color] !== undefined) {
        push(where + '.color', '同城同色冲突：城市 ' + b + ' 的 ' + color + ' 色槽已连到 ' + adj[b][color] + '，又出现边 ' + a + ' — ' + b + '（' + color + '）', { edge: i, city: b, color: color, conflictWith: adj[b][color] });
        conflict = true;
      }
      // 度数上限（即使冲突也继续累计以便一次性报告）
      degree[a] += 1;
      degree[b] += 1;
      if (degree[a] > MAX_DEGREE) {
        push(where, '城市 ' + a + ' 的出线度数 ' + degree[a] + ' 超过上限 ' + MAX_DEGREE + '（边 ' + a + ' — ' + b + '）', { edge: i, city: a, degree: degree[a] });
      }
      if (degree[b] > MAX_DEGREE) {
        push(where, '城市 ' + b + ' 的出线度数 ' + degree[b] + ' 超过上限 ' + MAX_DEGREE + '（边 ' + a + ' — ' + b + '）', { edge: i, city: b, degree: degree[b] });
      }
      if (conflict) return;
      adj[a][color] = b;
      adj[b][color] = a;
      edgeCount += 1;
    });

    // ---- 4. 连通性与统计（仅在结构足够完整时计算） ----
    var reachableAll = false;
    var unreachable = [];
    var maxShortestPath = null;
    var startAdj = null;
    if (cityOrder.length > 0 && isSafeId(pkg.startId) && hasOwn(cityMap, pkg.startId) && edges.length === edgeCount) {
      // BFS from startId
      var dist = Object.create(null);
      dist[pkg.startId] = 0;
      var queue = [pkg.startId];
      var head = 0;
      while (head < queue.length) {
        var cur = queue[head++];
        for (var col in adj[cur]) {
          if (!hasOwn(adj[cur], col)) continue;
          var nb = adj[cur][col];
          if (dist[nb] === undefined) {
            dist[nb] = dist[cur] + 1;
            queue.push(nb);
          }
        }
      }
      unreachable = cityOrder.filter(function (id) { return dist[id] === undefined; });
      if (unreachable.length > 0) {
        push('edges', '地图不连通：从起点 ' + pkg.startId + ' 无法到达 ' + unreachable.join(', ') + '（共 ' + unreachable.length + ' 个城市）', { cities: unreachable.slice() });
      } else {
        reachableAll = true;
        maxShortestPath = 0;
        cityOrder.forEach(function (id) { if (dist[id] > maxShortestPath) maxShortestPath = dist[id]; });
      }
      startAdj = adj[pkg.startId];
    } else if (cityOrder.length > 0) {
      push('edges', '因边或起点存在错误，无法完成连通性检查');
    }

    // 可发卡地点：startId 指向的地点不发卡，其余每城一张（T07 建议数据约定 / D03）。
    var dealable = cityOrder.filter(function (id) { return id !== pkg.startId; });
    var neededCities = Math.max(OFFER_SLOTS, opts.playerCountForPool || MAX_PLAYERS);
    if (reachableAll && dealable.length < neededCities) {
      push('cities', '可发卡地点只有 ' + dealable.length + ' 个（不含起点 ' + pkg.startId + '），至少需要 ' + neededCities + ' 个（三张悬赏 + 个人终点）', { dealableCount: dealable.length, needed: neededCities });
    }
    var totalCardPoints = 0;
    var pointsByCity = Object.create(null);
    cityOrder.forEach(function (id) {
      pointsByCity[id] = cityMap[id].points;
      if (id !== pkg.startId) totalCardPoints += cityMap[id].points;
    });
    var lowCardPointsWarning = null;
    if (reachableAll && totalCardPoints < WIN_POINTS) {
      lowCardPointsWarning = '悬赏总分只有 ' + totalCardPoints + ' 分，不足获胜线 ' + WIN_POINTS + ' 分，地图无法获胜';
    }

    if (errors.length > 0) {
      return { ok: false, map: null, errors: errors, warnings: lowCardPointsWarning ? [lowCardPointsWarning] : [] };
    }

    // ───────────── 构建已校验地图（不可变约定：调用方不修改它） ─────────────
    var citiesById = Object.create(null);
    cityOrder.forEach(function (id) {
      var c = cityMap[id];
      citiesById[id] = {
        id: c.id,
        name: c.name,
        points: c.points,
        position: c.position,
        labelAnchor: c.labelAnchor,
        labelPriority: c.labelPriority,
        storyId: c.storyId,
        artId: c.artId
      };
    });
    var next = Object.create(null);
    cityOrder.forEach(function (id) {
      var slot = Object.create(null);
      COLORS.forEach(function (col) {
        slot[col] = (adj[id][col] !== undefined) ? adj[id][col] : null;
      });
      next[id] = slot;
    });
    var edgeList = edges.map(function (e) { return { from: e.from, to: e.to, color: e.color }; });
    var edgesByPair = Object.create(null);
    edgeList.forEach(function (e) {
      edgesByPair[e.from + '\u0000' + e.to] = e.color;
      edgesByPair[e.to + '\u0000' + e.from] = e.color;
    });
    var degrees = Object.create(null);
    cityOrder.forEach(function (id) { degrees[id] = degree[id]; });

    // 显示层路线折线（可选；只供渲染，规则引擎只读 edges）：只保留形状合法的条目，缺失的边由界面画直线
    var edgeGeometry = [];
    if (Array.isArray(pkg.edgeGeometry)) {
      pkg.edgeGeometry.forEach(function (g) {
        if (!isPlainObject(g) || typeof g.from !== 'string' || typeof g.to !== 'string' || !Array.isArray(g.path) || g.path.length < 2) return;
        var pathOk = g.path.every(function (p) {
          return Array.isArray(p) && p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number' && isFinite(p[0]) && isFinite(p[1]);
        });
        if (pathOk) edgeGeometry.push({ from: g.from, to: g.to, path: g.path.map(function (p) { return [p[0], p[1]]; }) });
      });
    }

    var map = {
      schemaVersion: pkg.schemaVersion,
      mapId: pkg.mapId,
      revision: pkg.revision,
      scale: pkg.scale,
      name: typeof pkg.name === 'string' ? pkg.name : pkg.mapId,
      status: typeof pkg.status === 'string' ? pkg.status : 'unspecified',
      testOnly: pkg.testOnly === true,
      startId: pkg.startId,
      viewBox: Array.isArray(pkg.viewBox) ? pkg.viewBox.slice() : null,
      background: typeof pkg.background === 'string' ? pkg.background : null,
      locationLabel: typeof pkg.locationLabel === 'string' ? pkg.locationLabel : null,
      labelAnchorDefault: typeof pkg.labelAnchorDefault === 'string' ? pkg.labelAnchorDefault : null,
      cities: cityOrder.map(function (id) { return citiesById[id]; }),
      citiesById: citiesById,
      cityIds: cityOrder.slice(),
      dealableCityIds: dealable.slice(),
      edges: edgeList,
      edgesByPair: edgesByPair,
      edgeGeometry: edgeGeometry,  // 显示用折线（from→to，地图坐标）；规则引擎不读取
      next: next,                 // 邻接索引 next[cityId][color] -> neighborId | null（双向）
      degrees: degrees,
      pointsByCity: pointsByCity,
      totalCardPoints: totalCardPoints,
      maxShortestPath: maxShortestPath,
      stories: isPlainObject(stories) ? stories : null,
      art: isPlainObject(art) ? art : null,
      // 三档细节（全部为可选数据；渲染器只按字段内容工作，不按地图名/scale 分支）
      backdrop: isPlainObject(pkg.backdrop) ? JSON.parse(JSON.stringify(pkg.backdrop)) : null,
      lod: isPlainObject(pkg.lod) ? { regionAt: pkg.lod.regionAt, closeAt: pkg.lod.closeAt, hysteresis: pkg.lod.hysteresis } : null,
      // 显示层缩放上限（可选；规则引擎不读取）：maxRatio = 最大缩放 ÷ 适配全图缩放；非法值忽略，界面按默认 8 倍
      zoom: (isPlainObject(pkg.zoom) && typeof pkg.zoom.maxRatio === 'number' && isFinite(pkg.zoom.maxRatio) && pkg.zoom.maxRatio > 1)
        ? { maxRatio: pkg.zoom.maxRatio } : null,
      labelPriority: isPlainObject(pkg.labelPriority) ? JSON.parse(JSON.stringify(pkg.labelPriority)) : null,
      labelRules: isPlainObject(pkg.labelRules) ? JSON.parse(JSON.stringify(pkg.labelRules)) : null,
      landmarks: isPlainObject(pkg.landmarks) ? JSON.parse(JSON.stringify(pkg.landmarks)) : null,
      assets: isPlainObject(pkg.assets) ? JSON.parse(JSON.stringify(pkg.assets)) : null,
      warnings: lowCardPointsWarning ? [lowCardPointsWarning] : []
    };
    return { ok: true, map: map, errors: [], warnings: map.warnings };
  }

  /**
   * 加载并校验地图包；失败时抛出 MapValidationError（带 errors 数组，逐条含包名、字段、城市/边/颜色）。
   */
  function loadMapPackage(pkg, opts) {
    var res = validateMapPackage(pkg, opts);
    if (!res.ok) throw new MapValidationError(res.errors, isPlainObject(pkg) && pkg.mapId);
    return res.map;
  }

  function tryLoadMapPackage(pkg, opts) {
    return validateMapPackage(pkg, opts);
  }

  // 邻接查询助手
  function neighborOf(map, cityId, color) {
    var slot = map.next[cityId];
    if (!slot) return null;
    return hasOwn(slot, color) ? slot[color] : null;
  }

  function edgeColorBetween(map, a, b) {
    return map.edgesByPair[a + '\u0000' + b] || null;
  }

  function areAdjacent(map, a, b) {
    return edgeColorBetween(map, a, b) !== null;
  }

  /** 从 start 出发 BFS，返回最短路径距离表（不连通为 -1）。 */
  function shortestDistances(map, start) {
    var dist = Object.create(null);
    map.cityIds.forEach(function (id) { dist[id] = -1; });
    if (!hasOwn(dist, start)) return dist;
    dist[start] = 0;
    var queue = [start];
    var head = 0;
    while (head < queue.length) {
      var cur = queue[head++];
      var slot = map.next[cur];
      for (var i = 0; i < COLORS.length; i++) {
        var nb = slot[COLORS[i]];
        if (nb && dist[nb] === -1) {
          dist[nb] = dist[cur] + 1;
          queue.push(nb);
        }
      }
    }
    return dist;
  }

  /** 从 to 出发的 BFS 距离场，提示（方向判断）使用。 */
  function distancesFrom(map, from) {
    return shortestDistances(map, from);
  }

  return {
    COLORS: COLORS,
    SCALES: ['country', 'region', 'city'],
    MAX_DEGREE: MAX_DEGREE,
    MapValidationError: MapValidationError,
    validateMapPackage: validateMapPackage,
    loadMapPackage: loadMapPackage,
    tryLoadMapPackage: tryLoadMapPackage,
    neighborOf: neighborOf,
    edgeColorBetween: edgeColorBetween,
    areAdjacent: areAdjacent,
    shortestDistances: shortestDistances,
    distancesFrom: distancesFrom
  };
});
