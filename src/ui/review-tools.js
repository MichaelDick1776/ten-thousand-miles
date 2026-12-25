/*
 * MyFirstJourney v1.2 — 评审工具（仅评审版构建内联；正式发行包不包含本文件）
 *
 * 提供给测试小弟做 Q01–Q56 的测试注入入口（放在设置页的“评审工具”折叠面板，默认折叠）：
 *   - 固定骰面（每回合依次取一组）、固定牌堆/终点顺序、固定手票
 *   - V7 复盘夹具（Q10–Q12）
 *   - 测试地图切换（QA-harbor / V7-partial）、自定义地图 JSON 文本/文件、移除测试地图、重置为默认
 *   - 存档导出/导入/删除、保存点显示、构建/版本/地图/revision 展示
 *
 * 这是独立模块：仅评审版构建内联；主程序通过通用扩展点 window.MFJ_UI_PLUGIN 发现它，正式发行包不包含本文件。
 */
(function () {
  'use strict';
  var MFJ = window.MFJ;
  var engine = MFJ.engine, random = MFJ.random, packs = MFJ.packs, loader = MFJ.mapLoader, review = MFJ.review;

  var deps = null;
  var lastDice = '', lastTickets = '', lastDeck = '', lastGoals = '';
  var lastAttachMapKey = '';
  var lastMapError = '';

  function val(id) { var el = document.getElementById(id); return el ? el.value : ''; }
  function setVal(id, v) { var el = document.getElementById(id); if (el) el.value = v; }
  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  /** 解析骰面输入："red,red" / "蓝,GO" / "GO GO" -> ['red','red'] */
  function parseFaces(text) {
    var map = { '红': 'red', '蓝': 'blue', '黄': 'yellow', '紫': 'purple', '绿': 'green', 'go': 'GO', 'GO': 'GO', 'r': 'red', 'b': 'blue', 'y': 'yellow', 'p': 'purple', 'g': 'green' };
    var out = [];
    String(text || '').trim().split(/[\s,，、]+/).filter(Boolean).forEach(function (p) {
      out.push(map[p] || map[p.toLowerCase()] || p);
    });
    return out;
  }
  /**
   * 解析“按回合”的骰面输入：用 ; ； / | 或换行分组，每组两个面。
   *   "blue,yellow; purple,purple; red,green" -> [['blue','yellow'],['purple','purple'],['red','green']]
   * 只有一组时返回长度为 1 的数组（= 每回合重复）。任一组不是两个合法面则返回 null。
   */
  function parseDiceGroups(text) {
    var s = String(text || '').trim();
    if (!s) return null;
    var valid = { red: 1, blue: 1, yellow: 1, purple: 1, green: 1, GO: 1 };
    var groups = [];
    var parts = s.split(/[;；\/|\n\r]+/).filter(function (x) { return String(x).trim() !== ''; });
    for (var i = 0; i < parts.length; i++) {
      var faces = parseFaces(parts[i]);
      if (faces.length !== 2 || !valid[faces[0]] || !valid[faces[1]]) return null;
      groups.push(faces);
    }
    return groups.length ? groups : null;
  }
  /** "2,2,1,1,1" 或 "red:2,blue:2,yellow:1,purple:1,green:1" -> [2,2,1,1,1] 或 null */
  function parseTickets(text) {
    var s = String(text || '').trim();
    if (!s) return null;
    if (/^[0-9\s,，]+$/.test(s)) {
      var nums = s.split(/[\s,，]+/).filter(Boolean).map(Number);
      return nums.length === 5 ? nums : null;
    }
    var zh = { '红': 0, '蓝': 1, '黄': 2, '紫': 3, '绿': 4, red: 0, blue: 1, yellow: 2, purple: 3, green: 4 };
    var v = [0, 0, 0, 0, 0], ok = true;
    s.split(/[\s,，;；]+/).filter(Boolean).forEach(function (pair) {
      var m = pair.split(/[:：=]/);
      if (m.length !== 2 || zh[m[0]] === undefined || !/^\d+$/.test(m[1])) { ok = false; return; }
      v[zh[m[0]]] = Number(m[1]);
    });
    return ok ? v : null;
  }

  /** 读取面板中的固定骰面/牌堆/终点输入；全部为空时返回 null（= 系统随机）。 */
  function syncFromDom() {
    if (document.getElementById('rvDice')) {
      lastDice = val('rvDice'); lastTickets = val('rvTickets'); lastDeck = val('rvDeck'); lastGoals = val('rvGoals');
    }
  }
  var gameRng = null; // 评审版：当前一局共用的固定随机源（跨回合保留骰面序列位置）
  function fixedRngFactory() {
    // app.js 在开新局（开始旅行/再来一局）时调用一次，取“创建 rng 的函数”；整局只创建一次。
    return function () {
      syncFromDom();
      var diceText = lastDice.trim();
      var groups = diceText ? parseDiceGroups(diceText) : null;
      var deckOrder = lastDeck.trim() ? lastDeck.trim().split(/[\s,，]+/).filter(Boolean) : null;
      var goalOrder = lastGoals.trim() ? lastGoals.trim().split(/[\s,，]+/).filter(Boolean) : null;
      if (diceText && !groups) {
        showMapError('骰面格式错误：每组 2 个面，多回合用分号分隔，例如 "blue,yellow; red,green"（面用 红/蓝/黄/紫/绿/GO 或英文）');
      } else if (lastMapError.indexOf('骰面格式错误') === 0) {
        showMapError('');
      }
      if (!groups && !deckOrder && !goalOrder) { gameRng = null; return null; }
      var base = random.createRng({ deckOrder: deckOrder || undefined, goalOrder: goalOrder || undefined });
      var src = diceText, idx = 0;
      gameRng = {
        seed: base.seed,
        shuffle: base.shuffle,
        deal: base.deal,
        stats: base.stats,
        dice: function () {
          var txt = (document.getElementById('rvDice') ? val('rvDice') : lastDice).trim();
          var g = txt ? parseDiceGroups(txt) : null;
          if (!g) return base.dice();
          if (txt !== src) { src = txt; idx = 0; } // 回合间改骰面：从下一回合起按新序列
          var pick = g[Math.min(idx, g.length - 1)];
          idx++;
          return pick.slice();
        }
      };
      return gameRng;
    };
  }
  // 面板输入变化时记录（重绘后保留）
  ['rvDice', 'rvTickets', 'rvDeck', 'rvGoals'].forEach(function (id, i) {
    var key = ['lastDice', 'lastTickets', 'lastDeck', 'lastGoals'][i];
  });

  /** 开新局后应用固定手票（仅当前玩家 = 1 号座位，评审注入）。 */
  function applyFixedTickets(ctrl) {
    syncFromDom();
    var t = lastTickets.trim();
    if (!t) return null;
    var v = parseTickets(t);
    if (!v) { alert('手票格式错误：要用 5 个非负整数 "2,2,1,1,1" 或 "red:2,blue:2,yellow:1,purple:1,green:1"'); return null; }
    return injectTickets(v, ctrl);
  }

  function injectTickets(tickets, ctrl) {
    ctrl = ctrl || (deps && deps.ctrl);
    if (!ctrl || !ctrl.view.state) return { ok: false };
    var st = JSON.parse(JSON.stringify(ctrl.view.state));
    st.players[st.activeIndex].tickets = tickets.slice();
    ctrl.adoptState(st, { save: true, savePoint: 'review-tickets' });
    ctrl.view.notice = { kind: 'info', text: '已注入固定手票（评审）：' + tickets.join('/') };
    return { ok: true };
  }

  // ───────────── 面板 ─────────────

  function mapsHtml(ctrl) {
    var h = '';
    packs.listAvailable().forEach(function (m) {
      var isCurrent = ctrl.view.mapId === m.mapId;
      h += '<div class="plugin-map-item"><span><b>' + esc(m.name) + '</b> <small>' + esc(m.mapId) + ' @ ' + esc(m.revision || '?') + (m.testOnly ? ' · 测试包' : '') + '</small></span>';
      if (!isCurrent) h += '<button type="button" class="plugin-btn small" data-rv="use-map:' + esc(m.mapId) + '">使用</button>';
      else h += '<small>使用中</small>';
      if (m.testOnly) h += '<button type="button" class="plugin-btn small" data-rv="remove-map:' + esc(m.mapId) + '">移除</button>';
      h += '</div>';
    });
    return h;
  }

  function attach() {
    if (!deps) return;
    var host = document.getElementById('pluginHost');
    if (!host) return;
    var ctrl = deps.ctrl;
    var map = ctrl.view.map;
    // 切换地图后清空固定输入（牌堆/终点 ID 是地图专属，避免误用上一张图的顺序）
    var mapKey = map ? (map.mapId + '@' + map.revision) : '';
    if (mapKey !== lastAttachMapKey) {
      lastAttachMapKey = mapKey;
      lastDice = ''; lastTickets = ''; lastDeck = ''; lastGoals = '';
    }
    var h = '';
    h += '<details class="plugin-panel" id="pluginPanel"><summary>评审工具（仅评审版：固定骰面 / 手票 / 测试地图 / 存档注入）</summary>';
    h += '<div class="plugin-section"><h4>固定输入（点“开始旅行”时生效）</h4>';
    h += '<div class="plugin-row"><label>骰面 <input type="text" id="rvDice" placeholder="red,GO 或 蓝,紫; 红,绿 …" value="' + esc(lastDice) + '" style="width:200px" aria-label="固定骰面：每组两个面，多回合用分号分隔"></label></div>';
    h += '<div class="plugin-row"><label>手票 <input type="text" id="rvTickets" placeholder="2,2,1,1,1 或 red:2,..." value="' + esc(lastTickets) + '" style="width:170px" aria-label="固定手票五色数量"></label></div>';
    h += '<div class="plugin-row"><label>牌堆 <input type="text" id="rvDeck" placeholder="留空=按可发卡地点洗牌；如 C07 C05 C11 C10 …" value="' + esc(lastDeck) + '" style="width:100%" aria-label="固定牌堆顺序"></label></div>';
    h += '<div class="plugin-row"><label>终点 <input type="text" id="rvGoals" placeholder="留空=随机；按座位顺序，如 C06,C05" value="' + esc(lastGoals) + '" style="width:100%" aria-label="固定个人终点顺序"></label></div>';
    h += '<div class="plugin-row"><button type="button" class="plugin-btn" data-rv="fill-defaults">填入当前地图可发卡地点到“牌堆”</button><button type="button" class="plugin-btn" data-rv="clear-inputs">清空输入</button></div>';
    h += '<div class="plugin-hint">固定骰面：每回合依次取一组，用尽后循环最后一组（多组用分号分隔，如 blue,yellow; purple,purple；面用 红/蓝/黄/紫/绿/GO 或英文；回合间改输入从下一回合起生效）。牌堆：先列出的进入三张悬赏槽，其余按顺序补牌。终点：按座位顺序抽取，不够时其余随机。</div>';
    h += '</div>';

    h += '<div class="plugin-section"><h4>V7 复盘夹具（Q10–Q12）</h4>';
    h += '<div class="plugin-row"><button type="button" class="plugin-btn primary" data-rv="load-v7">载入 V7 复盘夹具</button></div>';
    h += '<div class="plugin-hint">4 人 · 家庭公开 · 小雨 北京 4 分（终点 重庆）· 手票 红2蓝2黄1紫1绿1 · 悬赏 西安/成都/武汉 · 补牌 南京</div>';
    h += '</div>';

    h += '<div class="plugin-section"><h4>地图包（当前：' + (map ? esc(map.mapId + ' @ ' + map.revision + ' · ' + (map.status || 'official')) : '无') + '）</h4>';
    h += '<div id="rvMapList">' + mapsHtml(ctrl) + '</div>';
    h += '<details><summary class="plugin-hint" style="cursor:pointer">加载自定义地图 JSON（粘贴文本或选择文件）</summary>';
    h += '<textarea id="rvJson" class="plugin-json" placeholder="粘贴地图包 JSON 文本…" aria-label="自定义地图 JSON 文本"></textarea>';
    h += '<div class="plugin-row"><input type="file" id="rvFile" accept=".json,application/json" aria-label="选择地图 JSON 文件"><button type="button" class="plugin-btn primary" data-rv="load-json">校验并加载</button><button type="button" class="plugin-btn" data-rv="reset-maps">重置为默认</button></div>';
    h += '</details><div id="rvMapError" class="notice error"' + (lastMapError ? '' : ' hidden') + '>' + esc(lastMapError) + '</div>';
    h += '</div>';

    h += '<div class="plugin-section"><h4>存档（导出 / 导入 / 保存点）</h4>';
    h += '<div class="plugin-row"><button type="button" class="plugin-btn" data-rv="export-save">导出当前存档 JSON</button><button type="button" class="plugin-btn" data-rv="copy-save">复制</button><button type="button" class="plugin-btn" data-rv="download-save">下载</button></div>';
    h += '<textarea id="rvSave" class="plugin-json" placeholder="导出的存档 JSON 显示在这里；也可粘贴存档 JSON 后点“导入存档”…" aria-label="存档 JSON 导出导入文本"></textarea>';
    h += '<div class="plugin-row"><button type="button" class="plugin-btn" data-rv="import-save">导入存档</button><button type="button" class="plugin-btn" data-rv="remove-save">删除该地图存档</button></div>';
    h += '<div class="plugin-hint" id="rvSaveInfo">保存点：' + esc(ctrl.view.savePoint || '—') + ' · 上次写入：' + esc(ctrl.view.savedInfo ? (ctrl.view.savedInfo.ok ? (ctrl.view.savedInfo.storage || 'ok') + ' @ ' + (ctrl.view.savedInfo.savePoint || '') : ('失败 ' + ctrl.view.savedInfo.reason)) : '—') + ' · 存储：' + esc(ctrl.getSession().storageKind) + '</div>';
    h += '<div class="plugin-hint">导入的存档只按数据解析（JSON.parse），不执行；正式环境会拒绝 review:true 夹具快照。</div>';
    h += '</div>';

    h += '<div class="plugin-section"><h4>构建 / 版本</h4><div class="plugin-hint">版本 ' + esc(MFJ.version.VERSION) + ' · 构建 ' + esc(MFJ.version.BUILD) + ' · 规则 ' + esc(MFJ.version.RULES_VERSION) + ' · 模式 评审版<br>地图 ' + (map ? esc(map.mapId + ' @ ' + map.revision + ' · scale=' + map.scale + ' · ' + map.cities.length + ' 城 ' + map.edges.length + ' 边') : '无') + ' · 清单 ' + packs.listAvailable().length + ' 个包</div>';
    if (deps.getDevice) h += '<div class="plugin-row"><span class="plugin-hint">设备档位（评审）：</span>' + ['M', 'H', 'P'].map(function (d) { return '<button type="button" class="plugin-btn small" data-rv="device:' + d + '">' + ({ M: 'Mac 1440×900', H: 'iPad 横 1180×820', P: 'iPad 竖 768×1024' }[d]) + '</button>'; }).join('') + '</div>';
    h += '</div></details>';
    host.innerHTML = h;
    host.onclick = onReviewClick;
    host.oninput = function (ev) {
      var t = ev.target;
      if (!t || !t.id) return;
      if (t.id === 'rvDice') lastDice = t.value;
      else if (t.id === 'rvTickets') lastTickets = t.value;
      else if (t.id === 'rvDeck') lastDeck = t.value;
      else if (t.id === 'rvGoals') lastGoals = t.value;
    };
    host.onchange = function (ev) {
      if (ev.target && ev.target.id === 'rvFile' && ev.target.files && ev.target.files[0]) {
        var f = ev.target.files[0];
        try {
          var reader = new FileReader();
          reader.onload = function () { setVal('rvJson', String(reader.result || '')); };
          reader.readAsText(f);
        } catch (e) { /* ignore */ }
      }
    };
  }

  function showMapError(text) {
    lastMapError = text || '';
    var el = document.getElementById('rvMapError');
    if (!el) { if (text) alert(text); return; }
    el.hidden = !text; el.textContent = text || '';
  }

  function onReviewClick(e) {
    var t = e.target.closest ? e.target.closest('[data-rv]') : null;
    if (!t || !deps) return;
    var cmd = t.getAttribute('data-rv');
    var ctrl = deps.ctrl;
    var ci = cmd.indexOf(':');
    var verb = ci === -1 ? cmd : cmd.slice(0, ci), arg = ci === -1 ? '' : cmd.slice(ci + 1);
    switch (verb) {
      case 'fill-defaults': { var m = ctrl.view.map; if (m) setVal('rvDeck', (m.dealableCityIds || []).join(' ')); break; }
      case 'clear-inputs': setVal('rvDice', ''); setVal('rvTickets', ''); setVal('rvDeck', ''); setVal('rvGoals', ''); lastDice = lastTickets = lastDeck = lastGoals = ''; break;
      case 'load-v7': { var r = loadV7Review(ctrl); showMapError(r.ok ? '' : (r.reason || r.error)); deps.rerender(); break; }
      case 'use-map': { var rr = ctrl.switchMap(arg); showMapError(rr.ok ? '' : (rr.reason || rr.error)); deps.rerender(); break; }
      case 'remove-map': { var rm = removeMap(ctrl, arg); showMapError(rm.ok ? '' : (rm.reason || rm.error)); deps.rerender(); break; }
      case 'load-json': {
        var obj;
        try { obj = JSON.parse(val('rvJson')); } catch (er) { showMapError('不是合法 JSON：' + er.message); return; }
        var lr = loadCustomMap(ctrl, obj);
        showMapError(lr.ok ? '' : (lr.reason || lr.error));
        deps.rerender();
        break;
      }
      case 'reset-maps': {
        packs.listAvailable().forEach(function (m) { if (m.mapId !== 'CN64') packs.removeRawPack(m.mapId); });
        ctrl.switchMap('CN64');
        showMapError('');
        deps.rerender();
        break;
      }
      case 'export-save': { var ex = ctrl.exportSave(); if (ex.ok) setVal('rvSave', ex.json); else showMapError(ex.reason || ex.error); break; }
      case 'copy-save': {
        var ta = document.getElementById('rvSave');
        if (!ta) break;
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).catch(function () { ta.select(); try { document.execCommand('copy'); } catch (er) {} });
        else { ta.select(); try { document.execCommand('copy'); } catch (er) {} }
        break;
      }
      case 'download-save': {
        var tx = val('rvSave');
        if (!tx) { showMapError('请先点“导出当前存档 JSON”'); return; }
        try {
          var blob = new Blob([tx], { type: 'application/json' });
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'mfj-save-' + (ctrl.view.mapId || 'map') + '.json';
          document.body.appendChild(a); a.click();
          setTimeout(function () { try { URL.revokeObjectURL(a.href); } catch (er) {} if (a.parentNode) a.parentNode.removeChild(a); }, 500);
        } catch (er) { showMapError('下载失败：' + er.message); }
        break;
      }
      case 'import-save': { var ir = ctrl.importSaveText(val('rvSave')); showMapError(ir.ok ? '' : (ir.reason || ir.error)); deps.rerender(); break; }
      case 'remove-save': { ctrl.getSession().remove(ctrl.view.mapId); ctrl.checkResume(); deps.rerender(); break; }
      case 'device': if (deps.setDeviceOverride) deps.setDeviceOverride(arg); break;
      default: break;
    }
  }

  // ───────────── 评审专用地图操作（复用 controller 的低级入口） ─────────────

  /** 校验并注册自定义地图 JSON 对象；成功则切换到该地图（仅设置页/终局后）。 */
  function loadCustomMap(ctrl, json) {
    var res = loader.tryLoadMapPackage(json);
    if (!res.ok) {
      return { ok: false, error: 'MAP_INVALID', errors: res.errors, reason: '自定义地图校验失败：\n' + res.errors.map(function (e) { return e.message; }).join('\n') };
    }
    try { packs.registerRawPack(json); } catch (e) { return { ok: false, error: 'REGISTER_FAILED', reason: e && e.message ? e.message : String(e) }; }
    var r = ctrl.switchMap(res.map.mapId);
    if (r.ok) ctrl.view.notice = { kind: 'info', text: '已加载自定义地图 ' + res.map.mapId + '（' + res.map.name + '，revision ' + res.map.revision + '）' };
    return r;
  }

  /** 移除运行时注册/测试地图（不影响内联的正式地图）。使用中则拒绝。 */
  function removeMap(ctrl, mapId) {
    if (ctrl.view.state && ctrl.view.mapId === mapId) {
      return { ok: false, error: 'IN_GAME', reason: '该地图正在使用中，请先回到设置页再移除' };
    }
    var removed = packs.removeRawPack(mapId);
    if (ctrl.view.mapId === mapId) {
      var rel = packs.listReleaseMaps();
      var fallback = rel.length ? rel[0].mapId : null;
      if (fallback) { var r = ctrl.switchMap(fallback); return { ok: true, removed: removed, fallback: r.ok ? fallback : null }; }
    }
    ctrl.refresh();
    return { ok: true, removed: removed };
  }

  /** 载入 V7 复盘夹具（9 城 11 边；4 人 · 家庭公开 · 小雨 北京 4 分 + 固定手票）。 */
  function loadV7Review(ctrl) {
    var res = ctrl._tryLoadMap('V7-partial', null);
    if (!res.ok) return { ok: false, error: res.code, reason: 'V7 夹具地图加载失败：' + res.message };
    ctrl._attachMap(res.map);
    var st = review.createV7ReviewState(res.map, { gameId: 'v7-review-' + Date.now() });
    ctrl.adoptState(st, { save: true, savePoint: 'review-v7' });
    ctrl.view.notice = { kind: 'info', text: 'V7 复盘夹具：小雨 · 北京 · 4 分 · 手票 红2 蓝2 黄1 紫1 绿1（仅评审）' };
    return { ok: true };
  }

  window.MFJ_UI_PLUGIN = {
    review: true,
    rngFactory: function () { return fixedRngFactory; },
    applyFixedTickets: applyFixedTickets,
    afterStart: applyFixedTickets, // app.js 通用钩子：开新局后调用
    onSetup: function (appEl, ctrl, hooks) {
      deps = { ctrl: ctrl, rerender: hooks.rerender, getDevice: function () { return document.getElementById('stage').getAttribute('data-device'); }, setDeviceOverride: function (d) { window.MFJ_DEVICE_OVERRIDE = d; } };
      attach();
    },
    deviceOverride: function () { return window.MFJ_DEVICE_OVERRIDE; }
  };
  window.MFJ_REVIEW_TOOLS = {
    parseFaces: parseFaces, parseDiceGroups: parseDiceGroups, parseTickets: parseTickets, injectTickets: injectTickets, fixedRngFactory: fixedRngFactory, applyFixedTickets: applyFixedTickets,
    loadCustomMap: loadCustomMap, removeMap: removeMap, loadV7Review: loadV7Review
  };
  MFJ.reviewTools = window.MFJ_REVIEW_TOOLS;
})();
