/*
 * MyFirstJourney v1.2 — 浏览器界面绑定（DOM）
 *
 * 只做三件事：把 controller.view 渲染为 HTML/SVG；把用户操作转成 controller 调用；
 * 处理布局档位（M 1440×900 / H 1180×820 / P 768×1024）、地图平移缩放、计时器。
 * 所有规则判定都在 engine / controller 中，本文件不含规则分支。
 * 可选的扩展脚本通过 window.MFJ_UI_PLUGIN 挂钩；不加载扩展脚本时本文件独立工作。
 *
 * 本版（家长试玩修复批次）要点：
 *   - 离线条状中国底图（由地图包 backdrop 数据驱动），与节点/路线/棋子共用 #mapViewport 单一变换
 *   - 两颗骰子同掷：内联 SVG 骰子 + CSS/JS 离线滚动落地动画（rAF 驱动 controller.tickDice），播完才同时显示结果
 *   - 三档地图细节（全局/区域/近景）：按缩放比 + 阈值缓冲换档；标签避让；近景地标按视口按需创建（城市 Logo 来自 city-logos 清单；缺失时用 fallback 图标 + 完整城市名）
 *   - 地图手势：鼠标/单指拖动平移、滚轮平移（Ctrl/⌘+滚轮或触控板捏合缩放）、双指捏合以两指中点为锚点缩放并跟随中点平移
 *   - 结束本局：常驻入口 + 二次确认 → 终局面板（赢家/名次/总分/个人目标判定；个人目标 0 分；保留存档）
 *   - 2K/4K 与 Retina：矢量 SVG + CSS 缩放，舞台可放大到 >1；devicePixelRatio 感知（仅用于把 SVG 像素分辨率贴近物理像素与测量）
 *
 * 所有来自地图包/玩家昵称/存档的文本都经 esc() 转义后写入 HTML，绝不作为 HTML 解释。
 */
