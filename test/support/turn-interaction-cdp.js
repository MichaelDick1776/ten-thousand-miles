// 回合交互回归用 CDP 驱动（Node 9 兼容，无 npm 依赖；真实 headless Chrome + 真实点击 + rAF 动画）。
// 用法：node test/support/turn-interaction-cdp.js <review.html>   结果以单行 JSON 打印到 stdout。
// 覆盖 5 项：双骰同时揭晓 / GO,GO 两次顺序选色 / 选票不扣、出发才扣 / 结束本局二次确认 / 胜利后不可掷骰。
'use strict';
var path = require('path');
var cdp = require('./cdp.js');
var CDP = cdp.CDP, sleep = cdp.sleep;
var reviewFile = process.argv[2];
var out = {};
var p = null;
var c = new CDP();

function ev(expr) { return p.eval(expr); }
function click(sel) {
  return ev('(function(){var sel=' + JSON.stringify(sel) + '; var el=document.querySelector(sel); if(!el) throw new Error("no element " + sel); if(el.disabled) throw new Error("disabled " + sel); el.click(); return true;})()');
}
function waitFor(expr, timeoutMs) {
  var deadline = Date.now() + (timeoutMs || 5000);
  function loop() {
    return ev(expr).then(function (v) {
      if (v) return v;
      if (Date.now() > deadline) throw new Error('waitFor timeout: ' + expr);
      return sleep(30).then(loop);
    });
  }
  return loop();
}
function setInput(id, value) {
  return ev('(function(){var el=document.getElementById(' + JSON.stringify(id) + '); if(!el) throw new Error("no #' + id + '"); el.value=' + JSON.stringify(value) + '; el.dispatchEvent(new Event("input",{bubbles:true})); return true;})()');
}
// 在评审包设置页：切到 V7-partial、填固定输入并开新局（若已有上一局存档则先确认覆盖）。
function startV7(dice) {
  return ev('(function(){var d=document.querySelector("#pluginPanel"); if(d) d.open=true; var b=[].slice.call(document.querySelectorAll("[data-rv]")).filter(function(el){return el.getAttribute("data-rv")==="use-map:V7-partial";})[0]; if(b) b.click(); return true;})()')
    .then(function () { return sleep(260); })
    .then(function () { return ev('(function(){var d=document.querySelector("#pluginPanel"); if(d) d.open=true; document.querySelector(\'[data-action="set-count:2"]\').click(); return true;})()'); })
    .then(function () { return setInput('rvDice', dice); })
    .then(function () { return setInput('rvTickets', ''); })
    .then(function () { return setInput('rvDeck', 'C07 C05 C11 C10 C25 C06 C23 C24'); })
    .then(function () { return setInput('rvGoals', 'C10 C06 C05 C11'); })
    .then(function () { return sleep(80); })
    .then(function () { return click('[data-action="start-game"]'); })
    .then(function () { return sleep(120); })
    .then(function () { return ev('(function(){ var b=document.querySelector(\'[data-action="overwrite-confirm"]\'); if (b) { b.click(); return true; } return false; })()'); })
    .then(function () { return sleep(200); })
    .then(function () {
      return ev('(function(){ var v=MFJ_APP.view; if (v.screen !== "game") { var b=document.querySelector(\'[data-action="start-game"]\'); if (b) b.click(); } return v.screen; })()');
    })
    .then(function () { return sleep(200); })
    .then(function () { return ev('(function(){ var v=MFJ_APP.view; var b=document.querySelector(\'[data-action="overwrite-confirm"]\'); if (b) { b.click(); } return v.screen; })()'); })
    .then(function () { return sleep(200); });
}
function faces() {
  return ev('(function(){ function face(slot){ var f=slot && slot.querySelector("svg text"); return f ? f.textContent : null; } var pair=document.getElementById("dicePair"); var s0=document.getElementById("dieSlot0"), s1=document.getElementById("dieSlot1"); return { pair: !!pair, pairStage: pair && pair.getAttribute("data-stage"), pairRevealed: pair && pair.getAttribute("data-revealed"), label: pair && pair.getAttribute("aria-label"), face0: face(s0), face1: face(s1), filled0: !!(s0 && s0.querySelector("svg text")), filled1: !!(s1 && s1.querySelector("svg text")), gain: document.querySelector(".gain-label") && document.querySelector(".gain-label").textContent }; })()');
}

