/*
 * MyFirstJourney v1.2 — 纯函数规则引擎 (G02–G07 / T03–T05)
 *
 * reduce(state, action, ctx) -> { ok:true, state, effects } | { ok:false, error, reason }
 *   - ctx = { map, rng? }：map 为 map-loader 已校验的地图；rng 仅 ROLL_DICE / START_GAME 需要。
 *   - 不读 DOM、时间、网络；不修改入参 state / action。
 *   - 任何 gameId / turnId / revision / phase / activeIndex 不匹配的输入都被拒绝，状态引用不变。
 *   - 完全数据驱动：只用 startId、邻接表 next[cityId][color]、可发卡地点集合与分值表；
 *     不出现任何具体城市名/ID/规模常量/地理坐标参与移动判定 (T07)。
 *
 * 阶段 (phase): SETUP → ROLL → CHOOSE_GO? → PLAN | BLOCKED → MOVING → RESULT | WON | DRAW → (NEW_GAME → SETUP)
 * 座位: activeIndex 从 0 开始；画面座位 number (seat) = activeIndex + 1。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api;
  if (isNode) {
    api = factory(require('../version.js'));
    module.exports = api;
  } else {
    api = factory(mfj.version || {});
    mfj.engine = api;
  }
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function (version) {
  'use strict';

  var RULES_VERSION = version.RULES_VERSION || '1.2';
  var SNAPSHOT_SCHEMA_VERSION = version.SNAPSHOT_SCHEMA_VERSION || 1;

  // 通用规则参数从 version.RULES 读取（单一来源；地图不改写这些参数，T07）
  var RULE_CFG = version.RULES || {};
  var COLORS = (RULE_CFG.colors || ['red', 'blue', 'yellow', 'purple', 'green']).slice();
  var COLOR_ZH = { red: '红', blue: '蓝', yellow: '黄', purple: '紫', green: '绿' };
  var COLOR_INDEX = {};
  COLORS.forEach(function (c, i) { COLOR_INDEX[c] = i; });
  var DICE_FACES = (RULE_CFG.diceFaces || ['red', 'blue', 'yellow', 'purple', 'green', 'GO']).slice();
  var DICE_FACE_SET = {};
  DICE_FACES.forEach(function (f) { DICE_FACE_SET[f] = true; });
  var MODES = ['A', 'B'];
  var MIN_PLAYERS = RULE_CFG.minPlayers || 2;
  var MAX_PLAYERS = RULE_CFG.maxPlayers || 4;
  var OFFER_SLOTS = RULE_CFG.offerSlots || 3;
  var WIN_POINTS = RULE_CFG.winPoints || 10;

  var PHASES = {
    SETUP: 'SETUP',
    ROLL: 'ROLL',
    CHOOSE_GO: 'CHOOSE_GO',
    PLAN: 'PLAN',
    BLOCKED: 'BLOCKED',
    MOVING: 'MOVING',
    RESULT: 'RESULT',
    WON: 'WON',
    DRAW: 'DRAW'
  };
  var OUTCOME_PHASES = { RESULT: true, WON: true, DRAW: true };

  var ACTIONS = {
    START_GAME: 'START_GAME',
    ROLL_DICE: 'ROLL_DICE',
    CHOOSE_COLOR: 'CHOOSE_COLOR',
    PICK_COLOR: 'PICK_COLOR',
    UNDO: 'UNDO',
    CLEAR: 'CLEAR',
    DEPART: 'DEPART',
    PASS: 'PASS',
    FINISH_ANIMATION: 'FINISH_ANIMATION',
    SKIP: 'SKIP',
    NEXT_PLAYER: 'NEXT_PLAYER',
    NEW_GAME: 'NEW_GAME',
    END_GAME: 'END_GAME'
  };

  // 方向词（提示一级使用；y 轴向下，北 = -y）
  var DIRECTIONS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

  // ───────────────────────────── 小工具 ─────────────────────────────

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isInt(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v; }
  function isNonNegInt(v) { return isInt(v) && v >= 0; }
  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

  function fail(code, reason, extra) {
    var r = { ok: false, error: code, reason: reason };
    if (extra) for (var k in extra) if (hasOwn(extra, k)) r[k] = extra[k];
    return r;
  }
  function ok(nextState, effects) {
    return { ok: true, state: nextState, effects: effects || [] };
  }

  function zeroVec() { return [0, 0, 0, 0, 0]; }
  function vecAdd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3], a[4] + b[4]]; }
  function vecSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3], a[4] - b[4]]; }
  function vecSum(a) { return a[0] + a[1] + a[2] + a[3] + a[4]; }
  function vecClone(a) { return [a[0], a[1], a[2], a[3], a[4]]; }
  function countColors(list) {
    var v = zeroVec();
    for (var i = 0; i < list.length; i++) {
      var idx = COLOR_INDEX[list[i]];
      if (idx !== undefined) v[idx] += 1;
    }
    return v;
  }
  function colorListFromVec(v) {
    var out = [];
    for (var i = 0; i < COLORS.length; i++) if (v[i] > 0) out.push(COLORS[i]);
    return out;
  }

  function cityName(map, id) {
    var c = map.citiesById && map.citiesById[id];
    return c ? c.name : String(id);
  }
  function cityPoints(map, id) {
    return (map.pointsByCity && hasOwn(map.pointsByCity, id)) ? map.pointsByCity[id] : 0;
  }
  /** 地标/插画引用解析：优先旧 map.art[city.artId]，否则按 artId 查 map.landmarks；都没有返回 null。 */
  function cityArt(map, city) {
    if (!city || typeof city.artId !== 'string' || !city.artId) return null;
    if (map.art && map.art[city.artId]) return map.art[city.artId];
    if (map.landmarks && map.landmarks[city.artId]) return map.landmarks[city.artId];
    return null;
  }

  // ───────────────────────────── 初始局面 ─────────────────────────────

  /**
   * 设置阶段（SETUP）空局面。START_GAME 只接受 SETUP 局面。
   * opts: { gameId?, mode?: 'A'|'B' }
   */
  function createSetupState(map, opts) {
    opts = opts || {};
    return {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      rulesVersion: RULES_VERSION,
      mapId: map.mapId,
      mapRevision: map.revision,
      gameId: opts.gameId || 'game-1',
      turnId: 0,
      revision: 0,
      phase: PHASES.SETUP,
      mode: opts.mode === 'B' ? 'B' : 'A',
      activeIndex: 0,
      players: [],
      offers: [null, null, null],
      deck: [],
      turn: null,
      winner: null,
      lastSettlement: null
    };
  }

  // ───────────────────────────── 校验辅助 ─────────────────────────────

  /** 通用过期输入检查：gameId / turnId / revision / phase / activeIndex 若提供则必须匹配。 */
  function checkStale(state, action) {
    if (!action || typeof action !== 'object' || typeof action.type !== 'string') {
      return fail('BAD_ACTION', '动作必须是带 type 的对象');
    }
    if (action.gameId !== undefined && action.gameId !== state.gameId) {
      return fail('STALE_GAME', '过期的 gameId：动作属于 ' + action.gameId + '，当前对局是 ' + state.gameId);
    }
    if (action.turnId !== undefined && action.turnId !== state.turnId) {
      return fail('STALE_TURN', '过期的 turnId：动作属于第 ' + action.turnId + ' 回合，当前是第 ' + state.turnId + ' 回合');
    }
    if (action.revision !== undefined && action.revision !== state.revision) {
      return fail('STALE_REVISION', '过期的 revision：动作基于 ' + action.revision + '，当前是 ' + state.revision);
    }
    if (action.phase !== undefined && action.phase !== state.phase) {
      return fail('WRONG_PHASE', '阶段不匹配：动作期望 ' + action.phase + '，当前阶段是 ' + state.phase);
    }
    if (action.activeIndex !== undefined && action.activeIndex !== state.activeIndex) {
      return fail('NOT_ACTIVE_PLAYER', '当前操作者不是该座位（activeIndex=' + state.activeIndex + '）');
    }
    return null;
  }

  function requirePhase(state, phase) {
    if (state.phase !== phase) {
      return fail('WRONG_PHASE', '当前阶段 ' + state.phase + ' 不允许该操作（需要 ' + phase + '）');
    }
    return null;
  }

  /** 重放 planColors：返回路径、末站、各段、余票。用于规划末站、出发前再校验、存档校验与提示。 */
  function replayPlan(map, startCityId, planColors, tickets) {
    if (!hasOwn(map.next, startCityId)) {
      return { ok: false, error: 'UNKNOWN_START', reason: '起点城市 ' + startCityId + ' 不在地图中' };
    }
    if (!Array.isArray(planColors)) {
      return { ok: false, error: 'BAD_PLAN', reason: 'planColors 必须是数组' };
    }
    var vec = vecClone(tickets || zeroVec());
    var path = [startCityId];
    var visited = {};
    visited[startCityId] = true;
    var segments = [];
    for (var i = 0; i < planColors.length; i++) {
      var color = planColors[i];
      var ci = COLOR_INDEX[color];
      if (ci === undefined) {
        return { ok: false, error: 'INVALID_COLOR', reason: '未知票色 ' + JSON.stringify(color) };
      }
      var tail = path[path.length - 1];
      if (vec[ci] <= 0) {
        return { ok: false, error: 'NO_TICKET', reason: '未选余量不足：没有可用的' + COLOR_ZH[color] + '票', index: i, city: tail, color: color };
      }
      var nb = map.next[tail][color];
      if (!nb) {
        return { ok: false, error: 'NO_ROUTE_FOR_COLOR', reason: '这张' + COLOR_ZH[color] + '票接不上' + cityName(map, tail) + '，换一张试试', index: i, city: tail, color: color };
      }
      if (visited[nb]) {
        return { ok: false, error: 'REVISIT_CITY', reason: '本回合不能重复经过「' + cityName(map, nb) + '」（含立即折返）', index: i, city: nb, color: color };
      }
      vec[ci] -= 1;
      visited[nb] = true;
      path.push(nb);
      segments.push({ color: color, from: tail, to: nb });
    }
    return { ok: true, path: path, tail: path[path.length - 1], segments: segments, remaining: vec, visited: visited };
  }

  /** 当前局面的规划路径信息（未提交时从 turn.startCityId 重放 planColors；已提交则用 confirmedPath）。 */
  function planInfo(state, map) {
    var turn = state.turn;
    if (!turn) return null;
    if (turn.committedTurnId === state.turnId && state.phase !== PHASES.PLAN) {
      return {
        ok: true,
        path: turn.confirmedPath.slice(),
        tail: turn.confirmedPath[turn.confirmedPath.length - 1],
        segments: [],
        visited: {},
        committed: true
      };
    }
    return replayPlan(map, turn.startCityId, turn.planColors, state.players[state.activeIndex].tickets);
  }

  function scoreFromEarned(map, player) {
    var total = isNonNegInt(player.initialPoints) ? player.initialPoints : 0;
    for (var i = 0; i < player.earnedCardIds.length; i++) {
      total += cityPoints(map, player.earnedCardIds[i]);
    }
    return total;
  }

  function scoreOf(state, map, playerIndex) {
    var p = state.players[playerIndex === undefined ? state.activeIndex : playerIndex];
    return p ? scoreFromEarned(map, p) : 0;
  }

  /** 剩余未领的公开悬赏卡（槽位 + 牌堆）分值合计。 */
  function remainingCardPoints(state, map) {
    var sum = 0, i;
    for (i = 0; i < state.offers.length; i++) if (state.offers[i] !== null) sum += cityPoints(map, state.offers[i]);
    for (i = 0; i < state.deck.length; i++) sum += cityPoints(map, state.deck[i]);
    return sum;
  }

  /** 合法下一步：末站邻接色 ∩ 未选票大于零 ∩ 邻站本回合未访问 (T05)。 */
  function legalNextFrom(map, tail, visited, remainingTickets) {
    var stops = [], colors = [];
    var slot = map.next[tail] || {};
    for (var i = 0; i < COLORS.length; i++) {
      var color = COLORS[i];
      var nb = slot[color];
      if (!nb) continue;
      if (visited[nb]) continue;
      if (remainingTickets[i] <= 0) continue;
      stops.push({ cityId: nb, color: color });
      colors.push(color);
    }
    // 便于解释原因：末站相邻但没票/已访问的情况
    var adjacentColors = [];
    var adjacentVisitedOnly = [];
    for (var j = 0; j < COLORS.length; j++) {
      var c2 = COLORS[j];
      var n2 = slot[c2];
      if (!n2) continue;
      if (visited[n2]) adjacentVisitedOnly.push(c2);
      else adjacentColors.push(c2);
    }
    var reason = null;
    if (stops.length === 0) {
      var anyTicket = vecSum(remainingTickets) > 0;
      if (adjacentVisitedOnly.length > 0 && adjacentColors.length === 0) {
        // 所有能走的邻站本回合都去过了（无论是否还有票）
        reason = 'ALL_VISITED';
      } else if (adjacentColors.length === 0) {
        reason = 'DEAD_END';
      } else if (!anyTicket) {
        reason = 'NO_TICKETS';
      } else {
        reason = 'NO_MATCHING_TICKET';
      }
    }
    return {
      tail: tail,
      stops: stops,
      colors: colors,
      adjacentColors: adjacentColors,
      adjacentVisitedColors: adjacentVisitedOnly,
      reason: reason,
      remainingTickets: vecClone(remainingTickets)
    };
  }

  /** 从当前局面计算合法下一步与规划末站（不修改状态）。 */
  function legalMoves(state, map) {
    if (!state.turn || !state.players.length) {
      return { ok: false, error: 'NO_TURN', reason: '当前没有进行中的回合' };
    }
    var player = state.players[state.activeIndex];
    var info = planInfo(state, map);
    if (!info || !info.ok) {
      return { ok: false, error: 'BAD_PLAN', reason: info ? info.reason : '无法重放规划' };
    }
    var used = countColors(state.turn.planColors);
    var remaining = vecSub(player.tickets, used);
    var ln = legalNextFrom(map, info.tail, info.visited, remaining);
    ln.ok = true;
    ln.path = info.path;
    ln.planColors = state.turn.planColors.slice();
    ln.used = used;
    ln.remaining = remaining;
    return ln;
  }

  // ───────────────────────────── START_GAME ─────────────────────────────

  function normalizePlayerSpecs(players) {
    if (!Array.isArray(players)) return null;
    var out = [];
    for (var i = 0; i < players.length; i++) {
      var p = players[i];
      var name = null;
      if (typeof p === 'string') name = p;
      else if (isObj(p) && typeof p.name === 'string') name = p.name;
      if (name === null) return null;
      name = name.trim();
      if (name.length === 0 || name.length > 24) return null;
      out.push({ name: name });
    }
    return out;
  }

  function handleStartGame(state, action, ctx) {
    var map = ctx.map;
    if (state.phase !== PHASES.SETUP) {
      return fail('WRONG_PHASE', 'START_GAME 只能在设置阶段（SETUP）执行，当前阶段 ' + state.phase);
    }
    if (action.turnId !== undefined && action.turnId !== state.turnId) {
      return fail('STALE_TURN', '过期的 turnId');
    }
    if (action.revision !== undefined && action.revision !== state.revision) {
      return fail('STALE_REVISION', '过期的 revision');
    }
    if (action.phase !== undefined && action.phase !== PHASES.SETUP) {
      return fail('WRONG_PHASE', 'START_GAME 期望阶段 SETUP');
    }
    var specs = normalizePlayerSpecs(action.players);
    if (!specs) return fail('BAD_PLAYERS', 'players 必须是 2–4 个带非空昵称的玩家');
    if (specs.length < MIN_PLAYERS || specs.length > MAX_PLAYERS) {
      return fail('BAD_PLAYER_COUNT', '玩家人数必须是 ' + MIN_PLAYERS + '–' + MAX_PLAYERS + '，实际 ' + specs.length);
    }
    var mode = action.mode;
    if (MODES.indexOf(mode) === -1) {
      return fail('BAD_MODE', 'mode 必须是 A（家庭公开）或 B（轮流查看），实际 ' + JSON.stringify(mode));
    }
    if (!ctx.rng || typeof ctx.rng.deal !== 'function') {
      return fail('NO_RNG', 'START_GAME 需要随机源 ctx.rng（发牌与个人终点抽取）');
    }
    var pool = map.dealableCityIds.slice();
    var need = Math.max(OFFER_SLOTS, specs.length);
    if (pool.length < need) {
      return fail('MAP_TOO_SMALL', '地图可发卡地点只有 ' + pool.length + ' 个，至少需要 ' + need + ' 个');
    }
    if (map.totalCardPoints < WIN_POINTS) {
      return fail('MAP_CANNOT_WIN', '地图悬赏总分 ' + map.totalCardPoints + ' 不足获胜线 ' + WIN_POINTS + ' 分，无法开局');
    }
    var dealt = ctx.rng.deal(pool, specs.length);
    // 校验发牌：牌堆必须是可发卡地点的排列；终点互不相同且在可发卡地点内
    if (!dealt || !Array.isArray(dealt.deck) || dealt.deck.length !== pool.length) {
      return fail('DEAL_INVALID', '随机源返回的牌堆长度与可发卡地点数量不一致');
    }
    var seen = {};
    for (var i = 0; i < dealt.deck.length; i++) {
      var id = dealt.deck[i];
      if (typeof id !== 'string' || pool.indexOf(id) === -1 || seen[id]) {
        return fail('DEAL_INVALID', '随机源返回的牌堆不是可发卡地点的排列（问题卡：' + JSON.stringify(id) + '）');
      }
      seen[id] = true;
    }
    if (!Array.isArray(dealt.goals) || dealt.goals.length !== specs.length) {
      return fail('DEAL_INVALID', '随机源返回的个人终点数量与人数不一致');
    }
    var goalSeen = {};
    for (var g = 0; g < dealt.goals.length; g++) {
      var gid = dealt.goals[g];
      if (typeof gid !== 'string' || pool.indexOf(gid) === -1) {
        return fail('DEAL_INVALID', '个人终点 ' + JSON.stringify(gid) + ' 不在可发卡地点（非起点城市）内');
      }
      if (goalSeen[gid]) {
        return fail('DEAL_INVALID', '个人终点重复：' + gid);
      }
      goalSeen[gid] = true;
    }

    var offers = dealt.deck.slice(0, OFFER_SLOTS);
    var deck = dealt.deck.slice(OFFER_SLOTS);
    // 可选：开局自带手票（直接发到第 1 位并跳过掷骰；仅用于“必须带既定手票开局”的测试局面/复盘夹具）。
    // 普通开局不传 skipTickets，玩家手票为 0 且从 ROLL 开始。
    var startTickets = null;
    if (action.skipTickets !== undefined && action.skipTickets !== null) {
      var st0 = action.skipTickets;
      if (!Array.isArray(st0) || st0.length !== 5 || !st0.every(isNonNegInt)) {
        return fail('BAD_TICKETS', 'skipTickets 必须是 5 个非负整数 [' + COLORS.join(',') + ']');
      }
      startTickets = vecClone(st0);
    }
    var players = [];
    for (var p = 0; p < specs.length; p++) {
      players.push({
        id: 'p' + (p + 1),
        name: specs[p].name,
        seat: p + 1,
        cityId: map.startId,
        goalCityId: dealt.goals[p],
        tickets: (p === 0 && startTickets) ? startTickets.slice() : zeroVec(),
        earnedCardIds: [],
        initialPoints: 0
      });
    }
    var gameId = action.newGameId || state.gameId || 'game-1';
    var next = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      rulesVersion: RULES_VERSION,
      mapId: map.mapId,
      mapRevision: map.revision,
      gameId: gameId,
      turnId: 0,
      revision: 0,
      phase: PHASES.ROLL,
      mode: mode,
      activeIndex: 0,
      players: players,
      offers: offers,
      deck: deck,
      turn: {
        startCityId: map.startId,
        roll: null,
        goSelections: [],
        planColors: [],
        confirmedPath: [map.startId],
        committedTurnId: null,
        outcomePhase: null
      },
      winner: null,
      lastSettlement: null
    };
    if (startTickets) {
      // 手票已给：本回合不需要（也不能）再掷骰，直接进入规划或无法起步
      next.phase = postRollPhase(next, map);
    }
    return ok(next, [{
      type: 'GAME_STARTED',
      gameId: gameId,
      mapId: map.mapId,
      mapRevision: map.revision,
      rulesVersion: RULES_VERSION,
      mode: mode,
      playerCount: players.length,
      seats: players.map(function (pl) { return { seat: pl.seat, name: pl.name }; }),
      offerCount: offers.filter(function (c) { return c !== null; }).length,
      deckRemaining: deck.length,
      skipTickets: !!startTickets,
      phase: next.phase
    }]);
  }

  // ───────────────────────────── ROLL_DICE ─────────────────────────────

  function postRollPhase(state, map) {
    var player = state.players[state.activeIndex];
    var ln = legalNextFrom(map, state.turn.startCityId, (function () { var v = {}; v[state.turn.startCityId] = true; return v; })(), player.tickets);
    return ln.stops.length > 0 ? PHASES.PLAN : PHASES.BLOCKED;
  }

  function handleRollDice(state, action, ctx) {
    var map = ctx.map;
    var guard = requirePhase(state, PHASES.ROLL);
    if (guard) return guard;
    if (state.turn.roll !== null || state.turn.committedTurnId === state.turnId) {
      return fail('ALREADY_ROLLED', '本回合已掷骰，不能重掷');
    }
    if (!ctx.rng || typeof ctx.rng.dice !== 'function') {
      return fail('NO_RNG', 'ROLL_DICE 需要随机源 ctx.rng');
    }
    var roll = ctx.rng.dice();
    if (!Array.isArray(roll) || roll.length !== 2 || !DICE_FACE_SET[roll[0]] || !DICE_FACE_SET[roll[1]]) {
      return fail('RNG_INVALID', '骰面必须是两个合法面（' + DICE_FACES.join(',') + '），实际 ' + JSON.stringify(roll));
    }
    var next = clone(state);
    var player = next.players[next.activeIndex];
    var added = zeroVec();
    var goCount = 0;
    for (var i = 0; i < 2; i++) {
      if (roll[i] === 'GO') goCount += 1;
      else {
        added[COLOR_INDEX[roll[i]]] += 1;
        player.tickets[COLOR_INDEX[roll[i]]] += 1;
      }
    }
    next.turn.roll = [roll[0], roll[1]];
    next.turn.goSelections = [];
    next.revision += 1;
    var nextPhase;
    if (goCount > 0) {
      next.phase = PHASES.CHOOSE_GO;
      nextPhase = PHASES.CHOOSE_GO;
    } else {
      next.phase = postRollPhase(next, map);
      nextPhase = next.phase;
    }
    return ok(next, [{
      type: 'DICE_ROLLED',
      gameId: next.gameId,
      turnId: next.turnId,
      seat: player.seat,
      playerIndex: next.activeIndex,
      roll: [roll[0], roll[1]],
      ticketsAdded: added,
      goPending: goCount,
      nextPhase: nextPhase
    }]);
  }

  // ───────────────────────────── CHOOSE_COLOR ─────────────────────────────

  function handleChooseColor(state, action, ctx) {
    var map = ctx.map;
    var guard = requirePhase(state, PHASES.CHOOSE_GO);
    if (guard) return guard;
    var goCount = 0;
    if (state.turn.roll) {
      for (var i = 0; i < 2; i++) if (state.turn.roll[i] === 'GO') goCount += 1;
    }
    var done = state.turn.goSelections.length;
    var pending = goCount - done;
    if (pending <= 0) return fail('NO_PENDING_GO', '没有待选的 GO');
    if (action.goIndex !== undefined && action.goIndex !== done) {
      return fail('GO_INDEX_MISMATCH', 'GO 选择序号不匹配：期望 ' + done + '，动作携带 ' + action.goIndex);
    }
    var color = action.color;
    if (typeof color !== 'string' || COLORS.indexOf(color) === -1) {
      return fail('INVALID_COLOR', 'GO 选色只能是五种票色之一（' + COLORS.join(',') + '），不能选 ' + JSON.stringify(color));
    }
    var next = clone(state);
    var player = next.players[next.activeIndex];
    player.tickets[COLOR_INDEX[color]] += 1;
    next.turn.goSelections.push(color);
    next.revision += 1;
    var remaining = goCount - next.turn.goSelections.length;
    var nextPhase;
    if (remaining > 0) {
      next.phase = PHASES.CHOOSE_GO;
      nextPhase = PHASES.CHOOSE_GO;
    } else {
      next.phase = postRollPhase(next, map);
      nextPhase = next.phase;
    }
    return ok(next, [{
      type: 'GO_COLOR_CHOSEN',
      gameId: next.gameId,
      turnId: next.turnId,
      seat: player.seat,
      playerIndex: next.activeIndex,
      goIndex: done,
      color: color,
      goRemaining: remaining,
      nextPhase: nextPhase
    }]);
  }

  // ───────────────────────────── PLAN 操作 ─────────────────────────────

  function handlePickColor(state, action, ctx) {
    var map = ctx.map;
    var guard = requirePhase(state, PHASES.PLAN);
    if (guard) return guard;
    if (state.turn.committedTurnId === state.turnId) return fail('ALREADY_COMMITTED', '本回合已出发，不能继续排票');
    var color = action.color;
    if (typeof color !== 'string' || COLORS.indexOf(color) === -1) {
      return fail('INVALID_COLOR', '票色只能是五种之一（' + COLORS.join(',') + '），实际 ' + JSON.stringify(color));
    }
    var ci = COLOR_INDEX[color];
    var player = state.players[state.activeIndex];
    var info = planInfo(state, map);
    if (!info.ok) return fail(info.error, info.reason);
    var remaining = vecSub(player.tickets, countColors(state.turn.planColors));
    if (remaining[ci] <= 0) {
      return fail('NO_TICKET', COLOR_ZH[color] + '票未选余量为 0，请先撤回或换一张票');
    }
    var tail = info.tail;
    var nb = map.next[tail][color];
    if (!nb) {
      return fail('NO_ROUTE_FOR_COLOR', '这张' + COLOR_ZH[color] + '票接不上' + cityName(map, tail) + '，换一张试试', { cityId: tail, color: color });
    }
    if (info.visited[nb]) {
      return fail('REVISIT_CITY', '本回合不能重复经过「' + cityName(map, nb) + '」（含立即折返），原路线保持不变', { cityId: nb, color: color });
    }
    var next = clone(state);
    next.turn.planColors.push(color);
    next.revision += 1;
    var path = info.path.concat([nb]);
    return ok(next, [{
      type: 'PLAN_EXTENDED',
      gameId: next.gameId,
      turnId: next.turnId,
      seat: next.players[next.activeIndex].seat,
      color: color,
      cityId: nb,
      path: path,
      planColors: next.turn.planColors.slice(),
      segmentIndex: next.turn.planColors.length
    }]);
  }

  function handleUndo(state, action, ctx) {
    var guard = requirePhase(state, PHASES.PLAN);
    if (guard) return guard;
    if (state.turn.committedTurnId === state.turnId) return fail('ALREADY_COMMITTED', '本回合已出发，不能撤回');
    if (state.turn.planColors.length === 0) {
      return fail('NOTHING_TO_UNDO', '还没有已选票，无法撤回');
    }
    var next = clone(state);
    var removed = next.turn.planColors.pop();
    next.revision += 1;
    var info = planInfo(next, ctx.map);
    return ok(next, [{
      type: 'PLAN_CHANGED',
      change: 'undo',
      removedColor: removed,
      gameId: next.gameId,
      turnId: next.turnId,
      seat: next.players[next.activeIndex].seat,
      planColors: next.turn.planColors.slice(),
      path: info.path
    }]);
  }

  function handleClear(state, action, ctx) {
    var guard = requirePhase(state, PHASES.PLAN);
    if (guard) return guard;
    if (state.turn.committedTurnId === state.turnId) return fail('ALREADY_COMMITTED', '本回合已出发，不能清空');
    var next = clone(state);
    next.turn.planColors = [];
    next.revision += 1;
    return ok(next, [{
      type: 'PLAN_CHANGED',
      change: 'clear',
      gameId: next.gameId,
      turnId: next.turnId,
      seat: next.players[next.activeIndex].seat,
      planColors: [],
      path: [next.turn.startCityId]
    }]);
  }

  // ───────────────────────────── DEPART（原子结算） ─────────────────────────────

  function handleDepart(state, action, ctx) {
    var map = ctx.map;
    var guard = requirePhase(state, PHASES.PLAN);
    if (guard) return guard;
    if (state.turn.committedTurnId === state.turnId) {
      return fail('ALREADY_COMMITTED', '本回合已提交出发，不能重复结算（防重入）');
    }
    var plan = state.turn.planColors.slice();
    if (plan.length < 1) {
      return fail('EMPTY_PLAN', '至少选一张票才能出发');
    }
    var player = state.players[state.activeIndex];
    var replay = replayPlan(map, state.turn.startCityId, plan, player.tickets);
    if (!replay.ok) {
      return fail(replay.error, '出发前校验失败：' + replay.reason, { cityId: replay.city, color: replay.color });
    }

    var next = clone(state);
    var np = next.players[next.activeIndex];
    var path = replay.path;
    var finalCity = replay.tail;
    var oldCity = next.turn.startCityId;
    var usedVec = countColors(plan);

    // 1) 扣除整段用票
    np.tickets = vecSub(np.tickets, usedVec);

    // 2) 清空 planColors，保留 confirmedPath，写入末站
    next.turn.planColors = [];
    next.turn.confirmedPath = path.slice();
    np.cityId = finalCity;

    // 3) 旧分、领卡、补卡（只按最终停靠点，一次）
    var oldPoints = scoreFromEarned(map, np);
    var slotIndex = -1;
    var earnedCardId = null;
    var cardPoints = 0;
    var replacedCardId = null;
    var replacementCardId = null;
    for (var i = 0; i < next.offers.length; i++) {
      if (next.offers[i] !== null && next.offers[i] === finalCity) {
        slotIndex = i;
        break;
      }
    }
    if (slotIndex !== -1) {
      earnedCardId = finalCity;
      cardPoints = cityPoints(map, finalCity);
      np.earnedCardIds.push(finalCity);
      replacedCardId = next.offers[slotIndex];
      if (next.deck.length > 0) {
        replacementCardId = next.deck.shift();
        next.offers[slotIndex] = replacementCardId;
      } else {
        replacementCardId = null;
        next.offers[slotIndex] = null; // 已领完：空槽保留，不复制卡
      }
    }
    var newPoints = oldPoints + cardPoints;

    // 4) 判胜：停在个人终点且累计悬赏分 >= 10；个人终点不加分（D02）
    var atGoalInternal = np.goalCityId === finalCity;
    var win = atGoalInternal && newPoints >= WIN_POINTS;

    // 5) 无赢家时检查无赢家局面：剩余未领卡总分对任何人都不足以到 10（D03）
    var outcomePhase;
    var draw = false;
    if (win) {
      outcomePhase = PHASES.WON;
    } else {
      var remainingPts = remainingCardPoints(next, map);
      var maxPossible = 0;
      for (var p = 0; p < next.players.length; p++) {
        var sc = scoreFromEarned(map, next.players[p]) + remainingPts;
        if (sc > maxPossible) maxPossible = sc;
      }
      if (maxPossible < WIN_POINTS) {
        draw = true;
        outcomePhase = PHASES.DRAW;
      } else {
        outcomePhase = PHASES.RESULT;
      }
    }

    var settlement = {
      gameId: next.gameId,
      turnId: next.turnId,
      seat: np.seat,
      playerIndex: next.activeIndex,
      playerId: np.id,
      playerName: np.name,
      oldCityId: oldCity,
      cityId: finalCity,
      path: path.slice(),
      usedColors: plan.slice(),
      spentTickets: usedVec,
      oldPoints: oldPoints,
      newPoints: newPoints,
      earnedPoints: newPoints,
      earnedCardId: earnedCardId,
      cardPoints: cardPoints,
      claimedOffer: earnedCardId !== null,
      slotIndex: slotIndex,
      replacedCardId: replacedCardId,
      replacementCardId: replacementCardId,
      deckRemaining: next.deck.length,
      win: win,
      draw: draw,
      resultPhase: outcomePhase,
      winner: null
    };
    // B 模式未获胜时不得输出 atGoal / goalCityId 或任何相关提示（T04）；A 模式公开。
    if (next.mode === 'A' || win) {
      settlement.atGoal = atGoalInternal;
    }

    next.turn.committedTurnId = next.turnId;
    next.turn.outcomePhase = outcomePhase;
    next.phase = PHASES.MOVING;
    next.revision += 1;
    if (win) {
      next.winner = {
        seat: np.seat,
        playerIndex: next.activeIndex,
        playerId: np.id,
        name: np.name,
        cityId: finalCity,
        finalPoints: newPoints,
        earnedPoints: newPoints,
        goalCityId: np.goalCityId,
        cardPoints: cardPoints
      };
      settlement.winner = clone(next.winner);
    } else {
      next.winner = null;
    }
    next.lastSettlement = settlement;

    return ok(next, [{
      type: 'MOVE_START',
      gameId: next.gameId,
      turnId: next.turnId,
      settlement: clone(settlement)
    }]);
  }

  // ───────────────────────────── MOVING → RESULT/WON/DRAW ─────────────────────────────

  function handleFinish(state, action, ctx, isSkip) {
    var guard = requirePhase(state, PHASES.MOVING);
    if (guard) return guard;
    if (state.turn.committedTurnId !== state.turnId) {
      return fail('NOT_COMMITTED', '本回合尚未提交结算，无法结束移动');
    }
    var outcome = state.turn.outcomePhase;
    if (!OUTCOME_PHASES[outcome]) {
      return fail('BAD_OUTCOME', '缺少预计算的结算结果');
    }
    var next = clone(state);
    next.phase = outcome;
    next.revision += 1;
    return ok(next, [{
      type: 'SETTLEMENT_REVEALED',
      gameId: next.gameId,
      turnId: next.turnId,
      skipped: !!isSkip,
      phase: outcome,
      settlement: next.lastSettlement ? clone(next.lastSettlement) : null,
      winner: next.winner ? clone(next.winner) : null
    }]);
  }

  // ───────────────────────────── 交接（NEXT_PLAYER / PASS 共用） ─────────────────────────────

  function handoffToNext(state) {
    var next = clone(state);
    var playerCount = next.players.length;
    var fromIndex = next.activeIndex;
    var toIndex = (fromIndex + 1) % playerCount;
    next.activeIndex = toIndex;
    next.turnId += 1;
    next.phase = PHASES.ROLL;
    // 交接时清理上一回合临时数据（结算快照仅保留在上一回合的结算画面；T04 NEXT_PLAYER）
    next.lastSettlement = null;
    var toPlayer = next.players[toIndex];
    next.turn = {
      startCityId: toPlayer.cityId,
      roll: null,
      goSelections: [],
      planColors: [],
      confirmedPath: [toPlayer.cityId],
      committedTurnId: null,
      outcomePhase: null
    };
    next.revision += 1;
    return { state: next, fromIndex: fromIndex, toIndex: toIndex };
  }

  function handleNextPlayer(state, action, ctx) {
    var guard = requirePhase(state, PHASES.RESULT);
    if (guard) return guard;
    if (state.turn.committedTurnId !== state.turnId) {
      return fail('NOT_COMMITTED', '尚未完成本回合结算');
    }
    var h = handoffToNext(state);
    return ok(h.state, [{
      type: 'TURN_HANDOFF',
      gameId: h.state.gameId,
      fromSeat: state.players[h.fromIndex].seat,
      fromIndex: h.fromIndex,
      toSeat: h.state.players[h.toIndex].seat,
      toIndex: h.toIndex,
      turnId: h.state.turnId
    }]);
  }

  function handlePass(state, action, ctx) {
    if (state.phase !== PHASES.PLAN && state.phase !== PHASES.BLOCKED) {
      return fail('WRONG_PHASE', '当前阶段 ' + state.phase + ' 不能原地停留（需要 PLAN 或 BLOCKED）');
    }
    if (state.turn.committedTurnId === state.turnId) {
      return fail('ALREADY_COMMITTED', '本回合已出发，不能原地停留');
    }
    var hasPlan = state.turn.planColors.length > 0;
    // 已排票时主动放弃必须显式确认（U04 / Q15）；取消确认不应产生任何变化。
    if (state.phase === PHASES.PLAN && hasPlan && action.confirmed !== true) {
      return fail('CONFIRM_REQUIRED', '已有排好的路线，主动停留需要先确认放弃本次路线（取消请保留原路线）');
    }
    var reason = state.phase === PHASES.BLOCKED ? 'blocked' : 'active-stop';
    var h = handoffToNext(state);
    return ok(h.state, [{
      type: 'TURN_PASSED',
      reason: reason,
      confirmed: action.confirmed === true,
      gameId: h.state.gameId,
      fromSeat: state.players[h.fromIndex].seat,
      fromIndex: h.fromIndex,
      toSeat: h.state.players[h.toIndex].seat,
      toIndex: h.toIndex,
      previousTurnId: state.turnId,
      turnId: h.state.turnId
    }]);
  }

  // ───────────────────────────── NEW_GAME ─────────────────────────────

  function handleNewGame(state, action, ctx) {
    if (state.phase !== PHASES.WON && state.phase !== PHASES.DRAW) {
      return fail('WRONG_PHASE', 'NEW_GAME 只能在终局（WON / DRAW）后执行，当前阶段 ' + state.phase);
    }
    if (action.confirmed !== true) {
      return fail('CONFIRM_REQUIRED', '再来一局 / 重新开局需要二次确认（confirmed: true）');
    }
    var setup = createSetupState(ctx.map, {
      gameId: action.newGameId || ctx.gameId || 'game-1',
      mode: state.mode
    });
    return ok(setup, [{
      type: 'GAME_RESET',
      gameId: state.gameId,
      nextGameId: setup.gameId,
      mapId: setup.mapId,
      mapRevision: setup.mapRevision
    }]);
  }

  // ───────────────────────────── END_GAME（家长/玩家提前结束本局） ─────────────────────────────

  /**
   * 提前结束本局，进入终局（WON / DRAW）并按公开信息生成结算：
   *   - winner：达到获胜线（WIN_POINTS）的玩家中分数最高者（并列取座位靠前者）；无人达到则为 null
   *   - DRAW：无人达到获胜线时 phase 记为 DRAW（本局无赢家 / 中途结束）
   *   - scores：全员当前悬赏分（按座位）；personalGoals：个人目标判定（获胜/未获胜）——
   *     A 模式公开终点城市；B 模式只在「确实获胜」时公开赢家终点，其余 players 不带任何终点字段（绝不在未获胜时泄露）。
   *   - 个人目标本身不加分（D02）。已领悬赏卡与分数保持不变。
   * 只允许在未处于终局（WON / DRAW）时执行；重复结束返回 ALREADY_ENDED，不产生副作用。
   */
  function handleEndGame(state, action, ctx) {
    var map = ctx.map;
    if (state.phase === PHASES.WON || state.phase === PHASES.DRAW) {
      return fail('ALREADY_ENDED', '本局已经结束（' + state.phase + '）');
    }
    if (state.phase === PHASES.SETUP || state.phase === PHASES.MOVING || !state.turn) {
      return fail('WRONG_PHASE', '当前阶段 ' + state.phase + ' 不能结束本局');
    }
    var next = clone(state);
    var n = next.players.length;
    var scores = next.players.map(function (p, i) {
      return { seat: p.seat, playerIndex: i, playerId: p.id, name: p.name, points: scoreFromEarned(map, p) };
    });
    var best = null;
    for (var i = 0; i < n; i++) {
      if (scores[i].points >= WIN_POINTS && (best === null || scores[i].points > best.points)) best = scores[i];
    }
    var phase = best ? PHASES.WON : PHASES.DRAW;
    var winner = null;
    if (best) {
      var wp = next.players[best.playerIndex];
      winner = {
        seat: wp.seat,
        playerIndex: best.playerIndex,
        playerId: wp.id,
        name: wp.name,
        cityId: wp.cityId,
        finalPoints: best.points,
        earnedPoints: best.points,
        goalCityId: wp.goalCityId,
        cardPoints: 0,
        endedEarly: true
      };
    }
    var goals = next.players.map(function (p, pi) {
      var w = !!winner && winner.playerIndex === pi;
      var out = {
        seat: p.seat,
        playerIndex: pi,
        name: p.name,
        won: w,
        finalPoints: scores[pi].points,
        goalBonus: 0,
        achieved: w,
        verdict: w ? 'reached' : (scores[pi].points >= WIN_POINTS ? 'points-only' : 'not-reached')
      };
      if (next.mode === 'A' || w) {
        out.goalCityId = p.goalCityId;
        out.goalCityName = cityName(map, p.goalCityId);
        out.atGoal = p.cityId === p.goalCityId;
      }
      return out;
    });
    var summary = {
      reason: action && typeof action.reason === 'string' && action.reason ? action.reason : 'ended-early',
      endedEarly: true,
      phase: phase,
      turnId: next.turnId,
      scores: scores,
      winner: winner ? clone(winner) : null,
      personalGoals: goals,
      goalBonus: 0,
      winPoints: WIN_POINTS
    };
    next.phase = phase;
    next.winner = winner;
    next.endSummary = summary;
    if (next.turn) next.turn.planColors = []; // 未出发的规划不扣票，也不留在终局快照里
    next.revision += 1;
    return ok(next, [{
      type: 'GAME_ENDED',
      gameId: next.gameId,
      turnId: next.turnId,
      reason: summary.reason,
      phase: phase,
      winner: winner ? clone(winner) : null,
      scores: clone(scores),
      personalGoals: clone(goals)
    }]);
  }

  // ───────────────────────────── reduce 入口 ─────────────────────────────

  var HANDLERS = {};
  HANDLERS[ACTIONS.ROLL_DICE] = handleRollDice;
  HANDLERS[ACTIONS.CHOOSE_COLOR] = handleChooseColor;
  HANDLERS[ACTIONS.PICK_COLOR] = handlePickColor;
  HANDLERS[ACTIONS.UNDO] = handleUndo;
  HANDLERS[ACTIONS.CLEAR] = handleClear;
  HANDLERS[ACTIONS.DEPART] = handleDepart;
  HANDLERS[ACTIONS.PASS] = handlePass;
  HANDLERS[ACTIONS.FINISH_ANIMATION] = function (s, a, c) { return handleFinish(s, a, c, false); };
  HANDLERS[ACTIONS.SKIP] = function (s, a, c) { return handleFinish(s, a, c, true); };
  HANDLERS[ACTIONS.NEXT_PLAYER] = handleNextPlayer;
  HANDLERS[ACTIONS.NEW_GAME] = handleNewGame;
  HANDLERS[ACTIONS.END_GAME] = handleEndGame;

  /**
   * 纯函数 reducer。
   * @returns {{ok:true, state:object, effects:Array}|{ok:false, error:string, reason:string}}
   */
  function reduce(state, action, ctx) {
    if (!isObj(state) || typeof state.phase !== 'string') {
      return fail('BAD_STATE', 'state 必须是引擎局面对象');
    }
    if (!ctx || !ctx.map || !ctx.map.next || !ctx.map.citiesById) {
      return fail('NO_MAP_CONTEXT', 'reduce 需要 ctx.map（已校验地图）');
    }
    var map = ctx.map;
    if (state.mapId !== map.mapId || state.mapRevision !== map.revision) {
      return fail('MAP_MISMATCH', '局面属于地图 ' + state.mapId + '@' + state.mapRevision + '，当前加载的是 ' + map.mapId + '@' + map.revision);
    }
    if (!action || typeof action !== 'object' || typeof action.type !== 'string') {
      return fail('BAD_ACTION', '动作必须是带 type 的对象');
    }
    if (action.type === ACTIONS.START_GAME) {
      return handleStartGame(state, action, ctx);
    }
    var handler = HANDLERS[action.type];
    if (!handler) {
      return fail('UNKNOWN_ACTION', '未知动作类型 ' + JSON.stringify(action.type));
    }
    var stale = checkStale(state, action);
    if (stale) return stale;
    return handler(state, action, ctx);
  }

  /** 便捷：从 SETUP 开始一局（等价于 reduce(setup, {type:'START_GAME', ...}, ctx)）。 */
  function createGame(map, opts) {
    opts = opts || {};
    var setup = createSetupState(map, { gameId: opts.gameId, mode: opts.mode });
    return reduce(setup, {
      type: ACTIONS.START_GAME,
      players: opts.players,
      mode: opts.mode,
      gameId: opts.gameId,
      skipTickets: opts.skipTickets
    }, { map: map, rng: opts.rng, gameId: opts.gameId });
  }

  /**
   * 恢复提交中断：MOVING（已提交 committedTurnId === turnId）直接进入预计算的 RESULT / WON / DRAW，
   * 不重新结算、不重新抽牌。其他阶段原样返回。
   */
  function resumeCommitted(state) {
    if (!isObj(state) || !state.turn) return { state: state, resumed: false, effects: [] };
    if (state.phase !== PHASES.MOVING) return { state: state, resumed: false, effects: [] };
    if (state.turn.committedTurnId !== state.turnId) return { state: state, resumed: false, effects: [] };
    var outcome = state.turn.outcomePhase;
    if (!OUTCOME_PHASES[outcome]) return { state: state, resumed: false, effects: [] };
    var next = clone(state);
    next.phase = outcome;
    return {
      state: next,
      resumed: true,
      from: PHASES.MOVING,
      to: outcome,
      effects: [{
        type: 'SETTLEMENT_REVEALED',
        resumed: true,
        gameId: next.gameId,
        turnId: next.turnId,
        phase: outcome,
        settlement: next.lastSettlement ? clone(next.lastSettlement) : null,
        winner: next.winner ? clone(next.winner) : null
      }]
    };
  }

  // ───────────────────────────── 选择器：公开视图 ─────────────────────────────

  function goPendingOf(state) {
    if (!state.turn || !state.turn.roll) return 0;
    var goCount = 0;
    if (state.turn.roll[0] === 'GO') goCount += 1;
    if (state.turn.roll[1] === 'GO') goCount += 1;
    return Math.max(0, goCount - state.turn.goSelections.length);
  }

  function offerCards(state, map) {
    var out = [];
    for (var i = 0; i < OFFER_SLOTS; i++) {
      var id = (state.offers && state.offers[i] !== undefined) ? state.offers[i] : null;
      if (id === null) {
        out.push(null);
      } else {
        var c = map.citiesById[id];
        out.push({
          slot: i,
          cityId: id,
          name: c ? c.name : id,
          points: cityPoints(map, id),
          artId: c ? c.artId : null,
          storyId: c ? c.storyId : null
        });
      }
    }
    return out;
  }

  /**
   * 公共视图（供 UI 与日志使用）。B 模式下删除 goalCityId / atGoal 等秘密关联；
   * 只在获胜后公开赢家的终点。同一公开局面只替换秘密终点时，本对象完全相同（T04 / Q37）。
   */
  function selectPublicView(state, map, opts) {
    opts = opts || {};
    var mode = state.mode;
    var isWon = state.phase === PHASES.WON;
    var revealedSeat = (isWon && state.winner) ? state.winner.seat : null;
    var activeIndex = state.activeIndex;
    var activePlayer = state.players[activeIndex] || null;
    var activeSeat = activePlayer ? activePlayer.seat : null;

    var players = state.players.map(function (p, i) {
      var out = {
        id: p.id,
        name: p.name,
        seat: p.seat,
        cityId: p.cityId,
        cityName: cityName(map, p.cityId),
        points: scoreFromEarned(map, p),
        ticketCount: vecSum(p.tickets),
        earnedCardIds: p.earnedCardIds.slice(),
        isActive: i === activeIndex && !isWon && state.phase !== PHASES.DRAW,
        isWinner: state.winner ? state.winner.seat === p.seat : false
      };
      if (mode === 'A') {
        out.goalCityId = p.goalCityId;
        out.goalCityName = cityName(map, p.goalCityId);
        out.atGoal = p.cityId === p.goalCityId;
      } else if (revealedSeat === p.seat) {
        // 获胜后只公开赢家的终点
        out.goalCityId = p.goalCityId;
        out.goalCityName = cityName(map, p.goalCityId);
        out.atGoal = p.cityId === p.goalCityId;
      }
      return out;
    });

    var view = {
      rulesVersion: RULES_VERSION,
      mapId: state.mapId,
      mapRevision: state.mapRevision,
      gameId: state.gameId,
      turnId: state.turnId,
      revision: state.revision,
      phase: state.phase,
      mode: mode,
      activeIndex: activeIndex,
      activeSeat: activeSeat,
      activePlayerId: activePlayer ? activePlayer.id : null,
      activeName: activePlayer ? activePlayer.name : null,
      players: players,
      scores: state.players.map(function (p) { return { seat: p.seat, name: p.name, points: scoreFromEarned(map, p) }; }),
      offers: offerCards(state, map),
      deckRemaining: state.deck.length,
      hand: null,
      route: null,
      turn: {
        roll: state.turn ? (state.turn.roll ? state.turn.roll.slice() : null) : null,
        goSelections: state.turn ? state.turn.goSelections.slice() : [],
        pendingGo: goPendingOf(state),
        committed: !!(state.turn && state.turn.committedTurnId === state.turnId),
        outcomePhase: state.turn ? state.turn.outcomePhase : null
      },
      legal: { colors: [], stops: [], pickableColors: [], reason: null },
      verdict: state.phase,
      handoff: null,
      settlement: state.lastSettlement ? clone(state.lastSettlement) : null,
      winner: null,
      pendingOutcome: null,
      hint: null,
      endSummary: state.endSummary ? clone(state.endSummary) : null
    };

    // 交接提示：下一位座位
    if (state.players.length > 0) {
      var nextIdx = (activeIndex + 1) % state.players.length;
      view.nextIndex = nextIdx;
      view.nextSeat = state.players[nextIdx].seat;
      view.nextName = state.players[nextIdx].name;
    }

    // 当前玩家手牌/路线
    if (activePlayer && state.turn) {
      var planColors = state.turn.planColors.slice();
      var used = countColors(planColors);
      var unselected = vecSub(activePlayer.tickets, used);
      var info = planInfo(state, map);
      var path = info && info.ok ? info.path : [state.turn.startCityId];
      var tail = path[path.length - 1];
      var visited = info && info.ok ? info.visited : {};
      var ln = legalNextFrom(map, tail, visited, unselected);
      var pickable = colorListFromVec(unselected);
      view.hand = {
        colorOrder: COLORS.slice(),
        tickets: vecClone(activePlayer.tickets),
        selected: used,
        unselected: unselected,
        total: vecSum(activePlayer.tickets),
        selectedCount: planColors.length,
        unselectedCount: vecSum(unselected)
      };
      view.route = {
        startCityId: state.turn.startCityId,
        confirmedPath: state.turn.confirmedPath.slice(),
        planColors: planColors,
        path: path.slice(),
        segments: info && info.ok && info.segments ? clone(info.segments) : [],
        tailCityId: tail,
        tailName: cityName(map, tail),
        visited: Object.keys(visited)
      };
      view.legal = { colors: [], stops: [], pickableColors: [], adjacentColors: [], reason: null };
      if (state.phase === PHASES.PLAN || state.phase === PHASES.BLOCKED) {
        view.legal = {
          colors: ln.colors.slice(),
          stops: clone(ln.stops),
          pickableColors: pickable,
          adjacentColors: ln.adjacentColors.slice(),
          reason: ln.reason
        };
      }
      view.verdict = computeVerdict(state, ln);
      view.handoff = {
        roll: state.turn.roll ? state.turn.roll.slice() : null,
        goPending: goPendingOf(state),
        goSelections: state.turn.goSelections.slice()
      };
    }

    if (state.phase === PHASES.MOVING) {
      view.pendingOutcome = state.turn ? state.turn.outcomePhase : null;
    }
    if (state.phase === PHASES.WON && state.winner) {
      view.winner = clone(state.winner);
    }
    if ((state.phase === PHASES.WON || state.phase === PHASES.DRAW) && state.endSummary) {
      // 提前结束的终局：只保留公开字段（B 模式未获胜玩家的终点字段在 handleEndGame 中已剔除）
      view.endSummary = clone(state.endSummary);
    }
    if (state.phase === PHASES.DRAW) {
      view.winner = null;
    }
    if (opts.hintLevel !== undefined) {
      view.hint = selectHint(state, map, opts.hintLevel, { focusCityId: opts.focusCityId });
    }
    if (state.phase === PHASES.RESULT || state.phase === PHASES.WON || state.phase === PHASES.DRAW) {
      // 结算/终局视图：只含公开信息（B 模式未获胜时 lastSettlement 不含 atGoal）
      view.result = {
        phase: state.phase,
        winner: state.winner ? clone(state.winner) : null,
        scores: view.scores.map(function (s) { return { seat: s.seat, name: s.name, points: s.points }; }),
        settlement: state.lastSettlement ? clone(state.lastSettlement) : null
      };
    }
    return view;
  }

  function computeVerdict(state, ln) {
    switch (state.phase) {
      case PHASES.ROLL: return 'ROLL';
      case PHASES.CHOOSE_GO: return 'CHOOSE_GO';
      case PHASES.BLOCKED: return 'BLOCKED';
      case PHASES.PLAN:
        if (state.turn.planColors.length === 0) return ln.stops.length > 0 ? 'PLAN_EMPTY' : 'PLAN_EMPTY_NO_MOVE';
        return ln.stops.length > 0 ? 'PLAN_READY' : 'PLAN_COMPLETE';
      default: return state.phase;
    }
  }

  // ───────────────────────────── 选择器：提示（U05.2 / T05） ─────────────────────────────

  function directionFromTo(map, fromId, toId) {
    var a = map.citiesById[fromId], b = map.citiesById[toId];
    if (!a || !b || !a.position || !b.position) return null;
    var dx = b.position[0] - a.position[0];
    var dy = b.position[1] - a.position[1];
    if (dx === 0 && dy === 0) return null;
    var angle = Math.atan2(dx, -dy); // 0 = 北，顺时针
    var idx = Math.round(angle / (Math.PI / 4));
    idx = ((idx % 8) + 8) % 8;
    return DIRECTIONS[idx];
  }

  /**
   * 分层提示 0..3（U05.2）。只用公开信息（末站、票夹、关注的公开悬赏城市），
   * 绝不使用个人终点（B 模式不可从秘密终点推导提示）；不自动移动。
   */
  function selectHint(state, map, level, opts) {
    opts = opts || {};
    var lv = Number(level);
    if (lv !== 0 && lv !== 1 && lv !== 2 && lv !== 3) {
      return { ok: false, error: 'BAD_HINT_LEVEL', reason: '提示级别必须是 0–3 的整数' };
    }
    var base = { ok: true, level: lv, available: false, kind: 'none', text: '' };
    if (lv === 0) return base;
    if (state.phase !== PHASES.PLAN && state.phase !== PHASES.BLOCKED) {
      base.text = '当前阶段没有可用的提示。';
      return base;
    }
    if (!state.turn) {
      base.text = '当前阶段没有可用的提示。';
      return base;
    }
    var player = state.players[state.activeIndex];
    var info = planInfo(state, map);
    if (!info || !info.ok) {
      base.text = '当前没有可用的提示。';
      return base;
    }
    var tail = info.tail;
    var used = countColors(state.turn.planColors);
    var remaining = vecSub(player.tickets, used);
    var ln = legalNextFrom(map, tail, info.visited, remaining);

    // 一级提示只使用“当前关注的公开悬赏地点”，必须是当前公开悬赏槽里的城市
    var focus = null;
    if (opts.focusCityId !== undefined && opts.focusCityId !== null) {
      if (state.offers.indexOf(opts.focusCityId) !== -1) focus = opts.focusCityId;
    }
    base.available = true;
    base.tailCityId = tail;
    base.tailName = cityName(map, tail);

    if (lv === 1) {
      base.kind = 'direction';
      if (focus && focus !== tail) {
        base.targetCityId = focus;
        base.targetName = cityName(map, focus);
        base.fromCityId = tail;
        // 只问方向，不给出答案（U05.2 / Q21）
        base.text = '「' + cityName(map, focus) + '」在「' + cityName(map, tail) + '」的哪个方向？';
      } else if (focus && focus === tail) {
        base.targetCityId = focus;
        base.targetName = cityName(map, focus);
        base.fromCityId = tail;
        base.text = '你已经站在「' + cityName(map, tail) + '」了。从这里往哪个方向能靠近其他悬赏城市？';
      } else {
        base.targetCityId = null;
        base.fromCityId = tail;
        base.text = '从这里往哪个方向能靠近悬赏城市？';
      }
      return base;
    }

    if (lv === 2) {
      base.kind = 'colors';
      base.colors = ln.colors.slice();
      if (ln.stops.length > 0) {
        base.text = '从「' + cityName(map, tail) + '」出发，可以用的票色：' + ln.colors.map(function (c) { return COLOR_ZH[c]; }).join('、') + '。';
      } else {
        base.reason = ln.reason;
        base.text = hintReasonText(map, tail, ln);
      }
      return base;
    }

    // lv === 3：只亮合法下一站，不给出完整路线
    base.kind = 'next-stops';
    base.stops = clone(ln.stops);
    base.colors = ln.colors.slice();
    if (ln.stops.length > 0) {
      base.text = '已点亮可以到达的下一站，点对应颜色的票来选路。';
    } else {
      base.reason = ln.reason;
      base.text = hintReasonText(map, tail, ln);
    }
    return base;
  }

  function hintReasonText(map, tail, ln) {
    var name = cityName(map, tail);
    if (ln.reason === 'NO_TICKETS') return '票夹里已经没有未选的票了，可以原地停留。';
    if (ln.reason === 'ALL_VISITED') return '从「' + name + '」出发，能接上的邻站本回合都去过了，可以出发或撤回。';
    if (ln.reason === 'DEAD_END') return '「' + name + '」没有通往外部的路线。';
    return '从「' + name + '」出发的相邻路线是' + ln.adjacentColors.map(function (c) { return COLOR_ZH[c]; }).join('、') + '色，但手里没有能用的票。';
  }

  // ───────────────────────────── 选择器：秘密终点揭示（B 模式） ─────────────────────────────

  /**
   * B 模式当前座位的显式查看：只允许当前座位在等待掷骰 / 选色 / 规划 / 无法起步时调用。
   * 其他座位或阶段返回拒绝（不泄露任何信息）。
   */
  function selectRevealGoal(state, map, seatIndex) {
    var allowed = { ROLL: true, CHOOSE_GO: true, PLAN: true, BLOCKED: true };
    if (!allowed[state.phase]) {
      return { ok: false, error: 'REVEAL_NOT_ALLOWED', reason: '当前阶段不能查看个人终点' };
    }
    if (!isInt(seatIndex)) {
      return { ok: false, error: 'REVEAL_NOT_ALLOWED', reason: '需要当前座位索引（0 开始）' };
    }
    if (seatIndex !== state.activeIndex) {
      return { ok: false, error: 'REVEAL_NOT_ALLOWED', reason: '只有当前座位可以查看自己的个人终点' };
    }
    var p = state.players[seatIndex];
    var city = map.citiesById[p.goalCityId];
    var story = (map.stories && city && city.storyId && map.stories[city.storyId]) ? map.stories[city.storyId] : null;
    return {
      ok: true,
      playerIndex: seatIndex,
      seat: p.seat,
      name: p.name,
      cityId: p.goalCityId,
      cityName: city ? city.name : p.goalCityId,
      atGoal: p.cityId === p.goalCityId,
      points: scoreFromEarned(map, p),
      story: story ? clone(story) : null
    };
  }

  /** 城市地理卡（只读公开信息，不改变任何状态）。 */
  function selectCity(map, cityId) {
    var c = map.citiesById[cityId];
    if (!c) return null;
    var story = (map.stories && c.storyId && map.stories[c.storyId]) ? clone(map.stories[c.storyId]) : null;
    var artRaw = cityArt(map, c);
    var art = artRaw ? clone(artRaw) : null;
    var neighbors = [];
    var slot = map.next[cityId];
    for (var i = 0; i < COLORS.length; i++) {
      if (slot[COLORS[i]]) neighbors.push({ color: COLORS[i], cityId: slot[COLORS[i]], name: cityName(map, slot[COLORS[i]]) });
    }
    return {
      id: c.id,
      name: c.name,
      points: c.points,
      position: c.position ? c.position.slice() : null,
      labelAnchor: c.labelAnchor,
      storyId: c.storyId,
      artId: c.artId,
      story: story,
      art: art,
      neighbors: neighbors,
      isStart: cityId === map.startId
    };
  }

  return {
    RULES_VERSION: RULES_VERSION,
    COLORS: COLORS,
    COLOR_ZH: COLOR_ZH,
    COLOR_INDEX: COLOR_INDEX,
    DICE_FACES: DICE_FACES,
    MODES: MODES,
    PHASES: PHASES,
    ACTIONS: ACTIONS,
    MIN_PLAYERS: MIN_PLAYERS,
    MAX_PLAYERS: MAX_PLAYERS,
    OFFER_SLOTS: OFFER_SLOTS,
    WIN_POINTS: WIN_POINTS,
    createSetupState: createSetupState,
    createGame: createGame,
    cityArt: cityArt,
    reduce: reduce,
    replayPlan: replayPlan,
    planInfo: planInfo,
    legalMoves: legalMoves,
    legalNextFrom: legalNextFrom,
    scoreOf: scoreOf,
    scoreFromEarned: scoreFromEarned,
    remainingCardPoints: remainingCardPoints,
    resumeCommitted: resumeCommitted,
    goPendingOf: goPendingOf,
    selectPublicView: selectPublicView,
    selectHint: selectHint,
    selectRevealGoal: selectRevealGoal,
    selectCity: selectCity,
    directionFromTo: directionFromTo,
    cityName: cityName
  };
});