(function () {
  'use strict';

  var MFJ = window.MFJ;
  var VERSION = (MFJ.version && MFJ.version.VERSION) || '0';
  var BUILD = (MFJ.version && MFJ.version.BUILD) || 'dev';
  var RULES_VERSION = (MFJ.version && MFJ.version.RULES_VERSION) || '1.2';
  var LOD = MFJ.lod;
  var RG = MFJ.routeGeometry;
  var CL = MFJ.cityLogos;      // 城市 Logo 登记（artId -> 正式 SVG；见 src/ui/city-logos.js）
  // 折线点串（地图坐标）；路线只画 polyline，必须 fill="none"
  function polyPts(P) { return P.map(function (p) { return p[0] + ',' + p[1]; }).join(' '); }
  // 按行进方向取一段的显示折线（from→to 的几何不存在时退回直线）
  function segPath(d, fromId, toId, ca, cb) {
    return (d.edgeGeom && d.edgeGeom[fromId + '\u0000' + toId]) || [[ca.x, ca.y], [cb.x, cb.y]];
  }
  var COLORS = ['red', 'blue', 'yellow', 'purple', 'green'];
  var COLOR_HEX = { red: '#C44D41', blue: '#246BA9', yellow: '#F5C13E', purple: '#794B96', green: '#208263' };
  var COLOR_TEXT_ON = { red: '#fff', blue: '#fff', yellow: '#513615', purple: '#fff', green: '#fff' };
  var COLOR_SYM = { red: '◆', blue: '●', yellow: '★', purple: '■', green: '▲' };
  var COLOR_ZH = { red: '红', blue: '蓝', yellow: '黄', purple: '紫', green: '绿' };
  var DIE_DOTS = {
    1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]],
    4: [[-1, -1], [1, -1], [-1, 1], [1, 1]], 5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]],
    6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]]
  };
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
  var mapGestureEndAt = 0;       // 最近一次拖动/双指手势的结束时刻（仅用于判定其后 250ms 内的“人为结束”click 不属于点城）
  var mapClickAt = 0;            // 最近一次地图内按下（pointerdown）的时间：没有对应按下的 click 不当成点城
  var mapMoved = false;
  var mapGesture = null; // { dist, midX, midY }
  // pointerdown 命中的 [data-city] 元素：setPointerCapture 后 pointerup/click 的 target 会变成 svg，
  // 记录按下时的命中（含时间，仅用于紧随其后的 click），供 onMapClick 兜底识别城市（D-1：鼠标单击城市标签/圆点打不开地理卡）。
  var mapClickCity = null;
  var mapClickCityAt = 0;
  var revealHold = { active: false };
  var rafHandle = null;
  var lastRafTs = 0;
  var diceRaf = null;
  var lastDiceTs = 0;
  var revealTimer = null;
  var resumeDismissed = false;
  var pendingFocusAction = null;
  var locateState = { seat: null, prev: null };
  var activeRng = null; // 可选扩展提供的固定随机源（同一局内持续使用，重开时重建）
  var pendingOverwrite = false; // 设置页：存在上一局记录时点“开始旅行”先弹覆盖确认
  var pendingEndGame = false;   // 常驻“结束本局”二次确认
  var lodLevel = 'global';      // 当前三档档位（全局/区域/近景），由 controller.setMapView 同步
  var landmarkCache = {};       // 近景地标（按需创建）：artId -> { asset | fallbackHref | name } —— 只保存已解码的本地资源
  var imgDecode = {};           // artId -> 'pending' | 'ok' | 'fail'（按需解码状态）
  var mapViewportSnapshot = null;
  var lastStageScaleApplied = 0;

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
  function dpr() { return Math.max(1, Math.min(4, window.devicePixelRatio || 1)); }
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
    // 舞台等比适配窗口：小窗口缩小，大窗口（2K/4K）放大到填满可用区域（矢量重绘，不放大位图）
    var w = window.innerWidth, h = window.innerHeight;
    var dw = DEVICES[device][0], dh = DEVICES[device][1];
    stageScale = Math.min(w / dw, h / dh);
    lastStageScaleApplied = stageScale;
    els.stage.style.transform = 'scale(' + stageScale + ')';
    // 让 SVG 的像素解析度贴近物理像素（Retina / 2K / 4K 下线条与文字更锐利）
    var svg = $('mapSvg');
    if (svg) svg.setAttribute('data-dpr', String(dpr()));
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
    if (document.activeElement && document.activeElement !== document.body && !document.activeElement.closest('.modal-layer')) {
      // 输入中（设置页昵称）保留焦点，稍后重绘时恢复
    }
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
    syncDiceLoop();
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
    if (typeof LOD === 'undefined' || !LOD) LOD = window.MFJ && window.MFJ.lod;
    mountMapSvg();
    bindRevealEvents();
    if (v.modal === 'reveal') ensureRevealTimer(true);
    else stopRevealTimer();
    if (pendingFocusAction) {
      var sel = els.app.querySelector('[data-action="' + pendingFocusAction + '"]');
      pendingFocusAction = null;
      if (sel && !sel.disabled) { try { sel.focus(); } catch (e) {} }
    }
  }

  function statusText(v) {
    var pv = v.publicView;
    if (!pv) return '';
    var parts = [v.roundLabel];
    if (v.modal === 'arrival' && v.toast) parts.push(v.toast.text);
    if (v.modal === 'handoff') parts.push('轮到' + pv.nextName + '，请把设备交给 ' + pv.nextSeat + ' 号玩家');
    if (v.modal === 'confirm-stop') parts.push('放弃本次路线并原地结束？');
    if (v.modal === 'confirm-end') parts.push('确定现在结束本局吗？');
    if (v.modal === 'ended') parts.push('本局已结束');
    if (v.modal === 'reveal') parts.push('正在查看个人终点（秘密画面）');
    if (v.diceRoll && !v.diceRoll.revealed) parts.push('骰子滚动中');
    if (pv.phase === 'CHOOSE_GO') parts.push('掷到了 GO，还要选 ' + pv.turn.pendingGo + ' 张');
    if (pv.phase === 'ROLL') parts.push('等待掷骰');
    if (pv.phase === 'BLOCKED') parts.push(v.blockCaption);
    if (v.hint && v.hintLevel > 0) parts.push(v.hint.text || '');
    if (v.message && !(v.hint && v.hintLevel > 0 && v.message === v.hint.text)) parts.push(v.message);
    if (pv.phase === 'WON' && pv.winner) parts.push(pv.winner.name + '赢啦，共 ' + pv.winner.finalPoints + ' 分');
    if (pv.phase === 'DRAW') parts.push('本局无赢家');
    return parts.join('。');
  }

  // 城市图形（统一入口，数据驱动）：有正式 city-Cxx.svg 用它；否则 fallback-map-pin 图标，showName 时附完整城市名。
  // 绝不使用首字、单字或 ID 占位。
  function cityArtHtml(artId, name, showName) {
    var logo = (CL && artId) ? CL.resolve(artId) : null;
    if (logo) return '<img class="art-img" src="' + esc(logo.href) + '" alt="' + esc(name || '') + ' 城市标识"/>';
    var pin = CL ? CL.fallback() : null;
    var img = pin ? '<img class="art-pin" src="' + esc(pin.href) + '" alt=""/>' : '';
    if (!showName) return img;
    return '<span class="art-fallback">' + img + '<span class="art-name">' + esc(name || '') + '</span></span>';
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
      var flags = [];
      pv.players.forEach(function (p) { if (p.earnedCardIds.indexOf(o.cityId) !== -1) flags.push(p.seat); });
      h += '<button type="button" class="offer' + (v.focusCityId === o.cityId ? ' focus' : '') + '" data-slot="' + i + '" data-action="offer:' + esc(o.cityId) + '" aria-pressed="' + (v.focusCityId === o.cityId) + '" aria-label="悬赏：' + esc(o.name) + '，' + o.points + ' 分，点击定位地图">';
      h += '<span class="offer-art" aria-hidden="true">' + cityArtHtml(card ? card.artId : null, o.name, true) + '</span>';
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
      h += '<div class="map-banner" id="mapBanner" role="status"><span class="banner-art" aria-hidden="true">' + cityArtHtml(artIdOf(v, v.toast.cityId), v.toast.cityName, false) + '</span>' + esc(v.toast.text) + '</div>';
    }
    if (v.locatedPlayer !== null && v.locatedPlayer !== undefined) {
      var lp = pv.players[v.locatedPlayer];
      h += '<div class="map-locate-note" role="status">正在看 ' + (lp ? esc(lp.name) : '') + ' · 再点返回</div>';
    }
    h += '<div class="map-caption">' + esc(map.name) + '<span class="lod-chip" id="lodChip" data-level="' + esc(lodLevel) + '">' + (LOD ? LOD.LEVEL_ZH[lodLevel] : '全局') + '档</span></div>';
    h += '<div class="map-tools" role="group" aria-label="地图缩放">';
    h += '<button type="button" data-action="map-zoom-out" aria-label="缩小地图">−</button>';
    h += '<button type="button" data-action="map-reset" aria-label="复位地图">◎</button>';
    h += '<button type="button" data-action="map-zoom-in" aria-label="放大地图">＋</button>';
    h += '</div>';
    h += '</section>';
    return h;
  }

  // ── 地图 SVG 构建（单视口变换：底图/路线/节点/标签/地标/棋子/规划线全部位于 #mapViewport 内） ──

  var mapRefreshScheduled = false;
  /**
   * 仅在缩放/平移/换档后重建地图 SVG（不重绘整个界面，不打断 dock 上的指针）。
   * 几何换算仍用地图坐标；标签避让使用「屏幕 CSS 像素」下的大小，保证三档与不同缩放下可读。
   */
  function scheduleMapRefresh() {
    if (mapRefreshScheduled) return;
    mapRefreshScheduled = true;
    // 同步重建：手势/动画的每一帧都要保证底图与节点同一变换（避免错帧）
    mapRefreshScheduled = false;
    refreshMapOnly();
  }
  /**
   * 就地刷新地图内容：保留现有 <svg> 元素（及其指针捕获与事件监听），只替换内部图层。
   * 若每次平移/缩放都重建 <svg>，指针捕获会随旧节点丢失：拖到地图外松手收不到 pointerup，
   * 下一次点击会被当成上一次拖动的延续（平移跳动且不开城市卡）。
   */
  function updateMapSvgInPlace(svg, html) {
    var tmp = document.createElement('div');
    tmp.innerHTML = html;
    var fresh = tmp.firstElementChild;
    if (!fresh) return false;
    var dragging = svg.classList && svg.classList.contains('dragging');
    for (var i = 0; i < fresh.attributes.length; i++) {
      var at = fresh.attributes[i];
      if (at.name !== 'id') svg.setAttribute(at.name, at.value);
    }
    svg.innerHTML = fresh.innerHTML;
    if (dragging && svg.classList) svg.classList.add('dragging');
    return true;
  }
  function refreshMapOnly() {
    var host = $('mapSvgHost');
    if (!host || !ctrl || !ctrl.view || !ctrl.view.state || !ctrl.view.publicView) return;
    var v = ctrl.view;
    var html = buildMapHtml(v, v.publicView, v.diagram);
    var svg = $('mapSvg');
    if (svg && svg.parentNode === host && updateMapSvgInPlace(svg, html)) {
      // 地标资源按需解码失败时落回占位（有正式资源时）
      var imgs = svg.querySelectorAll('.landmark image');
      for (var i = 0; i < imgs.length; i++) {
        (function (img) {
          img.addEventListener('error', function () { img.style.display = 'none'; });
          img.addEventListener('load', function () { img.setAttribute('data-loaded', '1'); });
        })(imgs[i]);
      }
    } else {
      host.innerHTML = html;
      bindMapEvents();
    }
    applyViewportTransform();
  }

  function labelGeom(c, zoom, dense) {
    var fs = c.isOffer ? 17 : 17;
    var w = 22 + c.name.length * (fs + 0.5) + (c.isOffer ? 22 : 0);
    var hgt = 28;
    // 屏幕像素尺寸 → 地图单位（随缩放保持固定可读大小；近景档略大）
    var un = 1 / (zoom || 1);
    return { w: w * un, h: hgt * un, fs: fs * un, gap: (dense ? 18 : 22) * un };
  }

  function buildMapHtml(v, pv, d) {
    var map = v.map;
    var vb = map.viewBox || [0, 0, 1000, 700];
    var vx = vb[0], vy = vb[1], vw = vb[2], vh = vb[3];
    var dense = map.cityIds.length > 24;
    var zoom = mapT.scale || 1;
    var level = lodLevel || 'global';
    var cssW = (mapT.fit && mapT.fit.screenW) || (svgSize().w || vw);
    var cssH = (mapT.fit && mapT.fit.screenH) || (svgSize().h || vh);
    // 当前视口在地图坐标中的范围（用于“视野内”裁量与按需创建近景地标）
    var inv = 1 / zoom;
    // 屏幕固定尺寸标记：以地图坐标 (x,y) 为原点，外层乘 1/缩放比，使内部半径/线宽/旗帜保持屏幕像素大小；位置仍随地图移动
    var at = function (x, y, inner) { return '<g transform="translate(' + x + ' ' + y + ') scale(' + inv.toFixed(6) + ')">' + inner + '</g>'; };
    var view = {
      x0: -mapT.tx * inv, y0: -mapT.ty * inv,
      x1: (cssW - mapT.tx) * inv, y1: (cssH - mapT.ty) * inv
    };
    var inView = function (x, y, pad) { pad = pad || 0; return x >= view.x0 - pad && x <= view.x1 + pad && y >= view.y0 - pad && y <= view.y1 + pad; };
    var out = [];
    var viewT = 'translate(' + mapT.tx.toFixed(2) + ' ' + mapT.ty.toFixed(2) + ') scale(' + zoom.toFixed(4) + ')';

    // ── 底图（数据驱动：backdrop.shapes；缺省时仅背景色） ──
    var pieces = [];
    var bg = map.background || '#EFE8CC';
    pieces.push('<rect x="' + (vx - 400) + '" y="' + (vy - 400) + '" width="' + (vw + 800) + '" height="' + (vh + 800) + '" fill="' + esc(bg) + '"/>');
    if (map.backdrop && map.backdrop.shapes && map.backdrop.shapes.length) {
      var land = map.backdrop.land || { fill: '#F1E7C8', stroke: '#B79B6B' };
      var sea = map.backdrop.water || {};
      var shapeHtml = [];
      // 单张底图元素（底图/陆地/水系）随视口变化做 LOD 级真实感增强：近景档加深描边
      var strokeW = level === 'close' ? 2.6 : (level === 'region' ? 1.8 : 1.2);
      map.backdrop.shapes.forEach(function (sh) {
        var pts = sh.points.map(function (p) { return p[0] + ',' + p[1]; }).join(' ');
        shapeHtml.push('<polygon class="bd-' + esc(sh.kind) + '" data-shape="' + esc(sh.id) + '" points="' + pts + '" fill="' + esc(land.fill || '#F1E7C8') + '" stroke="' + esc(land.stroke || '#B79B6B') + '" stroke-width="' + strokeW + '" stroke-linejoin="round" vector-effect="non-scaling-stroke" stroke-opacity="0.9"/>');
      });
      // 内海/湖泊（可选数据）：没有则不画
      if (map.backdrop.lakes && map.backdrop.lakes.length) {
        map.backdrop.lakes.forEach(function (lk) {
          shapeHtml.push('<polygon class="bd-lake" points="' + lk.points.map(function (p) { return p[0] + ',' + p[1]; }).join(' ') + '" fill="' + esc(sea.lakeFill || '#D6E9E6') + '" stroke="#97C7C3" stroke-width="1.2" vector-effect="non-scaling-stroke"/>');
        });
      }
      pieces.push('<g class="backdrop-layer" id="backdropLayer" data-level="' + level + '">' + shapeHtml.join('') + '</g>');
    }

    // ── 路线（完整路网始终存在；全局档淡化，区域/近景显示路线色与分岔） ──
    var edgeBase = [];
    var edgeActive = [];
    var edgeNodes = [];
    var byId = {};
    d.cities.forEach(function (c) { byId[c.id] = c; });
    var tailCity = (d.route && d.route.tailCityId) || null;
    d.edges.forEach(function (e, ei) {
      var col = COLOR_HEX[e.color] || '#888';
      var key = 'e' + ei;
      var a = byId[e.from], b = byId[e.to];
      var vis = (a && b) ? (inView(a.x, a.y, 90) || inView(b.x, b.y, 90)) : true;
      var isActive = !!e.active || !!e.confirmed;
      var isPlan = !!e.plan;
      var cls = 'edge' + (isActive ? ' active' : '') + (e.confirmed ? ' confirmed' : '') + (isPlan ? ' plan' : '') + (e.highlight ? ' highlight' : '') + (vis ? '' : ' offview');
      // 淡化的完整彩色路网：全局档整体 opacity 0.38；换档/缩放时不改几何，只随缩放保持屏幕恒定线宽
      var baseW = dense ? 6.4 : 9;
      var basePts = polyPts(e.path);
      edgeBase.push('<g class="' + cls + '" data-edge="' + esc(e.from + '-' + e.to) + '" data-color="' + esc(e.color) + '" data-from="' + esc(e.from) + '" data-to="' + esc(e.to) + '">' +
        '<polyline points="' + basePts + '" fill="none" stroke="#FFF8DD" stroke-width="' + (baseW + 6) + '" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>' +
        '<polyline points="' + basePts + '" fill="none" stroke="' + col + '" stroke-width="' + baseW + '" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>' +
        '<polyline class="edge-dash" points="' + basePts + '" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-dasharray="5 8" stroke-linecap="round" stroke-linejoin="round" opacity="0.85" vector-effect="non-scaling-stroke"/>' +
        '</g>');
    });
    // 规划线（已选票序，含顺序编号）：所有档位都位于最上层路线，颜色/浅衬边/线内虚线按 V8；编号徽标随缩放保持屏幕大小
    var routePath = (d.route && (d.route.showingConfirmed ? d.route.confirmedPath : d.route.path)) || [];
    var planColors = (d.route && d.route.showingConfirmed) ? ((v.state.lastSettlement && v.state.lastSettlement.usedColors) || []) : ((d.route && d.route.planColors) || []);
    var animPath = d.route && d.route.animPath;
    if (animPath && animPath.length > 1) { routePath = animPath; }
    for (var si = 0; si + 1 < routePath.length; si++) {
      var ca = byId[routePath[si]], cb = byId[routePath[si + 1]];
      if (!ca || !cb) continue;
      var cc = COLOR_HEX[planColors[si]] || '#FFB535';
      var segP = segPath(d, routePath[si], routePath[si + 1], ca, cb);
      var segPts = polyPts(segP);
      var mid = RG.pathMidpoint(segP);
      var mx = mid[0], my = mid[1];
      edgeActive.push('<g class="plan-seg" data-step="' + (si + 1) + '" data-color="' + esc(planColors[si] || '') + '">' +
        '<polyline points="' + segPts + '" fill="none" stroke="#FFE7A3" stroke-width="17" stroke-linecap="round" stroke-linejoin="round" opacity="0.95" vector-effect="non-scaling-stroke"/>' +
        '<polyline points="' + segPts + '" fill="none" stroke="' + cc + '" stroke-width="11.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>' +
        '<polyline points="' + segPts + '" fill="none" stroke="#FFFDF2" stroke-width="2.6" stroke-dasharray="7 7" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>' +
        '<g class="plan-step" data-step="' + (si + 1) + '" transform="translate(' + mx.toFixed(1) + ' ' + my.toFixed(1) + ') scale(' + inv.toFixed(4) + ')">' +
        '<circle r="11" fill="#FFFFFF" stroke="' + cc + '" stroke-width="3.2"/><text y="4.2" text-anchor="middle" font-size="12.5" font-weight="850" fill="#203E40">' + (si + 1) + '</text></g>' +
        '</g>');
    }

    // ── 节点 + 标签避让（三档：全局只优先显示当前城/三处悬赏/起点/规划城；区域显示视口内地名；近景全部） ──
    var dotR = dense ? 10 : 12, dotROffer = dense ? 15 : 18;
    // 棋子占位（当前/动画位置）作标签障碍：先算棋子锚点
    var rectScreen = function (x, y, rx, ry) { return { x0: mapT.tx + (x - rx) * zoom, y0: mapT.ty + (y - ry) * zoom, x1: mapT.tx + (x + rx) * zoom, y1: mapT.ty + (y + ry) * zoom }; };
    var screenToMap = function (r) { return { x0: (r.x0 - mapT.tx) * inv, y0: (r.y0 - mapT.ty) * inv, x1: (r.x1 - mapT.tx) * inv, y1: (r.y1 - mapT.ty) * inv }; };
    var screenObstructions = [];
    d.pieces.forEach(function (p) {
      screenObstructions.push(rectScreen(p.x, p.y, dotR + 8, dotR + 8));
    });
    d.pieces.forEach(function (p) {
      var la = (byId[p.cityId] && byId[p.cityId].labelAnchor) || 'top';
      var below = ['bottom', 'bottom-left', 'bottom-right'].indexOf(la) !== -1;
      var off = p.sameCityCount > 1 ? (p.sameCityIndex - (p.sameCityCount - 1) / 2) * 42 : 0;
      var oy = below ? 52 : -52;
      var px = p.x + off, py = p.y + oy;
      screenObstructions.push(rectScreen(px, py, 20, 20));
    });
    var labelItems = [];
    var cityById = {};
    var routeIds = routePath.length ? routePath : [];
    var onRouteIds = {};
    routeIds.forEach(function (rid) { onRouteIds[rid] = true; });
    // 全局档优先标签 = 起点(出发点) + 当前玩家所在城 + 三处悬赏 + 规划路线上的城（数据里的 labelPriority 决定顺序）
    var offerIdSet = {};
    (pv.offers || []).forEach(function (o) { if (o) offerIdSet[o.cityId] = true; });
    var currentCityIds = {};
    (pv.players || []).forEach(function (pl) { if (pl.cityId && pl.cityId !== map.startId) currentCityIds[pl.cityId] = pl.cityId === (pv.players[pv.activeIndex] || {}).cityId ? 2 : 1; });
    d.cities.forEach(function (c) {
      cityById[c.id] = c;
      var lg = labelGeom(c, zoom, dense);
      var flags = {
        current: c.id === (pv.players[pv.activeIndex] || {}).cityId || (c.isCurrent && c.isCurrent.length > 0),
        offer: !!offerIdSet[c.id],
        start: c.id === map.startId,
        planned: !!onRouteIds[c.id],
        focus: !!c.offerFocus
      };
      var prio = LOD ? LOD.labelPriority({ labelPriority: c.labelPriority }, level, map, flags) : 40;
      // 规划线/顺序编号在任何档位都必须可见：路线上的城市标签在全局档也优先显示
      var onRoute = !!onRouteIds[c.id];
      var must = false;
      if (level === 'global') must = flags.current || flags.offer || flags.start || flags.planned || onRoute;
      else if (level === 'region') must = flags.current || flags.offer || flags.tail || onRoute || !!c.isLegalStop;
      else must = flags.current || flags.offer || flags.tail || onRoute || !!c.isLegalStop;
      var visible = (level === 'global') ? (must || inView(c.x, c.y, 0)) : inView(c.x, c.y, 60);
      labelItems.push({ id: c.id, x: c.x, y: c.y, w: lg.w, h: lg.h, priority: prio, anchor: c.labelAnchor, must: must, gap: lg.gap, visible: visible });
    });
    // 视口（屏幕 px）与障碍
    var bounds = { x0: 6, y0: 6, x1: cssW - 6, y1: cssH - 6 };
    // layoutLabels 期望的是“标签框”所在坐标系：这里用地图坐标，尺寸已是地图单位；bounds/obstructions 需换算到地图坐标
    var mapBounds = { x0: (screenToMap(bounds).x0), y0: screenToMap(bounds).y0, x1: screenToMap(bounds).x1, y1: screenToMap(bounds).y1 };
    var mapObstructions = screenObstructions.map(function (r) { var m = screenToMap(r); return { x0: (m.x0 - 4 * inv), y0: (m.y0 - 4 * inv), x1: (m.x1 + 4 * inv), y1: (m.y1 + 4 * inv) }; });
    // 顶栏/底栏控件区域（屏幕坐标 → 地图坐标）作为障碍，避免标签被地图标题/缩放按钮遮挡
    var chromeRects = [
      { x0: 0, y0: 0, x1: Math.min(340, cssW * 0.5), y1: 54 },           // 左上：地图标题 + 档位
      { x0: cssW - 190, y0: cssH - 62, x1: cssW, y1: cssH },             // 右下：缩放按钮
      { x0: 0, y0: cssH - 56, x1: Math.min(300, cssW * 0.5), y1: cssH }   // 左下：地图标题
    ];
    chromeRects.forEach(function (r) { var m = screenToMap(r); mapObstructions.push({ x0: m.x0 - 2 * inv, y0: m.y0 - 2 * inv, x1: m.x1 + 2 * inv, y1: m.y1 + 2 * inv }); });
    // 城市名避让障碍（地图坐标）：城市点、规划编号
    var markerObs = [];
    d.cities.forEach(function (c) { var rr = (c.isOffer ? dotROffer : dotR) * inv; markerObs.push({ x0: c.x - rr, y0: c.y - rr, x1: c.x + rr, y1: c.y + rr }); });
    for (var pi = 0; pi + 1 < routePath.length; pi++) {
      var pa = byId[routePath[pi]], pb = byId[routePath[pi + 1]];
      if (!pa || !pb) continue;
      var pp = segPath(d, routePath[pi], routePath[pi + 1], pa, pb);
      var ppm = RG.pathMidpoint(pp), pmx = ppm[0], pmy = ppm[1], pr = 13 * inv;
      markerObs.push({ x0: pmx - pr, y0: pmy - pr, x1: pmx + pr, y1: pmy + pr });
    }
    // ── 省级底图名称（数据驱动）：全局档只显示屏幕面积够大的省；区域档显示视口内的省；近景档全部隐藏（避免遮挡城市点与路线）。
    //    名称位于底图之上、路线与城市点之下；与城市标签、城市点、棋子、界面控件不相交才放置；文字屏幕尺寸固定，位置随地图移动。
    var regionHtml = [];
    var provinceObs = [];
    var regionList = (map.backdrop && map.backdrop.regionLabels) || [];
    if (LOD && regionList.length && level !== 'close') {
      var areaById = {};
      (map.backdrop.shapes || []).forEach(function (sh) {
        var base = sh.id.replace(/-\d+$/, '');
        areaById[base] = (areaById[base] || 0) + LOD.polygonArea(sh.points);
      });
      var regionItems = [], regionByid = {};
      regionList.forEach(function (rl) {
        var screenArea = (areaById[rl.id] || 0) * zoom * zoom;
        if (!LOD.regionLabelVisible(level, screenArea)) return;
        if (level !== 'global' && !inView(rl.x, rl.y, 40)) return;
        var lw = rl.name.length * 14 + 14, lh = 22; // 屏幕 px
        regionItems.push({ id: rl.id, x: rl.x, y: rl.y, w: lw * inv, h: lh * inv, priority: screenArea });
        regionByid[rl.id] = rl;
      });
      var regionObs = mapObstructions.concat(markerObs);
      var regionRects = LOD.placeRegionLabels(regionItems, { bounds: mapBounds, obstructions: regionObs });
      Object.keys(regionRects).forEach(function (k) { provinceObs.push(regionRects[k]); });
      regionItems.forEach(function (it) {
        if (!regionRects[it.id]) return;
        var rl = regionByid[it.id];
        regionHtml.push(at(rl.x, rl.y, '<text class="province-label" data-region="' + esc(it.id) + '" text-anchor="middle" dominant-baseline="central" font-size="13" font-weight="800" letter-spacing="1" fill="#5B4A1E" stroke="#FFF8DD" stroke-width="3" paint-order="stroke" stroke-linejoin="round">' + esc(rl.name) + '</text>'));
      });
    }
    if (regionHtml.length) pieces.push('<g class="province-label-layer" data-level="' + level + '">' + regionHtml.join('') + '</g>');

    var visibleItems = labelItems.filter(function (it) { return it.visible; });
    var maxExtra = LOD ? LOD.maxExtraLabels(level, map) : 5;
    var placed = LOD ? LOD.layoutLabels(visibleItems, { bounds: mapBounds, obstructions: mapObstructions.concat(markerObs, provinceObs), maxExtra: maxExtra, gap: 0, pad: 1.5 * inv, hideConflicts: level !== 'close' }) : {};
    // 为不可见（全局档非优先）的城市也允许兜底：不显示标签

    var glow = [], dots = [], labels = [], flags = [], hit = [];
    d.cities.forEach(function (c) {
      var r = c.isOffer ? dotROffer : dotR;
      if (c.isOffer) glow.push(at(c.x, c.y, '<circle r="' + (c.offerFocus ? dotROffer + 9 : dotROffer + 4) + '" fill="' + (c.offerFocus ? '#fff3a7' : 'rgba(255,246,196,.6)') + '"' + (c.offerFocus ? ' stroke="#e89321" stroke-width="3"' : '') + '/>'));
      else if (c.isLegalStop || c.offerFocus) glow.push(at(c.x, c.y, '<circle r="' + (dotR + 8) + '" fill="#fff3a7" stroke="#e89321" stroke-width="3"/>'));
      else if (c.isTail) glow.push(at(c.x, c.y, '<circle r="' + (dotR + 5) + '" fill="none" stroke="#FFB535" stroke-width="3"/>'));
      dots.push(at(c.x, c.y, '<circle class="city-dot' + (c.isOffer ? ' offer' : '') + '" data-city-dot="' + esc(c.id) + '" r="' + r + '" fill="' + (c.isOffer ? '#ffbf3e' : '#fffcf0') + '" stroke="' + (c.isOffer ? '#975b21' : '#294f50') + '" stroke-width="3.5"/>'));
      if (c.isOffer) dots.push(at(c.x, c.y, '<path transform="scale(' + (dense ? 0.8 : 1) + ')" fill="#814511" d="M0-10 2.8-3.3 10-3.3 4.2 1.7 6 9 0 4.7-6 9-4.2 1.7-10-3.3-2.8-3.3Z"/>'));
      var pl = placed[c.id];
      if (pl) {
        var txt = (c.isOffer ? '★ ' : '') + c.name;
        labels.push('<g class="city-label" data-city="' + esc(c.id) + '" data-priority="' + (pl.priority || 0) + '" data-anchor="' + esc(pl.anchor) + '">' +
          '<rect x="' + (pl.rect.x0).toFixed(1) + '" y="' + (pl.rect.y0).toFixed(1) + '" width="' + pl.w.toFixed(1) + '" height="' + pl.h.toFixed(1) + '" rx="' + (12 * (pl.w / 77)).toFixed(1) + '" fill="' + (c.isOffer ? '#FFDA77' : '#FFFCEF') + '"' + (c.offerFocus ? ' stroke="#e89321" stroke-width="2.5"' : ' stroke="#cdc5a7" stroke-width="1.2"') + '/>' +
          '<text x="' + pl.cx.toFixed(1) + '" y="' + (pl.cy + (pl.h * 0.36)).toFixed(1) + '" text-anchor="middle" font-size="' + (pl.h * 0.62).toFixed(1) + '" font-weight="800" fill="#203E40">' + esc(txt) + '</text></g>');
      }
      c.flags.forEach(function (seat, fi) {
        flags.push(at(c.x, c.y, '<g transform="translate(' + (r + 4 + fi * 17) + ' ' + (r + 4) + ')"><path d="M0 0v-22" stroke="#1c4141" stroke-width="3"/><path d="M2-22h17l-4 6 4 6H2Z" fill="' + seatColor(seat) + '" stroke="#fff" stroke-width="1.6"/><text x="8.5" y="-11" font-size="9" font-weight="800" fill="#fff" text-anchor="middle">' + seat + '</text></g>'));
      });
      // 交互热区（城市点 + 标签框），最上层。热区直径约 44 屏幕像素，与视觉圆点分离；标签避让后若标签位置变化，热区随实际标签；未显示标签时仅圆点热区
      hit.push(at(c.x, c.y, '<circle class="spot" data-city="' + esc(c.id) + '" r="22" fill="transparent" role="button" tabindex="-1" aria-label="' + esc(c.name) + '"/>'));
      if (pl) hit.push('<rect class="spot-label" data-city="' + esc(c.id) + '" x="' + (pl.rect.x0).toFixed(1) + '" y="' + (pl.rect.y0).toFixed(1) + '" width="' + pl.w.toFixed(1) + '" height="' + pl.h.toFixed(1) + '" rx="' + (12 * (pl.w / 77)).toFixed(1) + '" fill="transparent"/>');
    });

    // ── 近景档：地标（按视口按需创建/解码本地资源；缺 Logo 用 fallback 图标 + 城市名） ──
    var landmarkHtml = [];
    var landmarkShown = 0;
    if (level === 'close' && map.landmarks) {
      var maxLm = LOD ? LOD.maxLandmarks(level, map) : 12;
      var candidates = d.cities.filter(function (c) { return inView(c.x, c.y, 40); }).map(function (c) {
        var flags = { current: c.isCurrent && c.isCurrent.length > 0, offer: !!c.isOffer, planned: !!(c.onPath || c.onConfirmedPath) };
        return { c: c, prio: LOD ? LOD.labelPriority(c, level, map, flags) : 0 };
      }).sort(function (a, b) { return b.prio - a.prio; });
      candidates.forEach(function (cand) {
        var c = cand.c;
        var lm = landmarkFor(map, byId[c.id]);
        if (!lm) return;
        var must = (c.isCurrent && c.isCurrent.length) || c.isOffer || c.isTail;
        if (!must && landmarkShown >= maxLm) return;
        var pl = placed[c.id];
        // 地标锚点：放在标签对侧（避开标签/棋子/规划线）；同城棋子已作为障碍计入标签避让
        var anchor = lm.anchor || (pl ? oppositeAnchor(pl.anchor) : (c.labelAnchor || 'top'));
        var box = lm.box; // 屏幕 px
        var r = LOD ? LOD.anchorRect(anchor, c.x, c.y, box.w * inv, box.h * inv, (box.off || 40) * inv) : null;
        if (!r) return;
        landmarkShown += 1;
        var inner = lm.asset
          ? '<image href="' + esc(lm.asset) + '" x="' + r.x0.toFixed(1) + '" y="' + r.y0.toFixed(1) + '" width="' + (r.x1 - r.x0).toFixed(1) + '" height="' + (r.y1 - r.y0).toFixed(1) + '" preserveAspectRatio="xMidYMid meet"/>'
          : fallbackLandmarkSvg(lm, r, box, inv);
        landmarkHtml.push('<g class="landmark' + (lm.asset ? ' asset' : ' placeholder') + '" data-city="' + esc(c.id) + '" data-art="' + esc(lm.key || '') + '" aria-label="' + esc(c.name) + ' 地标">' + inner + '</g>');
      });
    }

    // ── 棋子（同城并排；活动棋子带光环） ──
    var pieceHtml = [];
    var anchorById = {};
    d.cities.forEach(function (c) { anchorById[c.id] = c.labelAnchor; });
    d.pieces.forEach(function (p) {
      var off = p.sameCityCount > 1 ? (p.sameCityIndex - (p.sameCityCount - 1) / 2) * 42 : 0;
      var la = anchorById[p.cityId] || 'top';
      var belowLabel = ['bottom', 'bottom-left', 'bottom-right'].indexOf(la) !== -1;
      var oy = belowLabel ? 52 : -52;
      if (p.sameCityCount > 1) oy = belowLabel ? 50 : -50;
      var r = p.sameCityCount > 1 ? 16 : 18;
      pieceHtml.push('<g class="marker" transform="translate(' + p.x + ' ' + p.y + ') scale(' + inv.toFixed(6) + ')" data-piece-seat="' + p.seat + '" aria-label="' + p.seat + ' 号棋子">' +
        '<path d="M0 0 L' + (off - 9) + ' ' + oy + ' L' + (off + 9) + ' ' + oy + 'Z" fill="' + seatColor(p.seat) + '" stroke="#FFFDF5" stroke-width="3" stroke-linejoin="round"/>' +
        '<g transform="translate(' + off + ' ' + oy + ')">' + (p.isActive ? '<circle r="' + (r + 8) + '" fill="none" stroke="' + seatColor(p.seat) + '" stroke-width="3" opacity=".5"/>' : '') +
        '<circle r="' + r + '" fill="' + seatColor(p.seat) + '" stroke="#FFFDF5" stroke-width="3.5"/><text y="' + (r * 0.36).toFixed(1) + '" text-anchor="middle" font-size="' + (r + 1) + '" font-weight="800" fill="#fff">' + p.seat + '</text></g></g>');
    });

    // 指北针（屏幕坐标固定在右上角，随缩放不变形）
    var compass = '<g transform="translate(' + (cssW - 52) + ' ' + 52 + ') scale(' + inv.toFixed(4) + ')" font-weight="800" text-anchor="middle" fill="#3a6867"><circle r="24" stroke="#578782" fill="rgba(255,252,241,.78)" stroke-width="1.5"/><path d="M0-18 7 4 0 18-7 4Z" fill="#FFC458" stroke="#B5842A" stroke-width="1"/><text y="-30" font-size="15">北</text></g>';

    // 节点层（区域/近景档额外显示视口内的分岔节点：小圆点标记）
    if (level !== 'global') {
      d.cities.forEach(function (c) {
        if (!inView(c.x, c.y, 0)) return;
        var deg = (map.next && map.next[c.id]) ? ((map.next[c.id].red ? 1 : 0) + (map.next[c.id].blue ? 1 : 0) + (map.next[c.id].yellow ? 1 : 0) + (map.next[c.id].purple ? 1 : 0) + (map.next[c.id].green ? 1 : 0)) : 0;
        if (deg >= 4) edgeNodes.push(at(c.x, c.y, '<circle class="fork-node" r="' + ((c.isOffer ? dotROffer : dotR) + 6) + '" fill="none" stroke="#203E40" stroke-width="1.8" stroke-dasharray="3 3" opacity="0.55"/>'));
      });
    }

    // 可访问性：SVG 像素分辨率跟随 DPR（Retina / 2K / 4K）
    var dprVal = dpr();
    var svgHtml = '<svg class="map-svg" id="mapSvg" role="application" data-level="' + level + '" data-dpr="' + dprVal + '" aria-label="' + esc(map.name) + ' 地图，可拖动平移、滚轮或双指缩放；点城市查看介绍">' +
      '<g id="mapViewport" transform="' + viewT + '">' +
      pieces.join('') +
      '<g class="edge-layer" data-level="' + level + '">' + edgeBase.join('') + '</g>' +
      '<g class="fork-layer">' + edgeNodes.join('') + '</g>' +
      '<g class="glow-layer">' + glow.join('') + '</g>' +
      '<g class="dot-layer">' + dots.join('') + '</g>' +
      '<g class="landmark-layer" data-level="' + level + '">' + landmarkHtml.join('') + '</g>' +
      '<g class="label-layer" data-level="' + level + '">' + labels.join('') + '</g>' +
      '<g class="flag-layer">' + flags.join('') + '</g>' +
      '<g class="piece-layer">' + pieceHtml.join('') + '</g>' +
      '<g class="plan-layer">' + edgeActive.join('') + '</g>' +
      '<g class="spot-layer">' + hit.join('') + '</g>' +
      compass +
      '</g></svg>';
    return svgHtml;
  }

  function oppositeAnchor(a) {
    switch (a) {
      case 'top': return 'bottom';
      case 'bottom': return 'top';
      case 'left': return 'right';
      case 'right': return 'left';
      case 'top-left': return 'bottom-right';
      case 'top-right': return 'bottom-left';
      case 'bottom-left': return 'top-right';
      case 'bottom-right': return 'top-left';
      default: return 'bottom';
    }
  }

  // 近景地标：城市 Logo 按 artId 从 city-logos 清单解析（正式 SVG）。地图包自带的 assets 仍优先（旧数据路径）。
  // 都没有时使用 fallback 图标 + 完整城市名；不使用首字或 ID。
  function landmarkFor(map, city) {
    if (!city) return null;
    // 绘图城市对象（diagram）不带 artId：以地图包 citiesById 为准
    var mc = (map.citiesById && map.citiesById[city.id]) || null;
    var artId = city.artId || (mc && mc.artId) || null;
    var lm = (map.landmarks && artId && map.landmarks[artId]) || null;
    var key = artId || city.id;
    var anchor = (lm && lm.anchor) || 'bottom';
    var box = { w: 64, h: 52, fs: 30, off: 44 };
    if (!landmarkCache[key]) {
      var href = null;
      if (map.assets && artId && map.assets[artId]) {
        href = map.assets[artId];
        if (/^<svg[\s>]/i.test(href)) {
          try { href = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(href); } catch (e) { href = null; }
        }
      } else if (CL && CL.resolve(artId)) {
        href = CL.resolve(artId).href;
      }
      landmarkCache[key] = { asset: href, fallbackHref: href ? null : fallbackHref(), name: city.name || '', key: key, anchor: anchor, box: box };
      if (href && imgDecode[key] !== 'ok') imgDecode[key] = 'pending';
    }
    return landmarkCache[key];
  }

  function fallbackHref() {
    var f = CL ? CL.fallback() : null;
    return f ? f.href : null;
  }

  // 无正式 Logo 的近景地标：fallback 图标 + 完整城市名（字号按框宽自适应，屏幕像素固定）
  function fallbackLandmarkSvg(lm, r, box, inv) {
    var name = lm.name || '';
    var fs = Math.min(13, (box.w - 6) / Math.max(1, name.length)) * inv;
    var boxW = r.x1 - r.x0, boxH = r.y1 - r.y0;
    var pin = Math.max(0, Math.min(boxW - 4 * inv, boxH - fs * 1.6));
    var px = r.x0 + (boxW - pin) / 2, py = r.y0 + 2 * inv;
    var out = '<rect x="' + r.x0.toFixed(1) + '" y="' + r.y0.toFixed(1) + '" width="' + boxW.toFixed(1) + '" height="' + boxH.toFixed(1) + '" rx="' + (12 * inv).toFixed(1) + '" fill="#FFF6DA" stroke="#D9B56B" stroke-width="' + (2 * inv).toFixed(2) + '"/>';
    if (lm.fallbackHref) out += '<image href="' + esc(lm.fallbackHref) + '" x="' + px.toFixed(1) + '" y="' + py.toFixed(1) + '" width="' + pin.toFixed(1) + '" height="' + pin.toFixed(1) + '" preserveAspectRatio="xMidYMid meet"/>';
    out += '<text x="' + r.cx.toFixed(1) + '" y="' + (r.y1 - fs * 0.35).toFixed(1) + '" text-anchor="middle" font-size="' + fs.toFixed(1) + '" font-weight="850" fill="#6A4A12">' + esc(name) + '</text>';
    return out;
  }

  // ── 玩家栏 ──
  function renderPlayers(v, pv) {
    var n = pv.players.length, activeIdx = pv.activeIndex;
    var nextIdx = (activeIdx + 1) % n;
    var showRoles = pv.phase !== 'WON' && pv.phase !== 'DRAW';
    var h = '<section class="players" data-count="' + n + '" aria-label="玩家状态">';
    h += '<div class="players-head"><span>' + esc(v.roundLabel) + '</span><small>' + (v.locatedPlayer !== null && v.locatedPlayer !== undefined ? '再点一次返回' : '点名字找棋子') + '</small></div>';
    h += '<div class="seat-row">';
    pv.players.forEach(function (p, i) {
      var isActive = showRoles && i === activeIdx;
      var isNext = showRoles && i === nextIdx;
      var where;
      // B 模式（轮流查看）：玩家栏不显示个人终点（终局获胜者已在结算面板公示，其终点与所在城市一致）
      if (pv.mode === 'A') where = esc(p.cityName) + ' → ' + esc(p.goalCityName);
      else if (pv.phase === 'WON' && pv.winner && pv.winner.seat === p.seat) where = esc(p.cityName) + ' → 个人终点 · ' + esc(p.goalCityName);
      else where = esc(p.cityName) + ' → 终点保密';
      var tc = (p.ticketCount === undefined ? 0 : p.ticketCount);
      h += '<button type="button" class="seat-card' + (isActive ? ' active' : '') + (v.locatedPlayer === i ? ' located' : '') + '" data-action="locate:' + i + '" aria-pressed="' + (v.locatedPlayer === i) + '" aria-label="' + esc((i + 1) + ' 号 ' + p.name + '，在' + p.cityName + '，' + p.points + ' 分，' + tc + ' 张票' + (isActive ? '，当前回合' : isNext ? '，下一位' : '') + '，点击定位') + '">';
      h += seatBadge(p.seat);
      h += '<span class="seat-info"><span class="seat-name" style="color:' + seatColor(p.seat) + '">' + esc(p.name) + (isActive ? '<em>本回合</em>' : isNext ? '<em>下位</em>' : '') + '</span><span class="seat-where">' + where + '</span></span>';
      h += '<span class="seat-meta"><span class="seat-pts">' + p.points + '<small> 分</small></span><span class="seat-tickets" aria-label="' + tc + ' 张票">票 ' + tc + '</span></span>';
      h += '</button>';
    });
    h += '</div></section>';
    return h;
  }

  // ── 回合区 ──
  function dieHtml(face, idx, extraClass) {
    var cls = 'die ' + (extraClass || '');
    if (!face) return '<span class="' + cls + ' empty" data-die="' + idx + '" aria-label="尚未掷骰">?</span>';
    if (face === 'GO') return '<span class="' + cls + ' go" data-die="' + idx + '" data-face="GO" aria-label="骰面 GO">GO</span>';
    return '<span class="' + cls + ' ' + face + '" data-die="' + idx + '" data-face="' + face + '" aria-label="骰面 ' + COLOR_ZH[face] + '">' + COLOR_SYM[face] + '</span>';
  }

  /** 骰子本体：内联 SVG 骰子（矢量，缩放/Retina 清晰）。滚动中用随机面（含 GO）做离线翻滚动画（仅视觉）。 */
  function dieFaceSvg(face, visualFace) {
    if (face === 'GO' || visualFace === 'GO') {
      return '<svg class="die-svg" viewBox="0 0 40 40" aria-hidden="true"><rect x="1" y="1" width="38" height="38" rx="9" fill="#FFE8A9" stroke="#E6B94A" stroke-width="2.5"/><text x="20" y="26.5" text-anchor="middle" font-size="15" font-weight="850" fill="#164F46">GO</text></svg>';
    }
    var col = visualFace ? COLOR_HEX[visualFace] : COLOR_HEX[face];
    var sym = visualFace ? COLOR_SYM[visualFace] : COLOR_SYM[face];
    if (!col) {
      return '<svg class="die-svg" viewBox="0 0 40 40" aria-hidden="true"><rect x="2" y="2" width="36" height="36" rx="8" fill="#F1F1E4" stroke="#C9C7B1" stroke-width="2" stroke-dasharray="4 3"/><text x="20" y="26" text-anchor="middle" font-size="17" font-weight="800" fill="#526C65">?</text></svg>';
    }
    var txtCol = COLOR_TEXT_ON[face] || '#fff';
    return '<svg class="die-svg" viewBox="0 0 40 40" aria-hidden="true"><rect x="1" y="1" width="38" height="38" rx="9" fill="' + col + '" stroke="rgba(0,0,0,.22)" stroke-width="1.6"/><rect x="4.5" y="4.5" width="31" height="31" rx="6.5" fill="none" stroke="rgba(255,255,255,.38)" stroke-width="1.4"/><text x="20" y="27" text-anchor="middle" font-size="21" font-weight="850" fill="' + txtCol + '">' + sym + '</text></svg>';
  }

  var PLAN_ROLL_VISUAL = ['red', 'blue', 'yellow', 'purple', 'green', 'GO'];

  function diceRollHtml(dr) {
    // 动画期间：两颗骰子都在盒子内翻转（DOM 文本占位为 ?；实际面由 CSS 动画与定时替换的 SVG 呈现）
    var stage = dr.stage;
    var v0 = PLAN_ROLL_VISUAL[Math.floor(dr.elapsed / 70) % 6];
    var v1 = PLAN_ROLL_VISUAL[(Math.floor(dr.elapsed / 70) + 2) % 6];
    var shown0 = dr.revealed ? dr.roll[0] : null;
    var shown1 = dr.revealed ? dr.roll[1] : null;
    return '<div class="dice-pair rolling" id="dicePair" data-stage="' + stage + '" data-revealed="' + (dr.revealed ? '1' : '0') + '" role="img" aria-label="' + (dr.revealed ? '两颗骰子结果' : '骰子滚动中') + '">' +
      '<span class="die-slot ' + (dr.revealed ? 'landed' : '') + '" id="dieSlot0" data-die="0">' + dieFaceSvg(shown0, shown0 ? null : v0) + '</span>' +
      '<span class="die-slot ' + (dr.revealed ? 'landed' : '') + '" id="dieSlot1" data-die="1">' + dieFaceSvg(shown1, shown1 ? null : v1) + '</span>' +
      '</div>';
  }

  function renderDock(v, pv) {
    var st = v.state;
    var active = pv.players[pv.activeIndex];
    var h = '<aside class="dock" aria-label="回合区">';

    h += '<div class="dock-head">' + seatBadge(active.seat) + '<span class="dock-title">' + esc(active.name) + '的回合</span><span class="dock-city">' + esc(active.cityName) + '</span>';
    var endDisabled = st.phase === 'WON' || st.phase === 'DRAW' || st.phase === 'MOVING' || !!(v.diceRoll && !v.diceRoll.revealed) || !!(v.move && !v.move.done);
    h += '<button type="button" class="btn-endgame" data-action="request-end-game" aria-label="结束本局（会先二次确认）"' + (endDisabled ? ' disabled' : '') + '>结束本局</button></div>';

    // 个人终点行
    if (pv.mode === 'A') {
      h += '<div class="goal-row">个人终点 · ' + esc(active.goalCityName || '') + '</div>';
    } else if (st.phase === 'WON' && pv.winner) {
      h += '<div class="goal-row">个人终点 · ' + esc(active.goalCityName || '') + '</div>';
    } else if (CAN_REVEAL[st.phase] && !(v.diceRoll && !v.diceRoll.revealed)) {
      h += '<button type="button" class="goal-row secret" data-action="open-reveal">查看个人终点</button>';
    } else {
      h += '<div class="goal-row hidden">个人终点 · 保密</div>';
    }

    // 两颗骰子（同掷动画 / 揭晓后同时显示两个结果）
    var gainLabel = st.phase === 'ROLL' ? '准备掷骰' : '本轮所得';
    var faces = pv.turn.roll ? pv.turn.roll : [null, null];
    var dr = v.diceRoll;
    // 骰子展示只属于当前回合的掷骰结果：换人 / 原地结束 / 结算后不再沿用上一回合的旧骰面
    var drLive = !!(dr && dr.turnId === st.turnId);
    var diceHtml;
    if (drLive && !dr.revealed) {
      diceHtml = diceRollHtml(dr);
      gainLabel = dr.stage === 'reveal' ? '骰子落定' : '骰子滚动中…';
    } else if (drLive && dr.revealed) {
      diceHtml = '<div class="dice-pair" id="dicePair" data-stage="reveal" data-revealed="1" role="img" aria-label="两颗骰子结果：' + esc(faceLabel(dr.roll[0])) + '、' + esc(faceLabel(dr.roll[1])) + '">' +
        '<span class="die-slot landed" id="dieSlot0" data-die="0">' + dieFaceSvg(dr.roll[0]) + '</span>' +
        '<span class="die-slot landed" id="dieSlot1" data-die="1">' + dieFaceSvg(dr.roll[1]) + '</span>' +
        '</div>';
      gainLabel = '本轮骰面';
    } else {
      diceHtml = '<span class="dice-row" id="dicePair" aria-label="两枚骰子结果">' + dieHtml(faces[0], 0) + dieHtml(faces[1], 1) + '</span>';
    }
    h += '<div class="round-gain"><span class="gain-label">' + esc(gainLabel) + '</span>' + diceHtml + '</div>';

    // 票夹 + 规划（持续显示：骰面结果 / 总票 / 已选票序 / 余票）
    var hand = pv.hand || { tickets: [0, 0, 0, 0, 0], unselected: [0, 0, 0, 0, 0], total: 0, unselectedCount: 0, selectedCount: 0, selected: [0, 0, 0, 0, 0] };
    var moving = !!(v.move && !v.move.done);
    var animating = !!(dr && !dr.revealed);
    var canPick = st.phase === 'PLAN' && !v.modal && !moving && !animating;
    var selectedVec = hand.selected || [0, 0, 0, 0, 0];
    h += '<div class="wallet">';
    h += '<div class="wallet-head"><span class="wallet-title">我的票</span><span class="wallet-count" id="walletCount">共 ' + hand.total + ' 张  ·  未选 ' + hand.unselectedCount + ' 张</span></div>';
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
    h += '<div class="planner-top"><span id="planSelected">' + esc(selLabel) + '</span><small id="planSegs">' + esc(segLabel) + '</small></div>';
    h += '<div class="chips" id="planChips" aria-label="已选票序">';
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
    var canUndoClear = st.phase === 'PLAN' && planColors.length > 0 && !v.modal && !animating;
    var canHint = (st.phase === 'PLAN' || st.phase === 'BLOCKED') && !v.modal && !moving && !animating;
    h += '<div class="actions">';
    h += '<button type="button" class="btn-ghost" data-action="undo"' + (canUndoClear ? '' : ' disabled') + '>撤回</button>';
    h += '<button type="button" class="btn-ghost" data-action="clear"' + (canUndoClear ? '' : ' disabled') + '>清空</button>';
    h += '<button type="button" class="btn-ghost warn" data-action="hint"' + (canHint ? '' : ' disabled') + ' aria-label="提示，当前第 ' + v.hintLevel + ' 级">' + (v.hintLevel > 0 ? '提示 ' + v.hintLevel + '/3' : '提示') + '</button>';
    h += '</div>';

    var primary = primaryAction(v, pv, moving, animating);
    h += '<button type="button" class="btn-primary" data-action="' + primary.action + '"' + (primary.disabled ? ' disabled' : '') + '>' + esc(primary.label) + '</button>';
    var secondary = secondaryAction(v, pv, animating);
    if (secondary) h += '<button type="button" class="btn-link" data-action="' + secondary.action + '"' + (secondary.disabled ? ' disabled' : '') + '>' + esc(secondary.label) + '</button>';
    else h += '<div class="dock-foot"></div>';
    h += renderGoPanel(v, pv);
    h += '</aside>';
    return h;
  }

  function faceLabel(f) { return f === 'GO' ? 'GO' : COLOR_ZH[f] || f; }

  function tipInfo(v, pv) {
    var st = v.state;
    var dr = v.diceRoll;
    if (v.modal === 'confirm-stop') return { cls: 'plain', text: '放弃前可以取消，已选票会保留' };
    if (dr && !dr.revealed) return { cls: 'plain', text: dr.stage === 'reveal' ? '骰子落定，即将揭晓两颗结果' : '两颗骰子一起滚动中…' };
    if (dr && dr.revealed && st.phase === 'CHOOSE_GO') return { cls: 'plain', text: '骰面：' + faceLabel(dr.roll[0]) + '、' + faceLabel(dr.roll[1]) + ' · 还要选 ' + pv.turn.pendingGo + ' 张 GO 票' };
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

  function primaryAction(v, pv, moving, animating) {
    var st = v.state;
    if (v.modal === 'reveal') return { label: '查看中…', action: 'noop', disabled: true };
    if (v.modal === 'confirm-end' || v.modal === 'ended') return { label: '已结束', action: 'noop', disabled: true };
    if (animating) return { label: '骰子滚动中…（点此跳过）', action: 'skip-dice', disabled: false };
    if (st.phase === 'ROLL') return { label: '掷骰子', action: 'roll', disabled: !!v.modal || v.screen !== 'game' };
    if (st.phase === 'CHOOSE_GO') return { label: '先在 GO 里选一张票', action: 'noop', disabled: true };
    if (st.phase === 'BLOCKED') return { label: '结束回合', action: 'stop', disabled: !!v.modal };
    if (st.phase === 'PLAN') {
      var canDepart = pv.route && pv.route.planColors.length > 0 && !v.modal && !moving && !animating;
      return { label: '出发  →', action: 'depart', disabled: !canDepart };
    }
    if (st.phase === 'MOVING' || moving) return { label: '跳过动画', action: 'skip', disabled: false };
    if (st.phase === 'RESULT') return { label: '下一位  →', action: 'next', disabled: false };
    if (st.phase === 'WON' || st.phase === 'DRAW') return { label: '再来一局', action: 'restart', disabled: false };
    return { label: '出发  →', action: 'noop', disabled: true };
  }

  function secondaryAction(v, pv, animating) {
    var st = v.state;
    if (animating) return { label: '跳到结果', action: 'skip-dice', disabled: false };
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

  // ── GO 选色面板（非模态）──
  // 挂在右侧票夹栏内（覆盖其规划/提示/行动区，CHOOSE_GO 时这些区域均不可用），不占用地图；收起后为可重新展开的窄条。
  // 收起态只在 CHOOSE_GO 阶段内保留，离开该阶段即复位；逐颗选色（choose:c）逻辑不变。
  var goPanelCollapsed = false;
  function renderGoPanel(v, pv) {
    var st = v.state;
    var dr = v.diceRoll;
    var animating = !!(dr && !dr.revealed);
    if (st.phase !== 'CHOOSE_GO') { goPanelCollapsed = false; return ''; }
    // 动画揭晓之后才出现；有弹窗时让位给弹窗
    if (v.modal || animating) return '';
    var gos = (pv.turn.goSelections || []);
    var left = pv.turn.pendingGo;
    if (goPanelCollapsed) {
      return '<button type="button" class="go-strip" data-action="go-expand" aria-expanded="false">掷到 GO · 还要选 ' + left + ' 张 · 展开</button>';
    }
    var h = '<section class="go-card" id="goPanel" aria-label="GO 选色">';
    h += '<div class="go-head"><h2>掷到了 GO！</h2><button type="button" class="go-collapse" data-action="go-collapse" aria-expanded="true" aria-controls="goPanel">收起</button></div>';
    h += '<p>第 ' + (gos.length + 1) + ' 次选色 · 还要选 ' + left + ' 张' + (gos.length ? '（已选：' + gos.map(function (c) { return COLOR_SYM[c] + COLOR_ZH[c]; }).join('、') + '）' : '') + '</p><div class="go-colors">';
    COLORS.forEach(function (c) {
      h += '<button type="button" class="go-color" data-color="' + c + '" data-action="choose:' + c + '" style="background:' + COLOR_HEX[c] + ';color:' + COLOR_TEXT_ON[c] + '" aria-label="选择' + COLOR_ZH[c] + '票">' + COLOR_SYM[c] + ' ' + COLOR_ZH[c] + '</button>';
    });
    h += '</div><p class="go-note">选好后直接放入票夹</p></section>';
    return h;
  }

  // ── 覆盖层 ──
  function renderOverlays(v, pv) {
    var st = v.state;
    var h = '';
    if (v.modal === 'arrival') {
      var s = st.lastSettlement;
      if (st.phase === 'WON' && st.winner) {
        h += '<div class="modal-layer" role="dialog" aria-modal="true" aria-label="赢得比赛"><div class="dialog won-dialog">';
        h += seatBadge(st.winner.seat, 'dlg-badge');
        h += '<span class="dlg-city-art" aria-hidden="true">' + cityArtHtml(artIdOf(v, st.winner.cityId), mapCity(v, st.winner.cityId), true) + '</span>';
        h += '<h2 class="big">' + esc(st.winner.name) + '赢啦！</h2>';
        h += '<div class="dlg-sub">抵达个人终点  ·  ' + esc(mapCity(v, st.winner.cityId)) + '</div>';
        h += '<div class="dlg-line">原有 ' + (s ? s.oldPoints : 0) + ' 分   ＋   悬赏 ' + (s ? s.cardPoints : 0) + ' 分</div>';
        h += '<div class="dlg-total" style="color:' + seatColor(st.winner.seat) + '">共 ' + st.winner.finalPoints + ' 分</div>';
        h += '<div class="dlg-small">个人终点只用于判胜（个人目标本身 0 分），额外得分为 0</div>';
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
    if (v.modal === 'confirm-end') h += renderConfirmEnd(v, pv);
    if (v.modal === 'ended') h += renderEndSummary(v, pv);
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

  function renderConfirmEnd(v, pv) {
    var active = pv.players[pv.activeIndex];
    var total = pv.hand ? pv.hand.total : 0;
    var h = '<div class="modal-layer" role="dialog" aria-modal="true" aria-label="确认结束本局" id="confirmEndLayer"><div class="dialog confirm-dialog">';
    h += '<h2>现在结束本局？</h2>';
    h += '<div class="dlg-sub">将立刻停止掷骰与换人，进入终局结算：显示赢家 / 名次、每人当前总分，以及个人目标判定（个人目标本身不计分，0 分）。</div>';
    h += '<div class="dlg-list"><div><b>' + esc(active.name) + '</b>：' + active.points + ' 分，手票 ' + total + ' 张（未出发的排票不扣票）</div>' +
      pv.players.map(function (p, i) { return i === pv.activeIndex ? '' : '<div><b>' + esc(p.name) + '</b>：' + p.points + ' 分</div>'; }).join('') + '</div>';
    h += '<div class="dlg-small">当前进度已自动保存在本机；结束本局不会删除或改写已保存的记录，之后仍可从设置页“继续上一局”回到终局面板。</div>';
    h += '<div class="dlg-btns"><button type="button" class="dlg-btn secondary" data-action="cancel-end-game">继续游戏</button><button type="button" class="dlg-btn warn" data-action="confirm-end-game">确认结束本局</button></div>';
    h += '</div></div>';
    return h;
  }

  function renderEndSummary(v, pv) {
    var es = v.endSummary;
    if (!es) return '';
    var h = '<div class="modal-layer" role="dialog" aria-modal="true" aria-label="本局结束" id="endGameLayer"><div class="dialog end-dialog">';
    if (es.phase === 'WON' && es.winner) {
      var w = es.winner;
      h += seatBadge(w.seat, 'dlg-badge');
      h += '<h2 class="big">' + esc(w.name) + '获胜！</h2>';
      h += '<div class="dlg-sub">本局已结束 · 达到 ' + es.winPoints + ' 分且分数最高 · 所在 ' + esc(mapCity(v, w.cityId)) + '</div>';
      h += '<div class="dlg-total" style="color:' + seatColor(w.seat) + '">最终悬赏分 ' + w.finalPoints + ' 分</div>';
    } else {
      h += '<h2 class="big">本局结束 · 无赢家</h2>';
      h += '<div class="dlg-sub">没有玩家达到 ' + es.winPoints + ' 分的获胜线（提前结束）</div>';
    }
    h += '<div class="end-section-title">名次与总分（悬赏分）</div><div class="dlg-list end-standings">';
    es.standings.forEach(function (sc, i) {
      h += '<div><b>第 ' + (i + 1) + ' 名 · ' + esc(sc.name) + '</b>：' + sc.points + ' 分</div>';
    });
    h += '</div>';
    h += '<div class="end-section-title">个人目标判定（个人目标本身 0 分）</div><div class="dlg-list end-goals">';
    es.personalGoals.forEach(function (g) {
      var judgement;
      if (es.mode === 'A' || g.won) {
        var goalName = g.goalCityName ? esc(g.goalCityName) : '—';
        if (g.won) judgement = '达成：停在个人目标 · ' + goalName + '（+' + (g.goalBonus || 0) + ' 分）';
        else if (g.atGoal) judgement = '未达成：虽在个人目标 · ' + goalName + '，但未达到 ' + es.winPoints + ' 分';
        else judgement = '未达成：个人目标 · ' + goalName;
      } else if (es.mode === 'B') {
        // B 模式：未获胜玩家的个人目标继续保密（绝不显示城市名）
        judgement = '保密（轮流查看模式，仅本人可查看）';
      }
      var pts = es.mode === 'A' || g.won ? '' : '';
      h += '<div data-seat="' + g.seat + '"><b>' + esc(g.name) + '</b>：' + judgement + ' · 个人目标 ' + (g.goalBonus || 0) + ' 分' + pts + '</div>';
    });
    h += '</div>';
    h += '<div class="dlg-small">个人目标只用于判胜，本身不计分（0 分）。当前保存点已保留，可从设置页“继续上一局”再次查看本终局。</div>';
    h += '<div class="dlg-btns"><button type="button" class="dlg-btn" data-action="end-new-game">再来一局</button><button type="button" class="dlg-btn secondary" data-action="to-setup">回到设置</button></div>';
    h += '</div></div>';
    return h;
  }

  function mapCity(v, id) { return v.map.citiesById[id] ? v.map.citiesById[id].name : id; }
  function artIdOf(v, id) { return (v.map && v.map.citiesById && v.map.citiesById[id]) ? v.map.citiesById[id].artId : null; }

  function renderCityCard(card, map) {
    var story = card.story || {};
    var h = '<div class="modal-layer" role="dialog" aria-modal="true" aria-label="' + esc(card.name) + ' 城市介绍"><div class="city-card" id="cityCard">';
    h += '<div class="city-head"><h2>' + esc(card.name) + '</h2><small>城市发现 · ' + esc(map.name) + '</small><button type="button" class="city-close" data-action="close-city" aria-label="关闭城市介绍">×</button></div>';
    h += '<div class="city-body">';
    h += '<span class="city-art" aria-hidden="true">' + cityArtHtml(card.artId, card.name, true) + '</span>';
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

  /** 系统是否开启“减弱动态效果”（U05.3：启用时出发后直接到结算；骰子动画直接出结果）。 */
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
      case 'roll': {
        var rr = ctrl.roll();
        if (rr && rr.ok) {
          if (prefersReducedMotion()) { ctrl.skipDice(); render(); break; }
          startDiceLoop();
        }
        render();
        break;
      }
      case 'skip-dice': ctrl.skipDice(); render(); break;
      case 'pick': if (!(v.diceRoll && !v.diceRoll.revealed)) ctrl.pickColor(arg); render(); break;
      case 'choose': if (!(v.diceRoll && !v.diceRoll.revealed)) ctrl.chooseColor(arg); render(); break;
      case 'go-collapse': goPanelCollapsed = true; if (pendingFocusAction) pendingFocusAction = 'go-expand'; render(); break;
      case 'go-expand': goPanelCollapsed = false; if (pendingFocusAction) pendingFocusAction = 'go-collapse'; render(); break;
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
      case 'end-new-game': {
        // 终局后再来一局（与 restart 相同：先确认？终局已结束，直接开新局；旧局快照被新局覆盖是“再来一局”的预期）
        resumeDismissed = false;
        activeRng = null;
        var p5 = plugin();
        var f5 = (p5 && typeof p5.rngFactory === 'function') ? p5.rngFactory() : null;
        if (f5) { activeRng = (typeof f5 === 'function') ? f5() : f5; if (typeof activeRng === 'function') activeRng = activeRng(); }
        if (activeRng) activeRng.__mapId = ctrl.view.mapId;
        ctrl.restart({ rng: activeRng || undefined });
        render();
        break;
      }
      case 'to-setup': ctrl.backToSetup(); render(); break;
      case 'request-end-game': pendingEndGame = false; ctrl.requestEndGame(); render(); break;
      case 'confirm-end-game': pendingEndGame = false; ctrl.confirmEndGame(); render(); break;
      case 'cancel-end-game': pendingEndGame = false; ctrl.cancelModal(); render(); break;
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
    // Esc：关闭城市卡 / 取消确认框（不做破坏性动作）
    if (e.key === 'Escape' && ctrl) {
      var v = ctrl.view;
      if (v.modal === 'confirm-end' || v.modal === 'confirm-stop' || v.modal === 'city') { ctrl.cancelModal(); render(); }
      else if (v.modal === 'reveal') { ctrl.closeReveal(); render(); }
    }
  }
  function onAppKeyUp(e) {
    if (e.target && e.target.id === 'revealHold' && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      endRevealHold();
    }
  }

  // ───────────── 双骰滚动/落地动画（离线：SVG 骰子 + JS/rAF 驱动，不依赖外部库） ─────────────

  function startDiceLoop() {
    if (diceRaf || typeof window.requestAnimationFrame !== 'function') return;
    lastDiceTs = 0;
    diceRaf = window.requestAnimationFrame(diceFrame);
  }
  function stopDiceLoop() {
    if (diceRaf && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(diceRaf);
    diceRaf = null;
  }
  function syncDiceLoop() {
    var dr = ctrl && ctrl.view && ctrl.view.diceRoll;
    if (!dr || dr.revealed) { stopDiceLoop(); return; }
    if (!diceRaf) startDiceLoop();
  }
  function diceFrame(ts) {
    diceRaf = null;
    var v = ctrl.view;
    var dr = v.diceRoll;
    if (!dr || dr.revealed) return;
    var dt = lastDiceTs ? Math.min(64, ts - lastDiceTs) : 16;
    lastDiceTs = ts;
    ctrl.tickDice(dt);
    var stage = dr.stage;
    var pair = $('dicePair');
    if (!pair) { render(); return; }
    if (!dr.revealed) {
      // 滚动阶段：只更新两颗骰子的视觉面（随机翻滚），不改动规则结果
      var k = Math.floor(dr.elapsed / 62);
      var v0 = PLAN_ROLL_VISUAL[k % 6], v1 = PLAN_ROLL_VISUAL[(k * 5 + 2) % 6];
      var s0 = $('dieSlot0'), s1 = $('dieSlot1');
      if (s0) s0.innerHTML = dieFaceSvg(PLAN_ROLL_VISUAL[k % 6], v0);
      if (s1) s1.innerHTML = dieFaceSvg(PLAN_ROLL_VISUAL[(k + 3) % 6], v1);
      pair.setAttribute('data-stage', stage);
      var gi = pair.parentNode && pair.parentNode.querySelector('.gain-label');
      if (gi) gi.textContent = stage === 'reveal' ? '骰子落定' : '骰子滚动中…';
      if (stage === 'land') pair.classList.add('landing');
      if (dr.elapsed + dt >= dr.rollMs + dr.landMs) {
        // 落在“揭晓”边界：下一帧由 diceFrame 检测 dr.revealed 后整幅重绘，同时显示两个结果
      }
      diceRaf = window.requestAnimationFrame(diceFrame);
    } else {
      // 已揭晓：整页重绘（显示两个结果、GO 选色卡、票夹/规划区）
      render();
    }
  }

  // ───────────── 地图交互：平移/缩放/点击城市 ─────────────

  function svgSize() {
    var svg = $('mapSvg');
    if (!svg) return { w: 1, h: 1 };
    // clientWidth/clientHeight 是未变换（布局）尺寸；舞台缩放由 #stage transform 完成，CSS px 坐标无需再除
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
    mapT.fit = { scale: sc, tx: mapT.tx, ty: mapT.ty, screenW: s.w, screenH: s.h };
    mapT.fitted = true;
    mapT.mapId = ctrl.view.map.mapId;
    applyViewportTransform();
    notifyView();
  }
  function applyViewportTransform() {
    var vp = $('mapViewport');
    if (!vp) return;
    vp.setAttribute('transform', 'translate(' + mapT.tx.toFixed(2) + ' ' + mapT.ty.toFixed(2) + ') scale(' + mapT.scale.toFixed(4) + ')');
  }
  function fitScale() { return mapT.fit ? mapT.fit.scale : mapT.scale; }
  /** 最大缩放比：适配全图缩放 × 地图包 zoom.maxRatio（显示层可选，缺省 8 倍）。 */
  function maxScale() {
    var zc = ctrl && ctrl.view && ctrl.view.map && ctrl.view.map.zoom;
    var ratio = (zc && zc.maxRatio) || 8;
    return fitScale() * ratio;
  }
  /** 把当前视口（地图坐标 x/y/w/h）与缩放比告诉控制器 → 更新三档档位（带阈值缓冲）与视口。 */
  function notifyView() {
    if (!ctrl) return;
    var s = svgSize();
    var inv = 1 / (mapT.scale || 1);
    var vp = { x: (0 - mapT.tx) * inv, y: (0 - mapT.ty) * inv, w: s.w * inv, h: s.h * inv };
    var ratio = mapT.scale / (fitScale() || mapT.scale || 1);
    var prev = lodLevel;
    var before = ctrl.view.lod.level;
    var lod = ctrl.setMapView(ratio, vp);
    lodLevel = lod.level;
    var chip = $('lodChip');
    if (chip) { chip.setAttribute('data-level', lod.level); chip.textContent = (LOD ? LOD.LEVEL_ZH[lod.level] : lod.level) + '档'; }
    if (lod.changed || prev !== lod.level || before !== lod.level) {
      // 换档：重建地图（标签集合/地标按档变化）
      scheduleMapRefresh();
    }
    void vp;
  }
  function zoomMapAt(factor, px, py) {
    if (!mapT.fitted) fitMap();
    var fs = fitScale();
    var ns = Math.max(fs * 0.85, Math.min(maxScale(), mapT.scale * factor));
    var k = ns / mapT.scale;
    mapT.tx = px - (px - mapT.tx) * k;
    mapT.ty = py - (py - mapT.ty) * k;
    mapT.scale = ns;
    clampMapT();
    applyViewportTransform();
    notifyView();
    scheduleMapRefresh();
  }
  /** 以锚点（屏幕坐标）为中心缩放：保持锚点下的地图点不动。 */
  function zoomAbout(factor, px, py) {
    if (!mapT.fitted) fitMap();
    var fs = fitScale();
    var ns = Math.max(fs * 0.85, Math.min(maxScale(), mapT.scale * factor));
    if (ns === mapT.scale) return;
    var k = ns / mapT.scale;
    mapT.tx = px - (px - mapT.tx) * k;
    mapT.ty = py - (py - mapT.ty) * k;
    mapT.scale = ns;
    clampMapT();
    applyViewportTransform();
    notifyView();
    scheduleMapRefresh();
  }
  /** 平移（屏幕 CSS 像素增量）。 */
  function panBy(dx, dy) {
    if (!mapT.fitted) fitMap();
    if (!dx && !dy) return;
    mapT.tx += dx; mapT.ty += dy;
    clampMapT();
    applyViewportTransform();
    notifyView();
    scheduleMapRefresh();
  }
  function clampMapT() {
    var s = svgSize(); var vb = mapViewBox();
    var w = vb[2] * mapT.scale, h = vb[3] * mapT.scale;
    // 平移范围：整张地图（含 100% 边缘城市）都能拖到视口内；允许 15% 视口的越界余量以便拖动手感，
    // 不能按地图尺寸比例限制（否则放大后 85% 以外的边缘城市永远拖不进视口，锚点缩放也会被卡住偏移）。
    var mx = s.w * 0.15, my = s.h * 0.15;
    var minTx, maxTx, minTy, maxTy;
    if (w <= s.w) { var c1 = (s.w - w) / 2; minTx = c1 - mx; maxTx = c1 + mx; } else { minTx = s.w - w - mx; maxTx = mx; }
    if (h <= s.h) { var c2 = (s.h - h) / 2; minTy = c2 - my; maxTy = c2 + my; } else { minTy = s.h - h - my; maxTy = my; }
    mapT.tx = Math.max(minTx, Math.min(maxTx, mapT.tx));
    mapT.ty = Math.max(minTy, Math.min(maxTy, mapT.ty));
  }
  function zoomMapBy(f) {
    if (!mapT.fitted) fitMap();
    var s = svgSize();
    zoomMapAt(f, s.w / 2, s.h / 2);
    scheduleMapRefresh();
  }
  function resetMapView() { fitMap(); scheduleMapRefresh(); }
  function focusOnCity(cityId, factor) {
    var m = ctrl.view.map; if (!m) return;
    var c = m.citiesById[cityId]; if (!c || !c.position) return;
    if (!mapT.fitted) fitMap();
    var s = svgSize();
    var fs = fitScale();
    mapT.scale = Math.min(maxScale(), Math.max(mapT.scale, fs * (factor || 1.35)));
    mapT.tx = s.w / 2 - c.position[0] * mapT.scale;
    mapT.ty = s.h / 2 - c.position[1] * mapT.scale;
    clampMapT();
    applyViewportTransform();
    notifyView();
    scheduleMapRefresh();
  }
  function toggleLocate(playerIndex) {
    var v = ctrl.view, pv = v.publicView; if (!pv) return;
    var p = pv.players[playerIndex]; if (!p) return;
    if (v.locatedPlayer === playerIndex) {
      v.locatedPlayer = null;
      if (locateState.prev) { mapT.scale = locateState.prev.scale; mapT.tx = locateState.prev.tx; mapT.ty = locateState.prev.ty; locateState.prev = null; applyViewportTransform(); notifyView(); scheduleMapRefresh(); }
      return;
    }
    if (!mapT.fitted) fitMap();
    if (!locateState.prev) locateState.prev = { scale: mapT.scale, tx: mapT.tx, ty: mapT.ty };
    v.locatedPlayer = playerIndex;
    focusOnCity(p.cityId, 1.25);
  }

  /** 事件坐标 → SVG 本地 CSS 像素（#mapSvg 的布局框；舞台 transform 只影响视觉尺寸，不影响 getBoundingClientRect 的比例换算） */
  function toSvgLocal(e) {
    var svg = $('mapSvg');
    if (!svg) return { x: 0, y: 0 };
    var r = svg.getBoundingClientRect();
    var kx = svg.clientWidth ? r.width / svg.clientWidth : 1;
    var ky = svg.clientHeight ? r.height / svg.clientHeight : 1;
    return { x: (e.clientX - r.left) / (kx || 1), y: (e.clientY - r.top) / (ky || 1) };
  }
  function dist(a, b) { var dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); }

  function bindMapEvents() {
    var svg = $('mapSvg');
    if (!svg) return;
    svg.addEventListener('pointerdown', onMapPointerDown);
    svg.addEventListener('pointermove', onMapPointerMove);
    svg.addEventListener('pointerup', onMapPointerUp);
    svg.addEventListener('pointercancel', onMapPointerUp);
    svg.addEventListener('lostpointercapture', onMapPointerUp);
    svg.addEventListener('wheel', onMapWheel, { passive: false });
    svg.addEventListener('click', onMapClick);
    svg.addEventListener('dblclick', function (e) { e.preventDefault(); });
    // Safari 触控板双指捏合会发 gesturestart/change（带 ctrlKey 的 wheel 也会发）；阻止页面缩放（iPad 上已用 touch-action:none + viewport meta）
    svg.addEventListener('gesturestart', function (e) { e.preventDefault(); });
    svg.addEventListener('gesturechange', function (e) { e.preventDefault(); });
  }

  function mountMapSvg() {
    var host = $('mapSvgHost');
    if (!host) return;
    if (mapT.mapId !== ctrl.view.map.mapId) { mapT.fitted = false; mapT.mapId = ctrl.view.map.mapId; }
    lodLevel = ctrl.view.lod ? ctrl.view.lod.level : 'global';
    var html = buildMapHtml(ctrl.view, ctrl.view.publicView, ctrl.view.diagram);
    host.innerHTML = html;
    var svg = $('mapSvg');
    if (!svg) return;
    if (!mapT.fitted) fitMap();
    else { applyViewportTransform(); notifyView(); }
    mapPointers.clear();
    mapClickCity = null;
    bindMapEvents();
    // 近景档：地标资源按需解码（<image> 仅在视口内创建；失败则落回占位）
    var imgs = svg.querySelectorAll('.landmark image');
    for (var i = 0; i < imgs.length; i++) {
      (function (img) {
        img.addEventListener('error', function () { img.style.display = 'none'; });
        img.addEventListener('load', function () { img.setAttribute('data-loaded', '1'); });
      })(imgs[i]);
    }
  }

  /** 滚轮：普通滚动=平移（上下→纵向、横向→横向），不缩放；Ctrl/⌘ + 滚轮（含触控板捏合）=以指针为锚点缩放。 */
  function onMapWheel(e) {
    e.preventDefault();
    var p = toSvgLocal(e);
    if (e.ctrlKey || e.metaKey) {
      var factor = Math.exp(-e.deltaY * 0.01);
      zoomAbout(factor, p.x, p.y);
      return;
    }
    // 普通滚轮/触控板两指滑动：平移地图（保持用户预期“滚动页面”式的移动）；不当作缩放
    var dx = e.deltaX || 0, dy = e.deltaY || 0;
    if (e.deltaMode === 1) { dx *= 16; dy *= 16; }
    else if (e.deltaMode === 2) { dx *= 400; dy *= 400; }
    // 触控板捏合在部分浏览器会以 ctrlKey 的 wheel 送达；没有 ctrlKey 的 wheel 一律平移
    panBy(-dx, -dy);
  }

  function onMapPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var svg = $('mapSvg');
    var p = toSvgLocal(e);
    // 上一次拖动/捏合在别处留下的 pointerup 没收到时（例如松手在窗外），上一轮可能残留指针；
    // 新的一次按下是全新的手势起点，清掉旧的按压状态，避免把本次点击当成继续拖动。
    if (mapPointers.size === 0) {
      mapMoved = false;
      mapDrag = null;
      mapGestureEndAt = 0;
    }
    mapPointers.set(e.pointerId, p);
    try { if (svg && svg.setPointerCapture) svg.setPointerCapture(e.pointerId); } catch (err) {}
    if (mapPointers.size === 1) {
      mapClickAt = Date.now();
      mapClickCity = (e.target && e.target.closest) ? e.target.closest('[data-city]') : null;
      mapClickCityAt = mapClickAt;
      mapDrag = { startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, moved: false };
      mapGesture = null;
    } else if (mapPointers.size === 2) {
      var pts = []; mapPointers.forEach(function (pt) { pts.push(pt); });
      mapGesture = { dist: dist(pts[0], pts[1]) || 1, midX: (pts[0].x + pts[1].x) / 2, midY: (pts[0].y + pts[1].y) / 2 };
      mapDrag = null; mapMoved = true; mapClickCity = null;
    }
  }
  function onMapPointerMove(e) {
    if (!mapPointers.has(e.pointerId)) return;
    var p = toSvgLocal(e);
    // 单指拖到地图外（例如拖进玩家栏/回合区）：平移仍跟随指针（保持捕获直至松手），
    // 但不再按地图内坐标约束；松手时统一收尾并抑制随后的 click。
    var outside = mapPointers.size === 1 && (p.x < 0 || p.y < 0 || p.x > svgSize().w || p.y > svgSize().h);
    if (!outside) mapPointers.set(e.pointerId, p);
    if (mapPointers.size >= 2) {
      var pts = []; mapPointers.forEach(function (pt) { pts.push(pt); });
      var d = dist(pts[0], pts[1]) || 1;
      var mx = (pts[0].x + pts[1].x) / 2, my = (pts[0].y + pts[1].y) / 2;
      if (!mapGesture) mapGesture = { dist: d, midX: mx, midY: my };
      // 双指：以两指中点为锚点缩放（中点下的地图点保持不动）并随中点平移
      var factor = d / mapGesture.dist;
      if (Math.abs(factor - 1) > 0.0005) zoomAbout(factor, mapGesture.midX, mapGesture.midY);
      if (mx !== mapGesture.midX || my !== mapGesture.midY) panBy(mx - mapGesture.midX, my - mapGesture.midY);
      mapGesture.dist = d; mapGesture.midX = mx; mapGesture.midY = my;
      mapMoved = true;
      return;
    }
    if (!mapDrag) return;
    var dx = p.x - mapDrag.lastX, dy = p.y - mapDrag.lastY;
    if (!mapDrag.moved && Math.hypot(p.x - mapDrag.startX, p.y - mapDrag.startY) > 7) {
      mapDrag.moved = true; mapMoved = true;
      var svg = $('mapSvg'); if (svg) svg.classList.add('dragging');
    }
    if (mapDrag.moved) panBy(dx, dy);
    mapDrag.lastX = p.x; mapDrag.lastY = p.y;
  }
  function onMapPointerUp(e) {
    var svg = $('mapSvg');
    var wasDrag = (mapDrag && mapDrag.moved) || mapMoved || mapPointers.size >= 2;
    // 没有按下记录却收到 pointerup：说明这是本轮手势最后一次 pointerup 的重复送达
    // （releasePointerCapture 触发的 lostpointercapture 紧跟在 pointerup 之后）。
    // 此时按下表已空，不能把它当成一次“手势结束”再重置状态。
    var ghostUp = !mapPointers.has(e.pointerId);
    if (ghostUp) return;
    mapPointers.delete(e.pointerId);
    try { if (svg && svg.releasePointerCapture) svg.releasePointerCapture(e.pointerId); } catch (err) {}
    if (mapPointers.size < 2) mapGesture = null;
    if (mapPointers.size === 1) {
      // 双指变单指：继续拖动需要重新判定移动距离（避免松手后跳动）；并总是抑制随后的 click（双指结束不触发点城）
      var rest = null; mapPointers.forEach(function (pt) { rest = pt; });
      mapDrag = { startX: rest.x, startY: rest.y, lastX: rest.x, lastY: rest.y, moved: true };
      mapGestureEndAt = Date.now();
      mapClickCity = null;
    }
    if (mapPointers.size === 0) {
      if (wasDrag) { mapGestureEndAt = Date.now(); mapClickCity = null; }
      // 无论是否拖动，手势结束后都复位“已移动”标记：否则拖动后未触发 click 的情况下，下一次单击会被误吞。
      mapMoved = false;
      mapDrag = null; mapGesture = null;
      if (svg) svg.classList.remove('dragging');
    }
  }
  function onMapClick(e) {
    // 拖动/捏合刚结束 250ms 内由这次手势本身产生的 click（如果浏览器仍派发）一律忽略；
    // 之后新的单击（含刚落鼠标再点的第一次点击）正常打开城市卡。
    if ((mapGestureEndAt && Date.now() - mapGestureEndAt < 250) || mapMoved) { mapMoved = false; mapClickCity = null; return; }
    // 没有紧邻的地图内按下（或按下已过期）：这是上一轮拖动被忽略后才迟到的一次 click（在元素外松手时浏览器会在同一位置补发 click），
    // 不是用户此刻的点城，忽略。真实单击总是 pointerdown → pointerup → click 连续发生。
    if (!mapClickAt || Date.now() - mapClickAt > 1200) { mapClickCity = null; return; }
    mapClickAt = 0;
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
    var html = buildMapHtml(v, v.publicView, v.diagram);
    var svg = $('mapSvg');
    if (svg && svg.parentNode === host && updateMapSvgInPlace(svg, html)) {
      // 保留 <svg> 节点与监听；仅更新图层
    } else {
      host.innerHTML = html;
      bindMapEvents();
    }
    applyViewportTransform();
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
    zoomAbout: zoomAbout,
    panBy: panBy,
    zoomMapBy: zoomMapBy,
    resetMapView: resetMapView,
    focusOnCity: focusOnCity,
    render: render,
    refreshMap: refreshMapOnly,
    mapState: function () { return { scale: mapT.scale, tx: mapT.tx, ty: mapT.ty, fitted: mapT.fitted, device: device, stageScale: stageScale, lod: lodLevel, dpr: dpr() }; },
    // 供测试/评审读取的最近一次地图构造统计（不含任何秘密信息）
    mapStats: function () {
      var svg = $('mapSvg');
      if (!svg) return null;
      // 城市名质量（真实 DOM 几何）：视口内城市名/城市点数量；城市名与城市点、其他城市名、规划编号、省名的重叠对数
      var sr = svg.getBoundingClientRect();
      var inSvg = function (b) { var cx = b.left + b.width / 2, cy = b.top + b.height / 2; return cx >= sr.left + 6 && cx <= sr.right - 6 && cy >= sr.top + 6 && cy <= sr.bottom - 6; };
      var overlap = function (a, b) { return a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5; };
      var cityLabels = [].slice.call(svg.querySelectorAll('.city-label')).map(function (el) { return { id: el.getAttribute('data-city'), r: el.querySelector('rect').getBoundingClientRect() }; });
      var cityDots = [].slice.call(svg.querySelectorAll('.city-dot')).map(function (el) { return { id: el.getAttribute('data-city-dot'), r: el.getBoundingClientRect() }; });
      var planMarks = [].slice.call(svg.querySelectorAll('.plan-step')).map(function (el) { return { id: 'plan' + el.getAttribute('data-step'), r: el.getBoundingClientRect() }; });
      var provinceNames = [].slice.call(svg.querySelectorAll('.province-label')).map(function (el) { return { id: 'prov' + el.getAttribute('data-region'), r: el.getBoundingClientRect() }; });
      var overlaps = 0, overlapList = [];
      for (var i = 0; i < cityLabels.length; i++) {
        for (var j = i + 1; j < cityLabels.length; j++) if (overlap(cityLabels[i].r, cityLabels[j].r)) { overlaps++; overlapList.push(cityLabels[i].id + '~' + cityLabels[j].id); }
        cityDots.forEach(function (dt) { if (dt.id !== cityLabels[i].id && overlap(cityLabels[i].r, dt.r)) { overlaps++; overlapList.push(cityLabels[i].id + '~dot' + dt.id); } });
        planMarks.forEach(function (pm) { if (overlap(cityLabels[i].r, pm.r)) { overlaps++; overlapList.push(cityLabels[i].id + '~' + pm.id); } });
        provinceNames.forEach(function (pn) { if (overlap(cityLabels[i].r, pn.r)) { overlaps++; overlapList.push(cityLabels[i].id + '~' + pn.id); } });
      }
      return {
        level: svg.getAttribute('data-level'), viewport: svg.querySelector('#mapViewport') ? svg.querySelector('#mapViewport').getAttribute('transform') : null,
        labels: svg.querySelectorAll('.city-label').length, landmarks: svg.querySelectorAll('.landmark').length,
        landmarkAssets: svg.querySelectorAll('.landmark.asset').length, landmarkPlaceholders: svg.querySelectorAll('.landmark.placeholder').length,
        dots: svg.querySelectorAll('.dot-layer circle').length, edges: svg.querySelectorAll('.edge-layer .edge').length,
        edgeOpacity: getComputedStyle(svg.querySelector('.edge-layer')).opacity,
        planSteps: svg.querySelectorAll('.plan-step').length, planSegs: svg.querySelectorAll('.plan-seg').length,
        backdrop: svg.querySelectorAll('.backdrop-layer polygon').length, provinceLabels: svg.querySelectorAll('.province-label').length, forks: svg.querySelectorAll('.fork-node').length,
        cityLabelsInView: cityLabels.filter(function (l) { return inSvg(l.r); }).length,
        cityDotsInView: cityDots.filter(function (dt) { return inSvg(dt.r); }).length,
        labelOverlaps: overlaps, labelOverlapList: overlapList,
        svgW: svg.clientWidth, svgH: svg.clientHeight, dpr: dpr(), stageScale: stageScale
      };
    },
    _debug: { mapT: mapT, landmarkCache: landmarkCache }
  };
})();
