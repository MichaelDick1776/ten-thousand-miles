/*
 * MyFirstJourney v1.2 — 回合交互回归测试（第 1 小批）
 * 运行: node test/ui-playtest-tests.js
 *   A. 控制器级（纯 Node，无 DOM）：5 项回合交互的规则/状态断言
 *   B. 浏览器 DOM 级（本机 headless Chrome + CDP 真实点击 + rAF，无 npm 依赖；MFJ_SKIP_CHROME=1 可跳过）
 * 覆盖：
 *   1. 双骰同时出结果（动画结束后两颗骰子同时显示，不先后）
 *   2. 每颗 GO 分开选色（GO,GO 需两次顺序选色，第 2 次后才进入 PLAN）
 *   3. 出发才扣票（选票/规划/撤回不扣，确认出发时才扣）
 *   4. 结束本局二次确认（入口 → 确认框 → 取消保留原状态 → 确认进入终局）
 *   5. 胜利后不可掷骰（已有赢家/终局状态拒绝掷骰，且无副作用）
 */
'use strict';

var path = require('path');
var assert = require('assert');
var ROOT = path.join(__dirname, '..');
var engine = require(path.join(ROOT, 'src/rules/engine.js'));
var random = require(path.join(ROOT, 'src/rules/random.js'));
var sessionMod = require(path.join(ROOT, 'src/rules/session.js'));
var packs = require(path.join(ROOT, 'src/content/packs.js'));
var review = require(path.join(ROOT, 'src/review/v7-fixture.js'));
var controller = require(path.join(ROOT, 'src/ui/controller.js'));
var build = require(path.join(ROOT, 'tools/build.js'));

var P = engine.PHASES;
var V7_DECK = ['C07', 'C05', 'C11', 'C10', 'C25', 'C06', 'C23', 'C24'];
var V7_GOALS = ['C10', 'C06', 'C05', 'C11'];
var passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name); console.log('      ' + (e && e.message ? e.message : e)); if (process.env.STACK) console.log(e.stack); }
}

function makeCtrl(extra) {
  var clock = { t: 1000 };
  var mem = sessionMod.createMemoryStorage();
  var opts = {
    storage: mem,
    now: function () { return clock.t; },
    rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: V7_GOALS }); }
  };
  if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) opts[k] = extra[k];
  var c = controller.create(opts);
  c.__clock = clock;
  c.__mem = mem;
  return c;
}

function ctrlWithDice(dice) {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: dice, deckOrder: V7_DECK, goalOrder: V7_GOALS }); } });
  c.boot({ mapId: 'V7-partial' });
  var r = c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  if (!r.ok) throw new Error('开新局失败: ' + r.reason);
  return c;
}

// 构造 V7 必胜局面：小雨 9 分，个人终点重庆 C06，从成都 C05 绿 → 重庆（悬赏 3 分）→ 12 分获胜。
function wonCtrl() {
  var st = review.createV7ReviewState(packs.loadKnown('V7-partial'), { gameId: 'playtest-won' });
  st.players[0].initialPoints = 9;
  st.players[0].cityId = 'C05'; st.turn.startCityId = 'C05'; st.turn.confirmedPath = ['C05'];
  st.offers = ['C06', 'C07', 'C11']; st.deck = ['C10']; st.players[0].tickets = [0, 0, 0, 0, 1];
  var c = makeCtrl({ initialMapId: 'V7-partial' });
  c.boot({ mapId: 'V7-partial' });
  c.adoptState(st, {});
  return c;
}

console.log('== A. 控制器级（Node）');

// ───────────── 1. 双骰同时出结果 ─────────────

test('1a 双骰揭晓：roll 后不揭晓；tickDice 到达总时长前两颗都未揭晓，到达后同一刻同时揭晓两个结果', function () {
  var c = ctrlWithDice(['blue', 'red']);
  var r = c.roll();
  assert.ok(r.ok, r.reason);
  var dr = c.view.diceRoll;
  assert.ok(dr, '应有 diceRoll');
  assert.strictEqual(dr.stage, 'roll');
  assert.strictEqual(dr.revealed, false, '滚动期不得揭晓');
  assert.strictEqual(dr.shown, false, '滚动期不得显示结果');
  assert.deepStrictEqual(dr.roll, ['blue', 'red'], '两颗骰子的结果作为一个整体保存');
  var total = controller.DICE.TOTAL_MS;
  var rollMs = controller.DICE.ROLL_MS, landMs = controller.DICE.LAND_MS;
  assert.ok(total === rollMs + landMs, '总时长 = 滚动 + 落定');
  // 揭晓前 1ms：仍两颗都未揭晓（不存在“先出第一颗”的中间态）
  c.tickDice(rollMs);
  assert.strictEqual(c.view.diceRoll.stage, 'land', '滚动时长到 → 落定阶段');
  assert.strictEqual(c.view.diceRoll.revealed, false);
  assert.strictEqual(c.view.diceRoll.shown, false);
  c.tickDice(landMs - 1);
  assert.strictEqual(c.view.diceRoll.stage, 'land', '总时长前一刻仍在落定阶段');
  assert.strictEqual(c.view.diceRoll.revealed, false, '到总时长前一刻仍未揭晓');
  assert.strictEqual(c.view.diceRoll.shown, false);
  // 到达总时长：同一刻同时揭晓两颗
  c.tickDice(1);
  assert.strictEqual(c.view.diceRoll.revealed, true);
  assert.strictEqual(c.view.diceRoll.shown, true);
  assert.strictEqual(c.view.diceRoll.stage, 'reveal');
  assert.deepStrictEqual(c.view.diceRoll.roll, ['blue', 'red']);
  assert.deepStrictEqual(c.view.state.turn.roll, ['blue', 'red'], '规则骰面与展示结果一致');
  assert.strictEqual(c.view.diceRoll.via, 'auto');
});

