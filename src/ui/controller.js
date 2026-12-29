/*
 * MyFirstJourney v1.2 — 核心控制器（无 DOM，可在 Node 与浏览器运行）
 *
 * 职责：把规则引擎 engine.reduce / 选择器 / 存档 session 组合成界面可驱动的有限状态：
 *   - 屏幕：loading / setup / game / won / draw / fatal
 *   - 模态层（弹窗/遮罩）：arrival / handoff / confirm-stop / reveal / city
 *   - 移动动画：开始、跳到终点、读完 → 预计算结果 RESULT/WON/DRAW
 *   - 存档：每个成功动作后自动保存；启动时探测存档并给出 继续/新开
 *   - 随机源：通过 opts.rngFactory 注入（缺省为系统随机；可注入确定性随机源）
 *
 * 本文件只承载通用游戏流程，不包含任何仅用于验收的数据注入入口或测试用地图数据。
 * 控制器不读时间/网络/DOM；定时（揭晓、动画）由界面层调用 tick(ms) / revealTick() 驱动。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api;
  if (isNode) {
    api = factory(require('../rules/engine.js'), require('../rules/random.js'), require('../rules/session.js'), require('../content/packs.js'), require('../version.js'));
    module.exports = api;
  } else {
    api = factory(mfj.engine, mfj.random, mfj.session, mfj.packs, mfj.version || {});
    mfj.controller = api;
  }
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function (engine, random, sessionMod, packs, version) {
  'use strict';

  var P = engine.PHASES;
  var A = engine.ACTIONS;
  var RULES_VERSION = (version && version.RULES_VERSION) || '1.2';
  var BUILD = (version && version.BUILD) || 'dev';
  var REVEAL = { HOLD_MS: 2000, SHOW_MAX_MS: 3000, TOTAL_MAX_MS: 5000 };
  var MOVE_STEP_MS = 230;
  // 双骰同掷动画：滚动阶段（roll）→ 落定阶段（land）→ 揭晓（reveal，同时显示两个结果）。总时长约 1.15 秒。
  var DICE = { ROLL_MS: 760, LAND_MS: 380, TOTAL_MS: 1140 };
  // 三档地图细节（全局/区域/近景）的缩放门槛：ratio = 当前缩放 / 适配全图缩放
  var LOD_DEFAULT = { regionAt: 1.35, closeAt: 2.3, hysteresis: 0.12 };
  var DEFAULTS = { players: ['小雨', '爸爸', '妈妈', '小满'] };

  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

  /**
   * create(opts):
   *   opts.review         允许读写标记为 review:true 的快照；正式发行包恒为 false
   *   opts.storage        storage-like（默认测 localStorage，否则内存）
   *   opts.loadMap        (mapId, revision) -> map（默认 packs.loadExact）
   *   opts.now            () => 毫秒（默认 Date.now；测试注入）
   *   opts.rngFactory     (state) => rng（默认 random.createSystemRng()；可注入确定性随机源）
   *   opts.initialMapId   启动加载的地图（默认清单中的第一个地图）
   */
  function create(opts) {
    opts = opts || {};
    var reviewSession = opts.review === true;
    var now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    var sess = opts.session || sessionMod.createSession({
      storage: opts.storage,
      loadMap: opts.loadMap,
      allowReview: reviewSession
    });

    var view = {
      screen: 'loading',      // loading | setup | game | won | draw | fatal
      map: null,
      mapId: null,
      mapRevision: null,
      state: null,            // 规则引擎 state
      publicView: null,       // engine.selectPublicView
      hint: null,             // engine.selectHint
      hintLevel: 0,
      focusCityId: null,      // 关注的公开悬赏城市（可定位）
      modal: null,            // arrival | handoff | confirm-stop | reveal | city
      cityCard: null,         // selectCity 结果
      move: null,             // { path, step, steps, done, elapsed, settlement }
      // 双骰动画（仅界面层状态，不改规则）：null = 无动画；{ stage:'roll'|'land'|'reveal', elapsed, total, roll, phase, shown, revealed, turnId, seat }
      diceRoll: null,
      // 三档地图细节：level = 'global' | 'region' | 'close'；ratio = 当前缩放 / 适配全图缩放
      lod: { level: 'global', ratio: 1, regionAt: LOD_DEFAULT.regionAt, closeAt: LOD_DEFAULT.closeAt, hysteresis: LOD_DEFAULT.hysteresis },
      // 地图视口（由界面层几何换算后写入；控制器只存状态）：x,y = viewBox 坐标左上角，w,h = 可见宽高
      viewport: null,
      // 最近一次“结束本局”后的展示数据 { summary, standings, personalGoals, winner }
      endSummary: null,
      // 一次性待发布的公告文字（渲染后由界面清空，不参与存档）
      announce: null,
      reveal: null,           // { phase: 'idle'|'holding'|'shown', startedAt, shownAt, name, seat }
      revealGoalData: null,   // 仅 B 模式当前座位长按显示期间存在，绝不入档
      setup: { count: 4, names: DEFAULTS.players.slice(), mode: 'A' },
      notice: null,           // { kind: 'info'|'error'|'warn', text }
      message: '',            // 规划区反馈（选错色/无路等）
      toast: null,            // 停靠结果文字
      toastDetail: null,      // 停靠结果明细（领卡/分数/补卡）
      savedInfo: null,        // 最近存档信息
      resume: null,           // { available, mapId, summary?, error? }
      diagram: null,          // selectViewModel 生成的渲染数据
      blockCaption: '',
      roundLabel: '',
      rejectInfo: null,
      savePoint: null,
      review: reviewSession,
      build: BUILD,
      rulesVersion: RULES_VERSION
    };

    // rngFactory 可返回 rng 对象，或返回“创建 rng 的函数”（无参调用）；两者都支持。
    var rngFactory = typeof opts.rngFactory === 'function' ? opts.rngFactory : function () { return opts.rng || random.createSystemRng(); };
    function makeRng(state) {
      var r = rngFactory(state);
      if (typeof r === 'function') r = r();
      if (!r) r = opts.rng || random.createSystemRng(); // 扩展未提供固定随机源时回落系统随机
      return r;
    }

    // ─────────────── 地图加载 / 启动 ───────────────

    function firstReleaseMapId() {
      try {
        var rel = packs.listReleaseMaps();
        if (rel.length) return rel[0].mapId;
      } catch (e) { /* ignore */ }
      return null;
    }

    function setNotice(kind, text) { view.notice = { kind: kind, text: text }; }

    function tryLoadMap(mapId, revision) {
      try {
        var map = revision ? packs.loadExact(mapId, revision) : packs.loadKnown(mapId);
        return { ok: true, map: map };
      } catch (e) {
        return { ok: false, error: e, code: (e && e.code) ? e.code : 'MAP_LOAD_FAILED', message: (e && e.message) ? e.message : String(e) };
      }
    }

    function attachMap(map) {
      view.map = map;
      view.mapId = map.mapId;
      view.mapRevision = map.revision;
    }

    /** 启动：加载地图、探测存档。 */
    function boot(o) {
      o = o || {};
      var wantId = o.mapId || opts.initialMapId || firstReleaseMapId();
      if (!wantId) {
        view.screen = 'fatal';
        setNotice('error', '没有可用的地图包');
        return view;
      }
      var res = tryLoadMap(wantId, null);
      if (!res.ok) {
        view.screen = 'fatal';
        setNotice('error', '地图加载失败：' + res.message);
        return view;
      }
      attachMap(res.map);
      view.state = null;
      view.modal = null; view.cityCard = null; view.reveal = null; view.revealGoalData = null;
      view.move = null; view.toast = null; view.toastDetail = null; view.message = ''; view.hintLevel = 0; view.focusCityId = null;
      view.notice = null;
      view.screen = 'setup';
      checkResume();
      refresh();
      return view;
    }

    /** 检查当前地图存档。返回 {available, summary?} 或 {available:false, error?}，并把错误放到 notice。 */
    function checkResume() {
      if (!view.map) { view.resume = { available: false, mapId: null }; return view.resume; }
      var res;
      try {
        res = sess.load(view.mapId, { allowReview: reviewSession });
      } catch (e) {
        res = { ok: false, error: 'LOAD_EXCEPTION', reason: (e && e.message) || String(e) };
      }
      if (res.ok) {
        var summary = {
          phase: res.state.phase,
          turnId: res.state.turnId,
          mode: res.state.mode,
          playerCount: res.state.players.length,
          names: res.state.players.map(function (p) { return p.name; }),
          resumed: !!res.resumed,
          text: describeState(res.state)
        };
        view.resume = { available: true, mapId: view.mapId, summary: summary };
        return { available: true, summary: summary };
      }
      if (res.error === 'NO_SAVE') {
        view.resume = { available: false, mapId: view.mapId };
        return { available: false };
      }
      view.resume = { available: false, mapId: view.mapId, error: res };
      setNotice('error', '存档无法恢复：' + (res.reason || res.error) + '（原存档已保留，未切换地图）');
      return { available: false, error: res };
    }

    function describeState(st) {
      var names = st.players.map(function (p) { return p.name; }).join('、');
      var zh = { ROLL: '等待掷骰', CHOOSE_GO: '选择 GO 颜色', PLAN: '规划路线', BLOCKED: '无法起步', MOVING: '移动途中', RESULT: '停靠结算', WON: '已获胜', DRAW: '本局无赢家', SETUP: '设置' }[st.phase] || st.phase;
      return names + ' · 第 ' + (st.turnId + 1) + ' 回合 · ' + zh + ' · 模式 ' + st.mode;
    }

    function endedScreenOf(st) {
      if (st.endSummary && st.endSummary.endedEarly) return 'ended';
      return st.phase === P.WON ? 'won' : (st.phase === P.DRAW ? 'draw' : 'game');
    }

    function applyRestored(res) {
      attachMap(res.map || view.map);
      view.state = res.state;
      view.modal = null; view.cityCard = null; view.reveal = null; view.revealGoalData = null;
      view.move = null; view.diceRoll = null; view.endSummary = null;
      view.toast = null; view.toastDetail = null; view.message = '';
      view.hintLevel = 0; view.focusCityId = null; view.notice = null; view.savePoint = null; view.rejectInfo = null;
      var st = view.state;
      if (st.phase === P.SETUP) {
        view.screen = 'setup';
      } else if (st.endSummary && st.endSummary.endedEarly) {
        view.screen = 'ended';
        view.modal = 'ended';
      } else if (st.phase === P.RESULT || st.phase === P.WON || st.phase === P.DRAW) {
        view.screen = st.phase === P.WON ? 'won' : (st.phase === P.DRAW ? 'draw' : 'game');
        view.modal = 'arrival';
        setToast(st.lastSettlement);
      } else {
        view.screen = 'game';
        view.modal = null;
      }
      refresh();
    }

    /** 继续上一局（恢复存档）；若为已提交 MOVING 中断，直接进入预计算结果（不重掷、不重抽）。 */
    function continueSaved() {
      if (!view.map) return { ok: false, error: 'NO_MAP' };
      var res = sess.load(view.mapId, { allowReview: reviewSession });
      if (!res.ok) {
        setNotice('error', '无法继续存档：' + (res.reason || res.error) + '（原存档已保留）');
        refresh();
        return { ok: false, error: res.error, reason: res.reason };
      }
      applyRestored(res);
      return { ok: true, resumed: !!res.resumed };
    }

    // ─────────────── 开局设置 ───────────────

    function setSetup(patch) {
      patch = patch || {};
      var s = view.setup;
      if (patch.count !== undefined) {
        var c = Number(patch.count);
        if (c >= 1 && c <= 4) s.count = c;
      }
      if (Array.isArray(patch.names)) {
        s.names = patch.names.slice(0, 4).map(function (n) { return String(n === null || n === undefined ? '' : n); });
      }
      if (patch.nameIndex !== undefined && patch.name !== undefined) {
        var idx = Number(patch.nameIndex);
        if (idx >= 0 && idx < 4) s.names[idx] = String(patch.name);
      }
      if (patch.mode === 'A' || patch.mode === 'B') s.mode = patch.mode;
      return s;
    }

    function playerSpecs() {
      var s = view.setup;
      var out = [];
      for (var i = 0; i < s.count; i++) {
        var n = String(s.names[i] || '').trim();
        if (!n) n = DEFAULTS.players[i];
        out.push({ name: n.slice(0, 24) });
      }
      return out;
    }

    /** 开新局（当前地图）。 */
    function newGame(o) {
      o = o || {};
      if (!view.map) return { ok: false, error: 'NO_MAP' };
      if (o.count !== undefined || o.mode !== undefined || o.names) setSetup(o);
      var specs = o.players ? o.players : playerSpecs();
      var gameId = o.gameId || ('g' + now());
      var rng = o.rng || makeRng(view.state);
      if (typeof rng === 'function') rng = rng();
      if (!rng) rng = makeRng(view.state);
      var res = engine.createGame(view.map, { players: specs, mode: view.setup.mode, rng: rng, gameId: gameId });
      if (!res.ok) {
        setNotice('error', '无法开局：' + res.reason);
        refresh();
        return { ok: false, error: res.error, reason: res.reason };
      }
      view.state = res.state;
      view.screen = 'game';
      view.modal = null; view.cityCard = null; view.reveal = null; view.revealGoalData = null;
      view.move = null; view.diceRoll = null; view.endSummary = null;
      view.toast = null; view.toastDetail = null; view.message = ''; view.hintLevel = 0; view.focusCityId = null;
      view.notice = null; view.rejectInfo = null;
      commitSuccess(null, 'start');
      return { ok: true };
    }

    // ─────────────── 动作分发 ───────────────

    /** 执行规则动作。成功则自动保存并进入相应模态/动画；失败无副作用并给出 reason。 */
    function diceBusy() {
      return !!(view.diceRoll && !view.diceRoll.revealed);
    }

    function dispatch(action, o) {
      o = o || {};
      if (!view.state) return { ok: false, error: 'NO_GAME', reason: '没有进行中的对局' };
      // 既有赢家：除完成本次已提交移动动画（SKIP / FINISH_ANIMATION，由动画层直接收尾）外，任何动作都不再受理
      // （双保险；规则层同样会拒绝。尤其防止异常局面被放回 ROLL 后还能掷骰）
      if (view.state.winner && !(action && (action.type === A.SKIP || action.type === A.FINISH_ANIMATION))) {
        return { ok: false, error: 'ALREADY_ENDED', reason: '本局已有赢家，不能继续操作' };
      }
      // 掷骰动画尚未揭晓前，规则不接受任何响应（重复掷骰/提前排票/选色/出发等一律拒绝且无副作用）
      if (diceBusy() && action && action.type !== A.FINISH_ANIMATION && action.type !== A.SKIP) {
        return { ok: false, error: 'DICE_ANIMATING', reason: '骰子还在滚动，请稍候' };
      }
      var rng = o.rng || makeRng(view.state);
      if (typeof rng === 'function') rng = rng();
      if (!rng) rng = makeRng(view.state);
      var res = engine.reduce(view.state, action, { map: view.map, rng: rng });
      if (!res.ok) {
        view.rejectInfo = { action: action && action.type, error: res.error, reason: res.reason };
        if (action && action.type === A.PICK_COLOR) {
          view.message = res.reason || '';
        } else if (action && action.type === A.PASS && res.error === 'CONFIRM_REQUIRED') {
          view.message = res.reason || '';
        } else if (res.reason) {
          view.message = res.reason;
        }
        refresh();
        return res;
      }
      view.state = res.state;
      view.rejectInfo = null;
      view.message = '';
      view.notice = null;
      if (action.type === A.PICK_COLOR || action.type === A.UNDO || action.type === A.CLEAR || action.type === A.CHOOSE_COLOR) {
        view.hintLevel = 0; view.hint = null;
      }
      commitSuccess(res, null);
      // 无动画 / 测试模式：掷骰后由调用方要求直接揭晓（等价于跳过滚动动画，仅显示两个结果）
      if (action.type === A.ROLL_DICE && o.reveal === true && view.diceRoll && !view.diceRoll.revealed) {
        finishDice('sync');
        refresh();
      }
      return res;
    }

    function savePointFromEffects(res) {
      var e = res && res.effects && res.effects[0];
      if (!e) return null;
      switch (e.type) {
        case 'GAME_STARTED': return 'start';
        case 'DICE_ROLLED': return 'roll';
        case 'GO_COLOR_CHOSEN': return 'go';
        case 'PLAN_EXTENDED': return 'plan';
        case 'PLAN_CHANGED': return e.change === 'undo' ? 'plan-undo' : 'plan-clear';
        case 'MOVE_START': return 'depart';
        case 'SETTLEMENT_REVEALED': return e.skipped ? 'skip' : 'finish';
        case 'TURN_PASSED': return 'pass';
        case 'TURN_HANDOFF': return 'handoff';
        default: return null;
      }
    }

    function persist(savePoint) {
      view.savePoint = savePoint;
      var sv = sess.save(view.state, view.map);
      if (sv.ok) {
        view.savedInfo = { ok: true, storage: sv.storage || null, warning: sv.warning || null, savePoint: savePoint };
      } else {
        view.savedInfo = { ok: false, error: sv.error, reason: sv.reason, savePoint: savePoint };
        setNotice('warn', '存档未写入：' + (sv.reason || sv.error));
      }
    }

    /** 动作成功后的统一处理：保存 + 模态/动画状态。 */
    function resetTransient() {
      view.move = null; view.diceRoll = null; view.endSummary = null;
    }

    /**
     * 旧回合的骰子展示已不属于当前回合（换人 / 原地结束 / 结算后）：清掉。
     * 否则新回合的骰盅会继续显示上一回合的两颗旧骰面，看起来像本回合已掷出结果。
     */
    function clearStaleDice() {
      var dr = view.diceRoll;
      if (dr && view.state && dr.turnId !== view.state.turnId) view.diceRoll = null;
    }

    function commitSuccess(res, savePointOverride) {
      var st = view.state;
      var sp = savePointOverride || savePointFromEffects(res || (res === null && st.phase === P.ROLL ? { effects: [{ type: 'GAME_STARTED' }] } : null));
      persist(sp);
      var eff0 = res && res.effects && res.effects[0];
      if (eff0 && eff0.type === 'DICE_ROLLED') {
        // 掷骰成功：规则结果已确定并保存，但界面在动画播完（tickDice）前不揭晓、不接受排票/选色以外的操作
        view.move = null;
        view.diceRoll = {
          stage: 'roll', elapsed: 0, total: DICE.TOTAL_MS, rollMs: DICE.ROLL_MS, landMs: DICE.LAND_MS,
          roll: eff0.roll.slice(), phase: eff0.nextPhase, shown: false, revealed: false,
          turnId: st.turnId, seat: eff0.seat
        };
        view.modal = null; view.screen = 'game'; view.toast = null; view.toastDetail = null; view.message = '';
        view.hintLevel = 0; view.focusCityId = null;
        refresh();
        return;
      }
      if (eff0 && eff0.type === 'GAME_ENDED') {
        view.move = null; view.diceRoll = null;
        view.modal = 'ended';
        view.screen = 'ended';
        view.hintLevel = 0; view.focusCityId = null; view.message = '';
        view.toast = null; view.toastDetail = null;
        refresh();
        return;
      }
      // 其它动作成功即结束掷骰动画（例如 GO 选色在动画结束后）与提前结束面板
      clearStaleDice();
      if (st.phase !== P.WON && st.phase !== P.DRAW) { view.endSummary = null; }
      if (st.phase === P.MOVING) {
        var s = st.lastSettlement;
        var ppath = (s && s.path) ? s.path.slice() : [st.turn.startCityId];
        view.move = { path: ppath, step: 0, steps: Math.max(1, ppath.length - 1), done: false, elapsed: 0, settlement: s ? clone(s) : null };
        view.modal = null;
        view.screen = 'game';
        view.toast = null; view.toastDetail = null;
      } else if (st.phase === P.RESULT || st.phase === P.WON || st.phase === P.DRAW) {
        view.move = null;
        view.screen = st.phase === P.WON ? 'won' : (st.phase === P.DRAW ? 'draw' : 'game');
        view.modal = 'arrival';
        setToast(st.lastSettlement);
        view.hintLevel = 0; view.hint = null;
      } else if (st.phase === P.ROLL) {
        view.move = null; view.toast = null; view.toastDetail = null;
        view.hintLevel = 0; view.focusCityId = null;
        var passed = res && res.effects && res.effects[0] && res.effects[0].type === 'TURN_PASSED';
        view.modal = passed ? 'handoff' : null;
        view.screen = 'game';
      } else if (st.phase === P.PLAN || st.phase === P.BLOCKED || st.phase === P.CHOOSE_GO) {
        view.move = null; view.modal = null; view.screen = 'game';
        view.toast = null; view.toastDetail = null;
      } else if (st.phase === P.SETUP) {
        view.screen = 'setup'; view.modal = null; view.move = null; view.toast = null;
      }
      refresh();
    }

    function setToast(s) {
      if (!s) { view.toast = null; view.toastDetail = null; return; }
      var city = engine.cityName(view.map, s.cityId);
      if (s.claimedOffer) view.toast = { kind: 'claim', cityId: s.cityId, cityName: city, text: '抵达' + city + '！悬赏 ＋' + s.cardPoints + ' 分', points: s.cardPoints };
      else if (s.win) view.toast = { kind: 'goal', cityId: s.cityId, cityName: city, text: '抵达' + city + '！', points: 0 };
      else view.toast = { kind: 'plain', cityId: s.cityId, cityName: city, text: '抵达' + city + '！', points: 0 };
      view.toastDetail = {
        oldPoints: s.oldPoints, newPoints: s.newPoints, cardPoints: s.cardPoints, slotIndex: s.slotIndex,
        earnedCardId: s.earnedCardId, replacementCardId: s.replacementCardId, deckRemaining: s.deckRemaining,
        win: s.win, draw: s.draw
      };
    }

    // ─────────────── 双骰动画（离线动画由界面层 rAF 驱动；控制器只推进时间与揭晓） ───────────────

    /** 界面定时调用：推进双骰动画。返回 view.diceRoll。 */
    function tickDice(ms) {
      var dr = view.diceRoll;
      if (!dr || dr.revealed) return dr;
      dr.elapsed += (ms === undefined ? 16 : ms);
      if (dr.elapsed >= dr.total) {
        finishDice('auto');
      } else if (dr.elapsed >= dr.rollMs + dr.landMs) {
        dr.stage = 'reveal';
      } else if (dr.elapsed >= dr.rollMs) {
        dr.stage = 'land';
      }
      return view.diceRoll;
    }

    /** 揭晓（或跳过动画）：显示两颗骰子结果；只改界面状态，不改规则。重复调用无副作用。 */
    function finishDice(via) {
      var dr = view.diceRoll;
      if (!dr || dr.revealed) return dr;
      dr.stage = 'reveal';
      dr.elapsed = dr.total;
      dr.shown = true;
      dr.revealed = true;
      dr.via = via || 'auto';
      return view.diceRoll;
    }

    /** 跳过 / 提前落定骰子动画：直接显示两个结果（安全，可重复调用）。 */
    function skipDice() {
      if (!view.diceRoll || view.diceRoll.revealed) return { ok: false, error: 'NOT_ROLLING' };
      finishDice('skip');
      refresh();
      return { ok: true, roll: view.diceRoll.roll.slice(), phase: view.diceRoll.phase };
    }

    /** 掷骰并（可选）立即揭晓：测试/无动画环境使用。 */
    function rollAndReveal() {
      var r = roll();
      if (r && r.ok && view.diceRoll && !view.diceRoll.revealed) { finishDice('skip'); refresh(); }
      return r;
    }

    // ─────────────── 移动动画 ───────────────

    /** 界面定时调用：推进移动动画。返回 view.move。 */
    function tick(ms) {
      if (view.move && !view.move.done) {
        view.move.elapsed += (ms === undefined ? 16 : ms);
        view.move.step = Math.min(view.move.steps, Math.floor(view.move.elapsed / MOVE_STEP_MS));
        if (view.move.step >= view.move.steps) finishMove();
        refresh();
      }
      return view.move;
    }

    /** 跳过动画：直接进入预计算结果（只结算一次，不重复领奖/补卡）。 */
    function skipAnimation() {
      if (view.state && view.state.phase === P.MOVING) {
        var res = engine.reduce(view.state, { type: A.SKIP }, { map: view.map });
        if (!res.ok) return res;
        view.state = res.state;
        finalizeAnimation('skip');
        return { ok: true, state: view.state };
      }
      if (view.move && !view.move.done) { finishMove(); return { ok: true }; }
      return { ok: false, error: 'NOT_MOVING' };
    }

    function finishMove() {
      if (view.move) { view.move.step = view.move.steps; view.move.done = true; }
      if (!view.state || view.state.phase !== P.MOVING) return;
      var res = engine.reduce(view.state, { type: A.FINISH_ANIMATION }, { map: view.map });
      if (!res.ok) return;
      view.state = res.state;
      finalizeAnimation('finish');
    }

    function finalizeAnimation(savePoint) {
      var st = view.state;
      view.move = null;
      persist(savePoint || 'finish');
      view.modal = 'arrival';
      setToast(st.lastSettlement);
      view.screen = st.phase === P.WON ? 'won' : (st.phase === P.DRAW ? 'draw' : 'game');
      view.hintLevel = 0; view.hint = null;
      refresh();
    }

    // ─────────────── 模态层/界面动作 ───────────────

    function closeArrival() {
      if (!view.state) return { ok: false };
      if (view.state.phase === P.RESULT) return nextPlayer();
      if (view.state.phase === P.WON || view.state.phase === P.DRAW) {
        view.modal = null;
        setNotice('info', view.state.phase === P.WON ? '本局已结束：' + (view.state.winner ? view.state.winner.name + ' 获胜' : '') : '本局无赢家（剩余悬赏总分不足以达到 10 分）');
        refresh();
        return { ok: true, finished: true };
      }
      view.modal = null; refresh();
      return { ok: true };
    }

    function dismissArrival() {
      if (view.modal !== 'arrival') return { ok: false };
      view.modal = null; refresh();
      return { ok: true };
    }

    function nextPlayer() {
      var res = dispatch({ type: A.NEXT_PLAYER });
      if (res.ok) {
        view.modal = 'handoff';
        view.toast = null; view.toastDetail = null;
        refresh();
      }
      return res;
    }

    function closeHandoff() {
      if (view.modal === 'handoff') {
        view.modal = null; view.hintLevel = 0; view.hint = null; view.focusCityId = null;
        setNotice('info', '轮到' + (view.publicView ? view.publicView.activeName : '下一位'));
        refresh();
      }
      return { ok: true };
    }

    /** 规划区次操作：原地结束（有已排路线时先弹确认；无已排路线或 BLOCKED 可直接结束）。 */
    function requestStop() {
      if (!view.state) return { ok: false };
      if (diceBusy()) return { ok: false, error: 'DICE_ANIMATING', reason: '骰子还在滚动，请稍候' };
      var st = view.state;
      if (st.phase === P.BLOCKED) return confirmStop();
      if (st.phase !== P.PLAN) return { ok: false, error: 'WRONG_PHASE' };
      if (st.turn.planColors.length > 0) {
        view.modal = 'confirm-stop';
        refresh();
        return { ok: true, pending: true };
      }
      return confirmStop();
    }

    function confirmStop() {
      var res = dispatch({ type: A.PASS, confirmed: true });
      if (!res.ok) return res;
      view.modal = 'handoff';
      view.toast = null; view.toastDetail = null;
      refresh();
      return res;
    }

    function cancelModal() {
      if (view.modal === 'confirm-stop' || view.modal === 'confirm-end') { view.modal = null; refresh(); return { ok: true }; }
      if (view.modal === 'city') { view.modal = null; view.cityCard = null; refresh(); return { ok: true }; }
      if (view.modal === 'reveal') { closeReveal(); return { ok: true }; }
      return { ok: false };
    }

    /**
     * 掷骰。opts.reveal === true 时同时揭晓（用于无 rAF 的测试与控制器级用例；界面层用 rAF + tickDice 驱动动画）。
     * 动画期间重复调用被拒绝（DICE_ANIMATING），规则不会响应。
     */
    function roll(opts) { return dispatch({ type: A.ROLL_DICE }, { reveal: !!(opts && opts.reveal) }); }
    function chooseColor(color, goIndex) {
      var idx = goIndex === undefined ? (view.state && view.state.turn ? view.state.turn.goSelections.length : 0) : goIndex;
      return dispatch({ type: A.CHOOSE_COLOR, color: color, goIndex: idx });
    }
    function pickColor(color) { return dispatch({ type: A.PICK_COLOR, color: color }); }
    function undo() { return dispatch({ type: A.UNDO }); }
    function clearPlan() { return dispatch({ type: A.CLEAR }); }
    function depart() { return dispatch({ type: A.DEPART }); }

    /** 提示按钮：0→1→2→3→0（U05.2）。无路可走时说明原因并保持在第 0 级。 */
    function cycleHint() {
      if (!view.state || (view.state.phase !== P.PLAN && view.state.phase !== P.BLOCKED)) return { ok: false };
      if (diceBusy()) return { ok: false, error: 'DICE_ANIMATING', reason: '骰子还在滚动，请稍候' };
      var next = (view.hintLevel + 1) % 4;
      if (view.state.phase === P.BLOCKED) {
        var reasonHint = engine.selectHint(view.state, view.map, 2, { focusCityId: view.focusCityId });
        view.hintLevel = 0; view.hint = null;
        view.message = reasonHint.text || blockCaption();
        refresh();
        return { ok: true, hintLevel: 0 };
      }
      view.hintLevel = next;
      view.hint = next > 0 ? engine.selectHint(view.state, view.map, next, { focusCityId: view.focusCityId }) : null;
      view.message = '';
      refresh();
      return { ok: true, hintLevel: next };
    }

    function setFocusOffer(cityId) {
      view.focusCityId = (view.focusCityId === cityId) ? null : cityId;
      view.hintLevel = 0; view.hint = null;
      refresh();
      return view.focusCityId;
    }

    function openCity(cityId) {
      if (!view.map || !view.map.citiesById[cityId]) return null;
      view.cityCard = engine.selectCity(view.map, cityId);
      view.modal = 'city';
      refresh();
      return view.cityCard;
    }

    function closeCity() {
      if (view.modal === 'city') { view.modal = null; view.cityCard = null; refresh(); }
      return { ok: true };
    }

    // ─────────────── B 模式 终点查看（U02 / Q22–Q24） ───────────────

    function canReveal() {
      if (!view.state || view.state.mode !== 'B') return false;
      var ph = view.state.phase;
      return ph === P.ROLL || ph === P.CHOOSE_GO || ph === P.PLAN || ph === P.BLOCKED;
    }

    /** 打开保密查看遮罩（仅当前座位；未按下前不持有秘密城市）。 */
    function openReveal() {
      if (!canReveal()) return { ok: false, error: 'REVEAL_NOT_ALLOWED' };
      var data = engine.selectRevealGoal(view.state, view.map, view.state.activeIndex);
      if (!data.ok) return { ok: false, error: data.error };
      view.modal = 'reveal';
      view.reveal = { phase: 'idle', startedAt: null, shownAt: null, name: data.name, seat: data.seat };
      view.revealGoalData = null;
      refresh();
      return { ok: true };
    }

    /** 按住开始：先只显示回避提示；满 2 秒后才取终点城市。 */
    function revealPressStart() {
      if (view.modal !== 'reveal' || !view.reveal) return { ok: false };
      if (view.reveal.phase !== 'idle') return { ok: false, reason: 'ALREADY_HOLDING' };
      view.reveal = { phase: 'holding', startedAt: now(), shownAt: null, name: view.reveal.name, seat: view.reveal.seat };
      view.revealGoalData = null;
      refresh();
      return { ok: true };
    }

    /** 松手/取消/失焦/切后台/转屏/换座：立刻清除机密内容。 */
    function revealRelease() {
      if (!view.reveal) return { ok: true };
      view.reveal.phase = 'idle'; view.reveal.startedAt = null; view.reveal.shownAt = null;
      view.revealGoalData = null;
      refresh();
      return { ok: true };
    }

    /** 定时推进（界面层固定间隔调用）。 */
    function revealTick() {
      if (!view.reveal || view.reveal.phase === 'idle' || view.modal !== 'reveal') return null;
      var t = now();
      var elapsed = t - view.reveal.startedAt;
      if (elapsed >= REVEAL.TOTAL_MAX_MS) { // 从首次按下起最晚 5 秒隐藏
        revealRelease();
        return view.reveal;
      }
      if (view.reveal.phase === 'holding') {
        if (elapsed >= REVEAL.HOLD_MS) {
          var data = engine.selectRevealGoal(view.state, view.map, view.state.activeIndex);
          if (data.ok && data.seat === view.reveal.seat) {
            view.reveal.phase = 'shown';
            view.reveal.shownAt = t;
            view.revealGoalData = { cityId: data.cityId, cityName: data.cityName, seat: data.seat, name: data.name };
            refresh();
          } else {
            revealRelease();
          }
        }
      } else if (view.reveal.phase === 'shown') {
        if (t - view.reveal.shownAt >= REVEAL.SHOW_MAX_MS) revealRelease();
      }
      return view.reveal;
    }

    function closeReveal() {
      view.reveal = null; view.revealGoalData = null;
      if (view.modal === 'reveal') view.modal = null;
      refresh();
      return { ok: true };
    }

    /** 切后台/转屏/失焦：收起秘密内容（遮罩与显露都隐藏）。 */
    function concealSecret() {
      if (view.modal === 'reveal') {
        view.revealGoalData = null;
        if (view.reveal && view.reveal.phase !== 'idle') revealRelease();
        else refresh();
      }
      return { ok: true };
    }

    // ─────────────── 再来一局 / 回到设置 ───────────────

    /** 终局后再来一局（使用当前设置与当前地图）；若已回设置页也可直接开新局。 */
    function restart() {
      return newGame({});
    }

    /** 回到开局设置（放弃当前局；会清理该地图旧存档，界面层需二次确认）。 */
    function backToSetup() {
      if (view.state) sess.remove(view.mapId);
      view.state = null;
      view.screen = 'setup';
      view.modal = null; view.cityCard = null; view.toast = null; view.toastDetail = null; view.message = '';
      view.hintLevel = 0; view.focusCityId = null; view.move = null; view.diceRoll = null; view.endSummary = null; view.reveal = null; view.revealGoalData = null;
      view.notice = null;
      checkResume();
      refresh();
      return { ok: true };
    }

    /** 采用外部构造的完整 state（供扩展或测试驱动使用）；o: { save?:boolean, savePoint?:string }。 */
    function adoptState(state, o) {
      o = o || {};
      view.state = state;
      view.modal = null; view.cityCard = null; view.reveal = null; view.revealGoalData = null;
      view.move = null; view.diceRoll = null; view.endSummary = null;
      view.toast = null; view.toastDetail = null; view.message = ''; view.hintLevel = 0; view.focusCityId = null;
      view.notice = null; view.rejectInfo = null;
      if (!state || state.phase === P.SETUP) { view.screen = 'setup'; refresh(); return { ok: true }; }
      view.screen = endedScreenOf(state);
      if (state.endSummary && state.endSummary.endedEarly) {
        view.modal = 'ended';
      } else if (state.phase === P.RESULT || state.phase === P.WON || state.phase === P.DRAW) {
        view.modal = 'arrival';
        setToast(state.lastSettlement);
      } else if (state.phase === P.MOVING) {
        var s = state.lastSettlement;
        var ppath = (s && s.path) ? s.path.slice() : [state.turn.startCityId];
        view.move = { path: ppath, step: 0, steps: Math.max(1, ppath.length - 1), done: false, elapsed: 0, settlement: s ? clone(s) : null };
      }
      if (o.save) persist(o.savePoint || 'adopt');
      refresh();
      return { ok: true };
    }

    // ─────────────── 地图切换（只允许清单内的地图；对局进行中禁用） ───────────────

    /** 切换地图（仅设置页/终局后可切换；对局进行中拒绝）。 */
    function switchMap(mapId) {
      if (view.state && view.screen === 'game') {
        return { ok: false, error: 'IN_GAME', reason: '请先结束本局或重新开局再切换地图' };
      }
      var res = tryLoadMap(mapId, null);
      if (!res.ok) {
        setNotice('error', '地图包加载失败：' + res.message);
        refresh();
        return { ok: false, error: res.code, reason: res.message };
      }
      attachMap(res.map);
      view.state = null;
      view.screen = 'setup';
      view.modal = null; view.cityCard = null; view.toast = null; view.toastDetail = null; view.message = '';
      view.hintLevel = 0; view.focusCityId = null; view.move = null; view.diceRoll = null; view.endSummary = null;
      view.notice = null;
      checkResume();
      refresh();
      return { ok: true, map: res.map };
    }

    // ─────────────── 存档导出/导入 ───────────────

    function exportSave() {
      if (!view.state) return { ok: false, error: 'NO_GAME' };
      return sess.exportSave(view.state, view.map);
    }

    function importSaveText(text) {
      var res = sess.importSave(text, { allowReview: reviewSession });
      if (!res.ok) {
        setNotice('error', '导入失败：' + (res.reason || res.error) + '（当前存档保持不变）');
        refresh();
        return res;
      }
      applyRestored(res);
      if (view.state && view.state.phase !== P.SETUP) sess.save(view.state, view.map);
      setNotice('info', '已导入存档（' + view.state.mapId + ' · 第 ' + (view.state.turnId + 1) + ' 回合）');
      refresh();
      return res;
    }

    // ─────────────── 三档地图细节（全局 / 区域 / 近景） ───────────────

    function mapLodCfg() {
      var m = view.map;
      var c = (m && m.lod) || {};
      function n(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }
      var regionAt = Math.max(0.05, n(c.regionAt, LOD_DEFAULT.regionAt));
      var closeAt = Math.max(regionAt, n(c.closeAt, LOD_DEFAULT.closeAt));
      return { regionAt: regionAt, closeAt: closeAt, hysteresis: Math.max(0, n(c.hysteresis, LOD_DEFAULT.hysteresis)) };
    }

    /**
     * 界面层在缩放/平移/窗口变化后调用：传入当前缩放比 ratio（当前缩放 ÷ 适配全图缩放）与可选视口。
     * 档位切换带阈值缓冲（hysteresis），阈值附近不会来回抖动；首次调用从 global 起算。
     */
    function setMapView(ratio, viewport) {
      var cfg = mapLodCfg();
      var h = cfg.hysteresis;
      var r = Number(ratio);
      if (!isFinite(r) || r <= 0) r = 1;
      var cur = view.lod.level;
      var idx = ['global', 'region', 'close'].indexOf(cur);
      if (idx === -1) idx = 0;
      // 每次调用最多换一档（带阈值缓冲，跨档大跳分两次调用完成），避免阈值附近抖动
      if (idx < 2 && r >= ((idx === 0) ? cfg.regionAt : cfg.closeAt) + h) idx += 1;
      else if (idx > 0 && r <= ((idx === 1) ? cfg.regionAt : cfg.closeAt) - h) idx -= 1;
      var level = ['global', 'region', 'close'][idx];
      var levelChanged = level !== view.lod.level;
      view.lod = { level: level, ratio: r, regionAt: cfg.regionAt, closeAt: cfg.closeAt, hysteresis: cfg.hysteresis, changed: levelChanged };
      if (viewport) view.viewport = { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h };
      return view.lod;
    }

    // ─────────────── 结束本局（二次确认由界面层负责；控制器只执行确认后的动作） ───────────────

    function requestEndGame() {
      if (!view.state) return { ok: false, error: 'NO_GAME' };
      var ph = view.state.phase;
      if (ph === P.SETUP) return { ok: false, error: 'WRONG_PHASE' };
      if (ph === P.WON || ph === P.DRAW || view.state.winner) return { ok: false, error: 'ALREADY_ENDED', reason: '本局已经结束' };
      if (ph === P.MOVING) return { ok: false, error: 'WRONG_PHASE', reason: '棋子正在移动，请等结算完成后再结束本局' };
      // 骰子动画未揭晓前不接受结束本局（与 dispatch 的 DICE_ANIMATING 门控一致，避免确认后静默失败）
      if (diceBusy()) return { ok: false, error: 'DICE_ANIMATING', reason: '骰子还在滚动，请稍候' };
      if (view.modal && view.modal !== 'confirm-end') return { ok: false, error: 'MODAL_OPEN', reason: '请先关闭当前弹窗' };
      view.modal = 'confirm-end';
      refresh();
      return { ok: true, pending: true };
    }

    function confirmEndGame() {
      if (!view.state) return { ok: false, error: 'NO_GAME' };
      if (view.modal !== 'confirm-end') return { ok: false, error: 'NO_CONFIRM', reason: '结束本局需要先确认' };
      var res = dispatch({ type: A.END_GAME, reason: 'ended-by-player' });
      // 规则拒绝（如骰子动画未揭晓/阶段不允许）时保留确认框，不静默关闭
      if (!res.ok && view.modal === null) {
        view.modal = 'confirm-end';
        refresh();
      }
      return res;
    }

    /** 读取提前结束的终局面板数据（含名次、总分、个人目标判定）。 */
    function endSummaryData() {
      var st = view.state;
      if (!st || !st.endSummary) return null;
      var es = st.endSummary;
      var standings = (es.scores || []).slice().sort(function (a, b) { return b.points - a.points || a.seat - b.seat; });
      return {
        phase: es.phase, reason: es.reason, endedEarly: true, winPoints: es.winPoints,
        winner: es.winner ? clone(es.winner) : null,
        standings: standings,
        personalGoals: clone(es.personalGoals || []),
        goalBonus: 0,
        mode: st.mode
      };
    }

    // ─────────────── 派生视图 ───────────────

    function blockCaption() {
      var pv = view.publicView;
      var city = pv && pv.hand ? (pv.route.tailName || '起点') : '起点';
      var name = pv ? pv.activeName : '';
      var why = pv && pv.legal && pv.legal.reason;
      var colors = pv && pv.hand ? pv.hand.tickets : [];
      var have = [];
      for (var i = 0; i < colors.length; i++) if (colors[i] > 0) have.push({ red: '红', blue: '蓝', yellow: '黄', purple: '紫', green: '绿' }[engine.COLORS[i]]);
      var haveText = have.length ? '手里的' + have.join('、') + '票都接不上' : '手里没有票';
      if (why === 'ALL_VISITED') return '从「' + city + '」能走到的邻站本回合都去过了';
      return haveText + '「' + city + '」的路线';
    }

    function refresh() {
      var st = view.state;
      if (!st || !view.map || st.phase === P.SETUP) {
        view.publicView = null; view.hint = null; view.diagram = null; view.blockCaption = ''; view.roundLabel = ''; view.endSummary = null;
        return;
      }
      view.endSummary = endSummaryData();
      var pv = engine.selectPublicView(st, view.map);
      view.publicView = pv;
      if ((st.phase === P.PLAN || st.phase === P.BLOCKED) && view.hintLevel > 0) {
        view.hint = engine.selectHint(st, view.map, view.hintLevel, { focusCityId: view.focusCityId });
      } else {
        view.hint = null;
      }
      view.diagram = buildDiagram(st, pv);
      view.blockCaption = st.phase === P.BLOCKED ? blockCaption() : '';
      view.roundLabel = st.players.length + ' 人同行  ·  轮到' + pv.activeName;
    }

    /**
     * 生成与 DOM 无关的渲染数据：
     *   cities: [{id,name,x,y,labelAnchor,points,isStart,isOffer,offerFocus,isCurrent:[seat],isTail,isLegalStop,legalColor,isVisited,onPath,onConfirmedPath,flags:[seat]}]
     *   edges:  [{from,to,color,x1,y1,x2,y2,path(显示折线，从 from 到 to；缺省为直线),active(已选路线),confirmed(已确认),highlight(提示3级合法下一站)}]
     *   edgeGeom: {"from\0to": path}（规划段按行进方向取折线；只读显示数据）
     *   pieces: [{seat,playerIndex,cityId,x,y,sameCityIndex,sameCityCount,isActive}]
     *   offers: 3 槽（null = 已领完）
     *   route:  {path, planColors, confirmedPath, tailCityId, showingConfirmed, animPath}
     *   animCityId: 移动动画中活动棋子可视化位置（不写回玩家状态）
     */
    function buildDiagram(st, pv) {
      var map = view.map;
      var players = pv.players;
      var playersByCity = {};
      players.forEach(function (p, idx) { (playersByCity[p.cityId] = playersByCity[p.cityId] || []).push(idx); });
      var route = pv.route || { path: [], confirmedPath: [], planColors: [], tailCityId: null, visited: [] };
      var path = route.path || [];
      var pathSet = {};
      path.forEach(function (id) { pathSet[id] = true; });
      var visited = route.visited || [];
      var legalStops = (pv.legal && pv.legal.stops) || [];
      var legalMap = {};
      legalStops.forEach(function (s) { legalMap[s.cityId] = s.color; });
      var offerIds = (pv.offers || []).filter(Boolean).map(function (o) { return o.cityId; });
      var animCityId = null;
      if (view.move && !view.move.done) {
        var mv = view.move;
        var si = Math.min(mv.path.length - 1, Math.max(0, mv.step || 0));
        animCityId = mv.path[si];
        var ai = st.activeIndex;
        // 动画中：活动棋子只出现在动画城市（从已提交的末站移除，避免同屏出现两枚同号棋子）
        Object.keys(playersByCity).forEach(function (cid) {
          playersByCity[cid] = playersByCity[cid].filter(function (x) { return x !== ai; });
        });
        (playersByCity[animCityId] = playersByCity[animCityId] || []).push(ai);
      }
      var cities = map.cityIds.map(function (id) {
        var c = map.citiesById[id];
        var flags = [];
        players.forEach(function (p) { if (p.earnedCardIds.indexOf(id) !== -1) flags.push(p.seat); });
        return {
          id: id, name: c.name, x: c.position ? c.position[0] : 0, y: c.position ? c.position[1] : 0,
          labelAnchor: c.labelAnchor || map.labelAnchorDefault || 'top',
          labelPriority: c.labelPriority || null,
          points: c.points, isStart: id === map.startId,
          isOffer: offerIds.indexOf(id) !== -1, offerFocus: view.focusCityId === id,
          isCurrent: (playersByCity[id] || []).slice(),
          isTail: route.tailCityId === id,
          isLegalStop: !!legalMap[id], legalColor: legalMap[id] || null,
          isVisited: visited.indexOf(id) !== -1,
          onPath: !!pathSet[id],
          onConfirmedPath: (route.confirmedPath || []).indexOf(id) !== -1,
          flags: flags
        };
      });
      var pieces = [];
      Object.keys(playersByCity).forEach(function (cid) {
        var list = playersByCity[cid];
        var c = map.citiesById[cid];
        list.forEach(function (pi, k) {
          var p = players[pi];
          pieces.push({
            seat: p.seat, playerIndex: pi, cityId: cid, x: c ? c.position[0] : 0, y: c ? c.position[1] : 0,
            sameCityIndex: k, sameCityCount: list.length,
            isActive: pi === st.activeIndex && st.phase !== P.WON && st.phase !== P.DRAW
          });
        });
      });
      var confirmedPairs = {};
      var cp = route.confirmedPath || [];
      for (var i = 0; i + 1 < cp.length; i++) { confirmedPairs[cp[i] + '\u0000' + cp[i + 1]] = true; confirmedPairs[cp[i + 1] + '\u0000' + cp[i]] = true; }
      var plannedPairs = {};
      for (var j = 0; j + 1 < path.length; j++) { plannedPairs[path[j] + '\u0000' + path[j + 1]] = true; plannedPairs[path[j + 1] + '\u0000' + path[j]] = true; }
      // 规划段（按顺序）：已确认（移动/结算）用 confirmedPath，否则用当前已选票序
      var showingConfirmed = !!(view.move || st.phase === P.RESULT || st.phase === P.WON || st.phase === P.DRAW);
      var planPath = showingConfirmed ? cp : path;
      var planSegColors = showingConfirmed ? ((st.lastSettlement && st.lastSettlement.usedColors) || []) : (route.planColors || []);
      var planPairColor = {};
      for (var ps = 0; ps + 1 < planPath.length; ps++) {
        var pk = planPath[ps] + '\u0000' + planPath[ps + 1];
        planPairColor[pk] = planSegColors[ps] || null;
        planPairColor[planPath[ps + 1] + '\u0000' + planPath[ps]] = planSegColors[ps] || null;
      }
      var geomByPair = Object.create(null);
      (map.edgeGeometry || []).forEach(function (g) {
        geomByPair[g.from + '\u0000' + g.to] = g.path;
        geomByPair[g.to + '\u0000' + g.from] = g.path.slice().reverse();
      });
      var edges = map.edges.map(function (e) {
        var a = map.citiesById[e.from], b = map.citiesById[e.to];
        var key = e.from + '\u0000' + e.to;
        var highlight = false;
        if (route.tailCityId) {
          var other = e.from === route.tailCityId ? e.to : (e.to === route.tailCityId ? e.from : null);
          if (other && legalMap[other]) highlight = true;
        }
        return {
          from: e.from, to: e.to, color: e.color,
          x1: a.position[0], y1: a.position[1], x2: b.position[0], y2: b.position[1],
          // 显示折线（从 from 到 to）；没有几何时退回直线，保证每条边都有可画路径
          path: geomByPair[key] || [[a.position[0], a.position[1]], [b.position[0], b.position[1]]],
          active: !!plannedPairs[key], confirmed: !!confirmedPairs[key], highlight: highlight,
          plan: Object.prototype.hasOwnProperty.call(planPairColor, key)
        };
      });
      return {
        cities: cities, edges: edges, edgeGeom: geomByPair, pieces: pieces, offers: pv.offers, animCityId: animCityId,
        route: {
          path: path.slice(), planColors: (route.planColors || []).slice(), confirmedPath: cp.slice(),
          tailCityId: route.tailCityId,
          showingConfirmed: !!(view.move || st.phase === P.RESULT || st.phase === P.WON || st.phase === P.DRAW),
          animPath: (view.move && !view.move.done) ? view.move.path.slice() : null
        }
      };
    }

    /** 当前应显示的 V8 设计帧编号（00–21），用于对照/测试；无对应帧返回 null。 */
    function frameOf() {
      var st = view.state;
      if (view.screen === 'setup' || !st) return '01';
      if (view.modal === 'ended' || view.modal === 'confirm-end') return '13';
      if (view.diceRoll && !view.diceRoll.revealed) return '03';
      if (view.modal === 'city') return '05';
      if (view.modal === 'reveal') return (view.reveal && view.reveal.phase === 'shown') ? '09' : '08';
      if (view.modal === 'confirm-stop') return '14';
      if (view.modal === 'handoff') return '11';
      if (st.phase === P.WON) return '13';
      if (st.phase === P.MOVING || (view.move && !view.move.done)) return '20';
      if (st.phase === P.RESULT || st.phase === P.DRAW) return '10';
      if (st.phase === P.CHOOSE_GO) return '03';
      if (st.phase === P.BLOCKED) return '06';
      if (st.phase === P.ROLL) return '02';
      if (st.phase === P.PLAN) {
        var v = view.publicView;
        if (view.message && view.message.indexOf('接不上') !== -1) return '15';
        if (view.hintLevel === 1) return '16';
        if (view.hintLevel === 2) return '17';
        if (view.hintLevel === 3) return '12';
        var offers = (v && v.offers) || [];
        if (offers.length === 3 && offers[1] === null) return '21';
        if (offers.length === 3 && offers[0] === null) return '21';
        if (offers.length === 3 && offers[2] === null) return '21';
        if (v && v.hand && v.hand.selectedCount > 0) return '00';
        return '04';
      }
      return null;
    }

    return {
      view: view,
      boot: boot,
      checkResume: checkResume,
      continueSaved: continueSaved,
      setSetup: setSetup,
      newGame: newGame,
      dispatch: dispatch,
      tick: tick,
      tickDice: tickDice,
      skipDice: skipDice,
      rollAndReveal: rollAndReveal,
      skipAnimation: skipAnimation,
      setMapView: setMapView,
      requestEndGame: requestEndGame,
      confirmEndGame: confirmEndGame,
      endSummaryData: endSummaryData,
      closeArrival: closeArrival,
      dismissArrival: dismissArrival,
      nextPlayer: nextPlayer,
      closeHandoff: closeHandoff,
      requestStop: requestStop,
      confirmStop: confirmStop,
      cancelModal: cancelModal,
      roll: roll,
      chooseColor: chooseColor,
      pickColor: pickColor,
      undo: undo,
      clearPlan: clearPlan,
      depart: depart,
      cycleHint: cycleHint,
      setFocusOffer: setFocusOffer,
      openCity: openCity,
      closeCity: closeCity,
      openReveal: openReveal,
      revealPressStart: revealPressStart,
      revealRelease: revealRelease,
      revealTick: revealTick,
      closeReveal: closeReveal,
      concealSecret: concealSecret,
      restart: restart,
      backToSetup: backToSetup,
      switchMap: switchMap,
      adoptState: adoptState,
      persist: persist,
      exportSave: exportSave,
      importSaveText: importSaveText,
      refresh: refresh,
      frameOf: frameOf,
      getState: function () { return view.state; },
      getView: function () { return view; },
      getMap: function () { return view.map; },
      getSession: function () { return sess; },
      getHint: function () { return view.hint; },
      // 供同源扩展脚本使用的低级入口；不含规则判定
      _attachMap: attachMap,
      _tryLoadMap: tryLoadMap,
      _persist: persist
    };
  }

  return {
    create: create,
    REVEAL: REVEAL,
    MOVE_STEP_MS: MOVE_STEP_MS,
    DICE: DICE
  };
});
