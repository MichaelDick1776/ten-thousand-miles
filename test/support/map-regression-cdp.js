// 地图回归用 CDP 驱动（Node 9 兼容，无 npm 依赖；真实 headless Chrome + 真实鼠标/滚轮/触摸输入）。
// 用法：node test/support/map-regression-cdp.js <release.html> <review.html>   结果以单行 JSON 打印到 stdout。
// 覆盖 5 项：
//   1. 底图与节点同步平移缩放（普通滚轮平移、Ctrl+滚轮以光标为锚点缩放；底图/节点/标签/路线同步）
//   2. 拖动结束不误点城市（从城市标签起手拖动不开卡；拖出地图松手后第一次单击仍能开卡；单击标签开卡）
//   3. 双指捏合以中点为锚点缩放并跟随平移；捏合后点城正常
//   4. 三档细节与路线编号（global/region/close + 滞回；各档标签/地标数量；全档规划线与顺序编号可见）
//   5. B 模式秘密终点不泄露（玩家栏/回合区/地图 DOM 无 goalCityId/goalCityName/目标；赢家仅 WON 后显示）
'use strict';
var path = require('path');
var cdp = require('./cdp.js');
var CDP = cdp.CDP, sleep = cdp.sleep;

var releaseFile = process.argv[2], reviewFile = process.argv[3];
var out = {};
var p = null;
var c = new CDP();

function ev(expr) { return p.eval(expr); }
function click(sel) {
  return ev('(function(){var sel=' + JSON.stringify(sel) + '; var el=document.querySelector(sel); if(!el) throw new Error("no element " + sel); if(el.disabled) throw new Error("disabled " + sel); el.click(); return true;})()');
}
function setInput(id, value) {
  return ev('(function(){var el=document.getElementById(' + JSON.stringify(id) + '); if(!el) throw new Error("no #' + id + '"); el.value=' + JSON.stringify(value) + '; el.dispatchEvent(new Event("input",{bubbles:true})); return true;})()');
}
function clickIf(sel) {
  return ev('(function(){ var el=document.querySelector(' + JSON.stringify(sel) + '); if (el && !el.disabled) { el.click(); return true; } return false; })()');
}
// 等待地图就绪（render 后 #mapSvg 已挂载且带视口变换），避免页面定时器抖动时首个评估落空
function ready() {
  var deadline = Date.now() + 8000;
  function loop() {
    return ev('(function(){ var s=document.getElementById("mapSvg"); return !!(s && s.getAttribute("id") && document.getElementById("mapViewport") && MFJ_APP.view && MFJ_APP.view.state && MFJ_APP.view.publicView); })()').then(function (ok) {
      if (ok) return true;
      if (Date.now() > deadline) throw new Error('地图未在 8 秒内就绪');
      return sleep(50).then(loop);
    });
  }
  return loop();
}
function installHelpers() {
  return ev('(function(){' +
    ' function rect(){ var r=document.getElementById("mapSvg").getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height}; }' +
    ' function st(){ var s=MFJ_UI.mapState(); var vp=document.getElementById("mapViewport"); var attr=vp?vp.getAttribute("transform"):null; var m=/translate\\((-?[\\d.]+) (-?[\\d.]+)\\) scale\\(([\\d.]+)\\)/.exec(attr||""); return {scale:s.scale,tx:s.tx,ty:s.ty,fitted:s.fitted,lod:s.lod,attr:attr,attrScale:m?Number(m[3]):null,attrTx:m?Number(m[1]):null,attrTy:m?Number(m[2]):null,viewLod:MFJ_APP.view.lod.level,viewRatio:MFJ_APP.view.lod.ratio}; }' +
    ' function ctr(el){ if(!el) return null; var b=el.getBoundingClientRect(); return {x:b.x+b.width/2,y:b.y+b.height/2,w:b.width,h:b.height}; }' +
    ' window.__T={rect:rect, st:st, ctr:ctr,' +
    '   dot:function(id){ return ctr(document.querySelector(\'#mapSvg .city-dot[data-city-dot="\'+id+\'"]\')); },' +
    '   label:function(id){ return ctr(document.querySelector(\'#mapSvg .city-label[data-city="\'+id+\'"]\')); },' +
    '   labelText:function(id){ var g=document.querySelector(\'#mapSvg .city-label[data-city="\'+id+\'"]\'); return g && g.querySelector("text") ? g.querySelector("text").textContent : null; },' +
    '   edge:function(from,to){ var g=document.querySelector(\'#mapSvg .edge[data-edge="\'+from+\'-\'+to+\'"]\') || document.querySelector(\'#mapSvg .edge[data-edge="\'+to+\'-\'+from+\'"]\'); return ctr(g); },' +
    '   backdrop:function(){ var g=document.querySelector("#mapSvg .backdrop-layer .bd-land"); if(!g) return null; var gs=g.querySelectorAll("polygon"); var b=(gs[0]||g).getBoundingClientRect(); return {x:b.x,y:b.y,w:b.width,h:b.height}; },' +
    '   snapshot:function(ids){ var s=st(), r=rect(); var o={st:s, rect:r, chip:(document.getElementById("lodChip")||{}).textContent, stats:MFJ_UI.mapStats(), dots:{}, labels:{}, edges:{}, backdrop:null}; (ids&&ids.dots||[]).forEach(function(id){ o.dots[id]=window.__T.dot(id); }); (ids&&ids.labels||[]).forEach(function(id){ o.labels[id]=window.__T.label(id); }); (ids&&ids.edges||[]).forEach(function(e){ o.edges[e]=window.__T.edge(e.split("-")[0], e.split("-")[1]); }); o.backdrop=window.__T.backdrop(); return o; }' +
    ' }; return true; })()');
}
function startFromSetup() {
  return click('[data-action="start-game"]').then(function () { return sleep(160); })
    .then(function () { return clickIf('[data-action="overwrite-confirm"]'); }).then(function (did) {
      if (did) return sleep(280);
      return sleep(120);
    })
    .then(function () { return ev('MFJ_APP.view.screen'); })
    .then(function (screen) { return ready().then(function () { return screen; }); });
}
function dragMouse(x, y, dx, dy, steps) {
  steps = steps || 6;
  var chain = p.mouse('mouseMoved', x, y).then(function () { return p.mouse('mousePressed', x, y); });
  for (var i = 1; i <= steps; i++) {
    (function (k) { chain = chain.then(function () { return p.mouse('mouseMoved', x + dx * k / steps, y + dy * k / steps, { buttons: 1 }); }).then(function () { return sleep(16); }); })(i);
  }
  return chain.then(function () { return p.mouse('mouseReleased', x + dx, y + dy); }).then(function () { return sleep(160); });
}
function clickMouse(x, y) {
  return p.mouse('mouseMoved', x, y).then(function () { return p.mouse('mousePressed', x, y); }).then(function () { return p.mouse('mouseReleased', x, y); }).then(function () { return sleep(160); });
}
function modalInfo() {
  return ev('(function(){ var v=MFJ_APP.view; return { modal:v.modal, card:v.cityCard?v.cityCard.id:null }; })()');
}

