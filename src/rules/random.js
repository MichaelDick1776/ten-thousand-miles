/*
 * MyFirstJourney v1.2 — 可替换随机源 (T02 random)
 *
 * 正式局使用本机 Math.random；测试可注入指定骰面 / 指定牌堆 / 指定终点抽取顺序。
 * 规则引擎只通过 rng 对象调用：
 *   rng.dice()                    -> [face1, face2]（每个面为 red/blue/yellow/purple/green/GO）
 *   rng.shuffle(array)            -> 新数组（不改入参）
 * 所有结果同时写入局面 state 事件，恢复时不重新抽取 (T04)。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api = factory();
  if (isNode) module.exports = api;
  else mfj.random = api;
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function () {
  'use strict';

  var DICE_FACES = ['red', 'blue', 'yellow', 'purple', 'green', 'GO'];

  // ── Mulberry32：小巧的 32 位可复现 PRNG ──
  function hashSeed(seed) {
    if (typeof seed === 'number' && isFinite(seed)) return (seed >>> 0) || 1;
    var s = String(seed);
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h || 1;
  }

  /** 返回 () => [0,1) 的确定性序列。 */
  function mulberry32(seed) {
    var a = hashSeed(seed);
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Fisher–Yates 洗牌（返回新数组，不修改入参）。 */
  function shuffleWith(arr, randFn) {
    var out = arr.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(randFn() * (i + 1));
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  /**
   * 创建可注入随机源。
   * opts.dice / opts.diceQueue  指定骰面：单组 [face1, face2] 每回合重复，或队列 [[f1,f2], ...] 按回合依次取。
   * opts.dieRandom   (() => 0..1) 或 opts.seed：单枚骰子 6 面等概率。
   * opts.deckOrder   固定悬赏牌堆顺序（cityId 数组）；
   * opts.goalOrder   固定个人终点抽取顺序（cityId 数组）。
   * opts.shuffleRandom (() => 0..1) 或 opts.seed：洗牌用。
   */
  function createRng(opts) {
    opts = opts || {};
    var rnd = typeof opts.random === 'function' ? opts.random : mulberry32(opts.seed === undefined ? 0x5eed : opts.seed);
    var deckList = Array.isArray(opts.deckOrder) ? opts.deckOrder.slice() : null;
    var goalList = Array.isArray(opts.goalOrder) ? opts.goalOrder.slice() : null;
    var diceQueue = null;
    var diceSrc = opts.dice || opts.diceQueue || null;
    if (Array.isArray(diceSrc)) {
      // 单组 [f1,f2]（每回合重复使用）或队列 [[f1,f2], ...]（按回合依次取，用尽后重复最后一组）
      diceQueue = (diceSrc.length > 0 && Array.isArray(diceSrc[0])) ? diceSrc.map(function (p) { return p.slice(); }) : [diceSrc.slice()];
    }
    var diceFixedSingle = diceQueue && (diceSrc.length > 0 && !Array.isArray(diceSrc[0])) ? diceQueue[0] : null;
    var deckUsed = 0, goalUsed = 0, diceUsed = 0;

    function rollDie() {
      var idx = Math.floor(rnd() * 6);
      if (idx < 0) idx = 0;
      if (idx > 5) idx = 5;
      return DICE_FACES[idx];
    }

    return {
      seed: opts.seed,
      /** 掷两枚独立骰子 */
      dice: function () {
        if (diceQueue && diceQueue.length > 0) {
          if (diceFixedSingle) return diceFixedSingle.slice();
          return diceQueue[Math.min(diceUsed++, diceQueue.length - 1)].slice();
        }
        return [rollDie(), rollDie()];
      },
      shuffle: function (arr) {
        return shuffleWith(arr, rnd);
      },
      /**
       * 发牌：公开牌堆与个人终点两组独立抽取 (D03)。
       * cityIds 为可发卡地点数组；playerCount 为人数。
       * 返回 { deck: 洗好的完整牌堆（含前几张将进入槽位）, offers: 前三张, goals: 每人一个 }。
       */
      deal: function (cityIds, playerCount) {
        var deck;
        if (deckList && deckList.length === cityIds.length) {
          deck = deckList.slice();
        } else if (deckList && deckList.length > 0) {
          deck = deckList.slice();
        } else {
          deck = shuffleWith(cityIds, rnd);
        }
        var goals = [];
        var goalSet = {};
        if (goalList) {
          for (var i = 0; i < playerCount; i++) {
            var pick = goalList[i];
            goals.push(pick);
            goalSet[pick] = true;
          }
          goalUsed = playerCount;
        } else {
          var pool = shuffleWith(cityIds, rnd);
          for (var j = 0; j < playerCount; j++) {
            goals.push(pool[j]);
            goalSet[pool[j]] = true;
          }
          goalUsed = playerCount;
        }
        return { deck: deck, offers: deck.slice(0, 3), goals: goals };
      },
      /** 诊断：本源消耗了多少固定输入 */
      stats: function () { return { diceUsed: diceUsed, deckUsed: deckUsed, goalUsed: goalUsed }; }
    };
  }

  /** 正式局：本机 Math.random（仍需 seed 仅用于来源可追溯）。 */
  function createSystemRng(opts) {
    var o = opts || {};
    return createRng({ random: o.random || Math.random });
  }

  /** 确定性测试源。 */
  function createSeededRng(seed, opts) {
    var o = {};
    if (opts) for (var k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
    o.seed = seed;
    if (!o.random) o.random = mulberry32(seed);
    return createRng(o);
  }

  return {
    DICE_FACES: DICE_FACES,
    mulberry32: mulberry32,
    shuffleWith: shuffleWith,
    createRng: createRng,
    createSystemRng: createSystemRng,
    createSeededRng: createSeededRng
  };
});