var chain = c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 800 }).then(function (page) { p = page; });

// ── 1) 双骰同时出结果：真实 rAF 动画播完后两颗骰子同时显示，滚动期间不显示结果 ──
chain = chain.then(function () { return startV7('blue,red; blue,red'); })
  .then(function () {
    return ev('(function(){ window.__mut=[]; window.__revealSnap=null; function face(slot){ var t=slot && slot.querySelector("svg text"); return t ? t.textContent : null; } window.__mo = new MutationObserver(function(recs){ for (var i=0;i<recs.length;i++){ var r=recs[i]; var tg=r.target; if (tg && tg.id === "app" && r.addedNodes && r.addedNodes.length) { var p=document.getElementById("dicePair"); var s0=document.getElementById("dieSlot0"), s1=document.getElementById("dieSlot1"); window.__revealSnap = { pairRevealed: p && p.getAttribute("data-revealed"), face0: face(s0), face1: face(s1), filled0: !!(s0 && s0.querySelector("svg text")), filled1: !!(s1 && s1.querySelector("svg text")), label: p && p.getAttribute("aria-label") }; } var t=tg && tg.closest ? tg.closest(".die-slot") : null; if(t && r.addedNodes && r.addedNodes.length) window.__mut.push([Math.round(performance.now()), t.id]); } }); window.__mo.observe(document.getElementById("app"), {childList:true, subtree:true}); return true; })()');
  })
  .then(function () {
    return ev('(function(){ document.querySelector(\'[data-action="roll"]\').click(); var v=MFJ_APP.view; window.__s = JSON.stringify(v.state); var pr=MFJ_APP.roll(); return { stage: v.diceRoll && v.diceRoll.stage, revealed: v.diceRoll && v.diceRoll.revealed, rollAgain: { ok: pr.ok, err: pr.error }, sameState: JSON.stringify(v.state) === window.__s, primary: document.querySelector(".btn-primary") && document.querySelector(".btn-primary").textContent, primaryAction: document.querySelector(".btn-primary") && document.querySelector(".btn-primary").getAttribute("data-action"), rollBtn: !!document.querySelector(\'[data-action="roll"]\'), skipBtn: !!document.querySelector(\'[data-action="skip-dice"]\') }; })()');
  })
  .then(function (r) {
    r.endBtnDisabled = null;
    return ev('(function(){ var btn=document.querySelector(\'[data-action="request-end-game"]\'); var rr=MFJ_APP.requestEndGame(); return { endDisabled: btn && btn.disabled, req: { ok: rr.ok, err: rr.error }, modal: MFJ_APP.view.modal }; })()').then(function (e) {
      out.end_during_dice = e;
      out.dice_start = r;
    });
  })
  .then(function () { return sleep(200); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var pair=document.getElementById("dicePair"); var f=[]; function face(slot){ var t=slot && slot.querySelector("svg text"); return t ? t.textContent : null; } f.push(face(document.getElementById("dieSlot0")), face(document.getElementById("dieSlot1"))); window.__firstFaces = f; return { anim: !!(v.diceRoll && !v.diceRoll.revealed), stage: v.diceRoll && v.diceRoll.stage, pairRevealed: pair && pair.getAttribute("data-revealed"), pairStage: pair && pair.getAttribute("data-stage"), label: pair && pair.getAttribute("aria-label"), faces: f }; })()');
  })
  .then(function (r) {
    out.dice_mid = r;
    // 滚动期：两颗骰子都在翻滚（动画中再掷骰必须被拒且不改规则局面）
    return ev('(function(){ var v=MFJ_APP.view; var pr=MFJ_APP.roll(); return { again: { ok: pr.ok, err: pr.error }, revealed: v.diceRoll && v.diceRoll.revealed }; })()').then(function (x) { out.dice_mid_guard = x; });
  })
  .then(function () { return waitFor('!!(MFJ_APP.view.diceRoll && MFJ_APP.view.diceRoll.revealed)', 3000); })
  .then(function () { return sleep(120); })
  .then(function () {
    return ev('(function(){ window.__mo.disconnect(); var v=MFJ_APP.view; var mut=window.__mut.slice(); return { revealed: v.diceRoll && v.diceRoll.revealed, stage: v.diceRoll && v.diceRoll.stage, roll: v.diceRoll && v.diceRoll.roll, mut: mut, firstFaces: window.__firstFaces, revealSnap: window.__revealSnap, phase: v.state.phase, stateRoll: v.state.turn.roll }; })()');
  })
  .then(function (r) {
    return faces().then(function (f) {
      out.dice_end = { revealed: r.revealed, stage: r.stage, roll: r.roll, stateRoll: r.stateRoll, phase: r.phase, mut: r.mut, firstFaces: r.firstFaces, revealSnap: r.revealSnap, dom: f };
    });
  })
  .then(function () { return p.close(); });