var chain = c.page('file://' + releaseFile, { width: 1440, height: 900, wait: 900 }).then(function (page) { p = page; return installHelpers(); });

// ══════════ 1) 正式包 CN64：底图与节点同步平移缩放（普通滚轮只平移；Ctrl+滚轮以光标为锚点缩放） ══════════
chain = chain.then(function () { return startFromSetup(); })
  .then(function (screen) { if (screen !== 'game') throw new Error('正式包未进入游戏: ' + screen); })
  .then(function () {
    return ev('(function(){ MFJ_UI.resetMapView(); var r=__T.rect(); return {r:r, snap:__T.snapshot({dots:["C28","C16"],labels:[],edges:["C34-C01"]})}; })()');
  })
  .then(function (o) {
    var r = o.r, s0 = o.snap;
    var px = Math.round(r.x + r.w * 0.5), py = Math.round(r.y + r.h * 0.5);
    return p.wheel(px, py, -25, -40).then(function () { return sleep(160); }).then(function () {
      return ev('__T.snapshot({dots:["C28","C16"],labels:[],edges:["C34-C01"],backdrop:true})');
    }).then(function (s1) {
      out.pan = { before: s0, after: s1, wheel: { dx: -25, dy: -40 } };
      // Ctrl+滚轮以光标为锚点缩放（光标在非中心位置）
      return ev('(function(){ MFJ_UI.resetMapView(); var r=__T.rect(); return {r:r, snap:__T.snapshot({dots:["C28","C16"],labels:[],edges:["C34-C01"],backdrop:true})}; })()').then(function (o2) {
        var r2 = o2.r, s2 = o2.snap;
        var ax = Math.round(r2.x + r2.w * 0.35), ay = Math.round(r2.y + r2.h * 0.4);
        return p.wheel(ax, ay, 0, -30, 2).then(function () { return sleep(160); }).then(function () {
          return ev('__T.snapshot({dots:["C28","C16"],labels:[],edges:["C34-C01"],backdrop:true})');
        }).then(function (s3) {
          out.zoom = { before: s2, after: s3, cursor: { x: ax, y: ay } };
        });
      });
    });
  })
  // ══════════ 4a) 正式包 CN64：三档细节与滞回、各档标签/地标数量 ══════════
  .then(function () {
    return ev('(function(){' +
      ' function snap(tag, fn){ MFJ_UI.resetMapView(); fn(); var st=__T.st(), s=MFJ_UI.mapStats(); return {tag:tag, level:s.level, dataLevel:s.level, chip:(document.getElementById("lodChip")||{}).textContent, ratio:st.viewRatio, viewLod:st.viewLod, labels:s.labels, landmarks:s.landmarks, assets:s.landmarkAssets, placeholders:s.landmarkPlaceholders, forks:s.forks, backdrop:s.backdrop, provinceLabels:s.provinceLabels, cityLabelsInView:s.cityLabelsInView, cityDotsInView:s.cityDotsInView, labelOverlaps:s.labelOverlaps, labelOverlapList:s.labelOverlapList, dots:s.dots, edges:s.edges, edgeOpacity:s.edgeOpacity}; }' +
      ' var cx=Math.round(__T.rect().x+__T.rect().w/2), cy=Math.round(__T.rect().y+__T.rect().h/2);' +
      ' var seq=[];' +
      ' seq.push(snap("fit", function(){}));' +
      ' seq.push(snap("zoom1.3", function(){ MFJ_UI.zoomAbout(1.3, cx, cy); }));' +
      ' seq.push(snap("region1.6", function(){ MFJ_UI.zoomAbout(1.6, cx, cy); }));' +
      ' seq.push(snap("close", function(){ MFJ_UI.zoomAbout(1.6, cx, cy); MFJ_UI.zoomAbout(1.6, cx, cy); }));' +
      ' seq.push(snap("close4", function(){ MFJ_UI.zoomAbout(1.6, cx, cy); MFJ_UI.zoomAbout(4, cx, cy); }));' +
      ' return seq; })()');
  }).then(function (seq) { out.lod = seq; })
  .then(function () {
    // 滞回：1.5 进区域 → 缩小到 1.4（阈值 1.35−0.12=1.23 以内）仍区域 → 1.2 回全局；一步大跳到 3 只升一档
    return ev('(function(){' +
      ' function lv(){ return MFJ_UI.mapStats().level; }' +
      ' function norm(){ MFJ_UI.resetMapView(); MFJ_UI.resetMapView(); }' + // 每次 notifyView 最多降一档：复位两次确保回到全局档
      ' function to(r){ var f=MFJ_APP.view.lod.ratio; MFJ_UI.zoomAbout(r/f, 500, 300); }' +
      ' var o={}; norm(); o.fit=lv();' +
      ' to(1.46); o.at1_46=lv();' + // 区域阈值 1.35 + 缓冲 0.12 = 1.47：缓冲带（1.23–1.47）内不升档
      ' to(1.48); o.at1_48=lv();' + // 超过 1.47 升到区域档
      ' to(1.4); o.at1_4=lv();' +   // 缓冲带内保持区域档
      ' to(1.22); o.at1_22=lv();' + // ≤1.23 回全局档
      ' norm(); MFJ_UI.zoomAbout(3, 500, 300); o.jump3=lv();' + // 一步大跳只升一档（先到区域）
      ' to(2.41); o.at2_41=lv();' + // 近景阈值 2.3 + 0.12 = 2.42：缓冲带（2.18–2.42）内保持区域档
      ' to(2.43); o.at2_43=lv();' + // 超过 2.42 升到近景档
      ' to(2.2); o.at2_2=lv();' +   // 缓冲带内保持近景档
      ' to(2.1); o.at2_1=lv();' +   // ≤2.18 回区域档
      ' MFJ_UI.resetMapView(); o.resetFromRegionOnce=lv();' + // 复位后比例 1 → 只降一档回全局档
      ' return o; })()');
  }).then(function (o) { out.hysteresis = o; })
  .then(function () { return p.close(); });

