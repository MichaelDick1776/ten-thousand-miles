/*
 * 规则自测 + 随机对局模拟（Node 运行：node test/sim.js）
 * 验证：环形路线相邻颜色、2-4 人对局、掷骰取票、GO 万能、移动取卡计分、胜利条件。
 */
'use strict';

var G = require('../game.js');
var assert = require('assert');

function mulberry32(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* 1. 棋盘与地点卡数据 */
assert.strictEqual(G.BOARD.length, 24, '棋盘应有 24 个地点');
assert.strictEqual(G.BOARD[0].name, '北京');
for (var i = 0; i < G.N; i++) {
  var next = G.BOARD[(i + 1) % G.N];
  assert.notStrictEqual(G.BOARD[i].color, next.color, '相邻地点颜色应不同 @' + i);
}
assert.strictEqual(G.BOARD[0].row, 1);
assert.strictEqual(G.BOARD[0].col, 1);

/* 2. 初始化：2-4 人、牌堆 46 张、市场 3 张、目的地互不相同且不是北京 */
[2, 3, 4].forEach(function (n) {
  var s = G.createGame({ playerCount: n, rng: mulberry32(7 + n) });
  assert.strictEqual(s.players.length, n);
  assert.strictEqual(s.deck.length + s.market.length, 46);
  assert.strictEqual(s.market.length, G.MARKET_SIZE);
  assert.strictEqual(s.phase, 'roll');
  var dests = s.players.map(function (p) { return p.destCity; });
  assert.strictEqual(new Set(dests).size, n);
  dests.forEach(function (d) { assert.notStrictEqual(d, 'c0'); });
});

/* 3. 掷骰 → 票 → 只能走匹配颜色或使用 GO */
(function () {
  var s = G.createGame({ playerCount: 2, rng: function () { return 0; } }); // 恒为 red, red
  assert.deepStrictEqual(G.rollDice(s), ['red', 'red']);
  assert.strictEqual(s.phase, 'move');
  var opts = G.moveOptions(s);
  // c1(黄) / c23(紫) 与红票不匹配
  assert.strictEqual(opts.length, 0);
  assert.strictEqual(G.move(s, 1), null);
  G.endTurn(s);
  assert.strictEqual(s.current, 1);

  // rng 让骰子为 GO + 任意
  var s2 = G.createGame({ playerCount: 2, rng: mulberry32(1) });
  var state = s2;
  // 直接构造票：验证 GO 可当任意颜色（c1 紫、c23 绿，红票都不匹配，两个方向都必须用 GO）
  state.phase = 'move';
  state.tickets = [G.GO, 'red'];
  var opts2 = G.moveOptions(state);
  assert.strictEqual(opts2.length, 2);
  assert.ok(opts2.every(function (o) { return o.useGo === true; }));
  var r = G.move(state, 1);
  assert.strictEqual(r.to, 1);
  assert.strictEqual(r.usedTicket, G.GO);
  assert.deepStrictEqual(state.tickets, ['red']);
})();

(function () {
  // 同色票优先：把票设成与目标地点同色 + GO，应使用同色票
  var s = G.createGame({ playerCount: 2, rng: mulberry32(41) });
  s.phase = 'move';
  var colorAhead = G.BOARD[1].color;
  s.tickets = [G.GO, colorAhead];
  var res = G.move(s, 1);
  assert.strictEqual(res.useGo, false);
  assert.strictEqual(res.usedTicket, colorAhead);
  assert.deepStrictEqual(s.tickets, [G.GO]);
})();

/* 4. 到达地点收集市场卡片并计分 */
(function () {
  var s = G.createGame({ playerCount: 2, rng: mulberry32(3) });
  s.phase = 'move';
  s.tickets = ['yellow', 'purple'];
  // 把一张 c1 卡片放进市场
  s.deck.unshift({ id: 'test', city: 'c1', points: G.pointsForCity(1) });
  s.market[0] = { id: 'test', city: 'c1', points: G.pointsForCity(1) };
  var deckBefore = s.deck.length;
  var r = G.move(s, 1);
  assert.strictEqual(r.collected.length, 1);
  assert.strictEqual(s.players[0].score, G.pointsForCity(1));
  assert.strictEqual(s.players[0].cards.length, 1);
  assert.strictEqual(s.deck.length, deckBefore - 1, '市场应补齐');
  assert.strictEqual(s.market.length, G.MARKET_SIZE);
})();

/* 5. 随机对局模拟：30 局，统计回合数并校验不变量 */
var stats = { games: 0, turns: [], wins: 0, goUsed: 0, stuck: 0 };

function playRandom(playerCount, seed) {
  var rng = mulberry32(seed);
  var s = G.createGame({ playerCount: playerCount, rng: rng });
  var guard = 0;
  while (s.phase !== 'won' && guard < 20000) {
    guard++;
    assert.strictEqual(s.phase, 'roll');
    G.rollDice(s);
    var opts = G.moveOptions(s);
    if (!opts.length) {
      // 规则：两个方向的路线颜色与两张票都不匹配时，本回合原地停留（不消耗票）
      stats.stuck++;
      G.endTurn(s);
      continue;
    }
    // 策略：优先不打 GO（尽量保留万能票），方向优先靠近目的地
    var destI = G.destIndex(s.players[s.current]);
    opts.sort(function (a, b) {
      if (a.useGo !== b.useGo) return a.useGo ? 1 : -1;
      var da = Math.min((destI - a.to + G.N) % G.N, (a.to - destI + G.N) % G.N);
      var db = Math.min((destI - b.to + G.N) % G.N, (b.to - destI + G.N) % G.N);
      if (a.useGo && b.useGo) return db - da;
      return da - db;
    });
    var pick = opts[0];
    var posBefore = s.players[s.current].pos;
    var res = G.move(s, pick.dir);
    assert.ok(res, '合法移动必须成功');
    assert.strictEqual(res.useGo, pick.useGo);
    if (res.useGo) stats.goUsed++;
    assert.notStrictEqual(s.players[s.current].pos, posBefore);
    // 不变量：积分等于已收集卡片分数之和
    s.players.forEach(function (p) {
      var sum = p.cards.reduce(function (a, c) { return a + c.points; }, 0);
      assert.strictEqual(p.score, sum);
    });
    if (s.phase === 'won') {
      var w = s.players[s.winner];
      assert.strictEqual(w.pos, G.destIndex(w));
      assert.ok(w.score >= G.WIN_SCORE);
      assert.strictEqual(s.deck.length + s.market.length + s.players.reduce(function (a, p) { return a + p.cards.length; }, 0), 46, '卡片总数守恒');
      break;
    }
    G.endTurn(s);
  }
  assert.strictEqual(s.phase, 'won', '对局应在有限回合内结束');
  return s.turn;
}

for (var pc = 2; pc <= 4; pc++) {
  for (var g = 0; g < 10; g++) {
    var turns = playRandom(pc, 1000 * pc + g);
    stats.games++;
    stats.wins++;
    stats.turns.push(turns);
  }
}

var sum = stats.turns.reduce(function (a, b) { return a + b; }, 0);
var avg = (sum / stats.turns.length).toFixed(1);
var minT = Math.min.apply(null, stats.turns);
var maxT = Math.max.apply(null, stats.turns);
assert.ok(stats.wins === 30);

console.log('✓ 棋盘：24 个地点，北京为起点，相邻路线颜色均不同');
console.log('✓ 初始化：2/3/4 人、牌堆 46 张、市场 3 张、目的地唯一');
console.log('✓ 掷骰取票：两骰各取一张对应颜色票，GO 可替代任意颜色');
console.log('✓ 移动取卡：到达地点收集市场卡片、加分并补牌；卡片总数守恒');
console.log('✓ 胜利条件：到达个人目的地且总分 ≥ ' + G.WIN_SCORE);
console.log('✓ 随机模拟 ' + stats.games + ' 局全部正常结束（GO 票使用 ' + stats.goUsed + ' 次，原地停留 ' + stats.stuck + ' 次）');
console.log('  回合数：平均 ' + avg + '，最少 ' + minT + '，最多 ' + maxT);