test('1b 双骰揭晓：动画期间（含落定阶段）重复掷骰/排票/选色/出发一律被拒且状态不变', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll();
  var before = JSON.stringify(c.view.state);
  assert.strictEqual(c.roll().error, 'DICE_ANIMATING');
  assert.strictEqual(c.roll({ reveal: true }).error, 'DICE_ANIMATING');
  assert.strictEqual(c.pickColor('blue').error, 'DICE_ANIMATING');
  assert.strictEqual(c.chooseColor('blue').error, 'DICE_ANIMATING');
  assert.strictEqual(c.depart().error, 'DICE_ANIMATING');
  c.tickDice(controller.DICE.ROLL_MS + controller.DICE.LAND_MS - 1);
  assert.strictEqual(c.roll().error, 'DICE_ANIMATING', '落定阶段同样未揭晓');
  assert.strictEqual(c.pickColor('blue').error, 'DICE_ANIMATING');
  assert.strictEqual(JSON.stringify(c.view.state), before, '被拒动作不得改动规则状态');
});

test('1c 双骰揭晓：揭晓后两颗结果同时可读（同时用于票夹与提示），重复 tickDice 不改结果', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll();
  c.tickDice(controller.DICE.TOTAL_MS);
  var dr = c.view.diceRoll;
  assert.strictEqual(dr.revealed, true);
  assert.deepStrictEqual(dr.roll.slice(), ['blue', 'red']);
  assert.deepStrictEqual(c.view.publicView.turn.roll, ['blue', 'red']);
  // 两颗色面票在同一动作里一起入夹
  assert.deepStrictEqual(c.view.publicView.hand.tickets, [1, 1, 0, 0, 0]);
  c.tickDice(5000);
  assert.deepStrictEqual(c.view.diceRoll.roll, ['blue', 'red']);
  assert.strictEqual(c.view.diceRoll.revealed, true);
});

// ───────────── 2. 每颗 GO 分开选色 ─────────────

test('2a GO,GO：两次顺序选色，第 1 次后仍停 CHOOSE_GO（pendingGo=1），第 2 次后才进入 PLAN', function () {
  var c = ctrlWithDice(['GO', 'GO']);
  c.roll({ reveal: true });
  assert.strictEqual(c.view.state.phase, P.CHOOSE_GO);
  assert.strictEqual(c.view.publicView.turn.pendingGo, 2);
  assert.deepStrictEqual(c.view.state.turn.goSelections, []);
  // 选色前：排票/出发/掷骰都不允许
  assert.strictEqual(c.pickColor('blue').ok, false);
  assert.strictEqual(c.depart().ok, false);
  assert.strictEqual(c.roll().ok, false);
  // 第 1 次
  var c1 = c.chooseColor('blue');
  assert.ok(c1.ok, c1.reason);
  assert.strictEqual(c.view.state.phase, P.CHOOSE_GO, '第 1 次选色后仍须选色');
  assert.strictEqual(c.view.publicView.turn.pendingGo, 1);
  assert.deepStrictEqual(c.view.state.turn.goSelections, ['blue']);
  assert.deepStrictEqual(c.view.publicView.hand.tickets, [0, 1, 0, 0, 0]);
  assert.strictEqual(c.frameOf(), '03');
  // 此时仍不能排票/出发
  assert.strictEqual(c.pickColor('blue').ok, false);
  assert.strictEqual(c.depart().ok, false);
  // 第 2 次（可与第 1 次同色或不同色）
  var c2 = c.chooseColor('green');
  assert.ok(c2.ok, c2.reason);
  assert.strictEqual(c.view.state.phase, P.PLAN, '第 2 次选色后才进入 PLAN');
  assert.strictEqual(c.view.publicView.turn.pendingGo, 0);
  assert.deepStrictEqual(c.view.state.turn.goSelections, ['blue', 'green']);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [0, 1, 0, 0, 1]);
  // 多选一次被拒
  var extra = c.dispatch({ type: 'CHOOSE_COLOR', color: 'red' });
  assert.strictEqual(extra.ok, false);
});

test('2b GO + 色面：只需 1 次选色；色面票在掷骰时已入夹，选完 GO 进入 PLAN', function () {
  // 北京出发：红票可走（红→西安），绿票接不上 → 选绿后应进入 BLOCKED；为验证进入 PLAN，选红
  var c = ctrlWithDice(['GO', 'red']);
  c.roll({ reveal: true });
  assert.strictEqual(c.view.state.phase, P.CHOOSE_GO);
  assert.strictEqual(c.view.publicView.turn.pendingGo, 1);
  assert.deepStrictEqual(c.view.state.turn.goSelections, []);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 0, 0, 0, 0], '色面红票已在掷骰时入夹（GO 尚未选色）');
  var r = c.chooseColor('blue'); // 蓝可达太原 → PLAN
  assert.ok(r.ok, r.reason);
  assert.strictEqual(c.view.state.phase, P.PLAN);
  assert.strictEqual(c.view.publicView.turn.pendingGo, 0);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0], '红票（色面）+ 蓝票（GO 选色）');
  // 另：GO + 绿选色（北京无绿线）→ 规则进入 BLOCKED（仍不再 CHOOSE_GO）
  var c2 = ctrlWithDice(['GO', 'red']);
  c2.roll({ reveal: true });
  var r2 = c2.chooseColor('green');
  assert.ok(r2.ok, r2.reason);
  assert.strictEqual(c2.view.state.phase, P.BLOCKED);
  assert.strictEqual(c2.view.publicView.turn.pendingGo, 0);
});