// ══════════ 5d) 正式包 CN64：B 模式起步（玩家栏/回合区不显示目标；地图 DOM 无 goal 字段） ══════════
chain = chain.then(function () { return c.page('file://' + releaseFile, { width: 1440, height: 900, wait: 900 }); })
  .then(function (page) { p = page; return installHelpers(); })
  .then(function () { return click('[data-action="set-mode:B"]'); })
  .then(function () { return startFromSetup(); })
  .then(function (screen) {
    if (screen !== 'game') throw new Error('正式包 B 模式未进入游戏: ' + screen);
    return ev('(function(){ var v=MFJ_APP.view; var st=v.state, pv=v.publicView; var bar=document.querySelector(".players"); var dock=document.querySelector(".dock"); var app=document.getElementById("app").innerHTML; var svg=document.getElementById("mapSvg"); var names=st.players.map(function(pl){ return v.map.citiesById[pl.goalCityId].name; }); var wheres=[].slice.call(document.querySelectorAll(".seat-where")).map(function(el){return el.textContent;}); return { mode:st.mode, phase:st.phase, goalNames:names, where:wheres, barText:bar.textContent, dockGoalRow:(dock.querySelector(".goal-row")||{}).textContent, appHasGoalKey: app.indexOf("goalCityId")!==-1 || app.indexOf("goalCityName")!==-1, svgHasGoal:/goal|终点/i.test(svg.innerHTML), pvGoalKeys: pv.players.map(function(x){ return ["goalCityId","goalCityName","atGoal"].filter(function(k){ return Object.prototype.hasOwnProperty.call(x,k); }); })}; })()');
  }).then(function (o) { out.releaseB = o; return p.close(); });

