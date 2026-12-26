/*
 * MyFirstJourney v1.2 — 三档地图细节（全局 / 区域 / 近景）纯函数模块（无 DOM / 无时间 / 无网络）
 *
 * 数据驱动：只读取地图包里的 lod / labelPriority / landmarks 字段与调用方传入的标志，
 * 不按 mapId、scale 或具体城市名分支（国家、地区、城市地图通用）。
 *   - levelFor(ratio, prev, map)   缩放比 → 档位，带阈值缓冲（hysteresis），防止在阈值附近抖动
 *   - labelPriority(city, level, map, flags)  城市标签在某一档的优先级（当前城/三处悬赏/起点/规划城加权）
 *   - layoutLabels(items, opts)    标签避让布局（先放 must 标签，再按优先级贪心；尝试多个锚点；避开障碍物/视口）
 *
 * flags 只允许公开信息：{ current, offer, start, planned, focus }；绝不接受个人终点。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api = factory();
  if (isNode) module.exports = api; else mfj.lod = api;
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function () {
  'use strict';

  var LEVELS = ['global', 'region', 'close'];
  var LEVEL_ZH = { global: '全局', region: '区域', close: '近景' };
  var DEFAULT = { regionAt: 1.35, closeAt: 2.3, hysteresis: 0.12 };
  var DEFAULT_LABEL = { global: 40, region: 40, close: 50 };
  var DEFAULT_BOOST = { start: 60, offer: 90, current: 80, planned: 70, focus: 20 };
  var DEFAULT_MAX_EXTRA = { global: 6, region: 22, close: 64 };
  var DEFAULT_MAX_LANDMARKS = { region: 0, close: 14 };
  var ANCHORS = ['top', 'bottom', 'right', 'left', 'top-right', 'top-left', 'bottom-right', 'bottom-left'];

  function num(v, fallback) { return (typeof v === 'number' && isFinite(v)) ? v : fallback; }

  function thresholds(map) {
    var t = (map && map.lod) || {};
    var regionAt = num(t.regionAt, DEFAULT.regionAt);
    var closeAt = num(t.closeAt, DEFAULT.closeAt);
    if (closeAt < regionAt) closeAt = regionAt;
    return { regionAt: regionAt, closeAt: closeAt, hysteresis: Math.max(0, num(t.hysteresis, DEFAULT.hysteresis)) };
  }

  /**
   * 缩放比 ratio = 当前 scale / 适配全图 scale。
   * 放大到下一档需要 ratio >= 阈值 + 缓冲；缩小到上一档需要 ratio <= 阈值 - 缓冲；缓冲带内保持原档位。
   */
  function levelFor(ratio, prev, map) {
    var t = thresholds(map);
    var h = t.hysteresis;
    var r = Number(ratio);
    var i = LEVELS.indexOf(prev);
    if (i === -1) i = 0;
    if (!isFinite(r) || r <= 0) return LEVELS[i];
    // 每次调用最多换一档：放大到下一档需 ratio >= 阈值 + 缓冲；缩小到上一档需 ratio <= 阈值 - 缓冲；
    // 缓冲带内以及跨档大跳时（先换一档，下次调用再换）都不会来回抖动
    if (i < 2 && r >= ((i === 0) ? t.regionAt : t.closeAt) + h) i += 1;
    else if (i > 0 && r <= ((i === 1) ? t.regionAt : t.closeAt) - h) i -= 1;
    return LEVELS[i];
  }

  /** 当前档位建议的最大“非优先”标签数量（must 标签始终显示，不占此额度）。 */
  function maxExtraLabels(level, map) {
    var m = map && map.labelRules && map.labelRules.maxExtraLabels;
    var v = m && m[level];
    return num(v, DEFAULT_MAX_EXTRA[level] === undefined ? 6 : DEFAULT_MAX_EXTRA[level]);
  }

  /** 近景档视口内最多显示的地标数量（must 地标不占额度）。 */
  function maxLandmarks(level, map) {
    var m = map && map.labelRules && map.labelRules.maxLandmarks;
    var v = m && m[level];
    return num(v, DEFAULT_MAX_LANDMARKS[level] === undefined ? 0 : DEFAULT_MAX_LANDMARKS[level]);
  }

  /** 某一档下某城市的标签优先级。只用公开标志；不要传个人终点相关标志。 */
  function labelPriority(city, level, map, flags) {
    flags = flags || {};
    var lp = map && map.labelPriority;
    var defTable = (lp && lp.default) || {};
    var def = num(defTable[level], num(DEFAULT_LABEL[level], 40));
    var base = def;
    if (city && city.labelPriority && city.labelPriority[level] !== null && city.labelPriority[level] !== undefined && isFinite(city.labelPriority[level])) {
      base = city.labelPriority[level];
    }
    var boost = (lp && lp.boost) || {};
    var add = 0;
    if (flags.current) add += num(boost.current, DEFAULT_BOOST.current);
    if (flags.offer) add += num(boost.offer, DEFAULT_BOOST.offer);
    if (flags.start) add += num(boost.start, DEFAULT_BOOST.start);
    if (flags.planned) add += num(boost.planned, DEFAULT_BOOST.planned);
    if (flags.focus) add += num(boost.focus, DEFAULT_BOOST.focus);
    return base + add;
  }

  /** 标签框（中心 cx, cy）在给定锚点下的矩形。x,y 是城市点的屏幕坐标；w,h 是标签尺寸（屏幕 px）。 */
  function anchorRect(anchor, x, y, w, h, gap) {
    gap = gap === undefined ? 18 : gap;
    var d = gap * 0.72;
    var cx, cy;
    switch (anchor) {
      case 'bottom': cx = x; cy = y + gap + h / 2; break;
      case 'left': cx = x - gap - w / 2; cy = y; break;
      case 'right': cx = x + gap + w / 2; cy = y; break;
      case 'top-left': cx = x - d - w / 2; cy = y - d - h / 2; break;
      case 'top-right': cx = x + d + w / 2; cy = y - d - h / 2; break;
      case 'bottom-left': cx = x - d - w / 2; cy = y + d + h / 2; break;
      case 'bottom-right': cx = x + d + w / 2; cy = y + d + h / 2; break;
      case 'top':
      default: cx = x; cy = y - gap - h / 2; break;
    }
    return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2, cx: cx, cy: cy };
  }

  function rectsIntersect(a, b, pad) {
    pad = pad || 0;
    return !(a.x1 + pad <= b.x0 || b.x1 + pad <= a.x0 || a.y1 + pad <= b.y0 || b.y1 + pad <= a.y0);
  }

  /**
   * 标签避让布局。
   * items: [{ id, x, y, w, h, priority, anchor?, must?, gap? }]（x/y 为城市点屏幕坐标）
   * opts:  { bounds?: {x0,y0,x1,y1}, obstructions?: [rect], maxExtra?: number, gap?: number, pad?: number, fixed?: [rect] }
   * 返回 { [id]: { anchor, cx, cy, w, h, rect, priority } | null }
   */
  function layoutLabels(items, opts) {
    opts = opts || {};
    var bounds = opts.bounds || null;
    var obstructions = opts.obstructions || [];
    var maxExtra = (opts.maxExtra === undefined) ? Infinity : opts.maxExtra;
    var gap = (opts.gap === undefined) ? 18 : opts.gap;
    var pad = (opts.pad === undefined) ? 2 : opts.pad;
    // hideConflicts（全局档）：必显标签找不到无冲突位置时隐藏（按密度隐藏）；其他档强制显示
    var hideConflicts = !!opts.hideConflicts;
    var list = (items || []).map(function (it, idx) { return { it: it, idx: idx }; });
    list.sort(function (a, b) {
      var am = a.it.must ? 1 : 0, bm = b.it.must ? 1 : 0;
      if (am !== bm) return bm - am;
      var ap = num(a.it.priority, 0), bp = num(b.it.priority, 0);
      if (ap !== bp) return bp - ap;
      return a.idx - b.idx;
    });
    var placed = (opts.fixed || []).slice();
    var out = {};
    var extra = 0;
    for (var n = 0; n < list.length; n++) {
      var it = list[n].it;
      var w = it.w, h = it.h;
      var anchors = [];
      if (it.anchor && ANCHORS.indexOf(it.anchor) !== -1) anchors.push(it.anchor);
      for (var a = 0; a < ANCHORS.length; a++) if (anchors.indexOf(ANCHORS[a]) === -1) anchors.push(ANCHORS[a]);
      var g = (it.gap === undefined) ? gap : it.gap;
      var chosen = null;
      if (!it.must && extra >= maxExtra) { out[it.id] = null; continue; }
      for (var k = 0; k < anchors.length; k++) {
        var r = anchorRect(anchors[k], it.x, it.y, w, h, g);
        if (bounds && (r.x0 < bounds.x0 || r.y0 < bounds.y0 || r.x1 > bounds.x1 || r.y1 > bounds.y1)) continue;
        var bad = false;
        for (var j = 0; j < obstructions.length; j++) if (rectsIntersect(r, obstructions[j], pad)) { bad = true; break; }
        if (!bad) for (var p = 0; p < placed.length; p++) if (rectsIntersect(r, placed[p], pad)) { bad = true; break; }
        if (!bad) { chosen = { rect: r, anchor: anchors[k] }; break; }
      }
      if (!chosen && it.must) {
        // 必显标签：先把间距逐级放大（仍逐个尝试全部锚点）寻找无冲突位置，都失败才退回首选锚点
        var mults = [1.6, 2.4, 3.2];
        for (var mi = 0; mi < mults.length && !chosen; mi++) {
          var gg = g * mults[mi];
          for (var ka = 0; ka < anchors.length && !chosen; ka++) {
            var rr = anchorRect(anchors[ka], it.x, it.y, w, h, gg);
            if (bounds && (rr.x0 < bounds.x0 || rr.y0 < bounds.y0 || rr.x1 > bounds.x1 || rr.y1 > bounds.y1)) continue;
            var hit = false;
            for (var jj = 0; jj < obstructions.length && !hit; jj++) if (rectsIntersect(rr, obstructions[jj], pad)) hit = true;
            for (var pp = 0; pp < placed.length && !hit; pp++) if (rectsIntersect(rr, placed[pp], pad)) hit = true;
            if (!hit) chosen = { rect: rr, anchor: anchors[ka] };
          }
        }
        // 优先标签始终显示（非 hideConflicts）：仍冲突时退回首选锚点
        if (!hideConflicts) {
          var pref = it.anchor || 'top';
          chosen = { rect: anchorRect(pref, it.x, it.y, w, h, g), anchor: pref };
        }
      }
      if (!chosen) { out[it.id] = null; continue; }
      placed.push(chosen.rect);
      if (!it.must) extra += 1;
      out[it.id] = { anchor: chosen.anchor, cx: chosen.rect.cx, cy: chosen.rect.cy, w: w, h: h, rect: chosen.rect, priority: num(it.priority, 0) };
    }
    return out;
  }

  /* ── 省级底图名称（数据驱动；只按屏幕面积与档位决定显隐，不按省名分支） ── */
  var REGION_MIN_SCREEN_AREA = { global: 6000, region: 1500 }; // 屏幕像素²：全局档只显示足够大的省，区域档显示视口内的省，近景档全部隐藏

  /** 多边形面积（地图坐标，鞋带公式绝对值）。points: [[x,y],...] */
  function polygonArea(points) {
    if (!points || points.length < 3) return 0;
    var A = 0;
    for (var i = 0; i < points.length; i++) {
      var a = points[i], b = points[(i + 1) % points.length];
      A += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(A) / 2;
  }

  /** 省名在某档是否显示：屏幕面积够大才显示；近景档一律隐藏，避免遮挡城市点与路线。 */
  function regionLabelVisible(level, screenArea) {
    if (level === 'close') return false;
    var min = (level === 'global') ? REGION_MIN_SCREEN_AREA.global : REGION_MIN_SCREEN_AREA.region;
    return num(screenArea, 0) >= min;
  }

  /**
   * 省名避让布局（地图坐标）。items: [{ id, x, y, w, h, priority }]，(x,y) 为中心；
   * opts: { bounds?, obstructions?: [rect] }；按 priority 从高到低贪心放置，与障碍/已放置标签不相交才放。
   * 返回 { [id]: rect }（只含放置成功的）。
   */
  function placeRegionLabels(items, opts) {
    opts = opts || {};
    var bounds = opts.bounds || null;
    var obstructions = opts.obstructions || [];
    var list = (items || []).slice().sort(function (a, b) { return num(b.priority, 0) - num(a.priority, 0) || (a.id < b.id ? -1 : 1); });
    var placedRects = [];
    var out = {};
    list.forEach(function (it) {
      var r = { x0: it.x - it.w / 2, y0: it.y - it.h / 2, x1: it.x + it.w / 2, y1: it.y + it.h / 2 };
      if (bounds && (r.x0 < bounds.x0 || r.y0 < bounds.y0 || r.x1 > bounds.x1 || r.y1 > bounds.y1)) return;
      for (var j = 0; j < obstructions.length; j++) if (rectsIntersect(r, obstructions[j], 0)) return;
      for (var k = 0; k < placedRects.length; k++) if (rectsIntersect(r, placedRects[k], 1)) return;
      placedRects.push(r);
      out[it.id] = r;
    });
    return out;
  }

  return {
    LEVELS: LEVELS,
    LEVEL_ZH: LEVEL_ZH,
    DEFAULT: DEFAULT,
    DEFAULT_LABEL: DEFAULT_LABEL,
    DEFAULT_BOOST: DEFAULT_BOOST,
    DEFAULT_MAX_EXTRA: DEFAULT_MAX_EXTRA,
    DEFAULT_MAX_LANDMARKS: DEFAULT_MAX_LANDMARKS,
    ANCHORS: ANCHORS,
    thresholds: thresholds,
    levelFor: levelFor,
    maxExtraLabels: maxExtraLabels,
    maxLandmarks: maxLandmarks,
    labelPriority: labelPriority,
    anchorRect: anchorRect,
    rectsIntersect: rectsIntersect,
    layoutLabels: layoutLabels,
    REGION_MIN_SCREEN_AREA: REGION_MIN_SCREEN_AREA,
    polygonArea: polygonArea,
    regionLabelVisible: regionLabelVisible,
    placeRegionLabels: placeRegionLabels
  };
});
