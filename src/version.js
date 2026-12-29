/*
 * MyFirstJourney v1.2 — build / version metadata (版本与构建元数据)
 * UMD: Node require() + browser <script> (attaches to window.MFJ.version).
 * Rules code must stay free of DOM / time / network access.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api = factory();
  if (isNode) {
    module.exports = api;
  } else {
    mfj.version = api;
    mfj.VERSION = api.VERSION;
    mfj.BUILD = api.BUILD;
    mfj.RULES_VERSION = api.RULES_VERSION;
  }
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function () {
  'use strict';

  // 规则版本号：写入每份存档快照，恢复时严格比对 (T07)。
  var RULES_VERSION = '1.2';
  // 快照结构版本 (T03)。
  var SNAPSHOT_SCHEMA_VERSION = 1;
  // 地图包 schemaVersion 支持列表 (T03 / T05)。
  var MAP_SCHEMA_VERSION = 1;
  var SUPPORTED_MAP_SCHEMA_VERSIONS = [MAP_SCHEMA_VERSION];
  // 构建标识（不含构建时间，保证可复现）。
  var VERSION = '1.2.0';
  var BUILD = 'mfj-1.2.0-rule-engine';

  // 全局固定参数（T07 建议数据约定：地图不改写这些参数）。
  var RULES = {
    colors: ['red', 'blue', 'yellow', 'purple', 'green'],
    diceFaces: ['red', 'blue', 'yellow', 'purple', 'green', 'GO'],
    minPlayers: 2,
    maxPlayers: 4,
    offerSlots: 3,
    winPoints: 10,
    maxDegree: 5,
    modes: ['A', 'B']
  };

  return {
    VERSION: VERSION,
    BUILD: BUILD,
    RULES_VERSION: RULES_VERSION,
    SNAPSHOT_SCHEMA_VERSION: SNAPSHOT_SCHEMA_VERSION,
    MAP_SCHEMA_VERSION: MAP_SCHEMA_VERSION,
    SUPPORTED_MAP_SCHEMA_VERSIONS: SUPPORTED_MAP_SCHEMA_VERSIONS,
    RULES: RULES
  };
});