// ══════════ 3/4b/2) 评审包 V7：规划线三档可见；拖动不误点；拖出地图松手后单击仍开卡 ══════════
chain = chain.then(function () { return c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 900 }); })
  .then(function (page) { p = page; return installHelpers(); })
  .then(function () { return ev('(function(){var d=document.querySelector("#pluginPanel"); if(d)d.open=true; return true;})()'); })
  .then(function () { return click('[data-rv="load-v7"]'); }).then(function () { return sleep(400); })
  .then(ready)
  .then(function () { return ev('MFJ_APP.view.state && MFJ_APP.view.state.phase'); })
  .then(function (ph) { out.v7Phase = ph; })
  // 规划：真实点击两票（蓝→红）形成 2 段带编号规划线
  .then(function () { return click('[data-action="pick:blue"]'); }).then(function () { return sleep(100); })
  .then(function () { return click('[data-action="pick:red"]'); }).then(function () { return sleep(140); })
  .then(function () {
    return ev('(function(){' +
      ' function layerOrder(){ var svg=document.getElementById("mapSvg"); var names=["backdrop-layer","edge-layer","fork-layer","glow-layer","dot-layer","landmark-layer","label-layer","flag-layer","piece-layer","plan-layer","spot-layer"]; var vp=svg.querySelector("#mapViewport"); return names.map(function(n){ var el=vp.querySelector("."+n); return el?[].indexOf.call(vp.children, el):-1; }); }' +
      ' function snap(tag, fn){ MFJ_UI.resetMapView(); fn(); var st=__T.st(), s=MFJ_UI.mapStats(), r=__T.rect(); var steps=[].slice.call(document.querySelectorAll("#mapSvg .plan-step")).map(function(g){ var b=g.getBoundingClientRect(); var t=g.querySelector("text"); return {step:g.getAttribute("data-step"), text:t?t.textContent:null, w:b.width, h:b.height, cx:b.x+b.width/2, cy:b.y+b.height/2, inView:(b.x>=r.x-0.5 && b.y>=r.y-0.5 && b.x+b.width<=r.x+r.w+0.5 && b.y+b.height<=r.y+r.h+0.5)}; }); var segs=[].slice.call(document.querySelectorAll("#mapSvg .plan-seg")).map(function(g){ var b=g.getBoundingClientRect(); return {step:g.getAttribute("data-step"), color:g.getAttribute("data-color"), w:b.width, h:b.height}; }); return {tag:tag, level:s.level, dataLevel:s.level, chip:(document.getElementById("lodChip")||{}).textContent, planSteps:s.planSteps, planSegs:s.planSegs, steps:steps, segs:segs, order:layerOrder(), path: MFJ_APP.view.publicView.route.path.slice(), colors: MFJ_APP.view.publicView.route.planColors.slice()}; }' +
      ' function anchor(){ var r=__T.rect(); var g=document.querySelector("#mapSvg .plan-step"); if(!g) return {x:r.w/2,y:r.h/2}; var b=g.getBoundingClientRect(); return {x:b.x+b.width/2-r.x, y:b.y+b.height/2-r.y}; }' +
      ' var o={};' +
      ' o.global=snap("global", function(){});' +
      ' o.region=snap("region", function(){ var a=anchor(); MFJ_UI.zoomAbout(1.6, a.x, a.y); });' +
      ' o.close=snap("close", function(){ var a=anchor(); MFJ_UI.zoomAbout(1.6, a.x, a.y); a=anchor(); MFJ_UI.zoomAbout(1.6, a.x, a.y); });' +
      ' return o; })()');
  }).then(function (o) { out.plan = o; })
  // 单击标签开卡（D-1 锚点）
  .then(function () {
    return ev('(function(){ MFJ_UI.resetMapView(); return __T.ctr(document.querySelector(\'#mapSvg .spot-label[data-city="C05"]\')); })()');
  }).then(function (pt) {
    return clickMouse(pt.x, pt.y).then(modalInfo).then(function (m) {
      out.clickBeforeDrag = m;
      return clickIf('[data-action="close-city"]').then(function () { return sleep(120); });
    });
  })
  // 从城市标签起手拖动：平移生效且不开卡
  .then(function () {
    return ev('(function(){ MFJ_UI.resetMapView(); var pt=__T.ctr(document.querySelector(\'#mapSvg .spot-label[data-city="C05"]\')); return {pt:pt, st:__T.st()}; })()');
  }).then(function (o) {
    return dragMouse(o.pt.x, o.pt.y, 70, 26).then(function () {
      return ev('__T.st()').then(function (s1) {
        return modalInfo().then(function (m) { out.dragFromLabel = { before: o.st, after: s1, modal: m.modal, card: m.card }; });
      });
    });
  })
  // 拖动后单击同一标签仍能打开
  .then(function () {
    return ev('__T.ctr(document.querySelector(\'#mapSvg .spot-label[data-city="C05"]\'))');
  }).then(function (pt) {
    return sleep(300).then(function () { return clickMouse(pt.x, pt.y); }).then(modalInfo).then(function (m) {
      out.clickAfterDrag = m;
      return clickIf('[data-action="close-city"]').then(function () { return sleep(120); });
    });
  })
  // 拖出地图（在玩家栏上方松手）→ 不开卡、不卡死 → 立刻单击城市标签能正常打开、且点击本身不引起平移跳动
  .then(function () {
    return ev('(function(){ MFJ_UI.resetMapView(); var r=__T.rect(); return {r:r, st:__T.st()}; })()');
  }).then(function (o) {
    // 从地图中部起手向下拖到地图下缘之外（玩家栏内）松手
    var sx = Math.round(o.r.x + o.r.w * 0.5), sy = Math.round(o.r.y + o.r.h * 0.7);
    return dragMouse(sx, sy, 30, Math.round(o.r.y + o.r.h - sy + 30)).then(function () {
      return ev('__T.st()').then(function (s1) {
        return modalInfo().then(function (m) { out.dragOut = { before: o.st, after: s1, modal: m.modal, card: m.card }; });
      });
    });
  }).then(function () {
    return ev('(function(){ var pt=__T.ctr(document.querySelector(\'#mapSvg .spot-label[data-city="C25"]\')); return {pt:pt, st:__T.st()}; })()');
  }).then(function (o) {
    return clickMouse(o.pt.x, o.pt.y).then(function () {
      return ev('__T.st()').then(function (s1) {
        return modalInfo().then(function (m) { out.clickAfterDragOut = { before: o.st, after: s1, modal: m.modal, card: m.card }; });
      });
    });
  }).then(function () {
    // 拖动结束后若浏览器补发 click（落在空地图处）也不开卡
    return clickIf('[data-action="close-city"]').then(function () { return sleep(120); }).then(function () {
      return ev('(function(){ MFJ_UI.resetMapView(); var r=__T.rect(); return {x:r.x+r.w*0.5, y:r.y+r.h*0.5, st:__T.st()}; })()');
    }).then(function (o) {
      return dragMouse(o.x, o.y, -60, -30).then(function () { return sleep(320); }).then(function () {
        return modalInfo().then(function (m) { out.dragEmptyEnd = m; });
      });
    });
  })
  .then(function () { return p.close(); });