// ── 2) GO,GO：两次顺序选色，第 2 次选完才进入 PLAN ──
chain = chain.then(function () { return c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 800 }); })
  .then(function (page) { p = page; return startV7('GO,GO; GO,GO'); })
  .then(function () { return click('[data-action="roll"]'); })
  .then(function () { return waitFor('!!(MFJ_APP.view.diceRoll && MFJ_APP.view.diceRoll.revealed)', 3000); })
  .then(function () { return sleep(100); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var go=document.querySelector(".go-card"); var btn=document.querySelector(".btn-primary"); return { revealed: v.diceRoll && v.diceRoll.revealed, roll: v.diceRoll && v.diceRoll.roll, phase: v.state.phase, pending: v.publicView.turn.pendingGo, sel: v.state.turn.goSelections.slice(), goCardHeading: go && go.querySelector("h2") && go.querySelector("h2").textContent, goCardNote: go && go.querySelector(".go-card p") && go.querySelector("p") && go.querySelector("p").textContent, goCards: document.querySelectorAll(".go-card").length, goButtons: document.querySelectorAll(".go-color").length, primary: btn && btn.textContent, primaryDisabled: btn && btn.disabled, rollBtn: !!document.querySelector(\'[data-action="roll"]\'), departBtn: !!document.querySelector(\'[data-action="depart"]\'), tickets: v.state.players[0].tickets.slice() }; })()');
  })
  .then(function (r) { out.go_before = r; return ev('(function(){ var g=document.querySelector(".go-card"); var m=document.querySelector(".map-area"); if(!g||!m) return null; var ov=function(a,b){ var w=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left)), h=Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)); return Math.round(w*h); }; var a=g.getBoundingClientRect(), b=m.getBoundingClientRect(); return { inDock: !!g.closest(".dock"), mapOverlap: ov(a,b), cardW: Math.round(a.width), cardH: Math.round(a.height), modal: g.getAttribute("aria-modal") }; })()'); })
  .then(function (g) { out.go_geom = g; return click('[data-action="go-collapse"]'); })
  .then(function () { return sleep(60); })
  .then(function () { return ev('(function(){ var s=document.querySelector(".go-strip"); var m=document.querySelector(".map-area"); var a=s&&s.getBoundingClientRect(); var b=m&&m.getBoundingClientRect(); var ov=function(a,b){ var w=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left)), h=Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)); return Math.round(w*h); }; var f=document.activeElement; return { strip: !!s, card: !!document.querySelector(".go-card"), stripH: a?Math.round(a.height):0, stripW: a?Math.round(a.width):0, inDock: !!(s && s.closest(".dock")), mapOverlap: (a&&b)?ov(a,b):-1, expanded: s && s.getAttribute("aria-expanded"), colors: document.querySelectorAll(".go-color").length, focus: f && f.getAttribute("data-action"), pending: MFJ_APP.view.publicView.turn.pendingGo, sel: MFJ_APP.view.state.turn.goSelections.slice(), phase: MFJ_APP.view.state.phase }; })()'); })
  .then(function (r) { out.go_collapsed = r; return click('[data-action="go-expand"]'); })
  .then(function () { return sleep(60); })
  .then(function () { return ev('(function(){ return { card: !!document.querySelector(".go-card"), strip: !!document.querySelector(".go-strip"), colors: document.querySelectorAll(".go-color").length, pending: MFJ_APP.view.publicView.turn.pendingGo, sel: MFJ_APP.view.state.turn.goSelections.slice(), phase: MFJ_APP.view.state.phase }; })()'); })
  .then(function (r) { out.go_expanded = r; return click('[data-action="choose:blue"]'); })
  .then(function () { return sleep(80); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var go=document.querySelector(".go-card"); var btn=document.querySelector(".btn-primary"); return { phase: v.state.phase, pending: v.publicView.turn.pendingGo, sel: v.state.turn.goSelections.slice(), goCardText: go && go.textContent.slice(0, 60), goCards: document.querySelectorAll(".go-card").length, tickets: v.state.players[0].tickets.slice(), primary: btn && btn.textContent, primaryDisabled: btn && btn.disabled, rollBtn: !!document.querySelector(\'[data-action="roll"]\'), departBtn: !!document.querySelector(\'[data-action="depart"]\') }; })()');
  })
  .then(function (r) { out.go_first = r; return click('[data-action="choose:green"]'); })
  .then(function () { return sleep(80); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var btn=document.querySelector(".btn-primary"); var pair=document.getElementById("dicePair"); return { phase: v.state.phase, pending: v.publicView.turn.pendingGo, sel: v.state.turn.goSelections.slice(), goCard: !!document.querySelector(".go-card"), tickets: v.state.players[0].tickets.slice(), primary: btn && btn.textContent, primaryAction: btn && btn.getAttribute("data-action"), primaryDisabled: btn && btn.disabled, label: pair && pair.getAttribute("aria-label") }; })()');
  })
  .then(function (r) { out.go_second = r; return ev('(function(){ var rr=MFJ_APP.chooseColor("red"); return {ok: rr.ok, err: rr.error}; })()'); })
  .then(function (r) { out.go_extra = r; return p.close(); });