test('2c 普通色面（无 GO）：不进 CHOOSE_GO，直接 PLAN；GO 选色走 goIndex 顺序校验', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll({ reveal: true });
  assert.strictEqual(c.view.state.phase, P.PLAN);
  assert.strictEqual(c.view.publicView.turn.pendingGo, 0);
  assert.strictEqual(c.chooseColor('blue').ok, false);

  var c2 = ctrlWithDice(['GO', 'GO']);
  c2.roll({ reveal: true });
  // 乱序 goIndex 被拒
  var bad = c2.dispatch({ type: 'CHOOSE_COLOR', color: 'blue', goIndex: 1 });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.error, 'GO_INDEX_MISMATCH');
  assert.strictEqual(c2.view.state.phase, P.CHOOSE_GO);
});

// ───────────── 3. 出发才扣票 ─────────────

test('3a 选票/规划不扣票：每次 pickColor 后 state 票数与公开视图票数都不变，撤回/清空也不变', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll({ reveal: true });
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0]);
  assert.strictEqual(c.view.publicView.players[0].ticketCount, 2);
  c.pickColor('blue');
  assert.strictEqual(c.view.publicView.hand.selectedCount, 1);
  assert.deepStrictEqual(c.view.publicView.hand.unselected, [1, 0, 0, 0, 0]);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0], '选第 1 张后不扣票');
  assert.strictEqual(c.view.publicView.players[0].ticketCount, 2, '玩家栏票数不变');
  assert.strictEqual(c.view.publicView.hand.total, 2, '“共 2 张”不变');
  c.pickColor('red');
  assert.strictEqual(c.view.publicView.hand.selectedCount, 2);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0], '选第 2 张后不扣票');
  assert.strictEqual(c.view.publicView.players[0].ticketCount, 2);
  c.undo();
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0], '撤回不改变票数');
  c.pickColor('red');
  c.clearPlan();
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0], '清空不改变票数');
  assert.deepStrictEqual(c.view.state.turn.planColors, []);
});

test('3b 出发才扣票：depart 成功时一次性扣掉已选票，未选票保留；结算快照记录已用票', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll({ reveal: true });
  // 多注入一张黄票，验证未选票不扣
  var st = JSON.parse(JSON.stringify(c.view.state));
  st.players[0].tickets = [1, 1, 1, 0, 0];
  c.adoptState(st, {});
  c.pickColor('blue'); c.pickColor('red');
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 1, 0, 0], '出发前不扣票');
  assert.strictEqual(c.view.publicView.players[0].ticketCount, 3);
  var d = c.depart();
  assert.ok(d.ok, d.reason);
  assert.strictEqual(c.view.state.phase, P.MOVING);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [0, 0, 1, 0, 0], '出发只扣已选的蓝1红1，黄票保留');
  assert.strictEqual(c.view.publicView.players[0].ticketCount, 1);
  assert.deepStrictEqual(c.view.state.lastSettlement.spentTickets, [1, 1, 0, 0, 0]);
  assert.strictEqual(c.view.savePoint, 'depart');
  // 重复出发被拒，不重复扣票
  var again = c.depart();
  assert.strictEqual(again.ok, false);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [0, 0, 1, 0, 0]);
});

test('3c 规划后原地结束（放弃路线）：不扣票；未选/已选票都保留并交下一位', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll({ reveal: true });
  c.pickColor('blue');
  c.requestStop();
  assert.strictEqual(c.view.modal, 'confirm-stop');
  c.confirmStop();
  assert.strictEqual(c.view.state.phase, P.ROLL);
  assert.strictEqual(c.view.state.activeIndex, 1);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0], '原地结束不扣票');
});

test('3d 换人后旧回合骰子展示清空：新回合骰盅回到“尚未掷骰”，不沿用上一回合骰面', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll({ reveal: true });
  assert.ok(c.view.diceRoll && c.view.diceRoll.revealed);
  c.pickColor('blue'); c.pickColor('red');
  c.depart(); c.skipAnimation();
  c.closeArrival(); // 进入下一位（handoff）
  assert.strictEqual(c.view.state.phase, P.ROLL);
  assert.strictEqual(c.view.state.activeIndex, 1);
  assert.strictEqual(c.view.diceRoll, null, '换人后不得保留上一回合的 diceRoll');
  c.closeHandoff();
  assert.strictEqual(c.view.diceRoll, null);
});

// ───────────── 4. 结束本局二次确认 ─────────────

test('4a 结束本局：未点入口直接确认被拒；入口只弹确认框不改局面；取消后原状态完整保留', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll({ reveal: true });
  c.pickColor('blue');
  var before = JSON.stringify(c.view.state);
  // 未经入口直接确认
  var direct = c.confirmEndGame();
  assert.strictEqual(direct.ok, false);
  assert.strictEqual(direct.error, 'NO_CONFIRM');
  assert.strictEqual(JSON.stringify(c.view.state), before);
  // 入口：只进入确认框
  var req = c.requestEndGame();
  assert.ok(req.ok && req.pending);
  assert.strictEqual(c.view.modal, 'confirm-end');
  assert.strictEqual(c.frameOf(), '13');
  assert.strictEqual(JSON.stringify(c.view.state), before, '打开确认框不得改动局面');
  assert.strictEqual(c.view.state.phase, P.PLAN);
  var saveBefore = JSON.stringify(c.view.savedInfo);
  // 取消：保留原状态（阶段、规划、手票、存档信息）
  var cancel = c.cancelModal();
  assert.ok(cancel.ok);
  assert.strictEqual(c.view.modal, null);
  assert.strictEqual(c.view.screen, 'game');
  assert.strictEqual(c.view.state.phase, P.PLAN);
  assert.deepStrictEqual(c.view.state.turn.planColors, ['blue']);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0]);
  assert.strictEqual(JSON.stringify(c.view.state), before);
  assert.strictEqual(JSON.stringify(c.view.savedInfo), saveBefore);
  // 取消后仍可继续规划
  assert.ok(c.pickColor('red').ok);
});