// ══════════ 3) 评审包 QA-harbor（触摸）：双指捏合以中点为锚点缩放并跟随平移；捏合后点城正常 ══════════
chain = chain.then(function () { return c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 900, touch: true }); })
  .then(function (page) { p = page; return installHelpers(); })
  .then(function () { return ev('(function(){var d=document.querySelector("#pluginPanel"); if(d)d.open=true; var b=[].slice.call(document.querySelectorAll("[data-rv]")).filter(function(el){return el.getAttribute("data-rv")==="use-map:QA-harbor";})[0]; if(b) b.click(); return !!b;})()'); })
  .then(function () { return sleep(300); })
  .then(function () { return click('[data-action="set-count:2"]'); })
  .then(function () { return startFromSetup(); })
  .then(function (screen) { if (screen !== 'game') throw new Error('QA-harbor 触摸页未进入游戏: ' + screen); })
  .then(function () {
    return ev('(function(){ MFJ_UI.resetMapView(); var r=__T.rect(); var cx=Math.round(r.x+r.w/2), cy=Math.round(r.y+r.h/2); var s0=__T.st(); var mapAt=function(sx,sy){ return {x:((sx-r.x)-s0.tx)/s0.scale, y:((sy-r.y)-s0.ty)/s0.scale}; }; return {r:r, cx:cx, cy:cy, s0:s0, map0:mapAt(cx,cy), mapAtMidFn:"ok"}; })()');
  }).then(function (o) {
    var cx = o.cx, cy = o.cy;
    var tp = function (a, b, c2, d2) { return [{ x: a, y: b, id: 1 }, { x: c2, y: d2, id: 2 }]; };
    var snap = function (tag, midX, midY) {
      return ev('(function(){ var s=__T.st(), r=__T.rect(); var mx=(((' + midX + ')-r.x)-s.tx)/s.scale, my=(((' + midY + ')-r.y)-s.ty)/s.scale; return {tag:' + JSON.stringify(tag) + ', st:s, modal:MFJ_APP.view.modal, mapAtMid:{x:mx,y:my}, rect:r}; })()');
    };
    return ev('JSON.stringify(__T.st())').then(function (s0json) {
      var s0 = JSON.parse(s0json);
      return p.touch('touchStart', tp(cx - 40, cy, cx + 40, cy)).then(function () { return sleep(120); })
        .then(function () { return p.touch('touchMove', tp(cx - 80, cy, cx + 80, cy)); }).then(function () { return sleep(180); })
        .then(function () { return snap('spread', cx, cy); })
        .then(function (sp) {
          return p.touch('touchMove', tp(cx - 80 + 25, cy - 10, cx + 80 + 25, cy - 10)).then(function () { return sleep(180); })
            .then(function () { return snap('midmove', cx + 25, cy - 10); })
            .then(function (mm) {
              return p.touch('touchEnd', []).then(function () { return sleep(220); })
                .then(function () { return snap('end', cx + 25, cy - 10); })
                .then(function (en) {
                  out.pinch = { s0: s0, spread: sp, midmove: mm, end: en };
                });
            });
        });
    });
  })
  .then(function () {
    // 捏合后点城：触摸 tap 一个城市标签（选视口内可见的标签）
    return ev('(function(){ var r=__T.rect(); var els=[].slice.call(document.querySelectorAll("#mapSvg .spot-label[data-city]")); for (var i=0;i<els.length;i++){ var b=els[i].getBoundingClientRect(); var x=b.x+b.width/2, y=b.y+b.height/2; var hit=document.elementFromPoint(x,y); if (x>r.x+12 && x<r.x+r.w-12 && y>r.y+12 && y<r.y+r.h-12 && hit && hit.closest && hit.closest(".spot-label[data-city]")===els[i]) return {id:els[i].getAttribute("data-city"), x:x, y:y}; } return null; })()');
  }).then(function (t) {
    out.pinchTarget = t;
    if (!t) return null;
    return p.touch('touchStart', [{ x: t.x, y: t.y, id: 7 }]).then(function () { return sleep(40); })
      .then(function () { return p.touch('touchEnd', []); }).then(function () { return sleep(280); })
      .then(function () { return modalInfo(); }).then(function (m) { out.tapAfterPinch = m; });
  })
  .then(function () { return p.close(); });

