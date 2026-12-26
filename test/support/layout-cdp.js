// 布局回归用 CDP 驱动（Node 9 兼容，无 npm 依赖；headless Chrome + DeviceMetrics 视口模拟）。
// 用法：node test/support/layout-cdp.js <release-single.html>   结果以单行 JSON 打印到 stdout。
// 覆盖：每个视口 × 2/3/4 人：
//   - setup-new     ：清空存档后新开设置页（无续局卡）
//   - game-initial  ：刚开局（ROLL 阶段、骰子未掷）
//   - game-mid      ：掷骰并跳过动画、选好 GO（如有）并点一张票之后（PLAN 阶段显示票序 chip；骰面无可用票时为 BLOCKED）
//   - setup-resume  ：已有存档时重载设置页（带续局卡 #resumeBox）
// 只采集原始几何/滚动数据；通过与否由 test/ui-layout-tests.js 判定。
// 注意：这是浏览器模拟（headless Chrome 的设备指标模拟），不是真机 iPad/Mac 测试。
'use strict';
var path = require('path');
var cdp = require('./cdp.js');
var CDP = cdp.CDP, sleep = cdp.sleep;

var htmlFile = process.argv[2];
var url = 'file://' + path.resolve(htmlFile);
var VIEWPORTS = [
  { width: 1440, height: 900, dpr: 1, device: 'M', label: '桌面 1440x900 DPR1' },
  { width: 1180, height: 820, dpr: 2, device: 'H', label: '桌面小窗 1180x820 DPR2' },
  { width: 1024, height: 768, dpr: 2, device: 'H', label: 'iPad 横屏 1024x768 DPR2' },
  { width: 768, height: 1024, dpr: 2, device: 'P', label: 'iPad 竖屏 768x1024 DPR2' },
  { width: 2560, height: 1440, dpr: 2, device: 'M', label: '2K 2560x1440 DPR2' },
  { width: 3840, height: 2160, dpr: 2, device: 'M', label: '4K 3840x2160 DPR2' }
];
var COUNTS = [2, 3, 4];
var out = { simulatedOnly: true, realDeviceVerified: false, viewports: [] };
var p = null;
var c = new CDP();

function ev(expr) { return p.eval(expr); }
function waitFor(expr, timeoutMs, what) {
  var deadline = Date.now() + (timeoutMs || 6000);
  function loop() {
    return ev(expr).then(function (v) {
      if (v) return v;
      if (Date.now() > deadline) throw new Error('waitFor timeout: ' + (what || expr));
      return sleep(30).then(loop);
    });
  }
  return loop();
}
function clickSel(sel) {
  return ev('(function(){ var el=document.querySelector(' + JSON.stringify(sel) + '); if(!el) return false; if(el.disabled) return false; el.click(); return true; })()');
}
function reloadToSetup() {
  return ev('window.__mfjOldDoc = true; true')
    .then(function () { return c.send('Page.reload', {}, p.sessionId); })
    .then(function () {
      return waitFor('(function(){ return !window.__mfjOldDoc && !!document.querySelector("#setupScreen") && document.querySelectorAll(".name-inputs .name-field").length > 0 && window.MFJ_APP && window.MFJ_APP.view && window.MFJ_APP.view.screen === "setup"; })()', 9000, '设置页加载');
    });
}

