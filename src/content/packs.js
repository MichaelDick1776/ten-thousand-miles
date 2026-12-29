/*
 * MyFirstJourney v1.2 — 地图包注册表（数据驱动，通用注册逻辑，不写任何规则分支与具体地图常量）
 *
 * 浏览器：构建时把地图 JSON 内联为 window.MFJ.rawPacks = { mapId: rawObject }，本模块从那里读取。
 * Node：通过 require('./node-providers.js') 读取 src/content/packs/*.json（该文件不内联进浏览器产物）。
 * 注册/移除接口供运行时载入额外或自定义 JSON 地图包；正式发行版只内联正式地图数据（Q56）。
 * 其他地图（地区、城市）只需注册数据，不改规则代码（T07）。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api;
  if (isNode) {
    var loader = require('./map-loader.js');
    var version = require('../version.js');
    api = factory(loader, version, require('./node-providers.js'));
    module.exports = api;
  } else {
    api = factory(mfj.mapLoader, mfj.version, null);
    mfj.packs = api;
  }
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function (loader, version, nodeRawProviders) {
  'use strict';

  var host = (typeof self !== 'undefined') ? self : ((typeof window !== 'undefined') ? window : null);

  // 原始（未校验）包源码登记：注册即可，校验发生在加载/开新局时。
  var rawRegistry = Object.create(null);
  // 已校验缓存：key = mapId + '@' + revision
  var loadedRegistry = Object.create(null);
  // 清单顺序（测试版可列出全部；正式版按 release manifest 过滤 testOnly）。
  var manifestOrder = [];

  function rawPacksHost() {
    return (host && host.MFJ && host.MFJ.rawPacks) ? host.MFJ.rawPacks : null;
  }

  function providerRaw(mapId) {
    if (nodeRawProviders && nodeRawProviders[mapId]) return nodeRawProviders[mapId]();
    if (rawRegistry[mapId]) return rawRegistry[mapId];
    var rp = rawPacksHost();
    if (rp && Object.prototype.hasOwnProperty.call(rp, mapId)) return rp[mapId];
    return null;
  }

  function registerRawPack(raw, options) {
    options = options || {};
    if (!raw || typeof raw !== 'object' || typeof raw.mapId !== 'string') {
      throw new Error('registerRawPack: 需要带 mapId 的原始地图包对象');
    }
    rawRegistry[raw.mapId] = raw;
    if (manifestOrder.indexOf(raw.mapId) === -1) manifestOrder.push(raw.mapId);
    if (options.validate) {
      // 立即校验并缓存
      return loader.loadMapPackage(raw, options);
    }
    return raw;
  }

  /** 移除运行时注册/测试地图（正式内联包不受影响；移除当前地图后由界面切回正式地图）。 */
  function removeRawPack(mapId) {
    var removed = false;
    if (rawRegistry[mapId]) { delete rawRegistry[mapId]; removed = true; }
    var rp = rawPacksHost();
    if (rp && Object.prototype.hasOwnProperty.call(rp, mapId)) { delete rp[mapId]; removed = true; }
    var idx = manifestOrder.indexOf(mapId);
    if (idx !== -1) { manifestOrder.splice(idx, 1); removed = true; }
    for (var k in loadedRegistry) {
      if (Object.prototype.hasOwnProperty.call(loadedRegistry, k) && k.indexOf(mapId + '@') === 0) delete loadedRegistry[k];
    }
    return removed;
  }

  function loadKnown(mapId, opts) {
    opts = opts || {};
    var raw = providerRaw(mapId);
    if (!raw) {
      throw new loader.MapValidationError([{
        package: mapId,
        field: 'mapId',
        message: '未知地图包 ' + mapId + '：未在本地清单中注册'
      }], mapId);
    }
    var map = loader.loadMapPackage(raw, opts);
    loadedRegistry[map.mapId + '@' + map.revision] = map;
    return map;
  }

  /**
   * 按 mapId + revision（以及可选的 rulesVersion）取精确版本地图。
   * 找不到同版本时抛出带所需 mapId/revision 的错误，绝不静默换图（T07【恢复】/ Q52）。
   */
  function loadExact(mapId, revision, opts) {
    var raw = providerRaw(mapId);
    if (!raw) {
      var err = new Error('缺少地图包 ' + mapId + '（需要版本 revision ' + revision + '）。请放回正确的地图包后再恢复存档；原存档保持不变。');
      err.code = 'MAP_PACKAGE_MISSING';
      err.mapId = mapId;
      err.requiredRevision = revision;
      throw err;
    }
    if (raw.revision !== revision) {
      var err2 = new Error('地图包 ' + mapId + ' 版本不一致：存档需要 revision ' + revision + '，本地只有 ' + raw.revision + '。无迁移方案时不会切换地图或改读其他版本；原存档保持不变。');
      err2.code = 'MAP_REVISION_MISMATCH';
      err2.mapId = mapId;
      err2.requiredRevision = revision;
      err2.foundRevision = raw.revision;
      throw err2;
    }
    var map = loader.loadMapPackage(raw, opts);
    loadedRegistry[map.mapId + '@' + map.revision] = map;
    return map;
  }

  function hasRawPack(mapId) {
    return !!providerRaw(mapId);
  }

  /** 清单条目：mapId、revision、名称、scale、是否测试包。 */
  function listAvailable() {
    var ids = manifestOrder.slice();
    if (nodeRawProviders) {
      for (var k in nodeRawProviders) {
        if (Object.prototype.hasOwnProperty.call(nodeRawProviders, k) && ids.indexOf(k) === -1) ids.push(k);
      }
    }
    var rp = rawPacksHost();
    if (rp) {
      for (var k2 in rp) {
        if (Object.prototype.hasOwnProperty.call(rp, k2) && ids.indexOf(k2) === -1) ids.push(k2);
      }
    }
    for (var k3 in rawRegistry) {
      if (Object.prototype.hasOwnProperty.call(rawRegistry, k3) && ids.indexOf(k3) === -1) ids.push(k3);
    }
    return ids.map(function (id) {
      var raw = null;
      try { raw = providerRaw(id); } catch (e) { raw = null; }
      return {
        mapId: raw ? raw.mapId : id,
        revision: raw ? raw.revision : null,
        name: raw && raw.name ? raw.name : id,
        scale: raw ? raw.scale : null,
        status: raw && raw.status ? raw.status : 'unspecified',
        testOnly: !!(raw && raw.testOnly === true)
      };
    });
  }

  /** 正式发行清单：仅非 testOnly 包（Q56）。 */
  function listReleaseMaps() {
    return listAvailable().filter(function (m) { return !m.testOnly; });
  }

  function clearRegistryForTests() {
    for (var k in rawRegistry) { if (Object.prototype.hasOwnProperty.call(rawRegistry, k)) delete rawRegistry[k]; }
    for (var k2 in loadedRegistry) { if (Object.prototype.hasOwnProperty.call(loadedRegistry, k2)) delete loadedRegistry[k2]; }
    manifestOrder.length = 0;
  }

  // 节点清单顺序（数据提供器存在时）；浏览器以 rawPacks 的键顺序为准。
  if (nodeRawProviders) {
    for (var id in nodeRawProviders) {
      if (Object.prototype.hasOwnProperty.call(nodeRawProviders, id)) manifestOrder.push(id);
    }
  }

  var api = {
    registerRawPack: registerRawPack,
    removeRawPack: removeRawPack,
    loadKnown: loadKnown,
    loadExact: loadExact,
    hasRawPack: hasRawPack,
    listAvailable: listAvailable,
    listReleaseMaps: listReleaseMaps,
    clearRegistryForTests: clearRegistryForTests
  };
  return api;
});
