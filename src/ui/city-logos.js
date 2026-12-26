/*
 * MyFirstJourney v1.2 — 城市 Logo 资源登记（纯数据，无 DOM / 无网络）
 *
 * 数据来自构建产物 window.MFJ_CITY_LOGOS（tools/build.js 从 src/assets/city-logos/manifest.json 生成）。
 * 清单里有的 artId 即可被识别，哪怕地图包的城市数组尚未接入（如 city-C65 台北）。
 *   - load(payload)     注册/替换清单（浏览器启动时自动调用；Node 测试可直接调用）
 *   - resolve(artId)    artId（如 city-C01）→ { artId, cityId, name, file, href }；未知返回 null
 *   - known(artId)      清单中是否存在该 artId
 *   - fallback()        没有正式 Logo 时的统一图标 { file, href }；未加载返回 null
 *   - ids()             清单中全部 artId（按清单顺序）
 * 不按城市名或首字分支；新增地图包或城市只需更新清单与地图包数据。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api = factory();
  if (isNode) module.exports = api; else mfj.cityLogos = api;
  if (!isNode && root.MFJ_CITY_LOGOS) api.load(root.MFJ_CITY_LOGOS);
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function () {
  'use strict';

  var byArt = Object.create(null);
  var order = [];
  var fallbackEntry = null;

  function has(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }

  function load(payload) {
    byArt = Object.create(null);
    order = [];
    fallbackEntry = null;
    if (!payload || typeof payload !== 'object') return api;
    (payload.assets || []).forEach(function (a) {
      if (!a || typeof a.artId !== 'string' || a.artId === '') return;
      if (!has(byArt, a.artId)) order.push(a.artId);
      byArt[a.artId] = { artId: a.artId, cityId: a.cityId || null, name: a.name || '', file: a.file || '', href: a.href || '' };
    });
    if (payload.fallback && payload.fallback.href) {
      fallbackEntry = { file: payload.fallback.file || '', href: payload.fallback.href };
    }
    return api;
  }

  function resolve(artId) {
    return (typeof artId === 'string' && has(byArt, artId)) ? byArt[artId] : null;
  }

  function known(artId) { return resolve(artId) !== null; }

  function fallback() { return fallbackEntry; }

  function ids() { return order.slice(); }

  var api = { load: load, resolve: resolve, known: known, fallback: fallback, ids: ids };
  return api;
});