// ── 3) 出发才扣票：选票/规划/撤回不扣（状态票数与玩家栏票数都不变），出发时才扣 ──
chain = chain.then(function () { return c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 800 }); })
  .then(function (page) { p = page; return startV7('blue,red; blue,red'); })
  .then(function () { return click('[data-action="roll"]'); })
  .then(function () { return sleep(140); })
  .then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; function counts(){ var b=document.querySelectorAll(".ticket"); var a=[]; for (var i=0;i<b.length;i++) a.push(b[i].querySelector(".t-count").textContent); return a.join(","); } var seats=document.querySelectorAll(".seat-tickets"); return { phase: v.state.phase, stateTickets: v.state.players[0].tickets.join(","), publicTickets: v.publicView.players[0].ticketCount, walletCount: document.getElementById("walletCount").textContent, ticketCounts: counts(), seatTickets: seats[0] ? seats[0].textContent : null }; })()');
  })
  .then(function (r) { out.tickets_before = r; return click('[data-action="pick:blue"]'); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; function counts(){ var b=document.querySelectorAll(".ticket"); var a=[]; for (var i=0;i<b.length;i++) a.push(b[i].querySelector(".t-count").textContent); return a.join(","); } var seats=document.querySelectorAll(".seat-tickets"); return { phase: v.state.phase, plan: v.state.turn.planColors.join(","), stateTickets: v.state.players[0].tickets.join(","), publicTickets: v.publicView.players[0].ticketCount, walletCount: document.getElementById("walletCount").textContent, ticketCounts: counts(), seatTickets: seats[0] ? seats[0].textContent : null, chips: document.getElementById("planChips").textContent }; })()');
  })
  .then(function (r) { out.tickets_after_pick1 = r; return click('[data-action="pick:red"]'); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; function counts(){ var b=document.querySelectorAll(".ticket"); var a=[]; for (var i=0;i<b.length;i++) a.push(b[i].querySelector(".t-count").textContent); return a.join(","); } var seats=document.querySelectorAll(".seat-tickets"); return { plan: v.state.turn.planColors.join(","), route: v.publicView.route.path.join(">"), stateTickets: v.state.players[0].tickets.join(","), publicTickets: v.publicView.players[0].ticketCount, walletCount: document.getElementById("walletCount").textContent, ticketCounts: counts(), seatTickets: seats[0] ? seats[0].textContent : null }; })()');
  })
  .then(function (r) { out.tickets_after_pick2 = r; return click('[data-action="undo"]'); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; return { plan: v.state.turn.planColors.join(","), stateTickets: v.state.players[0].tickets.join(","), publicTickets: v.publicView.players[0].ticketCount }; })()');
  })
  .then(function (r) { out.tickets_after_undo = r; return click('[data-action="pick:red"]'); })
  .then(function () { return click('[data-action="depart"]'); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; return { phase: v.state.phase, stateTickets: v.state.players[0].tickets.join(","), publicTickets: v.publicView.players[0].ticketCount, seatTickets: document.querySelector(".seat-tickets") && document.querySelector(".seat-tickets").textContent, settleTickets: v.state.lastSettlement && v.state.lastSettlement.spentTickets ? v.state.lastSettlement.spentTickets.join(",") : null }; })()');
  })
  .then(function (r) { out.tickets_after_depart = r; })
  // 下一回合不得沿用上一回合的旧骰面（换人 / 原地结束 / 结算后清掉旧骰子展示）
  .then(function () { return click('[data-action="skip"]'); })
  .then(function () { return click('[data-action="next"]'); })
  .then(function () { return click('[data-action="handoff-ready"]'); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var pair=document.getElementById("dicePair"); var btn=document.querySelector(\'[data-action="request-end-game"]\'); return { phase: v.state.phase, active: v.state.activeIndex, modal: v.modal, diceRoll: v.diceRoll, emptyDice: document.querySelectorAll("#dicePair .die.empty").length, dicePairClass: pair && pair.className, gain: document.querySelector(".gain-label") && document.querySelector(".gain-label").textContent, endBtnDisabled: btn && btn.disabled }; })()');
  })
  .then(function (r) { out.next_turn_dice = r; return p.close(); });