test('4b 结束本局：再次打开确认框并确认 → 进入终局面板（提前结束），未出发排票不扣票', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll({ reveal: true });
  c.pickColor('blue');
  c.requestEndGame();
  var r = c.confirmEndGame();
  assert.ok(r.ok, r.reason);
  assert.strictEqual(c.view.modal, 'ended');
  assert.strictEqual(c.view.screen, 'ended');
  assert.strictEqual(c.view.state.phase, P.DRAW);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0], '未出发的排票不扣票');
  assert.deepStrictEqual(c.view.state.turn.planColors, []);
  var es = c.endSummaryData();
  assert.ok(es && es.endedEarly === true);
  assert.strictEqual(es.standings.length, 2);
  // 终局后再结束被拒
  assert.strictEqual(c.requestEndGame().error, 'ALREADY_ENDED');
  // 终局后再确认入口不存在也拒绝
  assert.strictEqual(c.confirmEndGame().ok, false);
});

test('4c 结束本局：骰子动画滚动中入口被拒（DICE_ANIMATING），不弹确认框；动画揭晓后可正常打开', function () {
  var c = ctrlWithDice(['blue', 'red']);
  c.roll();
  var before = JSON.stringify(c.view.state);
  var r = c.requestEndGame();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'DICE_ANIMATING');
  assert.strictEqual(c.view.modal, null, '动画中不得弹出确认框');
  assert.strictEqual(JSON.stringify(c.view.state), before);
  // 直接伪造确认框后确认：规则拒绝时确认框保留，不静默关闭
  c.view.modal = 'confirm-end';
  var ce = c.confirmEndGame();
  assert.strictEqual(ce.ok, false);
  assert.strictEqual(ce.error, 'DICE_ANIMATING');
  assert.strictEqual(c.view.modal, 'confirm-end', '确认被拒时确认框不应消失');
  c.cancelModal();
  assert.strictEqual(c.view.modal, null);
  // 动画播完后重新打开并确认
  c.tickDice(controller.DICE.TOTAL_MS);
  var req2 = c.requestEndGame();
  assert.ok(req2.ok, req2.reason);
  assert.strictEqual(c.view.modal, 'confirm-end');
  var ok2 = c.confirmEndGame();
  assert.ok(ok2.ok, ok2.reason);
  assert.strictEqual(c.view.modal, 'ended');
});

// ───────────── 5. 胜利后不可掷骰 ─────────────

test('5a 胜利（WON）后不可掷骰：roll / rollAndReveal / dispatch 全部被拒且状态不变', function () {
  var c = wonCtrl();
  c.pickColor('green'); c.depart(); c.skipAnimation();
  assert.strictEqual(c.view.state.phase, P.WON);
  assert.ok(c.view.state.winner && c.view.state.winner.seat === 1);
  var before = JSON.stringify(c.view.state);
  var r1 = c.roll();
  assert.strictEqual(r1.ok, false);
  var r2 = c.roll({ reveal: true });
  assert.strictEqual(r2.ok, false);
  var r3 = c.rollAndReveal();
  assert.strictEqual(r3.ok, false);
  var r4 = c.dispatch({ type: 'ROLL_DICE' });
  assert.strictEqual(r4.ok, false);
  assert.strictEqual(JSON.stringify(c.view.state), before, '被拒掷骰不得改动局面');
  assert.strictEqual(c.view.diceRoll, null, '不得创建新的骰子动画');
  // 关闭胜利到达框后（仍在 WON 画面）仍不可掷骰
  c.closeArrival();
  assert.strictEqual(c.view.screen, 'won');
  assert.strictEqual(c.view.state.phase, P.WON);
  assert.strictEqual(c.roll().ok, false);
  assert.strictEqual(c.rollAndReveal().ok, false);
  assert.strictEqual(JSON.stringify(c.view.state), before);
});

test('5b 已有赢家（即使阶段异常地不是 WON/DRAW）：controller 拒绝一切动作（含掷骰）且无副作用', function () {
  var c = ctrlWithDice(['blue', 'red']);
  var st = JSON.parse(JSON.stringify(c.view.state));
  st.winner = { seat: 1, playerIndex: 0, playerId: st.players[0].id, name: st.players[0].name, cityId: st.players[0].cityId, finalPoints: 12, earnedPoints: 12, goalCityId: st.players[0].goalCityId, cardPoints: 0, endedEarly: true };
  c.adoptState(st, {});
  assert.strictEqual(c.view.state.phase, P.ROLL);
  var before = JSON.stringify(c.view.state);
  var r1 = c.roll();
  assert.strictEqual(r1.ok, false);
  assert.strictEqual(r1.error, 'ALREADY_ENDED');
  assert.strictEqual(c.roll({ reveal: true }).ok, false);
  assert.strictEqual(c.rollAndReveal().ok, false);
  assert.strictEqual(c.dispatch({ type: 'ROLL_DICE' }).ok, false);
  assert.strictEqual(JSON.stringify(c.view.state), before);
  assert.strictEqual(c.view.diceRoll, null);
});