// 页面内测量（经 toString 注入页面执行，不引用外部变量）
function snap(mode) {
  var isSetup = mode === 'setup';
  function one(s) { return document.querySelector(s); }
  function all(s) { return Array.prototype.slice.call(document.querySelectorAll(s)); }
  function rect(e) { return e ? e.getBoundingClientRect() : null; }
  function inside(inner, outer, tol) {
    if (!inner || !outer) return false;
    if (!(inner.width > 0 && inner.height > 0)) return false;
    var t = tol === undefined ? 1 : tol;
    return inner.left >= outer.left - t && inner.right <= outer.right + t && inner.top >= outer.top - t && inner.bottom <= outer.bottom + t;
  }
  function fmt(r) { return r ? [Math.round(r.left * 10) / 10, Math.round(r.top * 10) / 10, Math.round(r.right * 10) / 10, Math.round(r.bottom * 10) / 10] : null; }
  var stage = one('.stage');
  var sb = rect(stage);
  var vp = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  var out = {
    mode: mode,
    dpr: window.devicePixelRatio,
    viewport: [window.innerWidth, window.innerHeight],
    stageDevice: stage && stage.getAttribute('data-device'),
    stageScale: stage && stage.style.transform,
    viewportOK: inside(sb, vp, 1),
    resume: !!one('#resumeBox')
  };
  if (isSetup) {
    var setup = one('.setup'), card = one('.setup-card');
    var cb = rect(card);
    var fields = all('.name-inputs .name-field');
    out.count = fields.length;
    out.over = [];
    out.fieldWidths = [];
    fields.forEach(function (f, i) {
      var fb = rect(f);
      out.fieldWidths.push(Math.round(fb.width * 100) / 100);
      if (!inside(fb, cb) || !inside(fb, sb)) out.over.push({ i: i + 1, rect: fmt(fb) });
      var inp = f.querySelector('input');
      if (!inp || !inside(rect(inp), fb)) out.over.push({ i: i + 1, what: 'input', rect: fmt(inp && rect(inp)) });
      var badge = f.querySelector('.seat-badge');
      if (!badge || !inside(rect(badge), fb)) out.over.push({ i: i + 1, what: 'badge', rect: fmt(badge && rect(badge)) });
    });
    out.widestDiff = out.fieldWidths.length ? Math.round((Math.max.apply(null, out.fieldWidths) - Math.min.apply(null, out.fieldWidths)) * 100) / 100 : 0;
    out.controlsOutside = [];
    ['.setup-card h1', '.setup-sub', '.setup-row-label', '.seg button', '.mode-cards .mode-card', '.btn-start', '.setup-foot', '#resumeBox', '#resumeBox .resume-btns button'].forEach(function (sel) {
      all(sel).forEach(function (e) { if (!inside(rect(e), cb, 1) || !inside(rect(e), sb, 1)) out.controlsOutside.push(sel); });
    });
    out.setupOverflowX = setup.scrollWidth > setup.clientWidth + 1;
    out.cardOverflowX = card.scrollWidth > card.clientWidth + 1;
    out.setupScroll = { scrollW: setup.scrollWidth, clientW: setup.clientWidth, scrollH: setup.scrollHeight, clientH: setup.clientHeight };
    out.cardRect = fmt(cb);
    out.stageRect = fmt(sb);
  } else {
    var players = one('.players');
    var pb = rect(players);
    var cards = all('.seat-row .seat-card');
    out.count = cards.length;
    out.over = [];
    cards.forEach(function (c, i) {
      var b = rect(c);
      if (!inside(b, pb) || !inside(b, sb)) out.over.push({ i: i + 1, rect: fmt(b) });
    });
    out.detailOutside = [];
    cards.forEach(function (card, i) {
      Array.prototype.slice.call(card.querySelectorAll('.seat-name,.seat-where,.seat-pts,.seat-tickets,.seat-badge')).forEach(function (d) {
        if (!inside(rect(d), rect(card))) out.detailOutside.push([i + 1, String(d.className)]);
      });
    });
    out.playersOverflowX = players.scrollWidth > players.clientWidth + 1;
    out.playersScroll = { scrollW: players.scrollWidth, clientW: players.clientWidth, scrollH: players.scrollHeight, clientH: players.clientHeight };
    var dock = one('.dock');
    var db = rect(dock);
    out.dockChildrenOutside = [];
    if (dock) {
      Array.prototype.slice.call(dock.children).forEach(function (ch) {
        var cb2 = rect(ch);
        if (!inside(cb2, db, 1) || !inside(cb2, sb, 1)) out.dockChildrenOutside.push(String(ch.className) + ':' + fmt(cb2));
      });
    }
    out.dockOverflowX = !!(dock && dock.scrollWidth > dock.clientWidth + 1);
    out.dockOverflowY = !!(dock && dock.scrollHeight > dock.clientHeight + 1);
    out.dockScroll = dock ? { scrollW: dock.scrollWidth, clientW: dock.clientWidth, scrollH: dock.scrollHeight, clientH: dock.clientHeight } : null;
    var offers = one('.offers');
    out.offersOutside = [];
    all('.offer-row .offer').forEach(function (o) { if (!inside(rect(o), rect(offers), 1)) out.offersOutside.push(fmt(rect(o))); });
    var mapArea = one('.map-area');
    out.mapToolsOutside = [];
    all('.map-tools button, .map-caption').forEach(function (e) { if (!inside(rect(e), rect(mapArea), 1)) out.mapToolsOutside.push(String(e.className || e.getAttribute('data-action'))); });
    var main = one('.main-col');
    out.mainOverflowX = !!(main && main.scrollWidth > main.clientWidth + 1);
    out.mainOverflowY = !!(main && main.scrollHeight > main.clientHeight + 2);
    out.phase = (window.MFJ_APP && window.MFJ_APP.view && window.MFJ_APP.view.state) ? window.MFJ_APP.view.state.phase : null;
    out.modal = (window.MFJ_APP && window.MFJ_APP.view) ? window.MFJ_APP.view.modal : null;
  }
  return out;
}
function measure(mode) { return p.eval('(' + snap.toString() + ')(' + JSON.stringify(mode) + ')'); }