// ── 4) 结束本局二次确认：入口 → 确认框 → 取消保留原状态 → 确认进入终局 ──
chain = chain.then(function () { return c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 800 }); })
  .then(function (page) { p = page; return startV7('blue,red; blue,red'); })
  .then(function () { return click('[data-action="roll"]'); })
  .then(function () { return sleep(140); })
  .then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="pick:blue"]'); })
  .then(function () { return sleep(60); })
  .then(function () {
    return ev('(function(){ var btn=document.querySelector(\'[data-action="request-end-game"]\'); window.__before = JSON.stringify(MFJ_APP.view.state); return { btn: !!btn, label: btn && btn.textContent, aria: btn && btn.getAttribute("aria-label"), disabled: btn && btn.disabled }; })()');
  })
  .then(function (r) { out.end_entry = r; return click('[data-action="request-end-game"]'); })
  .then(function () { return sleep(60); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var layer=document.querySelector("#confirmEndLayer"); var cancel=document.querySelector(\'[data-action="cancel-end-game"]\'); var ok=document.querySelector(\'[data-action="confirm-end-game"]\'); return { layer: !!layer, h2: layer && layer.querySelector("h2").textContent, hasCancel: !!cancel, hasConfirm: !!ok, cancelText: cancel && cancel.textContent, confirmText: ok && ok.textContent, modal: v.modal, phase: v.state.phase, screen: v.screen, sameState: JSON.stringify(v.state) === window.__before, endLayer: !!document.querySelector("#endGameLayer") }; })()');
  })
  .then(function (r) { out.end_prompt = r; return click('[data-action="cancel-end-game"]'); })
  .then(function () { return sleep(60); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; return { layer: !!document.querySelector("#confirmEndLayer"), modal: v.modal, screen: v.screen, phase: v.state.phase, plan: v.state.turn.planColors.join(","), tickets: v.state.players[0].tickets.join(","), sameState: JSON.stringify(v.state) === window.__before, chips: document.getElementById("planChips").textContent, endLayer: !!document.querySelector("#endGameLayer") }; })()');
  })
  .then(function (r) { out.end_cancel = r; return click('[data-action="request-end-game"]'); })
  .then(function () { return sleep(40); })
  .then(function () { return click('[data-action="confirm-end-game"]'); })
  .then(function () { return sleep(80); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var layer=document.querySelector("#endGameLayer"); var es=MFJ_APP.endSummaryData(); return { modal: v.modal, screen: v.screen, phase: v.state.phase, endLayer: !!layer, confirmLayer: !!document.querySelector("#confirmEndLayer"), h2: layer && layer.querySelector("h2") && layer.querySelector("h2").textContent, tickets: v.state.players[0].tickets.join(","), plan: v.state.turn.planColors.join(","), endedEarly: es && es.endedEarly, standings: es && es.standings.map(function(s){return s.name+":"+s.points;}).join(","), endBtnDisabled: document.querySelector(\'[data-action="request-end-game"]\') && document.querySelector(\'[data-action="request-end-game"]\').disabled }; })()');
  })
  .then(function (r) { out.end_confirm = r; return ev('(function(){ var rr=MFJ_APP.requestEndGame(); return {ok: rr.ok, err: rr.error}; })()'); })
  .then(function (r) { out.end_again = r; return p.close(); });

// ── 5) 胜利后不可掷骰：QA-harbor Q47 五回合打到 WON ──
chain = chain.then(function () { return c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 800 }); })
  .then(function (page) {
    p = page;
    return ev('(function(){var d=document.querySelector("#pluginPanel"); if(d) d.open=true; var b=[].slice.call(document.querySelectorAll("[data-rv]")).filter(function(el){return el.getAttribute("data-rv")==="use-map:QA-harbor";})[0]; if(b) b.click(); return true;})()')
      .then(function () { return sleep(260); })
      .then(function () { return ev('(function(){var d=document.querySelector("#pluginPanel"); if(d) d.open=true; document.querySelector(\'[data-action="set-count:2"]\').click(); return true;})()'); })
      .then(function () { return setInput('rvDice', 'blue,yellow; purple,purple; red,green; purple,purple; blue,yellow'); })
      .then(function () { return setInput('rvTickets', ''); })
      .then(function () { return setInput('rvDeck', 'park books C01 stage clock'); })
      .then(function () { return setInput('rvGoals', 'C01 stage'); })
      .then(function () { return sleep(80); })
      .then(function () { return click('[data-action="start-game"]'); })
      .then(function () { return sleep(120); })
      .then(function () { return ev('(function(){ var b=document.querySelector(\'[data-action="overwrite-confirm"]\'); if (b) b.click(); return true; })()'); })
      .then(function () { return sleep(220); });
  })
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="pick:blue"]'); }).then(function () { return click('[data-action="depart"]'); }).then(function () { return click('[data-action="skip"]'); })
  .then(function () { return click('[data-action="next"]'); }).then(function () { return click('[data-action="handoff-ready"]'); })
  .then(function () { return sleep(60); })
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="stop"]'); }).then(function () { return sleep(40); })
  .then(function () { return click('[data-action="handoff-ready"]'); })
  .then(function () { return sleep(60); })
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="pick:red"]'); }).then(function () { return click('[data-action="depart"]'); }).then(function () { return click('[data-action="skip"]'); })
  .then(function () { return click('[data-action="next"]'); }).then(function () { return click('[data-action="handoff-ready"]'); })
  .then(function () { return sleep(60); })
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="stop"]'); }).then(function () { return sleep(40); })
  .then(function () { return click('[data-action="handoff-ready"]'); })
  .then(function () { return sleep(60); })
  .then(function () { return click('[data-action="roll"]'); }).then(function () { return sleep(140); }).then(function () { return click('[data-action="skip-dice"]'); })
  .then(function () { return click('[data-action="pick:blue"]'); }).then(function () { return click('[data-action="depart"]'); }).then(function () { return click('[data-action="skip"]'); })
  .then(function () { return sleep(80); })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; window.__won = JSON.stringify(v.state); return { phase: v.state.phase, screen: v.screen, modal: v.modal, winner: v.state.winner && v.state.winner.seat, winnerPoints: v.state.winner && v.state.winner.finalPoints, rollBtn: !!document.querySelector(\'[data-action="roll"]\'), primary: document.querySelector(".btn-primary") && document.querySelector(".btn-primary").textContent, primaryAction: document.querySelector(".btn-primary") && document.querySelector(".btn-primary").getAttribute("data-action"), endBtnDisabled: document.querySelector(\'[data-action="request-end-game"]\') && document.querySelector(\'[data-action="request-end-game"]\').disabled }; })()');
  })
  .then(function (r) { out.won = r; })
  .then(function () {
    return ev('(function(){ var v=MFJ_APP.view; var r1=MFJ_APP.roll(); var r2=MFJ_APP.roll({reveal:true}); var r3=MFJ_APP.rollAndReveal(); var r4=MFJ_APP.dispatch({type:"ROLL_DICE"}); MFJ_UI.handleAction("roll"); return { r1:{ok:r1.ok, err:r1.error}, r2:{ok:r2.ok, err:r2.error}, r3:{ok:r3.ok, err:r3.error}, r4:{ok:r4.ok, err:r4.error}, same: JSON.stringify(v.state) === window.__won, phase: v.state.phase, rollBtn: !!document.querySelector(\'[data-action="roll"]\'), primary: document.querySelector(".btn-primary") && document.querySelector(".btn-primary").textContent }; })()');
  })
  .then(function (r) { out.won_roll = r; return p.close(); });