test('5c DRAW（无赢家终局）后同样不可掷骰；仅终局动作（再来一局）可用', function () {
  // 构造 DRAW：全部玩家理论最高分不足 10
  var st = review.createV7ReviewState(packs.loadKnown('V7-partial'), { gameId: 'playtest-draw' });
  st.players[0].initialPoints = 7; st.players[0].goalCityId = 'C06';
  st.players[0].cityId = 'C05'; st.turn.startCityId = 'C05'; st.turn.confirmedPath = ['C05'];
  st.offers = ['C07', null, null]; st.deck = [];
  st.players[0].tickets = [0, 0, 0, 0, 1];
  st.players[1].initialPoints = 0; st.players[2].initialPoints = 0; st.players[3].initialPoints = 0;
  var c = makeCtrl({ initialMapId: 'V7-partial' });
  c.boot({ mapId: 'V7-partial' });
  c.adoptState(st, {});
  c.pickColor('green'); c.depart(); c.skipAnimation();
  assert.strictEqual(c.view.state.phase, P.DRAW);
  var before = JSON.stringify(c.view.state);
  assert.strictEqual(c.roll().ok, false);
  assert.strictEqual(c.rollAndReveal().ok, false);
  assert.strictEqual(JSON.stringify(c.view.state), before);
  // 再来一局（终局后唯一出口）可开新局
  var r = c.restart();
  assert.ok(r.ok, r.reason);
  assert.strictEqual(c.view.state.phase, P.ROLL);
  assert.strictEqual(c.view.state.winner, null);
});

// ───────────── B. 浏览器 DOM 级（headless Chrome + CDP 真实点击与 rAF 动画） ─────────────

console.log('\n== B. 浏览器 DOM 级（headless Chrome + CDP）');

var cdp = require(path.join(ROOT, 'test/support/cdp.js'));
var CHROME = process.env.MFJ_CHROME && require('fs').existsSync(process.env.MFJ_CHROME) ? process.env.MFJ_CHROME : cdp.findChrome();
var skipChrome = process.env.MFJ_SKIP_CHROME === '1' || !CHROME;
var reviewHtml = build.OUT.reviewDir;

function assertTrue(cond, msg) { if (!cond) throw new Error(msg); }
function eq(actual, expected, msg) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(msg + '：期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual));
}
function includes(text, sub, msg) {
  if (String(text === null || text === undefined ? '' : text).indexOf(sub) === -1) throw new Error(msg + '：' + JSON.stringify(text) + ' 不含 ' + JSON.stringify(sub));
}
function inList(value, list, msg) {
  if (list.indexOf(value) === -1) throw new Error(msg + '：' + JSON.stringify(value) + ' 不在 ' + JSON.stringify(list));
}