function playMidTurn() {
  // 掷骰 → 跳过动画 → 有 GO 选一张 → 点一张可用票（进入 PLAN 且票序 chip 可见）
  return clickSel('[data-action="roll"]').then(function () { return sleep(140); })
    .then(function () { return clickSel('[data-action="skip-dice"]'); }).then(function () { return sleep(160); })
    .then(function () {
      // GO,GO 需要选两次；最多处理两轮
      return ev('(function(){ var g=document.querySelector(".go-color"); if (g && !g.disabled) { g.click(); return true; } return false; })()')
        .then(function (clicked) {
          if (!clicked) return null;
          return sleep(100).then(function () {
            return ev('(function(){ var g=document.querySelector(".go-color"); if (g && !g.disabled) { g.click(); return true; } return false; })()');
          });
        });
    }).then(function () { return sleep(120); })
    .then(function () {
      return ev('(function(){ var btns=[].slice.call(document.querySelectorAll(\'[data-action^="pick:"]\')); for (var i=0;i<btns.length;i++){ if(!btns[i].disabled){ btns[i].click(); return btns[i].getAttribute("data-action"); } } return null; })()');
    }).then(function () { return sleep(120); });
}

function runCount(spec, count) {
  var rec = { count: count };
  // 1) 新开设置页（无存档）
  return ev('(function(){ try { localStorage.clear(); sessionStorage.clear(); } catch(e){} return true; })()')
    .then(reloadToSetup)
    .then(function () { return clickSel('[data-action="set-count:' + count + '"]'); }).then(function () { return sleep(80); })
    .then(function () { return measure('setup'); }).then(function (m) { rec.initial = m; })
    // 2) 开局初始（ROLL）
    .then(function () { return clickSel('[data-action="start-game"]'); })
    .then(function () {
      return waitFor('(function(){ return !window.__mfjOldDoc && !!document.querySelector(".players .seat-card") && !!document.querySelector(".dock") && window.MFJ_APP.view.screen === "game"; })()', 6000, '进入游戏');
    })
    .then(function () { return sleep(260); })
    .then(function () { return measure('game'); }).then(function (m) { rec.game = m; })
    // 3) 局内中段（掷骰/跳动画/选票后）
    .then(playMidTurn)
    .then(function () { return measure('game'); }).then(function (m) { m.mode = 'gameMid'; rec.gameMid = m; })
    // 4) 带续局卡的设置页
    .then(reloadToSetup)
    .then(function () { return clickSel('[data-action="set-count:' + count + '"]'); }).then(function () { return sleep(80); })
    .then(function () { return measure('setup'); }).then(function (m) { rec.resumed = m; })
    .then(function () { return rec; });
}

var chain = Promise.resolve();
VIEWPORTS.forEach(function (spec) {
  chain = chain.then(function () {
    return c.page(url, { width: spec.width, height: spec.height, dpr: spec.dpr, wait: 800 }).then(function (page) {
      p = page;
      var entry = { spec: spec, counts: [] };
      var inner = Promise.resolve();
      COUNTS.forEach(function (n) {
        inner = inner.then(function () { return runCount(spec, n); }).then(function (rec) { entry.counts.push(rec); });
      });
      return inner.then(function () { return page.close(); }).then(function () { out.viewports.push(entry); });
    });
  });
});

chain = chain.then(function () { return c.close(); })
  .then(function () { console.log(JSON.stringify(out)); })
  .catch(function (e) {
    out.__err = String(e && e.stack || e);
    console.log(JSON.stringify(out));
    try { c.close(); } catch (e2) {}
    process.exit(0);
  });
