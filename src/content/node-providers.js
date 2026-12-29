/*
 * MyFirstJourney v1.2 — Node 端地图包读取器（仅 Node require 使用；浏览器构建不会内联本文件）
 * 浏览器构建把地图 JSON 内联为 window.MFJ.rawPacks = { mapId: rawObject }。
 */
'use strict';

module.exports = {
  'CN64': function () { return require('./packs/cn64.json'); },
  'QA-harbor': function () { return require('./packs/qa-harbor.json'); },
  'V7-partial': function () { return require('./packs/v7.json'); }
};