function checkDomResult(d) {
  assertTrue(!d.__err, 'CDP 驱动异常: ' + d.__err);

  // 1) 双骰同时出结果
  eq(d.dice_start.stage, 'roll', 'roll 后应进入滚动阶段');
  eq(d.dice_start.revealed, false, 'roll 后不应立即揭晓');
  eq(d.dice_start.sameState, true, '动画中重复掷骰被拒后状态应不变');
  eq(d.dice_start.rollAgain, { ok: false, err: 'DICE_ANIMATING' }, '动画中重复掷骰应被拒');
  eq(d.dice_start.primaryAction, 'skip-dice', '动画中主按钮为“跳过”（可提前落定）');
  eq(d.dice_start.rollBtn, false, '动画中不显示“掷骰子”按钮');
  eq(d.dice_start.skipBtn, true, '动画中显示跳过骰子入口');
  // 动画中“结束本局”入口禁用（且控制器入口也拒绝 DICE_ANIMATING）
  eq(d.end_during_dice.endDisabled, true, '骰子动画中“结束本局”应禁用');
  eq(d.end_during_dice.req, { ok: false, err: 'DICE_ANIMATING' }, '骰子动画中请求结束本局应被拒');
  eq(d.end_during_dice.modal, null, '骰子动画中不得弹出结束确认框');
  // 滚动中：两颗骰子都在翻滚（DOM 是随机视觉面，不是结果），面板标注为“骰子滚动中”
  eq(d.dice_mid.anim, true, '滚动中应处于动画态');
  eq(d.dice_mid.pairRevealed, '0', '滚动中 DOM 标记为未揭晓');
  eq(d.dice_mid.pairStage, 'roll', '滚动中舞台为 roll');
  eq(d.dice_mid.label, '骰子滚动中', '滚动中无障碍标签为滚动中');
  assertTrue(Array.isArray(d.dice_mid.faces) && d.dice_mid.faces.length === 2 && d.dice_mid.faces[0] && d.dice_mid.faces[1], '滚动中两枚骰子都有翻滚视觉');
  eq(d.dice_mid_guard.again, { ok: false, err: 'DICE_ANIMATING' }, '滚动中再掷骰应被拒');
  eq(d.dice_mid_guard.revealed, false, '滚动中仍未揭晓');
  // 揭晓瞬间：记录到 #app 重绘那一帧，两颗骰子同时已是最终结果
  assertTrue(d.dice_end.revealed, '应已揭晓');
  eq(d.dice_end.stage, 'reveal', '揭晓后阶段为 reveal');
  eq(d.dice_end.roll, ['blue', 'red'], '骰子结果为 blue、red');
  eq(d.dice_end.stateRoll, ['blue', 'red'], '规则骰面与展示一致');
  eq(d.dice_end.phase, 'PLAN', '揭晓后进入 PLAN');
  assertTrue(d.dice_end.revealSnap, '应捕获到揭晓瞬间的 DOM 快照');
  eq(d.dice_end.revealSnap.pairRevealed, '1', '揭晓帧 data-revealed=1');
  eq(d.dice_end.revealSnap.filled0, true, '揭晓帧第 1 颗已显示结果');
  eq(d.dice_end.revealSnap.filled1, true, '揭晓帧第 2 颗已显示结果（同一帧，不先后）');
  eq(d.dice_end.revealSnap.face0, '●', '揭晓帧第 1 颗为蓝面');
  eq(d.dice_end.revealSnap.face1, '◆', '揭晓帧第 2 颗为红面');
  eq(d.dice_end.revealSnap.label, '两颗骰子结果：蓝、红', '揭晓帧无障碍标签为两颗结果');
  eq(d.dice_end.dom.pairStage, 'reveal', '揭晓后舞台为 reveal');
  eq(d.dice_end.dom.pairRevealed, '1', '揭晓后 data-revealed=1');
  eq(d.dice_end.dom.face0, '●', '最终第 1 颗为蓝面');
  eq(d.dice_end.dom.face1, '◆', '最终第 2 颗为红面');
  eq(d.dice_end.dom.gain, '本轮骰面', '揭晓后标注“本轮骰面”');
  // 揭晓前（滚动中）不可能出现“只出一颗结果”的帧：快照前所有滚动帧 data-revealed 都是 0（由 mid 快照验证），
  // 揭晓帧两颗同时为最终面（由 revealSnap 验证）。

  // 2) 每颗 GO 分开选色
  eq(d.go_before.revealed, true, 'GO 掷骰应已揭晓');
  eq(d.go_before.roll, ['GO', 'GO'], '两颗骰子为 GO、GO');
  eq(d.go_before.phase, 'CHOOSE_GO', 'GO,GO 进入 CHOOSE_GO');
  eq(d.go_before.pending, 2, '待选 2 张');
  eq(d.go_before.sel, [], '尚未选色');
  eq(d.go_before.goCards, 1, '显示 GO 选色卡');
  eq(d.go_before.goCardHeading, '掷到了 GO！', 'GO 选色标题');
  eq(d.go_before.goCardNote, '第 1 次选色 · 还要选 2 张', '第 1 次选色提示');
  eq(d.go_before.goButtons, 5, '提供五色可选');
  eq(d.go_before.primaryDisabled, true, '选完 GO 前主按钮（出发）不可用');
  eq(d.go_before.primary, '先在 GO 里选一张票', '主按钮提示先选 GO');
  eq(d.go_before.rollBtn, false, 'CHOOSE_GO 时不显示掷骰');
  eq(d.go_before.departBtn, false, 'CHOOSE_GO 时没有出发按钮');
  eq(d.go_before.tickets, [0, 0, 0, 0, 0], '选色前没有新增票');
  // 第 1 次选色后：仍在 CHOOSE_GO
  eq(d.go_first.phase, 'CHOOSE_GO', '第 1 次选色后仍须选色');
  eq(d.go_first.pending, 1, '还剩 1 张 GO 待选');
  eq(d.go_first.sel, ['blue'], '已选第 1 颗为蓝');
  eq(d.go_first.goCards, 1, '第 2 次选色卡仍显示');
  includes(d.go_first.goCardText, '第 2 次选色', '显示第 2 次选色');
  includes(d.go_first.goCardText, '还要选 1 张', '显示还要选 1 张');
  includes(d.go_first.goCardText, '已选：●蓝', '显示已选蓝');
  eq(d.go_first.tickets, [0, 1, 0, 0, 0], '第 1 次选色后票夹 +蓝1');
  eq(d.go_first.primaryDisabled, true, '仍禁止出发');
  eq(d.go_first.departBtn, false, '仍无出发按钮');
  eq(d.go_first.rollBtn, false, '仍不能掷骰');
  // 第 2 次选色后：进入 PLAN
  eq(d.go_second.phase, 'PLAN', '第 2 次选色后才进入 PLAN');
  eq(d.go_second.pending, 0, 'GO 已选完');
  eq(d.go_second.sel, ['blue', 'green'], '两次选色顺序记录');
  eq(d.go_second.goCard, false, 'GO 选色卡消失');
  eq(d.go_second.tickets, [0, 1, 0, 0, 1], '两次选色各 +1 票');
  eq(d.go_second.primaryAction, 'depart', '进入 PLAN 后主按钮为出发');
  eq(d.go_second.label, '两颗骰子结果：GO、GO', '揭晓后的骰面保留为 GO、GO');
  eq(d.go_extra, { ok: false, err: 'WRONG_PHASE' }, '多选一次 GO 被拒');

  // 2b) GO 面板：非模态面板挂在地图右下角（地图工具栏上方）；收起为窄条，可重新展开，选色流程不变
  assertTrue(d.go_geom && d.go_geom.inMap, 'GO 面板应位于地图区内');
  assertTrue(d.go_geom && d.go_geom.cornerRight <= 30 && d.go_geom.cornerBottom <= 80, 'GO 面板应位于地图右下角，实际 right/bottom 差 ' + JSON.stringify(d.go_geom));
  assertTrue(d.go_geom && d.go_geom.cardW >= 380, 'GO 面板应足够大（宽 ≥ 380），实际 ' + (d.go_geom && d.go_geom.cardW));
  assertTrue(d.go_geom && d.go_geom.modal === null, 'GO 面板不应是 aria-modal 遮罩');
  eq(d.go_collapsed.card, false, '收起后不再显示展开卡');
  eq(d.go_collapsed.strip, true, '收起后显示窄条');
  assertTrue(d.go_collapsed.stripH <= 42, '窄条高度应 ≤ 42px，实际 ' + d.go_collapsed.stripH);
  eq(d.go_collapsed.inMap, true, '窄条位于地图区内');
  assertTrue(d.go_collapsed.cornerRight <= 30 && d.go_collapsed.cornerBottom <= 80, '窄条应位于地图右下角');
  eq(d.go_collapsed.expanded, 'false', '窄条 aria-expanded=false');
  eq(d.go_collapsed.focus, 'go-expand', '键盘/程序收起后焦点落在窄条上');
  eq(d.go_collapsed.pending, 2, '收起不改待选数');
  eq(d.go_collapsed.sel, [], '收起不改已选色');
  eq(d.go_collapsed.phase, 'CHOOSE_GO', '收起仍停在 CHOOSE_GO');
  eq(d.go_expanded.card, true, '重新展开后显示 GO 选色卡');
  eq(d.go_expanded.strip, false, '展开后窄条消失');
  eq(d.go_expanded.colors, 5, '展开后五色可选');
  eq(d.go_expanded.pending, 2, '展开不改待选数');

  // 3) 出发才扣票
  eq(d.tickets_before.phase, 'PLAN', '掷骰后为 PLAN');
  eq(d.tickets_before.stateTickets, '1,1,0,0,0', '掷骰后手票 蓝1红1');
  eq(d.tickets_before.publicTickets, 2, '公开视图票数 2');
  eq(d.tickets_before.walletCount, '共 2 张  ·  未选 2 张', '票夹计数：共 2 未选 2');
  eq(d.tickets_before.ticketCounts, '×1,×1,×0,×0,×0', '票夹五色计数');
  eq(d.tickets_before.seatTickets, '票 2', '玩家栏票数 2');
  eq(d.tickets_after_pick1.plan, 'blue', '已选第 1 张蓝');
  eq(d.tickets_after_pick1.stateTickets, '1,1,0,0,0', '选第 1 张后 state 手票不扣');
  eq(d.tickets_after_pick1.publicTickets, 2, '选第 1 张后公开票数不变');
  eq(d.tickets_after_pick1.seatTickets, '票 2', '选第 1 张后玩家栏仍为票 2');
  eq(d.tickets_after_pick1.walletCount, '共 2 张  ·  未选 1 张', '未选计数随选票减少，总数不变');
  eq(d.tickets_after_pick1.chips, '1 蓝', '规划区显示已选蓝');
  eq(d.tickets_after_pick2.plan, 'blue,red', '已选蓝红');
  eq(d.tickets_after_pick2.route, 'C01>C25>C07', '路线预览北京→太原→西安');
  eq(d.tickets_after_pick2.stateTickets, '1,1,0,0,0', '选第 2 张后 state 手票仍不扣');
  eq(d.tickets_after_pick2.publicTickets, 2, '选第 2 张后公开票数仍为 2');
  eq(d.tickets_after_pick2.seatTickets, '票 2', '选第 2 张后玩家栏仍为票 2');
  eq(d.tickets_after_pick2.walletCount, '共 2 张  ·  未选 0 张', '未选 0 张，总数仍 2');
  eq(d.tickets_after_undo.plan, 'blue', '撤回 1 张');
  eq(d.tickets_after_undo.stateTickets, '1,1,0,0,0', '撤回后手票不变');
  eq(d.tickets_after_undo.publicTickets, 2, '撤回后公开票数不变');
  eq(d.tickets_after_depart.phase, 'MOVING', '出发后进入移动');
  eq(d.tickets_after_depart.stateTickets, '0,0,0,0,0', '出发才扣掉已选蓝1红1');
  eq(d.tickets_after_depart.publicTickets, 0, '出发后公开票数 0');
  eq(d.tickets_after_depart.seatTickets, '票 0', '出发后玩家栏票 0');
  eq(d.tickets_after_depart.settleTickets, '1,1,0,0,0', '结算记录已用蓝1红1');
  // 换人后不沿用旧骰面
  eq(d.next_turn_dice.phase, 'ROLL', '换人后回到 ROLL');
  eq(d.next_turn_dice.active, 1, '轮到 2 号');
  eq(d.next_turn_dice.diceRoll, null, '换人后骰子展示已清空');
  eq(d.next_turn_dice.emptyDice, 2, '新回合两枚骰子都显示待掷（?）');
  eq(d.next_turn_dice.gain, '准备掷骰', '新回合标注“准备掷骰”');
  eq(d.next_turn_dice.endBtnDisabled, false, '新回合“结束本局”可用');

  // 4) 结束本局二次确认
  eq(d.end_entry.btn, true, '有“结束本局”入口');
  eq(d.end_entry.label, '结束本局', '入口文字');
  includes(d.end_entry.aria, '会先二次确认', '入口说明会二次确认');
  eq(d.end_entry.disabled, false, '规划阶段入口可点');
  eq(d.end_prompt.layer, true, '点击入口后出现确认框');
  eq(d.end_prompt.h2, '现在结束本局？', '确认框标题');
  eq(d.end_prompt.hasCancel, true, '确认框有取消按钮');
  eq(d.end_prompt.hasConfirm, true, '确认框有确认按钮');
  eq(d.end_prompt.cancelText, '继续游戏', '取消按钮文字');
  eq(d.end_prompt.confirmText, '确认结束本局', '确认按钮文字');
  eq(d.end_prompt.modal, 'confirm-end', '模态为 confirm-end');
  eq(d.end_prompt.phase, 'PLAN', '打开确认框时仍是 PLAN');
  eq(d.end_prompt.screen, 'game', '打开确认框时仍在对局画面');
  eq(d.end_prompt.sameState, true, '打开确认框不改局面');
  eq(d.end_prompt.endLayer, false, '尚未进入终局面板');
  eq(d.end_cancel.layer, false, '取消后确认框关闭');
  eq(d.end_cancel.modal, null, '取消后无模态');
  eq(d.end_cancel.screen, 'game', '取消后仍在游戏画面');
  eq(d.end_cancel.phase, 'PLAN', '取消后仍为 PLAN');
  eq(d.end_cancel.plan, 'blue', '取消后已选票保留');
  eq(d.end_cancel.tickets, '1,1,0,0,0', '取消后手票未扣');
  eq(d.end_cancel.sameState, true, '取消后原状态完全保留');
  eq(d.end_cancel.chips, '1 蓝', '取消后规划区 chip 保留');
  eq(d.end_cancel.endLayer, false, '取消后未进入终局');
  eq(d.end_confirm.modal, 'ended', '确认后进入终局面板');
  eq(d.end_confirm.screen, 'ended', '确认后屏幕为 ended');
  eq(d.end_confirm.endLayer, true, '终局面板层出现');
  eq(d.end_confirm.confirmLayer, false, '确认框已关闭');
  eq(d.end_confirm.h2, '本局结束 · 无赢家', '无人达标时终局显示无赢家');
  eq(d.end_confirm.endedEarly, true, '终局数据标记提前结束');
  eq(d.end_confirm.tickets, '1,1,0,0,0', '未出发的排票不扣');
  eq(d.end_confirm.plan, '', '终局清空未出发规划');
  eq(d.end_confirm.standings, '小雨:0,爸爸:0', '名次与总分');
  eq(d.end_confirm.endBtnDisabled, true, '终局后入口禁用');
  assertTrue(d.end_again.ok === false && d.end_again.err, '终局后再请求结束被拒');

  // 5) 胜利后不可掷骰
  eq(d.won.phase, 'WON', '第 5 回合到达灯塔获胜');
  eq(d.won.screen, 'won', '获胜画面');
  eq(d.won.modal, 'arrival', '获胜到达框');
  eq(d.won.winner, 1, '赢家为 1 号座位');
  eq(d.won.winnerPoints, 10, '赢家 10 分');
  eq(d.won.rollBtn, false, '获胜后界面上没有“掷骰子”按钮');
  eq(d.won.primary, '再来一局', '获胜后主按钮为“再来一局”');
  eq(d.won.primaryAction, 'restart', '获胜后主按钮动作 restart');
  eq(d.won.endBtnDisabled, true, '获胜后“结束本局”入口禁用');
  ['r1', 'r2', 'r3', 'r4'].forEach(function (k) {
    assertTrue(d.won_roll[k] && d.won_roll[k].ok === false, '获胜后 ' + k + ' 应被拒');
    assertTrue(typeof d.won_roll[k].err === 'string' && d.won_roll[k].err.length > 0, '获胜后 ' + k + ' 应给出错误码');
  });
  eq(d.won_roll.same, true, '获胜后被拒掷骰不改变状态');
  eq(d.won_roll.phase, 'WON', '获胜后阶段保持 WON');
  eq(d.won_roll.rollBtn, false, '获胜后被拒掷骰不会冒出“掷骰子”按钮');
  // 已有赢家（阶段被异常放回 ROLL）：控制器同样拒绝掷骰且无副作用
  eq(d.winner_guard.phaseBefore, 'ROLL', '构造局面阶段为 ROLL 但已有赢家');
  ['r1', 'r2', 'r3', 'r4'].forEach(function (k) {
    assertTrue(d.winner_guard[k] && d.winner_guard[k].ok === false, '已有赢家时 ' + k + ' 应被拒');
    assertTrue(typeof d.winner_guard[k].err === 'string' && d.winner_guard[k].err.length > 0, '已有赢家时 ' + k + ' 应给出错误码');
  });
  eq(d.winner_guard.same, true, '已有赢家时被拒掷骰不改变局面');
}

