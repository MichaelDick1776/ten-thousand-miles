/*
 * MyFirstJourney v1.2 — 已知地图包注册表（数据驱动，不写任何规则分支）
 *
 * 已注册:
 *   - CN64       生产中国地图（candidate：路网/分值已定，正式坐标、故事、插画待补，见 docs/MAP-LIMITATIONS.md）
 *   - QA-harbor  验收用虚构城市「晴港」测试图（testOnly）
 *   - V7-partial V7 单回合复测夹具（9 城 11 边，testOnly，仅供规则测试）
 *
 * 浏览器：构建时把 JSON 内联为 window.MFJ.rawPacks = { mapId: rawObject }（或按包名键）。
 * Node：通过 require() 读取 src/content/packs/*.json。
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
    api = factory(loader, version, {
      'CN64': function () { return require('./packs/cn64.json'); },
      'QA-harbor': function () { return require('./packs/qa-harbor.json'); },
      'V7-partial': function () { return require('./packs/v7.json'); }
    });
    module.exports = api;
  } else {
    api = factory(mfj.mapLoader, mfj.version, null);
    mfj.packs = api;
  }
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function (loader, version, nodeRawProviders, hostRoot) {
  'use strict';

  // 浏览器宿主（Node 下不用；此前的 `root` 形参会触发 DEP0016 兼容警告）
  var root = hostRoot || (typeof self !== 'undefined' ? self : null);

  // 原始（未校验）包源码登记：注册即可，校验发生在加载/开新局时。
  var rawRegistry = Object.create(null);
  // 已校验缓存：key = mapId + '@' + revision
  var loadedRegistry = Object.create(null);
  // 清单顺序（测试版可列出全部；正式版按 release manifest 过滤 testOnly）。
  var manifestOrder = [];

  function rawKey(mapId) { return mapId; }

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

  function loadKnown(mapId, opts) {
    opts = opts || {};
    var raw = null;
    if (nodeRawProviders && nodeRawProviders[mapId]) {
      // 清掉 require 缓存以便测试修改包后重新读取
      raw = nodeRawProviders[mapId]();
    } else if (rawRegistry[mapId]) {
      raw = rawRegistry[mapId];
    } else if (root && root.MFJ && root.MFJ.rawPacks && root.MFJ.rawPacks[mapId]) {
      raw = root.MFJ.rawPacks[mapId];
    }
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
    var raw = null;
    if (nodeRawProviders && nodeRawProviders[mapId]) {
      raw = nodeRawProviders[mapId]();
    } else if (rawRegistry[mapId]) {
      raw = rawRegistry[mapId];
    } else if (root && root.MFJ && root.MFJ.rawPacks && root.MFJ.rawPacks[mapId]) {
      raw = root.MFJ.rawPacks[mapId];
    }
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
    if (rawRegistry[mapId]) return true;
    if (nodeRawProviders && nodeRawProviders[mapId]) return true;
    if (root && root.MFJ && root.MFJ.rawPacks && root.MFJ.rawPacks[mapId]) return true;
    return false;
  }

  /** 清单条目：mapId、revision、名称、scale、是否测试包。 */
  function listAvailable() {
    var ids = manifestOrder.slice();
    if (nodeRawProviders) {
      for (var k in nodeRawProviders) {
        if (Object.prototype.hasOwnProperty.call(nodeRawProviders, k) && ids.indexOf(k) === -1) ids.push(k);
      }
    }
    if (root && root.MFJ && root.MFJ.rawPacks) {
      for (var k2 in root.MFJ.rawPacks) {
        if (Object.prototype.hasOwnProperty.call(root.MFJ.rawPacks, k2) && ids.indexOf(k2) === -1) ids.push(k2);
      }
    }
    return ids.map(function (id) {
      var raw = null;
      try {
        if (nodeRawProviders && nodeRawProviders[id]) raw = nodeRawProviders[id]();
        else if (rawRegistry[id]) raw = rawRegistry[id];
        else if (root && root.MFJ && root.MFJ.rawPacks) raw = root.MFJ.rawPacks[id];
      } catch (e) { raw = null; }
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

  // 默认注册：校验通过才缓存（懒加载，调用 loadKnown 时）。
  if (nodeRawProviders) {
    for (var id in nodeRawProviders) {
      if (Object.prototype.hasOwnProperty.call(nodeRawProviders, id)) manifestOrder.push(id);
    }
  }

  var api = {
    registerRawPack: registerRawPack,
    loadKnown: loadKnown,
    loadExact: loadExact,
    hasRawPack: hasRawPack,
    listAvailable: listAvailable,
    listReleaseMaps: listReleaseMaps,
    clearRegistryForTests: clearRegistryForTests
  };
  return api;
});