// ══════════ 5) 评审包 QA-harbor B 模式：全程不泄露秘密终点；赢家仅 WON 后显示 ══════════
function leakInit() {
  var src = [
    '(function(){',
    'window.__leak = function(tag){',
    '  var v=MFJ_APP.view, pv=v.publicView, st=v.state;',
    '  var goalIds=st.players.map(function(pl){return pl.goalCityId;});',
    '  var nameOf=function(id){ var c=v.map.citiesById[id]; return c?c.name:id; };',
    '  var goalNames=goalIds.map(nameOf);',
    '  var bar=document.querySelector(".players"), dock=document.querySelector(".dock"), svg=document.getElementById("mapSvg");',
    '  var wheres=[].slice.call(document.querySelectorAll(".players .seat-where")).map(function(el){return el.textContent;});',
    '  var curNames=st.players.map(function(pl){ return nameOf(pl.cityId); });',
    '  var whereHasGoalName=wheres.some(function(w,i){ return goalNames.some(function(n,j){ return n!==curNames[j] && w.indexOf(n)!==-1; }); });',
    '  var goalRow=(dock.querySelector(".goal-row")||{}).textContent||"";',
    '  var pvGoalKeys=pv.players.map(function(x){ return ["goalCityId","goalCityName","atGoal"].filter(function(k){ return Object.prototype.hasOwnProperty.call(x,k); }).length; });',
    '  var labels=[].slice.call(document.querySelectorAll("#mapSvg .city-label")).map(function(g){ return g.getAttribute("data-city"); });',
    '  var goalMarkers=0;',
    '  [].slice.call(svg.querySelectorAll("*")).forEach(function(el){ [].slice.call(el.attributes).forEach(function(a){ if(/goal|secret/i.test(a.name) || /goal|secret/i.test(a.value)) goalMarkers++; }); });',
    '  var appHtml=document.getElementById("app").innerHTML;',
    '  return { tag:tag, phase:st.phase, modal:v.modal, mode:st.mode, activeIdx:st.activeIndex,',
    '   pvGoalKeyCounts:pvGoalKeys, pvWinnerGoal: pv.winner ? nameOf(pv.winner.goalCityId) : null,',
    '   wheres:wheres, whereHasGoalName:whereHasGoalName, whereAllSecret:wheres.every(function(w){ return /终点保密$/.test(w); }), goalRow:goalRow,',
    '   barHasGoalRowText: /个人终点|目标/.test(bar.textContent),',
    '   appHasGoalKey: appHtml.indexOf("goalCityId")!==-1 || appHtml.indexOf("goalCityName")!==-1,',
    '   mapHasGoalAttr: goalMarkers>0, mapHasGoalText: /goal|secret|目标/.test(svg.innerHTML),',
    '   goalIds:goalIds, goalNames:goalNames, labels:labels };',
    '}; return true; })()'
  ].join('\n');
  return ev(src);
}
function leak(tag) { return ev('window.__leak(' + JSON.stringify(tag) + ')'); }