function runDomTests() {
  if (skipChrome) {
    console.log('SKIP  Chrome 不可用或 MFJ_SKIP_CHROME=1，跳过浏览器 DOM 级回合交互测试');
    return Promise.resolve();
  }
  // 先确认 dist 产物与源码一致（只校验不重写，避免测试改动构建清单）
  var ok = build.check();
  if (!ok) {
    failed++;
    console.log('FAIL  dist 产物与源码不一致：请先运行 node tools/build.js');
    return Promise.resolve();
  }
  var cp = require('child_process');
  var script = path.join(__dirname, 'support', 'turn-interaction-cdp.js');
  return new Promise(function (resolve) {
    var done = false;
    function finish() { if (done) return; done = true; resolve(); }
    var child;
    try {
      child = cp.spawn(process.execPath, [script, reviewHtml], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      failed++;
      console.log('FAIL  DOM 级回合交互（启动 CDP 驱动失败）: ' + (e && e.message ? e.message : e));
      finish();
      return;
    }
    var stdout = '', stderr = '';
    child.stdout.on('data', function (d) { stdout += d.toString('utf8'); });
    child.stderr.on('data', function (d) { stderr += d.toString('utf8'); });
    child.on('error', function (e) {
      failed++;
      console.log('FAIL  DOM 级回合交互（CDP 驱动错误）: ' + (e && e.message ? e.message : e));
      finish();
    });
    child.on('close', function () {
      var line = String(stdout).trim().split('\n').pop();
      var data = null;
      try { data = JSON.parse(line); } catch (e) { /* fallthrough */ }
      test('DOM 浏览器级：5 项回合交互（真实点击 + rAF 骰子动画 + 端到端流程）', function () {
        if (!data) throw new Error('CDP 驱动输出解析失败: stdout=' + String(stdout).slice(-300) + ' stderr=' + String(stderr).slice(-300));
        if (data.__skip) { throw new Error('Chrome 不可用（__skip）'); }
        checkDomResult(data);
      });
      finish();
    });
  });
}

runDomTests().then(function () {
  console.log('');
  console.log('UI playtest tests: PASS ' + passed + '  FAIL ' + failed);
  if (failed > 0) process.exit(1);
});
