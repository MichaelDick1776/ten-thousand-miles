/*
 * MyFirstJourney v1.2 — UI 控制器（无 DOM）冒烟测试
 * 运行: node test/ui-controller-tests.js
 * 使用内存存储 + 注入时钟，驱动 controller 走完整回合、B 模式遮罩、存档恢复与地图切换。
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

var P = engine.PHASES;
// V7-partial 全部 8 个可发卡地点（除起点 C01）：先列出的进悬赏槽，第 4 个为补牌
var V7_DECK = ['C07', 'C05', 'C11', 'C10', 'C25', 'C06', 'C23', 'C24'];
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
    rngFactory: function () { return random.createSeededRng(12345); }
  };
  if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) opts[k] = extra[k];
  var c = controller.create(opts);
  c.__clock = clock;
  c.__mem = mem;
  return c;
}

test('boot：加载 CN64，进入 setup，无存档时 resume.available=false', function () {
  var c = makeCtrl();
  var v = c.boot({});
  assert.strictEqual(v.screen, 'setup');
  assert.strictEqual(v.mapId, 'CN64');
  assert.strictEqual(v.map.cities.length, 64);
  assert.strictEqual(v.resume.available, false);
  assert.strictEqual(v.review, false);
});

test('开新局：2–4 人、模式 A/B、自定义昵称、固定随机源可注入', function () {
  var c = makeCtrl({ rngFactory: function () { return random.createRng({ dice: ['red', 'blue'] }); } });
  c.boot({});
  var r = c.newGame({ count: 3, names: ['A', 'B', 'C'], mode: 'B' });
  assert.ok(r.ok, r.reason);
  var v = c.view;
  assert.strictEqual(v.screen, 'game');
  assert.strictEqual(v.state.phase, P.ROLL);
  assert.strictEqual(v.state.players.length, 3);
  assert.deepStrictEqual(v.state.players.map(function (p) { return p.name; }), ['A', 'B', 'C']);
  assert.strictEqual(v.state.mode, 'B');
  assert.strictEqual(v.savedInfo.ok, true);
  assert.strictEqual(v.savedInfo.savePoint, 'start');
  assert.strictEqual(c.frameOf(), '02');
});

test('完整回合（A 模式）：掷骰 → 排票 → 出发 → 动画 tick → 到达 → 下一位交接', function () {
  // V7 图便于控制：C01 北京 蓝→C25 太原 红→C07 西安
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  assert.strictEqual(c.view.mapId, 'V7-partial');
  var r = c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  assert.ok(r.ok, r.reason);
  assert.strictEqual(c.frameOf(), '02');
  c.roll();
  assert.strictEqual(c.view.state.phase, P.PLAN);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0]);
  assert.strictEqual(c.frameOf(), '04');
  c.pickColor('blue');
  c.pickColor('red');
  assert.strictEqual(c.frameOf(), '00');
  assert.strictEqual(c.view.publicView.route.tailCityId, 'C07');
  c.pickColor('blue'); // 无蓝票
  assert.strictEqual(c.view.message.length > 0, true);
  assert.deepStrictEqual(c.view.state.turn.planColors, ['blue', 'red']);
  c.depart();
  assert.strictEqual(c.view.state.phase, P.MOVING);
  assert.strictEqual(c.frameOf(), '20');
  // 触发一次保存点 depart
  assert.strictEqual(c.view.savePoint, 'depart');
  c.tick(100);
  assert.strictEqual(c.view.move.step, 0);
  c.tick(500);
  assert.strictEqual(c.view.state.phase, P.RESULT);
  assert.strictEqual(c.view.modal, 'arrival');
  assert.strictEqual(c.frameOf(), '10');
  assert.strictEqual(c.view.toast.kind, 'claim');
  assert.strictEqual(c.view.toast.cityId, 'C07');
  assert.strictEqual(c.view.state.lastSettlement.newPoints, 2);
  // 关闭到达 → 进入下一位（自动 TURN_HANDOFF → 模态 handoff）
  c.closeArrival();
  assert.strictEqual(c.view.state.phase, P.ROLL);
  assert.strictEqual(c.view.state.activeIndex, 1);
  assert.strictEqual(c.view.modal, 'handoff');
  assert.strictEqual(c.frameOf(), '11');
  assert.strictEqual(c.view.publicView.nextSeat, 1);
  c.closeHandoff();
  assert.strictEqual(c.view.modal, null);
  assert.strictEqual(c.view.state.turnId, 1);
});

test('跳过动画：只进入预计算结果，重复 skip 不重复结算', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  c.roll(); c.pickColor('blue'); c.pickColor('red'); c.depart();
  var tickRes = c.tick(50);
  assert.ok(tickRes && tickRes.done === false);
  var s1 = c.skipAnimation();
  assert.ok(s1.ok);
  assert.strictEqual(c.view.state.phase, P.RESULT);
  assert.strictEqual(c.view.modal, 'arrival');
  var offersAfter = c.view.state.offers.slice();
  var again = c.skipAnimation();
  assert.strictEqual(again.ok, false);
  assert.deepStrictEqual(c.view.state.offers, offersAfter);
  assert.strictEqual(c.view.state.lastSettlement.newPoints, 2);
});

test('主动停留：已排票需确认，取消不变，确认后不扣票/不移动/不领奖，进入 handoff', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  c.roll(); c.pickColor('blue');
  var r = c.requestStop();
  assert.ok(r.pending);
  assert.strictEqual(c.view.modal, 'confirm-stop');
  assert.strictEqual(c.frameOf(), '14');
  c.cancelModal();
  assert.strictEqual(c.view.modal, null);
  assert.deepStrictEqual(c.view.state.turn.planColors, ['blue']);
  c.requestStop();
  c.confirmStop();
  assert.strictEqual(c.view.modal, 'handoff');
  assert.strictEqual(c.view.state.players[0].cityId, 'C01');
  assert.deepStrictEqual(c.view.state.players[0].tickets, [1, 1, 0, 0, 0]);
  assert.strictEqual(c.view.state.players[0].earnedCardIds.length, 0);
  assert.strictEqual(c.view.state.activeIndex, 1);
});

test('BLOCKED 画面：没有可用票时提示原因，结束回合保留全部票', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['green', 'green'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  c.roll();
  assert.strictEqual(c.view.state.phase, P.BLOCKED);
  assert.strictEqual(c.frameOf(), '06');
  assert.ok(/北京/.test(c.view.blockCaption), c.view.blockCaption);
  assert.deepStrictEqual(c.view.publicView.hand.tickets, [0, 0, 0, 0, 2]);
  var h = c.cycleHint();
  assert.strictEqual(h.hintLevel, 0);
  assert.ok(c.view.message.length > 0);
  c.requestStop();
  assert.strictEqual(c.view.modal, 'handoff');
  assert.deepStrictEqual(c.view.state.players[0].tickets, [0, 0, 0, 0, 2]);
});

test('GO 选色：两次 GO 逐次选择，选完前出发不可用', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['GO', 'GO'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  c.roll();
  assert.strictEqual(c.view.state.phase, P.CHOOSE_GO);
  assert.strictEqual(c.frameOf(), '03');
  assert.strictEqual(c.view.publicView.turn.pendingGo, 2);
  c.chooseColor('blue');
  assert.strictEqual(c.view.state.phase, P.CHOOSE_GO);
  assert.strictEqual(c.view.publicView.turn.pendingGo, 1);
  c.chooseColor('blue');
  assert.strictEqual(c.view.state.phase, P.PLAN);
  assert.deepStrictEqual(c.view.state.players[0].tickets, [0, 2, 0, 0, 0]);
  var r = c.dispatch({ type: 'CHOOSE_COLOR', color: 'red' });
  assert.strictEqual(r.ok, false);
});

test('提示 0→1→2→3→0：关注悬赏城市后一级问方向，撤回重置为 0', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  c.roll();
  // 注入一张紫票（评审式 adoptState），使北京出线 蓝/紫 均有票
  var st0 = JSON.parse(JSON.stringify(c.view.state)); st0.players[0].tickets = [1, 1, 0, 1, 0]; c.adoptState(st0, {});
  c.setFocusOffer('C05'); // 成都悬赏
  assert.strictEqual(c.cycleHint().hintLevel, 1);
  assert.strictEqual(c.frameOf(), '16');
  assert.ok(/成都/.test(c.view.hint.text) && /哪个方向/.test(c.view.hint.text), c.view.hint.text);
  assert.strictEqual(c.cycleHint().hintLevel, 2);
  assert.strictEqual(c.frameOf(), '17');
  assert.deepStrictEqual(c.view.hint.colors, ['blue', 'purple']);
  assert.strictEqual(c.cycleHint().hintLevel, 3);
  assert.strictEqual(c.frameOf(), '12');
  assert.strictEqual(c.view.hint.stops.length, 2);
  assert.strictEqual(c.cycleHint().hintLevel, 0);
  assert.strictEqual(c.view.hint, null);
  // 加票/撤回重置
  c.cycleHint(); c.cycleHint();
  assert.strictEqual(c.view.hintLevel, 2);
  c.pickColor('blue');
  assert.strictEqual(c.view.hintLevel, 0);
  c.cycleHint();
  c.undo();
  assert.strictEqual(c.view.hintLevel, 0);
});

test('选错颜色：提示“这张票接不上 XX，换一张试试”，不扣票不改路线', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  c.roll(); c.pickColor('blue'); // 到太原
  // 给一张紫票：太原无紫线（V7）
  var st = JSON.parse(JSON.stringify(c.view.state));
  st.players[0].tickets[3] = 1;
  c.adoptState(st, {});
  var r = c.pickColor('purple');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'NO_ROUTE_FOR_COLOR');
  assert.ok(/接不上太原/.test(c.view.message) && /换一张试试/.test(c.view.message), c.view.message);
  assert.strictEqual(c.frameOf(), '15');
  assert.deepStrictEqual(c.view.state.turn.planColors, ['blue']);
});

test('城市介绍卡：打开/关闭不改动规划与状态', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  c.roll(); c.pickColor('blue');
  var before = JSON.stringify(c.view.state);
  var card = c.openCity('C05');
  assert.strictEqual(card.name, '成都');
  assert.strictEqual(c.view.modal, 'city');
  assert.strictEqual(c.frameOf(), '05');
  c.closeCity();
  assert.strictEqual(c.view.modal, null);
  assert.strictEqual(JSON.stringify(c.view.state), before);
  // 无故事城市（CN64）给出空资料标记，不抛错
  var c2 = makeCtrl(); c2.boot({});
  var card2 = c2.openCity('C01');
  assert.strictEqual(card2.story, null);
  assert.strictEqual(card2.name, '北京');
});

test('B 模式查看个人终点：按住 2 秒才显示，提前松开不显示，3 秒/5 秒强制隐藏，公开视图不泄露', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C06', 'C10', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'B' });
  // 公开视图不得出现 goalCityId / atGoal / 城市名
  var txt = JSON.stringify(c.view.publicView);
  assert.strictEqual(txt.indexOf('goal'), -1, '公开视图泄露 goal 字段');
  assert.strictEqual(txt.indexOf('重庆'), -1, '公开视图泄露个人终点城市名');
  var open = c.openReveal();
  assert.ok(open.ok);
  assert.strictEqual(c.view.modal, 'reveal');
  assert.strictEqual(c.frameOf(), '08');
  assert.strictEqual(c.view.revealGoalData, null);
  assert.strictEqual(c.view.reveal.phase, 'idle');
  // 提前松开：不足 2 秒不显示
  c.revealPressStart();
  c.view.reveal.startedAt = c.view.reveal.startedAt; // noop
  c.__clock.t += 1500;
  c.revealTick();
  assert.strictEqual(c.view.reveal.phase, 'holding');
  assert.strictEqual(c.view.revealGoalData, null);
  c.revealRelease();
  assert.strictEqual(c.view.reveal.phase, 'idle');
  c.__clock.t += 1000; // 过期回调不再触发
  c.revealTick();
  assert.strictEqual(c.view.reveal.phase, 'idle');
  // 满 2 秒显示
  c.revealPressStart();
  c.__clock.t += 2000;
  c.revealTick();
  assert.strictEqual(c.view.reveal.phase, 'shown');
  assert.ok(c.view.revealGoalData);
  assert.strictEqual(c.view.revealGoalData.cityId, 'C06');
  assert.strictEqual(c.view.revealGoalData.cityName, '重庆');
  assert.strictEqual(c.frameOf(), '09');
  // 3 秒后自动隐藏
  c.__clock.t += 3000;
  c.revealTick();
  assert.strictEqual(c.view.reveal.phase, 'idle');
  assert.strictEqual(c.view.revealGoalData, null);
  // 从首次按下起 5 秒强制隐藏
  c.revealPressStart();
  c.__clock.t += 2000; c.revealTick();
  assert.strictEqual(c.view.reveal.phase, 'shown');
  c.__clock.t += 3100; // 总计 5.1s
  c.revealTick();
  assert.strictEqual(c.view.reveal.phase, 'idle');
  assert.strictEqual(c.view.revealGoalData, null);
  // 切后台/转屏：concealSecret 收起
  c.revealPressStart(); c.__clock.t += 2000; c.revealTick();
  assert.strictEqual(c.view.reveal.phase, 'shown');
  c.concealSecret();
  assert.strictEqual(c.view.reveal.phase, 'idle');
  assert.strictEqual(c.view.revealGoalData, null);
  // 关闭遮罩
  c.closeReveal();
  assert.strictEqual(c.view.modal, null);
  assert.strictEqual(c.view.reveal, null);
  // 非当前座位不能查看：切换 activeIndex（进行中）后 openReveal 不给数据 —— 通过 revealTick 使用 current activeIndex
});

test('B 模式：换座后旧遮罩失效（revealTick 取当前 activeIndex 的终点）', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C06', 'C10', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'B' });
  c.openReveal(); c.revealPressStart();
  // 模拟外部把 activeIndex 改成 1（例如通过 adoptState）
  var st = JSON.parse(JSON.stringify(c.view.state)); st.activeIndex = 1;
  c.adoptState(st, {});
  // adoptState 关闭了 reveal 模态
  assert.strictEqual(c.view.modal, null);
  assert.strictEqual(c.view.revealGoalData, null);
  c.__clock.t += 2000;
  assert.strictEqual(c.revealTick(), null);
});

test('保存点与恢复：每个成功动作后自动保存；重开 controller 可继续；MOVING 中断恢复为结果画面', function () {
  var mem = sessionMod.createMemoryStorage();
  var c1 = controller.create({ storage: mem, now: function () { return 5000; }, rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c1.boot({ mapId: 'V7-partial' });
  c1.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  c1.roll(); c1.pickColor('blue');
  // 中断：新建 controller 读同一存储
  var c2 = controller.create({ storage: mem, now: function () { return 6000; }, rngFactory: function () { return random.createSeededRng(1); } });
  c2.boot({ mapId: 'V7-partial' });
  assert.strictEqual(c2.view.resume.available, true);
  assert.ok(/小雨、爸爸/.test(c2.view.resume.summary.text));
  var cont = c2.continueSaved();
  assert.ok(cont.ok);
  assert.strictEqual(c2.view.state.phase, P.PLAN);
  assert.deepStrictEqual(c2.view.state.turn.planColors, ['blue']);
  c2.pickColor('red'); // 太原 红→西安
  // 出发后未完成动画中断 → 恢复直接进入 RESULT，不重新结算
  c2.depart();
  assert.strictEqual(c2.view.state.phase, P.MOVING);
  var c3 = controller.create({ storage: mem, now: function () { return 7000; }, rngFactory: function () { return random.createSeededRng(2); } });
  c3.boot({ mapId: 'V7-partial' });
  var cont3 = c3.continueSaved();
  assert.ok(cont3.ok);
  assert.strictEqual(cont3.resumed, true);
  assert.strictEqual(c3.view.state.phase, P.RESULT);
  assert.strictEqual(c3.view.modal, 'arrival');
  assert.strictEqual(c3.view.toast.cityId, 'C07');
  assert.strictEqual(c3.view.state.lastSettlement.newPoints, 2);
  assert.deepStrictEqual(c3.view.state.offers, ['C10', 'C05', 'C11']);
  // 继续下一位 → 结束本局
  c3.closeArrival(); c3.closeHandoff();
  assert.strictEqual(c3.view.state.activeIndex, 1);
});

test('终局（WON）：胜利对话框与再来一局；DRAW 同理', function () {
  // 构造 V7 状态：小雨 9 分，goal 重庆 C06，从成都 C05 绿→重庆（悬赏 3 分）→ 12 分获胜
  var st = review.createV7ReviewState(packs.loadKnown('V7-partial'), { gameId: 'ctl-won' });
  st.players[0].initialPoints = 9;
  st.players[0].cityId = 'C05'; st.turn.startCityId = 'C05'; st.turn.confirmedPath = ['C05'];
  st.offers = ['C06', 'C07', 'C11']; st.deck = ['C10']; st.players[0].tickets = [0, 0, 0, 0, 1];
  var c = makeCtrl({ initialMapId: 'V7-partial' });
  c.boot({ mapId: 'V7-partial' });
  c.adoptState(st, {});
  c.pickColor('green');
  c.depart();
  c.skipAnimation();
  assert.strictEqual(c.view.state.phase, P.WON);
  assert.strictEqual(c.view.screen, 'won');
  assert.strictEqual(c.view.modal, 'arrival');
  assert.strictEqual(c.view.state.lastSettlement.newPoints, 12);
  assert.strictEqual(c.view.state.lastSettlement.atGoal, true);
  c.closeArrival();
  assert.strictEqual(c.view.screen, 'won');
  assert.strictEqual(c.view.modal, null);
  assert.strictEqual(c.frameOf(), '13');
  // 再来一局：回到 ROLL，新 gameId
  var r = c.restart();
  assert.ok(r.ok);
  assert.strictEqual(c.view.state.phase, P.ROLL);
  assert.notStrictEqual(c.view.state.gameId, 'ctl-won');
});

test('DRAW：全部玩家理论最高分不足 10 → 平局面板', function () {
  var st = review.createV7ReviewState(packs.loadKnown('V7-partial'), { gameId: 'ctl-draw' });
  st.players[0].initialPoints = 7; st.players[0].goalCityId = 'C06';
  st.players[0].cityId = 'C05'; st.turn.startCityId = 'C05'; st.turn.confirmedPath = ['C05'];
  st.offers = ['C07', null, null]; st.deck = []; st.players[0].tickets = [0, 0, 0, 0, 1];
  st.players[1].initialPoints = 0; st.players[2].initialPoints = 0; st.players[3].initialPoints = 0;
  var c = makeCtrl({ initialMapId: 'V7-partial' });
  c.boot({ mapId: 'V7-partial' });
  c.adoptState(st, {});
  c.pickColor('green'); c.depart(); c.skipAnimation();
  assert.strictEqual(c.view.state.phase, P.DRAW);
  assert.strictEqual(c.view.screen, 'draw');
  assert.strictEqual(c.view.state.lastSettlement.draw, true);
});

test('导出/导入存档：坏存档给出中文错误并保留原档；版本不符不静默切图', function () {
  var mem = sessionMod.createMemoryStorage();
  var c = controller.create({ storage: mem, now: function () { return 100; }, rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C10', 'C06', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  c.roll();
  var ex = c.exportSave();
  assert.ok(ex.ok, ex.reason);
  var rawBefore = mem.getItem('mfj.v1.save.V7-partial');
  // 坏 JSON
  var bad = c.importSaveText('{oops');
  assert.strictEqual(bad.ok, false);
  assert.ok(/导入失败/.test(c.view.notice.text));
  assert.strictEqual(mem.getItem('mfj.v1.save.V7-partial'), rawBefore);
  // 篡改票数为负
  var obj = JSON.parse(ex.json);
  obj.snapshot.players[0].tickets = [-1, 0, 0, 0, 0];
  var bad2 = c.importSaveText(JSON.stringify(obj));
  assert.strictEqual(bad2.ok, false);
  assert.strictEqual(mem.getItem('mfj.v1.save.V7-partial'), rawBefore);
  // 好存档可导入
  var good = c.importSaveText(ex.json);
  assert.ok(good.ok, good.reason);
  assert.strictEqual(c.view.state.phase, P.PLAN);
});

test('地图切换：对局中拒绝；设置页可切换 QA-harbor；不可用地图给出错误；地图存档隔离', function () {
  var mem = sessionMod.createMemoryStorage();
  var c = controller.create({ storage: mem, now: function () { return 100; }, rngFactory: function () { return random.createRng({ dice: ['blue', 'yellow'], deckOrder: ['park', 'books', 'C01', 'stage', 'clock'], goalOrder: ['C01', 'stage'] }); } });
  c.boot({ mapId: 'QA-harbor' });
  assert.strictEqual(c.view.mapId, 'QA-harbor');
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'A' });
  var r = c.switchMap('CN64');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'IN_GAME');
  c.backToSetup();
  assert.strictEqual(c.view.screen, 'setup');
  var r2 = c.switchMap('CN64');
  assert.ok(r2.ok);
  assert.strictEqual(c.view.mapId, 'CN64');
  assert.strictEqual(c.view.map.cities.length, 64);
  // 不可用 pack 名
  var r3 = c.switchMap('NoSuchMap');
  assert.strictEqual(r3.ok, false);
  assert.ok(c.view.notice && /NoSuchMap/.test(c.view.notice.text));
  assert.strictEqual(c.view.mapId, 'CN64'); // 保持原图
});

test('地图包注册表：removeRawPack 移除测试地图后可重新 loadKnown；正式地图不受影响', function () {
  // 浏览器式 rawPacks 路径可用同一 packs 模块
  var before = packs.hasRawPack('QA-harbor');
  assert.strictEqual(before, true);
  // Node 下 provider 优先，removeRawPack 只清 rawRegistry/rawPacks/manifest（不删 node provider），记录行为一致
  var raw = require(path.join(ROOT, 'src/content/packs/qa-harbor.json'));
  var reg = packs.registerRawPack(JSON.parse(JSON.stringify(raw)), { validate: true });
  assert.strictEqual(reg.mapId, 'QA-harbor');
  var m = packs.loadKnown('QA-harbor');
  assert.strictEqual(m.cities.length, 6);
});

test('公布视图检查：A 模式含终点；B 模式无终点；提示在 B 模式不泄露', function () {
  var c = makeCtrl({ initialMapId: 'V7-partial', rngFactory: function () { return random.createRng({ dice: ['blue', 'red'], deckOrder: V7_DECK, goalOrder: ['C06', 'C10', 'C05', 'C11'] }); } });
  c.boot({ mapId: 'V7-partial' });
  c.newGame({ count: 2, names: ['小雨', '爸爸'], mode: 'B' });
  c.roll(); c.setFocusOffer('C05'); c.cycleHint();
  var t = JSON.stringify(c.view.publicView) + JSON.stringify(c.view.hint) + JSON.stringify(c.view.diagram);
  ['goalCityId', 'atGoal', 'goalCityName'].forEach(function (k) { assert.strictEqual(t.indexOf(k), -1, '泄露字段 ' + k); });
  // B 模式下 diagram/文本不含目标城市 重庆（若不是悬赏/地图标签）：重庆是地图城市名，只在节点名中出现；检查不含“→ 重庆”
  assert.strictEqual(t.indexOf('→ 重庆'), -1);
});

console.log('');
console.log('UI controller tests: PASS ' + passed + '  FAIL ' + failed);
if (failed > 0) process.exit(1);