chain = chain.then(function () { return c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 900 }); })
  .then(function (page) { p = page; return installHelpers(); })
  .then(function () { return ev('(function(){var d=document.querySelector("#pluginPanel"); if(d)d.open=true; var b=[].slice.call(document.querySelectorAll("[data-rv]")).filter(function(el){return el.getAttribute("data-rv")==="use-map:QA-harbor";})[0]; if(b) b.click(); return !!b;})()'); })
  .then(function () { return sleep(300); })
  .then(function () { return click('[data-action="set-mode:B"]'); })
  .then(function () { return click('[data-action="set-count:2"]'); })
  .then(function () { return setInput('rvDice', 'blue,yellow; purple,purple; red,green; purple,purple; blue,yellow'); })
  .then(function () { return setInput('rvDeck', 'park books C01 stage clock'); })
  .then(function () { return setInput('rvGoals', 'C01 stage'); })
  .then(function () { return sleep(80); })
  .then(function () { return startFromSetup(); })
  .then(function (screen) { if (screen !== 'game') throw new Error('QA-harbor B 模式未进入游戏: ' + screen); })
  .then(leakInit)
  .then(function () { return leak('start'); })
  .then(function (r) {
    out.bmodeStages = [r];
    return ev('(function(){ var st=MFJ_APP.view.state; return {goalIds:st.players.map(function(pl){return pl.goalCityId;}), offers:MFJ_APP.view.publicView.offers.filter(Boolean).map(function(o){return o.cityId;}), labels:[].slice.call(document.querySelectorAll("#mapSvg .city-label")).map(function(g){return g.getAttribute("data-city");}), mode:st.mode}; })()');
  })
  .then(function (o) { out.bmodeStart = o; })
  // 长按查看：未按住不含目标名；按住满 2 秒显示“我的终点 · <城市>”；松手立即隐藏
  .then(function () { return click('[data-action="open-reveal"]'); }).then(function () { return sleep(120); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var name=v.map.citiesById[v.state.players[0].goalCityId].name; return {modal:v.modal, secret:document.getElementById("revealSecret").textContent, layerHasName: document.getElementById("revealLayer").textContent.indexOf(name)!==-1, btn:(function(){ var b=document.getElementById("revealHold").getBoundingClientRect(); return {x:b.x+b.width/2,y:b.y+b.height/2}; })()}; })()');
  }).then(function (o) {
    out.revealIdle = { modal: o.modal, secret: o.secret, layerHasName: o.layerHasName };
    var pt = o.btn;
    return p.mouse('mouseMoved', pt.x, pt.y).then(function () { return p.mouse('mousePressed', pt.x, pt.y); }).then(function () { return sleep(700); })
      .then(function () { return ev('(function(){ var v=MFJ_APP.view; var name=v.map.citiesById[v.state.players[0].goalCityId].name; return {phase:v.reveal&&v.reveal.phase, secret:document.getElementById("revealSecret").textContent, layerHasName: document.getElementById("revealLayer").textContent.indexOf(name)!==-1}; })()'); })
      .then(function (x) { out.revealHolding = x; return sleep(1600); })
      .then(function () { return ev('(function(){ var v=MFJ_APP.view; return {phase:v.reveal&&v.reveal.phase, secret:document.getElementById("revealSecret").textContent, data:v.revealGoalData}; })()'); })
      .then(function (x) { out.revealShown = x; return p.mouse('mouseReleased', pt.x, pt.y); }).then(function () { return sleep(220); })
      .then(function () { return ev('(function(){ var v=MFJ_APP.view; var name=v.map.citiesById[v.state.players[0].goalCityId].name; return {phase:v.reveal&&v.reveal.phase, secret:document.getElementById("revealSecret").textContent, layerHasName: document.getElementById("revealLayer").textContent.indexOf(name)!==-1, data:v.revealGoalData}; })()'); })
      .then(function (x) { out.revealReleased = x; return click('[data-action="close-reveal"]'); }).then(function () { return sleep(120); })
      .then(function () { return leak('afterReveal'); }).then(function (r) { out.bmodeStages.push(r); });
  })
  // 第 1 回合：小雨（1 号，终点灯塔）蓝票 码头→花园（悬赏 +3）
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); }).then(function () { return sleep(80); })
  .then(function () { return leak('t1_plan'); }).then(function (r) { out.bmodeStages.push(r); })
  .then(function () { return click('[data-action="pick:blue"]'); }).then(function () { return sleep(80); })
  .then(function () { return leak('t1_picked'); }).then(function (r) { out.bmodeStages.push(r); })
  .then(function () { return click('[data-action="depart"]'); }).then(function () { return sleep(60); })
  .then(function () { return leak('t1_moving'); }).then(function (r) { out.bmodeStages.push(r); })
  .then(function () { return click('[data-action="skip"]'); }).then(function () { return sleep(150); })
  .then(function () { return leak('t1_result'); }).then(function (r) { out.bmodeStages.push(r); })
  .then(function () { return click('[data-action="next"]'); }).then(function () { return click('[data-action="handoff-ready"]'); }).then(function () { return sleep(80); })
  // 第 2 回合：爸爸（2 号，终点剧场）原地结束
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="stop"]'); }).then(function () { return sleep(50); })
  .then(function () { return click('[data-action="handoff-ready"]'); }).then(function () { return sleep(80); })
  .then(function () { return leak('t2_done'); }).then(function (r) { out.bmodeStages.push(r); })
  // 第 3 回合：小雨 红票 花园→书屋（悬赏 +3，累计 6）
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="pick:red"]'); }).then(function () { return click('[data-action="depart"]'); }).then(function () { return click('[data-action="skip"]'); }).then(function () { return sleep(150); })
  .then(function () { return leak('t3_result'); }).then(function (r) { out.bmodeStages.push(r); })
  .then(function () { return click('[data-action="next"]'); }).then(function () { return click('[data-action="handoff-ready"]'); }).then(function () { return sleep(80); })
  // 第 4 回合：爸爸原地结束
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="stop"]'); }).then(function () { return sleep(50); })
  .then(function () { return click('[data-action="handoff-ready"]'); }).then(function () { return sleep(80); })
  // 第 5 回合：小雨 蓝票 书屋→灯塔（悬赏 +4，累计 10，停在个人终点 → WON）
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="pick:blue"]'); })
  .then(function () { return click('[data-action="depart"]'); }).then(function () { return sleep(70); })
  .then(function () { return leak('t5_moving_preWon'); }).then(function (r) { out.bmodeStages.push(r); })
  .then(function () { return click('[data-action="skip"]'); }).then(function () { return sleep(180); })
  .then(function () {
    return ev('(function(){ var r=window.__leak("t5_won"); var w=document.querySelector(".won-dialog"); r.wonDialog = w ? w.textContent : null; r.modalLayerModal = MFJ_APP.view.modal; return r; })()');
  }).then(function (r) {
    out.bmodeStages.push(r);
    return ev('(function(){ var bar=document.querySelector(".players"); var dock=document.querySelector(".dock"); return {barText:bar.textContent, dockGoalRow:(dock.querySelector(".goal-row")||{}).textContent, where:[].slice.call(document.querySelectorAll(".players .seat-where")).map(function(el){return el.textContent;})}; })()');
  }).then(function (r) { out.bmodeWonUi = r; })
  .then(function () { return p.close(); });

