/*
 * MyFirstJourney v1.2 — 浏览器界面绑定（DOM）
 *
 * 只做三件事：把 controller.view 渲染为 HTML/SVG；把用户操作转成 controller 调用；
 * 处理布局档位（M 1440×900 / H 1180×820 / P 768×1024）、地图平移缩放、计时器。
 * 所有规则判定都在 engine / controller 中，本文件不含规则分支。
 * 可选的扩展脚本通过 window.MFJ_UI_PLUGIN 挂钩；不加载扩展脚本时本文件独立工作。
 *
 * 所有来自地图包/玩家昵称/存档的文本都经 esc() 转义后写入 HTML，绝不作为 HTML 解释。
 */
(function () {
  'use strict';

  var MFJ = window.MFJ;
  var VERSION = (MFJ.version && MFJ.version.VERSION) || '0';
  var BUILD = (MFJ.version && MFJ.version.BUILD) || 'dev';
  var RULES_VERSION = (MFJ.version && MFJ.version.RULES_VERSION) || '1.2';
  var COLORS = ['red', 'blue', 'yellow', 'purple', 'green'];
  var COLOR_HEX = { red: '#C44D41', blue: '#246BA9', yellow: '#F5C13E', purple: '#794B96', green: '#208263' };
  var COLOR_TEXT_ON = { red: '#fff', blue: '#fff', yellow: '#513615', purple: '#fff', green: '#fff' };
  var COLOR_SYM = { red: '◆', blue: '●', yellow: '★', purple: '■', green: '▲' };
  var COLOR_ZH = { red: '红', blue: '蓝', yellow: '黄', purple: '紫', green: '绿' };
  var SEAT_COLORS = ['#BA432B', '#236BAA', '#13725C', '#7852A5'];
  var DEVICES = { M: [1440, 900], H: [1180, 820], P: [768, 1024] };
  var CAN_REVEAL = { ROLL: true, CHOOSE_GO: true, PLAN: true, BLOCKED: true };

  var els = {};
  var ctrl = null;
  var device = 'M';
  var stageScale = 1;
  var mapT = { scale: 1, tx: 0, ty: 0, fitted: false, mapId: null, fit: null };
  var mapDrag = null;
  var mapPointers = new Map();
  var mapMoved = false;
  var mapGestureDist = 0;
  var suppressClickUntil = 0;
  // pointerdown 命中的 [data-city] 元素：setPointerCapture 后 pointerup/click 的 target 会变成 svg，
  // 记录按下时的命中（含时间，仅用于紧随其后的 click），供 onMapClick 兜底识别城市（D-1：鼠标单击城市标签/圆点打不开地理卡）。
  var mapClickCity = null;
  var mapClickCityAt = 0;
  var revealHold = { active: false };
  var rafHandle = null;
  var lastRafTs = 0;
  var revealTimer = null;
  var resumeDismissed = false;
  var pendingFocusAction = null;
  var locateState = { seat: null, prev: null };
  var activeRng = null; // 可选扩展提供的固定随机源（同一局内持续使用，重开时重建）
  var pendingOverwrite = false; // 设置页：存在上一局记录时点“开始旅行”先弹覆盖确认

  // ───────────── 工具 ─────────────

  function $(id) { return document.getElementById(id); }
  // 扩展脚本在 app.js 之后加载，因此每次动态读取
  function plugin() { return window.MFJ_UI_PLUGIN || null; }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function seatColor(seat) { return SEAT_COLORS[(seat - 1) % 4]; }
  function seatBadge(seat, extraClass) {
    return '<span class="seat-badge ' + (extraClass || '') + '" style="background:' + seatColor(seat) + '" aria-hidden="true">' + esc(seat) + '</span>';
  }
  function currentDevice() {
    var p0 = plugin();
    if (p0 && typeof p0.deviceOverride === 'function') {
      var ov = p0.deviceOverride();
      if (ov === 'M' || ov === 'H' || ov === 'P') return ov;
    }
    var w = window.innerWidth || 1440, h = window.innerHeight || 900;
    if (w >= 1280 && w / h >= 1.25) return 'M';
    if (w > h) return 'H';
    return 'P';
  }
  function chooseDevice() {
    var d = currentDevice();
    if (d !== device || !els.stage.getAttribute('data-device')) {
      device = d;
      els.stage.setAttribute('data-device', d);
      els.stage.style.width = DEVICES[d][0] + 'px';
      els.stage.style.height = DEVICES[d][1] + 'px';
      mapT.fitted = false;
    }
    fitStage();
  }
  function fitStage() {
    var w = window.innerWidth, h = window.innerHeight;
    var dw = DEVICES[device][0], dh = DEVICES[device][1];
    stageScale = Math.min(w / dw, h / dh);
    // 舞台由 .stage-wrap 的 flex 居中；这里只做等比缩放（transform-origin: center）
    els.stage.style.transform = 'scale(' + stageScale + ')';
  }

  // ───────────── 启动 ─────────────

  function init() {
    els.stageWrap = $('stageWrap');
    els.stage = $('stage');
    els.app = $('app');
    chooseDevice();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    els.app.addEventListener('click', onAppClick);
    els.app.addEventListener('input', onAppInput);
    els.app.addEventListener('keydown', onAppKeyDown);
    els.app.addEventListener('keyup', onAppKeyUp);

    var p1 = plugin();
    var rngFactory = function () { return (activeRng && ctrl && activeRng.__mapId === ctrl.view.mapId) ? activeRng : undefined; };
    ctrl = MFJ.controller.create({ review: !!(p1 && p1.review === true), rngFactory: rngFactory });
    window.MFJ_APP = ctrl;
    var view = ctrl.boot({});
    if (view.screen === 'fatal') {
      els.app.innerHTML = '<div class="loading" role="alert">' + esc(view.notice ? view.notice.text : '加载失败') + '</div>';
      return;
    }
    render();
    checkPwaReady();
  }

  function onResize() {
    var prev = device;
    chooseDevice();
    if (device !== prev) mapT.fitted = false;
    hideRevealOnInterrupt();
    render();
  }
  function onBlur() { revealHold.active = false; hideRevealOnInterrupt(); }
  function onVisibility() {
    if (document.hidden || document.visibilityState === 'hidden') {
      revealHold.active = false;
      hideRevealOnInterrupt();
    }
  }
  function hideRevealOnInterrupt() {
    if (!ctrl) return;
    var v = ctrl.view;
    if (v.modal === 'reveal' && v.reveal && v.reveal.phase !== 'idle') {
      ctrl.revealRelease();
      render();
    }
  }

  // ───────────── 渲染入口 ─────────────

  function render() {
    if (!ctrl) return;
    var v = ctrl.view;
    if (v.screen === 'setup' || !v.state) { renderSetup(v); return; }
    renderGame(v);
  }

  function versionLine() {
    return '版本 v' + VERSION + ' · 规则 ' + RULES_VERSION + ' · 构建 ' + BUILD;
  }

  // ───────────── 开局设置 ─────────────

  function renderSetup(v) {
    var map = v.map;
    var startName = map && map.citiesById[map.startId] ? map.citiesById[map.startId].name : '';
    var mapInfo = map ? (esc(map.name) + ' · ' + map.cities.length + ' 城 / 从' + esc(startName) + '出发') : '';
    var s = v.setup;
    var active = document.activeElement;
    var focusIdx = (active && active.classList && active.classList.contains('name-input')) ? Number(active.getAttribute('data-name-index')) : -1;
    if (focusIdx >= s.count) focusIdx = -1;
    var names = [];
    for (var i = 0; i < 4; i++) names.push(s.names[i] !== undefined && s.names[i] !== '' ? s.names[i] : ['小雨', '爸爸', '妈妈', '小满'][i]);
    var countCls = s.count === 2 ? 'n2' : (s.count === 3 ? 'n3' : 'n4');
    var h = '';
    h += '<section class="setup" id="setupScreen" aria-label="开局设置">';
    h += '<div class="setup-top"><span>山河之旅 · 单机离线版</span><span class="ver">' + esc(versionLine()) + '</span></div>';
    h += '<div class="setup-body">';
    h += '<div class="setup-card" role="form" aria-label="开局设置">';
    h += '<h1>山河之旅</h1>';
    h += '<p class="setup-sub">' + mapInfo + '</p>';
    if (v.notice && focusIdx === -1) h += '<div class="notice ' + esc(v.notice.kind) + '" role="alert">' + esc(v.notice.text) + '</div>';
    if (v.resume && v.resume.available && !resumeDismissed) {
      var sm = v.resume.summary;
      h += '<div class="resume-box" id="resumeBox"><b>找到上一局记录</b>' + esc(sm.text) + '<div class="resume-btns"><button type="button" data-action="continue-save">继续上一局</button><button type="button" class="secondary" data-action="dismiss-resume">新开一局</button></div></div>';
    }
    h += '<div class="setup-row-label"><span>同行人数</span><small>2–4 人共用一台设备</small></div>';
    h += '<div class="seg" role="group" aria-label="同行人数">';
    [2, 3, 4].forEach(function (n) {
      h += '<button type="button" data-action="set-count:' + n + '" class="' + (s.count === n ? 'on' : '') + '" aria-pressed="' + (s.count === n) + '">' + n + ' 人</button>';
    });
    h += '</div>';
    h += '<div class="setup-row-label"><span>座位顺序</span><small>年龄最小的坐第 1 位</small></div>';
    h += '<div class="name-inputs ' + countCls + '">';
    for (var n = 0; n < s.count; n++) {
      h += '<label class="name-field">' + seatBadge(n + 1) +
        '<input class="name-input" type="text" maxlength="24" autocomplete="off" data-name-index="' + n + '" aria-label="第 ' + (n + 1) + ' 位玩家昵称" value="' + esc(names[n]) + '"></label>';
    }
    h += '</div>';
    h += '<div class="setup-row-label"><span>个人终点</span><small>开局后锁定展示方式</small></div>';
    h += '<div class="mode-cards" role="group" aria-label="个人终点展示方式">';
    h += '<button type="button" class="mode-card ' + (s.mode === 'A' ? 'on' : '') + '" data-action="set-mode:A" aria-pressed="' + (s.mode === 'A') + '"><b>● 家庭公开</b><small>全员终点显示在玩家栏</small></button>';
    h += '<button type="button" class="mode-card ' + (s.mode === 'B' ? 'on' : '') + '" data-action="set-mode:B" aria-pressed="' + (s.mode === 'B') + '"><b>○ 轮流查看</b><small>提醒回避，长按 2 秒查看</small></button>';
    h += '</div>';
    h += '<button type="button" class="btn-start" data-action="start-game">开始旅行 →</button>';
    h += '<p class="setup-foot">全程离线运行，数据随包提供。<br><b>' + esc(versionLine()) + '</b></p>';
    h += '</div>';
    var p2 = plugin();
    if (p2 && typeof p2.onSetup === 'function') h += '<div id="pluginHost" class="plugin-host"></div>';
    h += '</div>';
    if (pendingOverwrite && v.resume && v.resume.available) {
      var sm2 = v.resume.summary || {};
      h += '<div class="modal-layer" id="overwriteLayer" role="dialog" aria-modal="true" aria-label="确认覆盖上一局"><div class="dialog overwrite-dialog">';
      h += '<h2>新开一局会覆盖上一局记录？</h2><div class="dlg-sub">' + esc(sm2.text || '上一局尚未结束') + '</div>';
      h += '<div class="dlg-btns"><button type="button" class="dlg-btn secondary" data-action="overwrite-cancel">继续上一局</button><button type="button" class="dlg-btn warn" data-action="overwrite-confirm">覆盖并开新局</button></div>';
      h += '</div></div>';
    }
    h += '</section>';
    els.app.innerHTML = h;
    if (p2 && typeof p2.onSetup === 'function') p2.onSetup(els.app, ctrl, { rerender: render });
    if (focusIdx >= 0) {
      var inp = els.app.querySelector('.name-input[data-name-index="' + focusIdx + '"]');
      if (inp) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} }
    }
  }

  // ───────────── 游戏主界面 ─────────────

  function renderGame(v) {
    var pv = v.publicView;
    if (!pv) { render(); return; }
    var h = '';
    h += '<div class="game" id="gameScreen">';
    h += '<div class="main-col">';
    h += renderOffers(v, pv);
    h += renderMap(v, pv);
    h += renderPlayers(v, pv);
    h += '</div>';
    h += renderDock(v, pv);
    h += renderOverlays(v, pv);
    h += '<div class="sr-only" id="status" role="status" aria-live="polite">' + esc(statusText(v)) + '</div>';
    h += '</div>';
    els.app.innerHTML = h;
    mountMapSvg();
    bindRevealEvents();
    if (v.modal === 'reveal') ensureRevealTimer(true);
    else stopRevealTimer();
    if (pendingFocusAction) {
      var sel = els.app.querySelector('[data-action="' + pendingFocusAction + '"]');
      pendingFocusAction = null;
      if (sel) { try { sel.focus(); } catch (e) {} }
    }
  }

  function statusText(v) {
    var pv = v.publicView;
    if (!pv) return '';
    var parts = [v.roundLabel];
    if (v.modal === 'arrival' && v.toast) parts.push(v.toast.text);
    if (v.modal === 'handoff') parts.push('轮到' + pv.nextName + '，请把设备交给 ' + pv.nextSeat + ' 号玩家');
    if (v.modal === 'confirm-stop') parts.push('放弃本次路线并原地结束？');
    if (v.modal === 'reveal') parts.push('正在查看个人终点（秘密画面）');
    if (pv.phase === 'CHOOSE_GO') parts.push('掷到了 GO，还要选 ' + pv.turn.pendingGo + ' 张');
    if (pv.phase === 'ROLL') parts.push('等待掷骰');
    if (pv.phase === 'BLOCKED') parts.push(v.blockCaption);
    if (v.hint && v.hintLevel > 0) parts.push(v.hint.text || '');
    if (v.message && !(v.hint && v.hintLevel > 0 && v.message === v.hint.text)) parts.push(v.message);
    if (pv.phase === 'WON' && pv.winner) parts.push(pv.winner.name + '赢啦，共 ' + pv.winner.finalPoints + ' 分');
    if (pv.phase === 'DRAW') parts.push('本局无赢家');
    return parts.join('。');
  }

  function renderOffers(v, pv) {
    var offers = pv.offers || [];
    var h = '<section class="offers" aria-label="悬赏目的地">';
    h += '<div class="offers-head"><span>★  悬赏目的地</span><small>停在这里，领取悬赏</small></div>';
    h += '<div class="offer-row">';
    for (var i = 0; i < 3; i++) {
      var o = offers[i];
      if (!o) {
        h += '<div class="offer empty" data-slot="' + i + '" aria-label="悬赏槽 ' + (i + 1) + '：已领完">已领完</div>';
        continue;
      }
      var card = v.map.citiesById[o.cityId];
      var story = (card && v.map.stories && card.storyId && v.map.stories[card.storyId]) ? v.map.stories[card.storyId] : null;
      var title = (story && (story.title || story.nickname)) || '';
      var art = (v.map.art && card && v.map.art[card.artId]) || null;
      var glyph = art && art.glyph ? art.glyph : (o.name ? o.name.charAt(0) : '★');
      var flags = [];
      pv.players.forEach(function (p) { if (p.earnedCardIds.indexOf(o.cityId) !== -1) flags.push(p.seat); });
      h += '<button type="button" class="offer' + (v.focusCityId === o.cityId ? ' focus' : '') + '" data-slot="' + i + '" data-action="offer:' + esc(o.cityId) + '" aria-pressed="' + (v.focusCityId === o.cityId) + '" aria-label="悬赏：' + esc(o.name) + '，' + o.points + ' 分，点击定位地图">';
      h += '<span class="offer-art" aria-hidden="true">' + esc(glyph) + '</span>';
      h += '<span class="offer-info"><span class="offer-name">' + esc(o.name) + '</span><span class="offer-sub">' + esc(title || '悬赏城市') + '</span></span>';
      h += '<span class="offer-pts">+' + o.points + '</span>';
      if (flags.length) h += '<span class="offer-flags" aria-hidden="true">' + flags.map(function (s) { return '<i class="mini-flag" style="background:' + seatColor(s) + '">' + s + '</i>'; }).join('') + '</span>';
      h += '</button>';
    }
    h += '</div></section>';
    return h;
  }

  function renderMap(v, pv) {
    var map = v.map;
    var h = '<section class="map-area" id="mapArea" aria-label="地图">';
    h += '<div id="mapSvgHost" style="position:absolute;left:0;top:0;right:0;bottom:0"></div>';
    if (v.notice) h += '<div class="map-notice ' + esc(v.notice.kind) + '" role="alert">' + esc(v.notice.text) + '</div>';
    if (v.toast && v.state && (v.state.phase === 'RESULT' || v.state.phase === 'WON' || v.state.phase === 'DRAW')) {
      h += '<div class="map-banner" id="mapBanner" role="status">' + esc(v.toast.text) + '</div>';
    }
    if (v.locatedPlayer !== null && v.locatedPlayer !== undefined) {
      var lp = pv.players[v.locatedPlayer];
      h += '<div class="map-locate-note" role="status">正在看 ' + (lp ? esc(lp.name) : '') + ' · 再点返回</div>';
    }
    h += '<div class="map-caption">' + esc(map.name) + '   /   双指缩放 · 拖动</div>';
    h += '<div class="map-tools" role="group" aria-label="地图缩放">';
    h += '<button type="button" data-action="map-zoom-out" aria-label="缩小地图">−</button>';
    h += '<button type="button" data-action="map-reset" aria-label="复位地图">◎</button>';
    h += '<button type="button" data-action="map-zoom-in" aria-label="放大地图">＋</button>';
    h += '</div>';
    h += '</section>';
    return h;
  }

  // ── 地图 SVG 构建 ──
  function labelGeom(c) {
    var fontSize = c.isOffer ? 17 : 17;
    var w = 22 + c.name.length * (fontSize + 0.5) + (c.isOffer ? 22 : 0);
    var hgt = 28;
    var dx = 0, dy = 0;
    switch (c.labelAnchor) {
      case 'top': dy = -30; break;
      case 'bottom': dy = 30; break;
      case 'left': dx = -(w / 2 + 20); break;
      case 'right': dx = (w / 2 + 20); break;
      case 'top-left': dx = -(w / 2 - 2); dy = -28; break;
      case 'top-right': dx = (w / 2 - 2); dy = -28; break;
      case 'bottom-left': dx = -(w / 2 - 2); dy = 28; break;
      case 'bottom-right': dx = (w / 2 - 2); dy = 28; break;
      default: dy = -30;
    }
    return { cx: c.x + dx, cy: c.y + dy, w: w, h: hgt, fs: fontSize };
  }

  function buildMapHtml(v, pv, d) {
    var map = v.map;
    var vb = map.viewBox || [0, 0, 1000, 700];
    var vx = vb[0], vy = vb[1], vw = vb[2], vh = vb[3];
    var pieces = [];
    var viewT = 'translate(' + mapT.tx.toFixed(2) + ' ' + mapT.ty.toFixed(2) + ') scale(' + mapT.scale.toFixed(4) + ')';

    // 背景 + 纹理 + 指北针
    pieces.push('<rect x="' + (vx - 200) + '" y="' + (vy - 200) + '" width="' + (vw + 400) + '" height="' + (vh + 400) + '" fill="' + esc(map.background || '#EFE8CC') + '"/>');
    pieces.push('<rect x="' + (vx - 200) + '" y="' + (vy - 200) + '" width="' + (vw + 400) + '" height="' + (vh + 400) + '" fill="url(#mfjTexture)"/>');

    // 边
    var edgeHtml = [];
    d.edges.forEach(function (e) {
      if (e.active || e.highlight) edgeHtml.push('<line x1="' + e.x1 + '" y1="' + e.y1 + '" x2="' + e.x2 + '" y2="' + e.y2 + '" stroke="#FFB535" stroke-width="24" stroke-linecap="round" opacity="0.82"/>');
    });
    d.edges.forEach(function (e) {
      var col = COLOR_HEX[e.color] || '#888';
      edgeHtml.push('<line x1="' + e.x1 + '" y1="' + e.y1 + '" x2="' + e.x2 + '" y2="' + e.y2 + '" stroke="#FFF8DD" stroke-width="15" stroke-linecap="round"/>');
      edgeHtml.push('<line x1="' + e.x1 + '" y1="' + e.y1 + '" x2="' + e.x2 + '" y2="' + e.y2 + '" stroke="' + col + '" stroke-width="' + (e.active || e.highlight ? 12 : 9) + '" stroke-linecap="round"/>');
      edgeHtml.push('<line x1="' + e.x1 + '" y1="' + e.y1 + '" x2="' + e.x2 + '" y2="' + e.y2 + '" stroke="#ffffff" stroke-width="2" stroke-dasharray="5 8" stroke-linecap="round" opacity="0.85"/>');
    });

    var dense = map.cityIds.length > 24;
    var dotR = dense ? 10 : 12, dotROffer = dense ? 15 : 18;
    var glow = [], dots = [], labels = [], flags = [];
    d.cities.forEach(function (c) {
      if (c.isOffer) glow.push('<circle cx="' + c.x + '" cy="' + c.y + '" r="' + (c.offerFocus ? dotROffer + 9 : dotROffer + 4) + '" fill="' + (c.offerFocus ? '#fff3a7' : 'rgba(255,246,196,.6)') + '"' + (c.offerFocus ? ' stroke="#e89321" stroke-width="3"' : '') + '/>');
      else if (c.isLegalStop || c.offerFocus) glow.push('<circle cx="' + c.x + '" cy="' + c.y + '" r="' + (dotR + 8) + '" fill="#fff3a7" stroke="#e89321" stroke-width="3"/>');
      else if (c.isTail) glow.push('<circle cx="' + c.x + '" cy="' + c.y + '" r="' + (dotR + 5) + '" fill="none" stroke="#FFB535" stroke-width="3"/>');
      var r = c.isOffer ? dotROffer : dotR;
      dots.push('<circle cx="' + c.x + '" cy="' + c.y + '" r="' + r + '" fill="' + (c.isOffer ? '#ffbf3e' : '#fffcf0') + '" stroke="' + (c.isOffer ? '#975b21' : '#294f50') + '" stroke-width="3.5"/>');
      if (c.isOffer) dots.push('<path transform="translate(' + c.x + ' ' + c.y + ') scale(' + (dense ? 0.8 : 1) + ')" fill="#814511" d="M0-10 2.8-3.3 10-3.3 4.2 1.7 6 9 0 4.7-6 9-4.2 1.7-10-3.3-2.8-3.3Z"/>');
      var lg = labelGeom(c);
      var txt = (c.isOffer ? '★ ' : '') + c.name;
      labels.push('<g class="city-label" data-city="' + esc(c.id) + '"><rect x="' + (lg.cx - lg.w / 2).toFixed(1) + '" y="' + (lg.cy - lg.h / 2).toFixed(1) + '" width="' + lg.w.toFixed(1) + '" height="' + lg.h + '" rx="12" fill="' + (c.isOffer ? '#FFDA77' : '#FFFCEF') + '"' + (c.offerFocus ? ' stroke="#e89321" stroke-width="2.5"' : '') + '/><text x="' + lg.cx.toFixed(1) + '" y="' + (lg.cy + lg.fs * 0.36).toFixed(1) + '" text-anchor="middle" font-size="' + lg.fs + '" font-weight="800" fill="#203E40">' + esc(txt) + '</text></g>');
      c.flags.forEach(function (seat, fi) {
        var fx = c.x + r + 4 + fi * 17, fy = c.y + r + 4;
        flags.push('<g transform="translate(' + fx + ' ' + fy + ')"><path d="M0 0v-22" stroke="#1c4141" stroke-width="3"/><path d="M2-22h17l-4 6 4 6H2Z" fill="' + seatColor(seat) + '" stroke="#fff" stroke-width="1.6"/><text x="8.5" y="-11" font-size="9" font-weight="800" fill="#fff" text-anchor="middle">' + seat + '</text></g>');
      });
    });

    // 棋子
    var pieceHtml = [];
    var anchorById = {};
    d.cities.forEach(function (c) { anchorById[c.id] = c.labelAnchor; });
    d.pieces.forEach(function (p) {
      var off = p.sameCityCount > 1 ? (p.sameCityIndex - (p.sameCityCount - 1) / 2) * 42 : 0;
      var la = anchorById[p.cityId] || 'top';
      var belowLabel = ['bottom', 'bottom-left', 'bottom-right'].indexOf(la) !== -1;
      // 若标签在下方，棋子放到下方并再偏外；否则放上方
      var oy = belowLabel ? 52 : -52;
      if (p.sameCityCount > 1) oy = belowLabel ? 50 : -50;
      var r = p.sameCityCount > 1 ? 16 : 18;
      pieceHtml.push('<g class="marker" transform="translate(' + p.x + ' ' + p.y + ')" data-piece-seat="' + p.seat + '" aria-label="' + p.seat + ' 号棋子">' +
        '<path d="M0 0 L' + (off - 9) + ' ' + oy + ' L' + (off + 9) + ' ' + oy + 'Z" fill="' + seatColor(p.seat) + '" stroke="#FFFDF5" stroke-width="3" stroke-linejoin="round"/>' +
        '<g transform="translate(' + off + ' ' + oy + ')">' + (p.isActive ? '<circle r="' + (r + 8) + '" fill="none" stroke="' + seatColor(p.seat) + '" stroke-width="3" opacity=".5"/>' : '') +
        '<circle r="' + r + '" fill="' + seatColor(p.seat) + '" stroke="#FFFDF5" stroke-width="3.5"/><text y="' + (r * 0.36).toFixed(1) + '" text-anchor="middle" font-size="' + (r + 1) + '" font-weight="800" fill="#fff">' + p.seat + '</text></g></g>');
    });

    // 交互热区（城市点 + 标签），最上层
    var hit = [];
    d.cities.forEach(function (c) {
      hit.push('<circle class="spot" data-city="' + esc(c.id) + '" cx="' + c.x + '" cy="' + c.y + '" r="' + (dense ? 28 : 34) + '" fill="transparent" role="button" tabindex="-1" aria-label="' + esc(c.name) + '"/>');
      var lg = labelGeom(c);
      hit.push('<rect class="spot-label" data-city="' + esc(c.id) + '" x="' + (lg.cx - lg.w / 2) + '" y="' + (lg.cy - lg.h / 2) + '" width="' + lg.w + '" height="' + lg.h + '" rx="12" fill="transparent"/>');
    });

    // 指北针（屏幕坐标固定在右上角）
    var compass = '<g transform="translate(' + (vw - 52 - vx) + ' ' + (46 - vy) + ')" font-weight="800" text-anchor="middle" fill="#3a6867"><circle r="24" stroke="#578782" fill="rgba(255,252,241,.78)" stroke-width="1.5"/><path d="M0-18 7 4 0 18-7 4Z" fill="#FFC458" stroke="#B5842A" stroke-width="1"/><text y="-30" font-size="15">北</text></g>';

    return '<svg class="map-svg" id="mapSvg" role="application" aria-label="' + esc(map.name) + ' 地图，可拖动平移、滚轮或双指缩放；点城市查看介绍">' +
      '<defs><pattern id="mfjTexture" width="40" height="40" patternUnits="userSpaceOnUse"><circle cx="5" cy="7" r="1" fill="#9c815d" opacity=".14"/><circle cx="31" cy="29" r=".8" fill="#9c815d" opacity=".14"/></pattern></defs>' +
      '<g id="mapViewport" transform="' + viewT + '">' +
      pieces.join('') +
      '<g class="edge-layer">' + edgeHtml.join('') + '</g>' +
      '<g class="glow-layer">' + glow.join('') + '</g>' +
      '<g class="dot-layer">' + dots.join('') + '</g>' +
      '<g class="label-layer">' + labels.join('') + '</g>' +
      '<g class="flag-layer">' + flags.join('') + '</g>' +
      '<g class="piece-layer">' + pieceHtml.join('') + '</g>' +
      '<g class="spot-layer">' + hit.join('') + '</g>' +
      compass +
      '</g></svg>';
  }

  // ── 玩家栏 ──
  function renderPlayers(v, pv) {
    var n = pv.players.length, activeIdx = pv.activeIndex;
    var nextIdx = (activeIdx + 1) % n;
    var showRoles = pv.phase !== 'WON' && pv.phase !== 'DRAW';
    var h = '<section class="players" aria-label="玩家状态">';
    h += '<div class="players-head"><span>' + esc(v.roundLabel) + '</span><small>' + (v.locatedPlayer !== null && v.locatedPlayer !== undefined ? '再点一次返回' : '点名字找棋子') + '</small></div>';
    h += '<div class="seat-row">';
    pv.players.forEach(function (p, i) {
      var isActive = showRoles && i === activeIdx;
      var isNext = showRoles && i === nextIdx;
      var where;
      if (pv.mode === 'A') where = esc(p.cityName) + ' → ' + esc(p.goalCityName);
      else where = esc(p.cityName) + (isActive ? ' → 终点保密' : '');
      h += '<button type="button" class="seat-card' + (isActive ? ' active' : '') + (v.locatedPlayer === i ? ' located' : '') + '" data-action="locate:' + i + '" aria-pressed="' + (v.locatedPlayer === i) + '" aria-label="' + esc((i + 1) + ' 号 ' + p.name + '，在' + p.cityName + '，' + p.points + ' 分' + (isActive ? '，当前回合' : isNext ? '，下一位' : '') + '，点击定位') + '">';
      h += seatBadge(p.seat);
      h += '<span class="seat-info"><span class="seat-name" style="color:' + seatColor(p.seat) + '">' + esc(p.name) + (isActive ? '<em>本回合</em>' : isNext ? '<em>下位</em>' : '') + '</span><span class="seat-where">' + where + '</span></span>';
      h += '<span class="seat-pts">' + p.points + '<small> 分</small></span>';
      h += '</button>';
    });
    h += '</div></section>';
    return h;
  }

  // ── 回合区 ──
  function dieHtml(face) {
    if (!face) return '<span class="die empty" aria-label="尚未掷骰">?</span>';
    if (face === 'GO') return '<span class="die go" aria-label="骰面 GO">GO</span>';
    return '<span class="die ' + face + '" aria-label="骰面 ' + COLOR_ZH[face] + '">' + COLOR_SYM[face] + '</span>';
  }

  function renderDock(v, pv) {
    var st = v.state;
    var active = pv.players[pv.activeIndex];
    var h = '<aside class="dock" aria-label="回合区">';

    h += '<div class="dock-head">' + seatBadge(active.seat) + '<span class="dock-title">' + esc(active.name) + '的回合</span><span class="dock-city">' + esc(active.cityName) + '</span></div>';

    // 个人终点行
    if (pv.mode === 'A') {
      h += '<div class="goal-row">个人终点 · ' + esc(active.goalCityName || '') + '</div>';
    } else if (st.phase === 'WON' && pv.winner) {
      h += '<div class="goal-row">个人终点 · ' + esc(active.goalCityName || '') + '</div>';
    } else if (CAN_REVEAL[st.phase]) {
      h += '<button type="button" class="goal-row secret" data-action="open-reveal">查看个人终点</button>';
    } else {
      h += '<div class="goal-row hidden">个人终点 · 保密</div>';
    }

    var gainLabel = st.phase === 'ROLL' ? '准备掷骰' : '本轮所得';
    var faces = pv.turn.roll ? pv.turn.roll : [null, null];
    h += '<div class="round-gain"><span>' + esc(gainLabel) + '</span><span class="dice-row" aria-label="两枚骰子结果">' + dieHtml(faces[0]) + dieHtml(faces[1]) + '</span></div>';

    // 票夹
    var hand = pv.hand || { tickets: [0, 0, 0, 0, 0], unselected: [0, 0, 0, 0, 0], total: 0, unselectedCount: 0, selectedCount: 0 };
    var moving = !!(v.move && !v.move.done);
    var canPick = st.phase === 'PLAN' && !v.modal && !moving;
    h += '<div class="wallet">';
    h += '<div class="wallet-head"><span class="wallet-title">我的票</span><span class="wallet-count">共 ' + hand.total + ' 张  ·  未选 ' + hand.unselectedCount + ' 张</span></div>';
    h += '<div class="wallet-grid">';
    COLORS.forEach(function (c, ci) {
      var n = hand.unselected[ci];
      var disabled = !canPick || n <= 0;
      h += '<button type="button" class="ticket' + (n <= 0 ? ' zero' : '') + '" data-color="' + c + '" data-action="pick:' + c + '"' + (disabled ? ' disabled' : '') + ' aria-label="' + COLOR_ZH[c] + '票，未选 ' + n + ' 张' + (disabled ? '，当前不可用' : '，点击排票') + '"><span class="t-name">' + COLOR_SYM[c] + ' ' + COLOR_ZH[c] + '票</span><span class="t-count">×' + n + '</span></button>';
    });
    h += '</div></div>';

    // 规划区
    var planColors = (pv.route && pv.route.planColors) || [];
    var settled = st.phase === 'RESULT' || st.phase === 'WON' || st.phase === 'DRAW';
    var selLabel = settled ? ('已用 ' + (st.lastSettlement && st.lastSettlement.usedColors ? st.lastSettlement.usedColors.length : 0) + ' 张') : ('已选 ' + planColors.length + ' 张');
    var segLabel = settled ? '共 0 段' : ('共 ' + planColors.length + ' 段');
    h += '<div class="planner">';
    h += '<div class="planner-top"><span>' + esc(selLabel) + '</span><small>' + esc(segLabel) + '</small></div>';
    h += '<div class="chips" aria-label="已选票序">';
    if (planColors.length) {
      planColors.forEach(function (c, i) {
        h += '<span class="chip" data-color="' + c + '" style="background:' + COLOR_HEX[c] + ';color:' + COLOR_TEXT_ON[c] + '">' + (i + 1) + ' ' + COLOR_ZH[c] + '</span>';
      });
    } else {
      h += '<span class="route-sub">' + (settled ? '本回合票序已用' : '点一张票开始规划') + '</span>';
    }
    h += '</div>';
    var routePath = pv.route ? pv.route.path : [];
    var routeText;
    if (settled) routeText = '已抵达' + active.cityName;
    else if (routePath.length > 1) routeText = routePath.map(function (id) { return v.map.citiesById[id] ? v.map.citiesById[id].name : id; }).join(' → ');
    else routeText = '从' + active.cityName + '出发';
    h += '<div class="route-text" aria-label="路线预览">' + esc(routeText) + '</div>';
    var tip = tipInfo(v, pv);
    h += '<div class="tip ' + tip.cls + '" role="status" aria-live="polite">' + esc(tip.text) + '</div>';
    h += '</div>';

    // 操作按钮
    var canUndoClear = st.phase === 'PLAN' && planColors.length > 0 && !v.modal;
    var canHint = (st.phase === 'PLAN' || st.phase === 'BLOCKED') && !v.modal && !moving;
    h += '<div class="actions">';
    h += '<button type="button" class="btn-ghost" data-action="undo"' + (canUndoClear ? '' : ' disabled') + '>撤回</button>';
    h += '<button type="button" class="btn-ghost" data-action="clear"' + (canUndoClear ? '' : ' disabled') + '>清空</button>';
    h += '<button type="button" class="btn-ghost warn" data-action="hint"' + (canHint ? '' : ' disabled') + ' aria-label="提示，当前第 ' + v.hintLevel + ' 级">' + (v.hintLevel > 0 ? '提示 ' + v.hintLevel + '/3' : '提示') + '</button>';
    h += '</div>';

    var primary = primaryAction(v, pv, moving);
    h += '<button type="button" class="btn-primary" data-action="' + primary.action + '"' + (primary.disabled ? ' disabled' : '') + '>' + esc(primary.label) + '</button>';
    var secondary = secondaryAction(v, pv);
    if (secondary) h += '<button type="button" class="btn-link" data-action="' + secondary.action + '"' + (secondary.disabled ? ' disabled' : '') + '>' + esc(secondary.label) + '</button>';
    else h += '<div class="dock-foot"></div>';
    h += '</aside>';
    return h;
  }

  function tipInfo(v, pv) {
    var st = v.state;
    if (v.modal === 'confirm-stop') return { cls: 'plain', text: '放弃前可以取消，已选票会保留' };
    if (st.phase === 'ROLL') return { cls: 'plain', text: '掷两枚骰子，领取两张票' };
    if (st.phase === 'CHOOSE_GO') return { cls: 'plain', text: '选一张旅行票 · 还要选 ' + pv.turn.pendingGo + ' 张' };
    if (st.phase === 'BLOCKED') return { cls: 'plain', text: v.blockCaption };
    if (st.phase === 'MOVING') {
      var mv = v.move;
      if (mv) {
        var idx = Math.min(mv.path.length - 1, Math.max(0, mv.step || 0));
        var nm = v.map.citiesById[mv.path[idx]] ? v.map.citiesById[mv.path[idx]].name : '';
        return { cls: 'plain', text: '正在途经' + nm + ' · ' + mv.step + ' / ' + mv.steps + ' 段' };
      }
      return { cls: 'plain', text: '移动途中' };
    }
    if (st.phase === 'RESULT' || st.phase === 'WON' || st.phase === 'DRAW') {
      var s = st.lastSettlement;
      if (s && s.claimedOffer) return { cls: 'plain', text: (v.map.citiesById[s.cityId] ? v.map.citiesById[s.cityId].name : '') + '悬赏已领取 ＋' + s.cardPoints + ' 分' };
      if (s) return { cls: 'plain', text: '抵达' + (v.map.citiesById[s.cityId] ? v.map.citiesById[s.cityId].name : '') };
      return { cls: 'plain', text: '已结算' };
    }
    if (v.message) {
      var isBad = /接不上|不能重复|余量为 0|需要|不能/.test(v.message);
      return { cls: isBad ? 'bad' : 'plain', text: v.message };
    }
    if (v.hint && v.hintLevel > 0) return { cls: 'plain', text: v.hint.text || '' };
    var sel = pv.route ? pv.route.planColors.length : 0;
    if (sel === 0) return { cls: 'plain', text: '按顺序点票，预览下一站' };
    if (pv.legal && pv.legal.stops && pv.legal.stops.length > 0) return { cls: 'plain', text: '继续点票，或点「出发」' };
    return { cls: 'plain', text: '这段路线已排好，可以出发或撤回' };
  }

  function primaryAction(v, pv, moving) {
    var st = v.state;
    if (v.modal === 'reveal') return { label: '查看中…', action: 'noop', disabled: true };
    if (st.phase === 'ROLL') return { label: '掷骰子', action: 'roll', disabled: !!v.modal || v.screen !== 'game' };
    if (st.phase === 'CHOOSE_GO') return { label: '出发  →', action: 'noop', disabled: true };
    if (st.phase === 'BLOCKED') return { label: '结束回合', action: 'stop', disabled: !!v.modal };
    if (st.phase === 'PLAN') {
      var canDepart = pv.route && pv.route.planColors.length > 0 && !v.modal && !moving;
      return { label: '出发  →', action: 'depart', disabled: !canDepart };
    }
    if (st.phase === 'MOVING' || moving) return { label: '跳过动画', action: 'skip', disabled: false };
    if (st.phase === 'RESULT') return { label: '下一位  →', action: 'next', disabled: false };
    if (st.phase === 'WON' || st.phase === 'DRAW') return { label: '再来一局', action: 'restart', disabled: false };
    return { label: '出发  →', action: 'noop', disabled: true };
  }

  function secondaryAction(v, pv) {
    var st = v.state;
    if (st.phase === 'PLAN') return { label: '原地结束', action: 'stop', disabled: !!v.modal };
    if (st.phase === 'BLOCKED') return { label: '保留全部旅行票', action: 'noop', disabled: true };
    if (st.phase === 'MOVING') {
      var dest = v.move ? (v.map.citiesById[v.move.to] ? v.map.citiesById[v.move.to].name : '') : '';
      return { label: '前往' + dest, action: 'noop', disabled: true };
    }
    if (st.phase === 'RESULT') return { label: '已结算', action: 'noop', disabled: true };
    if (st.phase === 'ROLL') return { label: '等待掷骰', action: 'noop', disabled: true };
    return null;
  }

  // ── 覆盖层 ──
  function renderOverlays(v, pv) {
    var st = v.state;
    var h = '';
    if (st.phase === 'CHOOSE_GO' && !v.modal) {
      h += '<section class="go-card" role="dialog" aria-modal="true" aria-label="GO 选色">';
      h += '<h2>掷到了 GO！</h2><p>选一张旅行票   ·   还要选 ' + pv.turn.pendingGo + ' 张</p><div class="go-colors">';
      COLORS.forEach(function (c) {
        h += '<button type="button" class="go-color" data-color="' + c + '" data-action="choose:' + c + '" style="background:' + COLOR_HEX[c] + ';color:' + COLOR_TEXT_ON[c] + '" aria-label="选择' + COLOR_ZH[c] + '票">' + COLOR_SYM[c] + ' ' + COLOR_ZH[c] + '</button>';
      });
      h += '</div><p class="go-note">选好后直接放入票夹</p></section>';
    }
    if (v.modal === 'arrival') {
      var s = st.lastSettlement;
      if (st.phase === 'WON' && st.winner) {
        h += '<div class="modal-layer" role="dialog" aria-modal="true" aria-label="赢得比赛"><div class="dialog won-dialog">';
        h += seatBadge(st.winner.seat, 'dlg-badge');
        h += '<h2 class="big">' + esc(st.winner.name) + '赢啦！</h2>';
        h += '<div class="dlg-sub">抵达个人终点  ·  ' + esc(mapCity(v, st.winner.cityId)) + '</div>';
        h += '<div class="dlg-line">原有 ' + (s ? s.oldPoints : 0) + ' 分   ＋   悬赏 ' + (s ? s.cardPoints : 0) + ' 分</div>';
        h += '<div class="dlg-total" style="color:' + seatColor(st.winner.seat) + '">共 ' + st.winner.finalPoints + ' 分</div>';
        h += '<div class="dlg-small">个人终点只用于判胜，额外得分为 0</div>';
        h += '<div class="dlg-btns"><button type="button" class="dlg-btn" data-action="restart">再来一局</button><button type="button" class="dlg-btn secondary" data-action="to-setup">回到设置</button></div>';
        h += '</div></div>';
      } else if (st.phase === 'DRAW') {
        h += '<div class="modal-layer" role="dialog" aria-modal="true" aria-label="本局无赢家"><div class="dialog draw-dialog">';
        h += '<h2 class="big">本局无赢家</h2><div class="dlg-sub">剩余悬赏分已不足让任何玩家达到 10 分</div>';
        h += '<div class="dlg-list">' + pv.players.map(function (p) { return '<div><b>' + esc(p.name) + '</b>：' + p.points + ' 分</div>'; }).join('') + '</div>';
        h += '<div class="dlg-btns"><button type="button" class="dlg-btn" data-action="restart">再来一局</button><button type="button" class="dlg-btn secondary" data-action="to-setup">回到设置</button></div>';
        h += '</div></div>';
      }
    }
    if (v.modal === 'handoff') {
      h += '<div class="modal-layer" role="dialog" aria-modal="true" aria-label="回合交接"><div class="dialog handoff-dialog">';
      h += seatBadge(pv.nextSeat, 'dlg-badge');
      h += '<h2 class="big">轮到' + esc(pv.nextName) + '</h2><div class="dlg-sub">请把设备交给 ' + pv.nextSeat + ' 号玩家</div>';
      h += '<div class="dlg-btns"><button type="button" class="dlg-btn" data-action="handoff-ready">准备好了</button></div>';
      h += '</div></div>';
    }
    if (v.modal === 'confirm-stop') {
      var total = pv.hand ? pv.hand.total : 0;
      var actualCity = pv.players[pv.activeIndex].cityName;
      h += '<div class="modal-layer" role="dialog" aria-modal="true" aria-label="确认原地结束"><div class="dialog confirm-dialog">';
      h += '<h2>放弃本次路线并原地结束？</h2><div class="dlg-sub">保留全部 ' + total + ' 张票，棋子留在' + esc(actualCity) + '。</div>';
      h += '<div class="dlg-btns"><button type="button" class="dlg-btn secondary" data-action="cancel-stop">继续规划</button><button type="button" class="dlg-btn warn" data-action="confirm-stop">原地结束</button></div>';
      h += '</div></div>';
    }
    if (v.modal === 'city' && v.cityCard) h += renderCityCard(v.cityCard, v.map);
    if (v.modal === 'reveal' && v.reveal) h += renderReveal(v, pv);
    return h;
  }

  function mapCity(v, id) { return v.map.citiesById[id] ? v.map.citiesById[id].name : id; }

  function renderCityCard(card, map) {
    var story = card.story || {};
    var h = '<div class="modal-layer" role="dialog" aria-modal="true" aria-label="' + esc(card.name) + ' 城市介绍"><div class="city-card" id="cityCard">';
    h += '<div class="city-head"><h2>' + esc(card.name) + '</h2><small>城市发现 · ' + esc(map.name) + '</small><button type="button" class="city-close" data-action="close-city" aria-label="关闭城市介绍">×</button></div>';
    h += '<div class="city-body">';
    if (story.title || story.nickname) h += '<div class="city-row"><b>游戏称号</b><span>' + esc(story.title || story.nickname) + '</span></div>';
    if (story.area) h += '<div class="city-row"><b>行政区 / 区域</b><span>' + esc(story.area) + '</span></div>';
    if (story.location) h += '<div class="city-row"><b>地理位置</b><span>' + esc(story.location) + '</span></div>';
    if (story.customs) h += '<div class="city-row"><b>风土人情</b><span>' + esc(story.customs) + '</span></div>';
    if (story.products) h += '<div class="city-row"><b>地方特产</b><span>' + esc(story.products) + '</span></div>';
    h += '<div class="city-row"><b>悬赏分值</b><span>' + (card.isStart ? '出发点，不发悬赏卡' : ('+' + card.points + ' 分')) + '</span></div>';
    if (card.neighbors && card.neighbors.length) {
      h += '<div class="city-row"><b>相邻路线</b><span>' + card.neighbors.map(function (n) { return COLOR_SYM[n.color] + COLOR_ZH[n.color] + ' → ' + esc(n.name); }).join('，') + '</span></div>';
    }
    if (story.body) h += '<p class="city-story">' + esc(story.body) + '</p>';
    if (!card.story || (!story.body && !story.title && !story.area)) {
      h += '<div class="city-empty">这座城市的故事资料尚未提供（当前地图包未包含故事内容）。可以先在地图上找到它的位置，比较相邻的路线与分值。</div>';
    }
    if (story.source) h += '<div class="city-row"><b>资料来源</b><span>' + esc(story.source) + '</span></div>';
    h += '</div><div class="city-foot"><button type="button" data-action="close-city">回到地图</button></div></div></div>';
    return h;
  }

  function renderReveal(v, pv) {
    var r = v.reveal;
    var phase = r.phase;
    var nowT = Date.now();
    var elapsed = phase === 'idle' ? 0 : (nowT - r.startedAt);
    var remainS = Math.max(1, Math.ceil(Math.max(0, 2000 - elapsed) / 1000));
    var warnText = phase === 'idle' ? '请其他玩家先移开视线' : phase === 'holding' ? '请其他玩家回避，暂时不要看屏幕' : '请其他玩家继续回避 · 松手立即隐藏';
    var holdLabel = phase === 'idle' ? '按住查看' : phase === 'holding' ? ('请回避 · ' + remainS + ' 秒') : '松手隐藏';
    var secret;
    if (phase === 'shown' && v.revealGoalData) {
      secret = '<div class="reveal-secret" id="revealSecret">我的终点 · ' + esc(v.revealGoalData.cityName) + '<small>松手立即隐藏 · 最多显示 3 秒</small></div>';
    } else if (phase === 'holding') {
      secret = '<div class="reveal-secret masked" id="revealSecret">请继续按住 · 还需 ' + remainS + ' 秒</div>';
    } else {
      secret = '<div class="reveal-secret masked" id="revealSecret">按住下方按钮查看</div>';
    }
    var h = '<div class="reveal-layer" id="revealLayer" role="dialog" aria-modal="true" aria-label="查看个人终点（保密画面）"><div class="reveal-card">';
    h += '<h2>轮到' + esc(r.name) + '查看个人终点</h2>';
    h += '<div class="warn-line" id="revealWarn">' + esc(warnText) + '</div>';
    h += secret;
    h += '<button type="button" class="reveal-hold' + (phase === 'holding' ? ' holding' : '') + '" id="revealHold" data-action="reveal-hold" aria-label="按住查看，满 2 秒显示个人终点">' + esc(holdLabel) + '</button>';
    h += '<p class="reveal-note">请其他玩家配合回避 · 满 2 秒才显示 · 松手或切到后台立即隐藏</p>';
    h += '<button type="button" class="reveal-close" data-action="close-reveal">看好了，回到地图</button>';
    h += '</div></div>';
    return h;
  }

  // ───────────── 事件：点击 ─────────────

  function onAppClick(e) {
    var t = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!t || t.disabled) return;
    var action = t.getAttribute('data-action');
    if (!action || action === 'noop') return;
    if (e.detail === 0) pendingFocusAction = action;
    handleAction(action, t, e);
  }

  /** 设置页“开始旅行”实际开新局（评审扩展可注入固定随机源/固定手票）。 */
  function startNewGameFromSetup() {
    var p3 = plugin();
    activeRng = null;
    var f = (p3 && typeof p3.rngFactory === 'function') ? p3.rngFactory() : null;
    if (f) { activeRng = (typeof f === 'function') ? f() : f; if (typeof activeRng === 'function') activeRng = activeRng(); }
    if (activeRng) activeRng.__mapId = ctrl.view.mapId;
    var r = ctrl.newGame({ rng: activeRng || undefined });
    if (r.ok) {
      resumeDismissed = false;
      if (f && typeof p3.afterStart === 'function') p3.afterStart(ctrl);
    }
    render();
  }

  /** 系统是否开启“减弱动态效果”（U05.3：启用时出发后直接到结算）。 */
  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return false; }
  }

  function handleAction(action, t, e) {
    var parts = action.split(':');
    var verb = parts[0], arg = parts[1];
    var v = ctrl.view;
    switch (verb) {
      case 'set-count': ctrl.setSetup({ count: Number(arg) }); render(); break;
      case 'set-mode': ctrl.setSetup({ mode: arg }); render(); break;
      case 'start-game': {
        // 存在上一局记录且未选择“新开一局”时，先二次确认（U01：新局覆盖旧局需确认）
        if (v.resume && v.resume.available && !resumeDismissed) { pendingOverwrite = true; render(); break; }
        startNewGameFromSetup();
        break;
      }
      case 'overwrite-cancel': pendingOverwrite = false; render(); break;
      case 'overwrite-confirm': pendingOverwrite = false; resumeDismissed = false; startNewGameFromSetup(); break;
      case 'continue-save': ctrl.continueSaved(); resumeDismissed = false; render(); break;
      case 'dismiss-resume': resumeDismissed = true; render(); break;
      case 'roll': ctrl.roll(); render(); break;
      case 'pick': ctrl.pickColor(arg); render(); break;
      case 'choose': ctrl.chooseColor(arg); render(); break;
      case 'undo': ctrl.undo(); render(); break;
      case 'clear': ctrl.clearPlan(); render(); break;
      case 'hint': ctrl.cycleHint(); render(); break;
      case 'depart': {
        var d = ctrl.depart();
        if (d.ok) {
          if (prefersReducedMotion()) { ctrl.skipAnimation(); render(); break; }
          startAnimationLoop();
        }
        render();
        break;
      }
      case 'stop': ctrl.requestStop(); render(); break;
      case 'confirm-stop': ctrl.confirmStop(); render(); break;
      case 'cancel-stop': ctrl.cancelModal(); render(); break;
      case 'skip': stopAnimationLoop(); ctrl.skipAnimation(); render(); break;
      case 'next': ctrl.nextPlayer(); render(); break;
      case 'handoff-ready': ctrl.closeHandoff(); render(); break;
      case 'restart': {
        resumeDismissed = false;
        activeRng = null;
        var p4 = plugin();
        var f4 = (p4 && typeof p4.rngFactory === 'function') ? p4.rngFactory() : null;
        if (f4) { activeRng = (typeof f4 === 'function') ? f4() : f4; if (typeof activeRng === 'function') activeRng = activeRng(); }
        if (activeRng) activeRng.__mapId = ctrl.view.mapId;
        ctrl.restart({ rng: activeRng || undefined });
        render();
        break;
      }
      case 'to-setup': ctrl.backToSetup(); render(); break;
      case 'offer':
        ctrl.setFocusOffer(arg);
        if (ctrl.view.focusCityId === arg) focusOnCity(arg);
        render();
        break;
      case 'locate': toggleLocate(Number(arg)); render(); break;
      case 'map-zoom-in': zoomMapBy(1.25); break;
      case 'map-zoom-out': zoomMapBy(0.8); break;
      case 'map-reset': resetMapView(); break;
      case 'open-reveal': revealHold.active = false; ctrl.openReveal(); render(); break;
      case 'close-reveal': revealHold.active = false; ctrl.closeReveal(); render(); break;
      case 'reveal-hold': break; // 由 pointer / key 事件驱动
      case 'close-city': ctrl.closeCity(); render(); break;
      default: break;
    }
  }

  function onAppInput(e) {
    var t = e.target;
    if (t && t.classList && t.classList.contains('name-input')) {
      ctrl.setSetup({ nameIndex: Number(t.getAttribute('data-name-index')), name: t.value });
    }
  }

  function onAppKeyDown(e) {
    if (e.target && e.target.id === 'revealHold' && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      if (!e.repeat) startRevealHold();
    }
  }
  function onAppKeyUp(e) {
    if (e.target && e.target.id === 'revealHold' && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      endRevealHold();
    }
  }

  // ───────────── 地图交互：平移/缩放/点击城市 ─────────────

  function svgSize() {
    var svg = $('mapSvg');
    if (!svg) return { w: 1, h: 1 };
    return { w: svg.clientWidth || 1, h: svg.clientHeight || 1 };
  }
  function mapViewBox() {
    var m = ctrl.view.map;
    return (m && m.viewBox) ? m.viewBox : [0, 0, 1000, 700];
  }
  function fitMap() {
    var s = svgSize(); var vb = mapViewBox();
    var sc = Math.min(s.w / vb[2], s.h / vb[3]) * 0.96;
    mapT.scale = sc;
    mapT.tx = (s.w - vb[2] * sc) / 2 - vb[0] * sc;
    mapT.ty = (s.h - vb[3] * sc) / 2 - vb[1] * sc;
    mapT.fit = { scale: sc, tx: mapT.tx, ty: mapT.ty };
    mapT.fitted = true;
    mapT.mapId = ctrl.view.map.mapId;
    applyViewportTransform();
  }
  function applyViewportTransform() {
    var vp = $('mapViewport');
    if (!vp) return;
    vp.setAttribute('transform', 'translate(' + mapT.tx.toFixed(2) + ' ' + mapT.ty.toFixed(2) + ') scale(' + mapT.scale.toFixed(4) + ')');
  }
  function fitScale() { return mapT.fit ? mapT.fit.scale : mapT.scale; }
  function zoomMapAt(factor, px, py) {
    if (!mapT.fitted) fitMap();
    var fs = fitScale();
    var ns = Math.max(fs * 0.85, Math.min(fs * 4, mapT.scale * factor));
    var k = ns / mapT.scale;
    mapT.tx = px - (px - mapT.tx) * k;
    mapT.ty = py - (py - mapT.ty) * k;
    mapT.scale = ns;
    clampMapT();
    applyViewportTransform();
  }
  function clampMapT() {
    var s = svgSize(); var vb = mapViewBox();
    var w = vb[2] * mapT.scale, h = vb[3] * mapT.scale;
    var minTx = s.w - w * 0.35, maxTx = s.w * 0.35;
    var minTy = s.h - h * 0.35, maxTy = s.h * 0.35;
    if (w < s.w) { var c1 = (s.w - w) / 2; minTx = Math.min(minTx, c1); maxTx = Math.max(maxTx, c1); }
    if (h < s.h) { var c2 = (s.h - h) / 2; minTy = Math.min(minTy, c2); maxTy = Math.max(maxTy, c2); }
    mapT.tx = Math.max(minTx, Math.min(maxTx, mapT.tx));
    mapT.ty = Math.max(minTy, Math.min(maxTy, mapT.ty));
  }
  function zoomMapBy(f) {
    if (!mapT.fitted) fitMap();
    var s = svgSize();
    zoomMapAt(f, s.w / 2, s.h / 2);
  }
  function resetMapView() { fitMap(); }
  function focusOnCity(cityId, factor) {
    var m = ctrl.view.map; if (!m) return;
    var c = m.citiesById[cityId]; if (!c || !c.position) return;
    if (!mapT.fitted) fitMap();
    var s = svgSize();
    var fs = fitScale();
    mapT.scale = Math.min(fs * 4, Math.max(mapT.scale, fs * (factor || 1.35)));
    mapT.tx = s.w / 2 - c.position[0] * mapT.scale;
    mapT.ty = s.h / 2 - c.position[1] * mapT.scale;
    clampMapT();
    applyViewportTransform();
  }
  function toggleLocate(playerIndex) {
    var v = ctrl.view, pv = v.publicView; if (!pv) return;
    var p = pv.players[playerIndex]; if (!p) return;
    if (v.locatedPlayer === playerIndex) {
      v.locatedPlayer = null;
      if (locateState.prev) { mapT.scale = locateState.prev.scale; mapT.tx = locateState.prev.tx; mapT.ty = locateState.prev.ty; locateState.prev = null; applyViewportTransform(); }
      return;
    }
    if (!mapT.fitted) fitMap();
    if (!locateState.prev) locateState.prev = { scale: mapT.scale, tx: mapT.tx, ty: mapT.ty };
    v.locatedPlayer = playerIndex;
    focusOnCity(p.cityId, 1.25);
  }

  function toSvgLocal(e) {
    var svg = $('mapSvg');
    if (!svg) return { x: 0, y: 0 };
    var r = svg.getBoundingClientRect();
    return { x: (e.clientX - r.left) / (stageScale || 1), y: (e.clientY - r.top) / (stageScale || 1) };
  }
  function dist(a, b) { var dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); }

  function mountMapSvg() {
    var host = $('mapSvgHost');
    if (!host) return;
    host.innerHTML = buildMapHtml(ctrl.view, ctrl.view.publicView, ctrl.view.diagram);
    var svg = $('mapSvg');
    if (!svg) return;
    if (mapT.mapId !== ctrl.view.map.mapId) { mapT.fitted = false; mapT.mapId = ctrl.view.map.mapId; }
    if (!mapT.fitted) fitMap();
    else applyViewportTransform();
    mapPointers.clear();
    mapClickCity = null;
    svg.addEventListener('pointerdown', onMapPointerDown);
    svg.addEventListener('pointermove', onMapPointerMove);
    svg.addEventListener('pointerup', onMapPointerUp);
    svg.addEventListener('pointercancel', onMapPointerUp);
    svg.addEventListener('wheel', onMapWheel, { passive: false });
    svg.addEventListener('click', onMapClick);
    svg.addEventListener('dblclick', function (e) { e.preventDefault(); });
  }

  function onMapWheel(e) {
    e.preventDefault();
    var p = toSvgLocal(e);
    var factor = (e.ctrlKey || e.metaKey) ? Math.exp(-e.deltaY * 0.01) : (e.deltaY < 0 ? 1.12 : 1 / 1.12);
    zoomMapAt(factor, p.x, p.y);
  }
  function onMapPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var svg = $('mapSvg');
    var p = toSvgLocal(e);
    mapPointers.set(e.pointerId, p);
    try { if (svg && svg.setPointerCapture) svg.setPointerCapture(e.pointerId); } catch (err) {}
    if (mapPointers.size === 1) {
      mapClickCity = (e.target && e.target.closest) ? e.target.closest('[data-city]') : null;
      mapClickCityAt = Date.now();
      mapDrag = { startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, moved: false };
      mapMoved = false;
    } else if (mapPointers.size === 2) {
      var pts = []; mapPointers.forEach(function (pt) { pts.push(pt); });
      mapGestureDist = dist(pts[0], pts[1]) || 1;
      mapDrag = null; mapMoved = true; mapClickCity = null;
    }
  }
  function onMapPointerMove(e) {
    if (!mapPointers.has(e.pointerId)) return;
    var p = toSvgLocal(e);
    mapPointers.set(e.pointerId, p);
    if (mapPointers.size >= 2) {
      var pts = []; mapPointers.forEach(function (pt) { pts.push(pt); });
      var d = dist(pts[0], pts[1]) || 1;
      if (mapGestureDist > 0) zoomMapAt(d / mapGestureDist, (pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
      mapGestureDist = d;
      mapMoved = true;
      return;
    }
    if (!mapDrag) return;
    var dx = p.x - mapDrag.lastX, dy = p.y - mapDrag.lastY;
    if (!mapDrag.moved && Math.hypot(p.x - mapDrag.startX, p.y - mapDrag.startY) > 7) {
      mapDrag.moved = true; mapMoved = true;
      var svg = $('mapSvg'); if (svg) svg.classList.add('dragging');
    }
    if (mapDrag.moved) {
      mapT.tx += dx; mapT.ty += dy;
      clampMapT();
      applyViewportTransform();
    }
    mapDrag.lastX = p.x; mapDrag.lastY = p.y;
  }
  function onMapPointerUp(e) {
    var svg = $('mapSvg');
    var wasDrag = mapDrag && mapDrag.moved;
    mapPointers.delete(e.pointerId);
    try { if (svg && svg.releasePointerCapture) svg.releasePointerCapture(e.pointerId); } catch (err) {}
    if (mapPointers.size < 2) mapGestureDist = 0;
    if (mapPointers.size === 0) {
      if (wasDrag) { suppressClickUntil = Date.now() + 250; mapClickCity = null; }
      mapDrag = null;
      if (svg) svg.classList.remove('dragging');
    }
  }
  function onMapClick(e) {
    if (Date.now() < suppressClickUntil || mapMoved) { mapMoved = false; mapClickCity = null; return; }
    // 正常情况 e.target 带 data-city；setPointerCapture 生效时 click 被重定向到 svg，退回按下时的命中元素（须为同一次按压）。
    var el = (e.target && e.target.closest) ? e.target.closest('[data-city]') : null;
    if (!el && mapClickCity && Date.now() - mapClickCityAt < 1500) el = mapClickCity;
    mapClickCity = null;
    if (!el) return;
    var card = ctrl.openCity(el.getAttribute('data-city'));
    if (card) { revealHold.active = false; render(); }
  }

  // ───────────── 轮流查看按住事件 ─────────────

  function bindRevealEvents() {
    var btn = $('revealHold');
    if (!btn) { revealHold.active = false; return; }
    btn.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      try { btn.setPointerCapture(e.pointerId); } catch (err) {}
      startRevealHold();
    });
    btn.addEventListener('pointerup', endRevealHold);
    btn.addEventListener('pointercancel', endRevealHold);
    btn.addEventListener('lostpointercapture', endRevealHold);
    btn.addEventListener('pointerleave', endRevealHold);
    btn.addEventListener('pointermove', function (e) {
      if (!revealHold.active) return;
      var r = btn.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) endRevealHold();
    });
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    btn.addEventListener('blur', endRevealHold);
  }

  function startRevealHold() {
    if (revealHold.active) return;
    var v = ctrl.view;
    if (v.modal !== 'reveal') return;
    revealHold.active = true;
    var r = ctrl.revealPressStart();
    if (!r.ok) { revealHold.active = false; return; }
    ensureRevealTimer(true);
    ctrl.revealTick();
    updateRevealDom();
  }
  function endRevealHold() {
    if (!revealHold.active) return;
    revealHold.active = false;
    ctrl.revealRelease();
    updateRevealDom();
  }

  function ensureRevealTimer(on) {
    if (on) {
      if (revealTimer) return;
      revealTimer = setInterval(function () {
        var v = ctrl.view;
        if (v.modal !== 'reveal' || !v.reveal) { stopRevealTimer(); return; }
        ctrl.revealTick();
        updateRevealDom();
      }, 100);
    } else stopRevealTimer();
  }
  function stopRevealTimer() { if (revealTimer) { clearInterval(revealTimer); revealTimer = null; } }

  // 只更新遮罩内部文案/按钮，不重建页面（不打断指针捕获）
  function updateRevealDom() {
    var v = ctrl.view;
    var layer = $('revealLayer');
    if (!layer || v.modal !== 'reveal' || !v.reveal) return;
    var r = v.reveal;
    var phase = r.phase;
    var elapsed = phase === 'idle' ? 0 : (Date.now() - r.startedAt);
    var remainS = Math.max(1, Math.ceil(Math.max(0, 2000 - elapsed) / 1000));
    var warn = $('revealWarn'), secret = $('revealSecret'), hold = $('revealHold');
    if (warn) warn.textContent = phase === 'idle' ? '请其他玩家先移开视线' : phase === 'holding' ? '请其他玩家回避，暂时不要看屏幕' : '请其他玩家继续回避 · 松手立即隐藏';
    if (secret) {
      if (phase === 'shown' && v.revealGoalData) {
        secret.classList.remove('masked');
        secret.textContent = '我的终点 · ' + v.revealGoalData.cityName;
        var sm = document.createElement('small');
        sm.textContent = '松手立即隐藏 · 最多显示 3 秒';
        secret.appendChild(sm);
      } else if (phase === 'holding') {
        secret.classList.add('masked');
        secret.textContent = '请继续按住 · 还需 ' + remainS + ' 秒';
      } else {
        secret.classList.add('masked');
        secret.textContent = '按住下方按钮查看';
      }
    }
    if (hold) {
      hold.classList.toggle('holding', phase === 'holding');
      hold.textContent = phase === 'idle' ? '按住查看' : phase === 'holding' ? ('请回避 · ' + remainS + ' 秒') : '松手隐藏';
    }
    // 安全性：如果数据已清除但 DOM 仍显示城市名，强制隐藏
    if ((phase !== 'shown' || !v.revealGoalData) && secret && secret.textContent.indexOf('我的终点') !== -1) {
      secret.textContent = '按住下方按钮查看';
      secret.classList.add('masked');
    }
  }

  // ───────────── 移动动画循环 ─────────────

  function startAnimationLoop() {
    if (rafHandle) return;
    if (typeof window.requestAnimationFrame !== 'function') return;
    lastRafTs = 0;
    rafHandle = window.requestAnimationFrame(animFrame);
  }
  function stopAnimationLoop() {
    if (rafHandle && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(rafHandle);
    rafHandle = null;
  }
  function animFrame(ts) {
    rafHandle = null;
    var v = ctrl.view;
    if (!v.move || v.move.done || v.state.phase !== 'MOVING') return;
    var dt = lastRafTs ? Math.min(100, ts - lastRafTs) : 16;
    lastRafTs = ts;
    ctrl.tick(dt);
    updateMapSvgOnly();
    updateDockDuringMove();
    if (v.move && !v.move.done) rafHandle = window.requestAnimationFrame(animFrame);
    else render();
  }
  function updateMapSvgOnly() {
    var host = $('mapSvgHost');
    if (!host) return;
    var v = ctrl.view;
    host.innerHTML = buildMapHtml(v, v.publicView, v.diagram);
    applyViewportTransform();
    var svg = $('mapSvg');
    if (svg) svg.addEventListener('click', onMapClick);
  }
  function updateDockDuringMove() {
    var v = ctrl.view;
    if (!v.state || v.state.phase !== 'MOVING') return;
    var tipEl = els.app.querySelector('.tip');
    if (tipEl) tipEl.textContent = tipInfo(v, v.publicView).text;
    var top = els.app.querySelector('.planner-top');
    var used = v.state.lastSettlement && v.state.lastSettlement.usedColors ? v.state.lastSettlement.usedColors.length : 0;
    if (top) top.innerHTML = '<span>已用 ' + used + ' 张</span><small>共 ' + used + ' 段</small>';
    var chips = els.app.querySelector('.chips');
    if (chips && v.state.lastSettlement) {
      chips.innerHTML = (v.state.lastSettlement.usedColors || []).map(function (c, i) {
        return '<span class="chip" data-color="' + c + '" style="background:' + COLOR_HEX[c] + ';color:' + COLOR_TEXT_ON[c] + '">' + (i + 1) + ' ' + COLOR_ZH[c] + '</span>';
      }).join('');
    }
  }

  // ───────────── PWA（仅 release-pwa 构建启用）：离线就绪提示 ─────────────

  function checkPwaReady() {
    if (!window.MFJ_PWA || !('serviceWorker' in navigator)) return;
    try {
      navigator.serviceWorker.ready.then(function () {
        window.dispatchEvent(new CustomEvent('mfj:pwa-ready'));
        var box = document.getElementById('offlineReady');
        if (box) box.hidden = false;
      }).catch(function () {});
    } catch (e) { /* 非安全上下文：降级为普通网页 */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.MFJ_UI = {
    handleAction: handleAction,
    zoomMapAt: zoomMapAt,
    zoomMapBy: zoomMapBy,
    resetMapView: resetMapView,
    focusOnCity: focusOnCity,
    render: render,
    mapState: function () { return { scale: mapT.scale, tx: mapT.tx, ty: mapT.ty, fitted: mapT.fitted, device: device, stageScale: stageScale }; }
  };
})();