// ── 5b) “已有赢家”但阶段不是 WON/DRAW（例如被过早放回 ROLL 的异常局面）：controller 入口同样拒绝掷骰 ──
chain = chain.then(function () { return c.page('file://' + reviewFile, { width: 1440, height: 900, wait: 800 }); })
  .then(function (page) { p = page; return startV7('blue,red; blue,red'); })
  .then(function () {
    return ev('(function(){ var st=JSON.parse(JSON.stringify(MFJ_APP.view.state)); st.winner = { seat: 1, playerIndex: 0, playerId: st.players[0].id, name: st.players[0].name, cityId: st.players[0].cityId, finalPoints: 12, earnedPoints: 12, goalCityId: st.players[0].goalCityId, cardPoints: 0, endedEarly: true }; MFJ_APP.adoptState(st, {}); var before=JSON.stringify(MFJ_APP.view.state); var r1=MFJ_APP.roll(); var r2=MFJ_APP.roll({reveal:true}); var r3=MFJ_APP.rollAndReveal(); var r4=MFJ_APP.dispatch({type:"ROLL_DICE"}); return { phaseBefore: st.phase, r1:{ok:r1.ok, err:r1.error}, r2:{ok:r2.ok, err:r2.error}, r3:{ok:r3.ok, err:r3.error}, r4:{ok:r4.ok, err:r4.error}, same: JSON.stringify(MFJ_APP.view.state) === before }; })()');
  })
  .then(function (r) { out.winner_guard = r; return p.close(); });

chain = chain.then(function () { return c.close(); })
  .then(function () { console.log(JSON.stringify(out)); })
  .catch(function (e) {
    out.__err = String(e && e.stack || e);
    console.log(JSON.stringify(out));
    try { c.close(); } catch (e2) {}
    process.exit(0);
  });