// ══════════ 5b) 评审包 QA-harbor B 模式提前结束：终局面板不显示未获胜玩家的个人终点 ══════════
chain = chain.then(function () { return c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 900 }); })
  .then(function (page) { p = page; return installHelpers(); })
  .then(function () { return ev('(function(){var d=document.querySelector("#pluginPanel"); if(d)d.open=true; var b=[].slice.call(document.querySelectorAll("[data-rv]")).filter(function(el){return el.getAttribute("data-rv")==="use-map:QA-harbor";})[0]; if(b) b.click(); return !!b;})()'); })
  .then(function () { return sleep(300); })
  .then(function () { return click('[data-action="set-mode:B"]'); })
  .then(function () { return click('[data-action="set-count:2"]'); })
  .then(function () { return setInput('rvDice', 'blue,yellow'); })
  .then(function () { return setInput('rvDeck', 'park books C01 stage clock'); })
  .then(function () { return setInput('rvGoals', 'clock stage'); })
  .then(function () { return sleep(80); })
  .then(function () { return startFromSetup(); })
  .then(function (screen) { if (screen !== 'game') throw new Error('QA-harbor B 提前结束页未进入游戏: ' + screen); })
  .then(leakInit)
  .then(function () { return click('[data-action="request-end-game"]'); }).then(function () { return sleep(120); })
  .then(function () { return clickIf('[data-action="confirm-end-game"]'); }).then(function (did) { out.earlyEndConfirm = did; return sleep(180); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var layer=document.getElementById("endGameLayer"); var txt=layer?layer.textContent:""; var r=window.__leak("earlyEnded"); r.modal=v.modal; r.endedText=txt; var goalNames=MFJ_APP.view.state.players.map(function(pl){ return MFJ_APP.view.map.citiesById[pl.goalCityId].name; }); r.endedHasGoalName=goalNames.some(function(n){ return txt.indexOf(n)!==-1; }); r.goalNames=goalNames; return r; })()');
  }).then(function (r) { out.bmodeEarlyEnded = r; })
  .then(function () { return p.close(); });

chain = chain.then(function () { return c.close(); })
  .then(function () { console.log(JSON.stringify(out)); })
  .catch(function (e) {
    out.__err = String(e && e.stack || e);
    console.log(JSON.stringify(out));
    try { c.close(); } catch (e2) {}
    process.exit(0);
  });
