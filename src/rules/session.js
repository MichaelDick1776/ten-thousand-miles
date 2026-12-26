/*
 * MyFirstJourney v1.2 — 离线保存与恢复 (T06 / T07【恢复】 / Q16, Q33, Q40, Q43, Q51, Q52)
 *
 * 快照字段（T03）:
 *   schemaVersion, mapId, mapRevision, rulesVersion, gameId, turnId, revision, phase,
 *   mode, activeIndex, players, offers[3], deck, turn, winner, lastSettlement
 *   （review:true 快照可带玩家 initialPoints，只在显式 allowReview 的会话中允许）
 *
 * 关键行为:
 *   - 保存键按 mapId 分开：mfj.v1.save.<mapId>。不同地图出现同名城市 ID 时互不覆盖（Q51）。
 *   - 恢复时先按快照里的 mapId + mapRevision 精确加载地图版本；缺包或版本不符 →
 *     返回带 requiredMapId / requiredRevision 的明确错误，保留原存档，绝不静默切图（Q52）。
 *   - 导入 / 读取都只把字符串当数据（JSON.parse），重组为白名单字段的新对象，绝不当 HTML 执行。
 *   - 校验版本、边界、颜色、ID、非负票数、分数一致性与卡片守恒。
 *   - committedTurnId === turnId 的中断快照恢复为预计算的 RESULT / WON / DRAW，
 *     绝不重新掷骰、重新结算或重新抽牌（Q16 / Q43）。
 *   - localStorage 可用时用之；不可用或写入失败时退回内存存储并给出提示。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api;
  if (isNode) {
    api = factory(root, require('./engine.js'), require('../version.js'), require('../content/packs.js'));
    module.exports = api;
  } else {
    api = factory(root, mfj.engine, mfj.version || {}, mfj.packs || null);
    mfj.session = api;
  }
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function (root, engine, version, packs) {
  'use strict';

  var RULES_VERSION = (version && version.RULES_VERSION) || '1.2';
  var SNAPSHOT_SCHEMA_VERSION = (version && version.SNAPSHOT_SCHEMA_VERSION) || 1;
  var SUPPORTED_SNAPSHOT_VERSIONS = [SNAPSHOT_SCHEMA_VERSION];
  var KEY_PREFIX = 'mfj.v1.save.';
  var SAVE_FORMAT = 'MFJ-SAVE-1';

  var RULE_CFG = (version && version.RULES) || {};
  var COLORS = engine.COLORS;
  var COLOR_SET = {};
  COLORS.forEach(function (c) { COLOR_SET[c] = true; });
  var DICE_SET = {};
  (RULE_CFG.diceFaces || ['red', 'blue', 'yellow', 'purple', 'green', 'GO']).forEach(function (f) { DICE_SET[f] = true; });
  var PHASES = engine.PHASES;
  var PHASE_SET = {};
  (function () { for (var k in PHASES) if (Object.prototype.hasOwnProperty.call(PHASES, k)) PHASE_SET[PHASES[k]] = true; })();
  var OUTCOME = { RESULT: true, WON: true, DRAW: true };
  var COMMITTED_PHASES = { MOVING: true, RESULT: true, WON: true, DRAW: true };
  var MODE_SET = { A: true, B: true };

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isInt(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v; }
  function isNonNegInt(v) { return isInt(v) && v >= 0; }
  function isNonEmptyStr(v) { return typeof v === 'string' && v.length > 0 && v.length <= 100; }
  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

  // ───────────────────────────── 存储后端 ─────────────────────────────

  function createMemoryStorage() {
    var data = Object.create(null);
    return {
      kind: 'memory',
      getItem: function (k) { return hasOwn(data, k) ? data[k] : null; },
      setItem: function (k, v) { data[k] = String(v); },
      removeItem: function (k) { delete data[k]; },
      listKeys: function () { return Object.keys(data); }
    };
  }

  /** 探测 localStorage：不可用（file://、隐私模式、禁用）时返回 null。 */
  function detectLocalStorage(host) {
    try {
      var ls = host && host.localStorage;
      if (!ls) return null;
      var probe = '__mfj_ls_probe__';
      ls.setItem(probe, '1');
      var val = ls.getItem(probe);
      ls.removeItem(probe);
      if (val !== '1') return null;
      return ls;
    } catch (e) {
      return null;
    }
  }

  function wrapStorage(raw, kind) {
    if (!raw) return null;
    if (typeof raw.getItem !== 'function' || typeof raw.setItem !== 'function') return null;
    return {
      kind: kind || raw.kind || 'custom',
      getItem: function (k) { return raw.getItem(k); },
      setItem: function (k, v) { raw.setItem(k, v); },
      removeItem: function (k) { if (typeof raw.removeItem === 'function') raw.removeItem(k); }
    };
  }

  // ───────────────────────────── 快照校验 ─────────────────────────────

  function vErr(errors, field, message) {
    errors.push({ field: field, message: '快照字段 ' + field + '：' + message });
  }

  function isCityId(map, id) {
    return typeof id === 'string' && hasOwn(map.citiesById, id);
  }
  function isDealable(map, id) {
    return typeof id === 'string' && map.dealableCityIds.indexOf(id) !== -1;
  }
  function cityPts(map, id) {
    return (map.pointsByCity && hasOwn(map.pointsByCity, id)) ? map.pointsByCity[id] : 0;
  }

  /**
   * 校验并重组快照为干净的 state 对象。
   * opts.allowReview：是否允许 review:true 的夹具快照（默认 false；仅限可信的测试/验收会话开启）。
   * 返回 { ok, errors, state }。
   */
  function validateSnapshot(raw, map, opts) {
    opts = opts || {};
    var errors = [];
    if (!isObj(raw)) {
      vErr(errors, '(root)', '快照必须是 JSON 对象');
      return { ok: false, errors: errors, state: null };
    }
    // ---- 版本与身份 ----
    if (SUPPORTED_SNAPSHOT_VERSIONS.indexOf(raw.schemaVersion) === -1) {
      vErr(errors, 'schemaVersion', '不支持的快照版本 ' + JSON.stringify(raw.schemaVersion) + '（支持 ' + SUPPORTED_SNAPSHOT_VERSIONS.join(',') + '）');
    }
    if (raw.rulesVersion !== RULES_VERSION) {
      vErr(errors, 'rulesVersion', '规则版本不符：需要 ' + RULES_VERSION + '，快照为 ' + JSON.stringify(raw.rulesVersion));
    }
    if (raw.mapId !== map.mapId) {
      vErr(errors, 'mapId', '地图 ID 不符：快照为 ' + JSON.stringify(raw.mapId) + '，加载的是 ' + map.mapId);
    }
    if (raw.mapRevision !== map.revision) {
      vErr(errors, 'mapRevision', '地图版本不符：快照为 ' + JSON.stringify(raw.mapRevision) + '，加载的是 ' + map.revision);
    }
    if (!isNonEmptyStr(raw.gameId)) vErr(errors, 'gameId', 'gameId 必须是非空字符串');
    if (!isNonNegInt(raw.turnId)) vErr(errors, 'turnId', 'turnId 必须是非负整数');
    if (!isNonNegInt(raw.revision)) vErr(errors, 'revision', 'revision 必须是非负整数');
    if (typeof raw.phase !== 'string' || !PHASE_SET[raw.phase]) vErr(errors, 'phase', '未知阶段 ' + JSON.stringify(raw.phase));
    if (typeof raw.mode !== 'string' || !MODE_SET[raw.mode]) vErr(errors, 'mode', 'mode 必须是 A 或 B，实际 ' + JSON.stringify(raw.mode));
    var isReview = raw.review === true;
    if (raw.review !== undefined && typeof raw.review !== 'boolean') vErr(errors, 'review', 'review 必须是布尔值');
    // 复盘夹具快照（review:true）允许通过结构校验以便给出明确错误；是否可载入由 opts.allowReview 在最后决定。
    // 若调用方不允许 review，这里仍按“正式局”严格校验（便于同时报告结构与环境问题）。
    var reviewStrict = isReview && opts.allowReview === true;

    // ---- 玩家 ----
    var players = raw.players;
    if (!Array.isArray(players)) {
      vErr(errors, 'players', 'players 必须是数组');
      players = [];
    } else if (raw.phase !== PHASES.SETUP && (players.length < engine.MIN_PLAYERS || players.length > engine.MAX_PLAYERS)) {
      vErr(errors, 'players', '玩家人数必须是 ' + engine.MIN_PLAYERS + '–' + engine.MAX_PLAYERS + '，实际 ' + players.length);
    } else if (raw.phase === PHASES.SETUP && players.length !== 0) {
      vErr(errors, 'players', 'SETUP 阶段不应有玩家');
    }
    var cleanPlayers = [];
    var seenIds = {};
    var earnedOwner = {}; // cityId -> 描述
    players.forEach(function (p, i) {
      var w = 'players[' + i + ']';
      if (!isObj(p)) { vErr(errors, w, '必须是对象'); return; }
      if (!isNonEmptyStr(p.id)) vErr(errors, w + '.id', 'id 必须是非空字符串');
      else if (hasOwn(seenIds, p.id)) vErr(errors, w + '.id', 'id 重复：' + p.id);
      else seenIds[p.id] = true;
      if (!isNonEmptyStr(p.name) || p.name.trim() === '') vErr(errors, w + '.name', 'name 必须是非空昵称');
      if (p.seat !== i + 1) vErr(errors, w + '.seat', 'seat 必须等于座位序号 ' + (i + 1) + '，实际 ' + JSON.stringify(p.seat));
      if (!isCityId(map, p.cityId)) vErr(errors, w + '.cityId', '城市 ' + JSON.stringify(p.cityId) + ' 不在地图 ' + map.mapId + ' 中');
      if (reviewStrict && p.goalCityId === null) {
        // 夹具中非当前玩家可以没有终点
      } else if (!isDealable(map, p.goalCityId)) {
        vErr(errors, w + '.goalCityId', '个人终点 ' + JSON.stringify(p.goalCityId) + ' 不在可发卡地点内');
      }
      var tickets = null;
      if (!Array.isArray(p.tickets) || p.tickets.length !== 5 || !p.tickets.every(isNonNegInt)) {
        vErr(errors, w + '.tickets', 'tickets 必须是 5 个非负整数 [' + COLORS.join(',') + ']，实际 ' + JSON.stringify(p.tickets));
      } else {
        tickets = p.tickets.slice();
      }
      var earned = [];
      if (!Array.isArray(p.earnedCardIds)) {
        vErr(errors, w + '.earnedCardIds', 'earnedCardIds 必须是数组');
      } else {
        p.earnedCardIds.forEach(function (cid, j) {
          if (!isDealable(map, cid)) {
            vErr(errors, w + '.earnedCardIds[' + j + ']', '已领卡 ' + JSON.stringify(cid) + ' 不在可发卡地点内');
            return;
          }
          if (hasOwn(earnedOwner, cid)) {
            vErr(errors, w + '.earnedCardIds[' + j + ']', '卡片 ' + cid + ' 重复出现（已出现在 ' + earnedOwner[cid] + '）');
            return;
          }
          earnedOwner[cid] = w;
          earned.push(cid);
        });
      }
      var initialPoints = 0;
      if (p.initialPoints !== undefined) {
        if (!isNonNegInt(p.initialPoints)) {
          vErr(errors, w + '.initialPoints', 'initialPoints 必须是非负整数');
        } else if (p.initialPoints !== 0 && !reviewStrict) {
          vErr(errors, w + '.initialPoints', '非复盘快照不允许预置初始分（正式局初始分数为 0）');
        } else {
          initialPoints = p.initialPoints;
        }
      }
      cleanPlayers.push({
        id: p.id,
        name: p.name,
        seat: p.seat,
        cityId: p.cityId,
        goalCityId: p.goalCityId === undefined ? null : p.goalCityId,
        tickets: tickets || [0, 0, 0, 0, 0],
        earnedCardIds: earned,
        initialPoints: initialPoints
      });
    });

    // ---- 悬赏槽、牌堆与卡片守恒 ----
    var offers = raw.offers;
    var deck = raw.deck;
    var cardOwner = {};
    (function () { for (var c in earnedOwner) if (hasOwn(earnedOwner, c)) cardOwner[c] = earnedOwner[c]; })();
    var cleanOffers = [null, null, null];
    if (!Array.isArray(offers) || offers.length !== engine.OFFER_SLOTS) {
      vErr(errors, 'offers', 'offers 必须是长度 ' + engine.OFFER_SLOTS + ' 的数组（空槽为 null），实际 ' + JSON.stringify(offers));
    } else {
      offers.forEach(function (cid, i) {
        if (cid === null) { cleanOffers[i] = null; return; }
        if (!isDealable(map, cid)) {
          vErr(errors, 'offers[' + i + ']', '悬赏卡 ' + JSON.stringify(cid) + ' 不在可发卡地点内');
          return;
        }
        if (hasOwn(cardOwner, cid)) {
          vErr(errors, 'offers[' + i + ']', '卡片 ' + cid + ' 重复出现（已在 ' + cardOwner[cid] + '）');
          return;
        }
        cardOwner[cid] = 'offers[' + i + ']';
        cleanOffers[i] = cid;
      });
    }
    var cleanDeck = [];
    if (!Array.isArray(deck)) {
      vErr(errors, 'deck', 'deck 必须是数组');
    } else {
      deck.forEach(function (cid, i) {
        if (!isDealable(map, cid)) {
          vErr(errors, 'deck[' + i + ']', '牌堆卡 ' + JSON.stringify(cid) + ' 不在可发卡地点内');
          return;
        }
        if (hasOwn(cardOwner, cid)) {
          vErr(errors, 'deck[' + i + ']', '卡片 ' + cid + ' 重复出现（已在 ' + cardOwner[cid] + '）');
          return;
        }
        cardOwner[cid] = 'deck[' + i + ']';
        cleanDeck.push(cid);
      });
    }
    // 正式局卡片守恒：全部可发卡地点恰好出现一次（牌堆、三槽、已领列表）。夹具为子集（不得重复，已在上面检查）。
    if (!reviewStrict && raw.phase !== PHASES.SETUP && errors.length === 0) {
      var missing = map.dealableCityIds.filter(function (id) { return !hasOwn(cardOwner, id); });
      var extra = Object.keys(cardOwner).filter(function (id) { return map.dealableCityIds.indexOf(id) === -1; });
      if (missing.length > 0 || extra.length > 0) {
        vErr(errors, 'offers/deck/earnedCardIds', '卡片不守恒：缺失 [' + missing.join(',') + '] 多余 [' + extra.join(',') + ']');
      }
    }

    // ---- 回合数据 ----
    var activeIndex = raw.activeIndex;
    if (!isInt(activeIndex) || activeIndex < 0 || activeIndex >= Math.max(1, cleanPlayers.length)) {
      vErr(errors, 'activeIndex', 'activeIndex 越界：' + JSON.stringify(activeIndex) + '（玩家数 ' + cleanPlayers.length + '）');
    }
    var activePlayer = (isInt(activeIndex) && cleanPlayers[activeIndex]) ? cleanPlayers[activeIndex] : null;

    var cleanTurn = null;
    var rawTurn = raw.turn;
    var phase = raw.phase;
    // 提前结束（END_GAME）的终局：没有“已提交移动”的回合，不走 COMMITTED_PHASES 的 committed/outcomePhase 要求
    var earlyEndFlag = isObj(raw.endSummary) && raw.endSummary.endedEarly === true;
    if (phase === PHASES.SETUP) {
      if (cleanPlayers.length !== 0) vErr(errors, 'players', 'SETUP 阶段不应有玩家');
      if (rawTurn !== null && rawTurn !== undefined) vErr(errors, 'turn', 'SETUP 阶段 turn 必须为 null');
      if (raw.offers && Array.isArray(raw.offers) && raw.offers.some(function (c) { return c !== null; })) vErr(errors, 'offers', 'SETUP 阶段不应有悬赏卡');
      if (raw.deck && Array.isArray(raw.deck) && raw.deck.length > 0) vErr(errors, 'deck', 'SETUP 阶段牌堆应为空');
      if (raw.winner !== null && raw.winner !== undefined) vErr(errors, 'winner', 'SETUP 阶段不应有赢家');
      if (raw.lastSettlement !== null && raw.lastSettlement !== undefined) vErr(errors, 'lastSettlement', 'SETUP 阶段不应有结算');
    } else {
      if (!isObj(rawTurn)) {
        vErr(errors, 'turn', 'turn 必须是对象');
      } else {
        var t = rawTurn;
        if (!isCityId(map, t.startCityId)) vErr(errors, 'turn.startCityId', '起点城市 ' + JSON.stringify(t.startCityId) + ' 不在地图中');
        var rawCommittedTurnId = (t.committedTurnId === undefined) ? null : t.committedTurnId;
        var rawCommitted = rawCommittedTurnId !== null && rawCommittedTurnId === raw.turnId;
        if (activePlayer && !rawCommitted && t.startCityId !== activePlayer.cityId) {
          vErr(errors, 'turn.startCityId', '回合起点 ' + JSON.stringify(t.startCityId) + ' 与当前玩家所在城市 ' + JSON.stringify(activePlayer.cityId) + ' 不一致');
        }
        // roll
        var roll = null, goCount = 0;
        if (t.roll !== null && t.roll !== undefined) {
          if (!Array.isArray(t.roll) || t.roll.length !== 2 || !DICE_SET[t.roll[0]] || !DICE_SET[t.roll[1]]) {
            vErr(errors, 'turn.roll', '骰面必须是两个合法面（红蓝黄紫绿/GO），实际 ' + JSON.stringify(t.roll));
          } else {
            roll = [t.roll[0], t.roll[1]];
            if (roll[0] === 'GO') goCount += 1;
            if (roll[1] === 'GO') goCount += 1;
          }
        }
        // goSelections
        var goSelections = [];
        if (t.goSelections !== null && t.goSelections !== undefined) {
          if (!Array.isArray(t.goSelections)) {
            vErr(errors, 'turn.goSelections', '必须是数组');
          } else {
            t.goSelections.forEach(function (c, i) {
              if (!COLOR_SET[c]) vErr(errors, 'turn.goSelections[' + i + ']', '非法颜色 ' + JSON.stringify(c));
              else goSelections.push(c);
            });
            if (goSelections.length > goCount) {
              vErr(errors, 'turn.goSelections', 'GO 选色数量 ' + goSelections.length + ' 超过骰面 GO 数量 ' + goCount);
            }
          }
        }
        // planColors
        var planColors = [];
        if (!Array.isArray(t.planColors)) {
          vErr(errors, 'turn.planColors', '必须是数组');
        } else {
          t.planColors.forEach(function (c, i) {
            if (!COLOR_SET[c]) vErr(errors, 'turn.planColors[' + i + ']', '非法颜色 ' + JSON.stringify(c));
            else planColors.push(c);
          });
        }
        // confirmedPath
        var confirmedPath = [];
        if (!Array.isArray(t.confirmedPath) || t.confirmedPath.length < 1) {
          vErr(errors, 'turn.confirmedPath', '必须是非空城市 ID 数组');
        } else {
          t.confirmedPath.forEach(function (cid, i) {
            if (!isCityId(map, cid)) vErr(errors, 'turn.confirmedPath[' + i + ']', '城市 ' + JSON.stringify(cid) + ' 不在地图中');
            else confirmedPath.push(cid);
          });
          if (confirmedPath.length > 0 && confirmedPath[0] !== t.startCityId) {
            vErr(errors, 'turn.confirmedPath[0]', '已确认路径必须从回合起点 ' + JSON.stringify(t.startCityId) + ' 开始，实际为 ' + JSON.stringify(confirmedPath[0]));
          }
          // 路径上相邻两城必须有实际路线
          for (var cpi = 0; cpi + 1 < confirmedPath.length; cpi++) {
            if (!map.edgesByPair[confirmedPath[cpi] + '\u0000' + confirmedPath[cpi + 1]]) {
              vErr(errors, 'turn.confirmedPath[' + (cpi + 1) + ']', '路径中 ' + confirmedPath[cpi] + ' 与 ' + confirmedPath[cpi + 1] + ' 不相邻');
            }
          }
        }
        // committed / outcome
        var committedTurnId = (t.committedTurnId === undefined) ? null : t.committedTurnId;
        if (committedTurnId !== null) {
          if (committedTurnId !== raw.turnId) vErr(errors, 'turn.committedTurnId', 'committedTurnId ' + JSON.stringify(committedTurnId) + ' 与当前 turnId ' + raw.turnId + ' 不一致');
        }
        var outcomePhase = (t.outcomePhase === undefined) ? null : t.outcomePhase;
        var committed = committedTurnId !== null && committedTurnId === raw.turnId;

        if (phase === PHASES.ROLL) {
          if (roll !== null) vErr(errors, 'turn.roll', 'ROLL 阶段不应已有骰面（请恢复为 CHOOSE_GO / PLAN / BLOCKED）');
          if (goSelections.length > 0) vErr(errors, 'turn.goSelections', 'ROLL 阶段不应有 GO 选色');
          if (planColors.length > 0) vErr(errors, 'turn.planColors', 'ROLL 阶段不应有已选票');
          if (committed) vErr(errors, 'turn.committedTurnId', 'ROLL 阶段不应已提交');
          if (outcomePhase !== null) vErr(errors, 'turn.outcomePhase', 'ROLL 阶段不应有 outcomePhase');
        } else if (phase === PHASES.CHOOSE_GO) {
          if (roll === null) vErr(errors, 'turn.roll', 'CHOOSE_GO 阶段必须有骰面');
          if (goCount - goSelections.length <= 0) vErr(errors, 'turn.goSelections', 'CHOOSE_GO 阶段必须仍有待选 GO');
          if (planColors.length > 0) vErr(errors, 'turn.planColors', 'CHOOSE_GO 阶段不应有已选票');
          if (committed) vErr(errors, 'turn.committedTurnId', 'CHOOSE_GO 阶段不应已提交');
          if (outcomePhase !== null) vErr(errors, 'turn.outcomePhase', 'CHOOSE_GO 阶段不应有 outcomePhase');
        } else if (phase === PHASES.PLAN || phase === PHASES.BLOCKED) {
          // 复盘夹具（review:true）允许没有掷骰记录（手票为注入值）；正式局必须有骰面。
          if (roll === null && !reviewStrict) vErr(errors, 'turn.roll', phase + ' 阶段必须先有骰面');
          if (goCount - goSelections.length > 0) vErr(errors, 'turn.goSelections', phase + ' 阶段 GO 选色尚未完成');
          if (committed) vErr(errors, 'turn.committedTurnId', phase + ' 阶段不应已提交');
          if (outcomePhase !== null) vErr(errors, 'turn.outcomePhase', phase + ' 阶段不应有 outcomePhase');
          if (confirmedPath.length > 1) vErr(errors, 'turn.confirmedPath', phase + ' 阶段尚未出发，confirmedPath 应只有起点');
          if (!reviewStrict && errors.length === 0 && activePlayer) {
            if (planColors.length === 0) {
              var startMoves = engine.legalNextFrom(map, t.startCityId, (function () { var v = {}; v[t.startCityId] = true; return v; })(), activePlayer.tickets);
              if (phase === PHASES.BLOCKED && startMoves.stops.length > 0) {
                vErr(errors, 'phase', 'BLOCKED 阶段但当前玩家从「' + t.startCityId + '」仍有可走的票（应为 PLAN）');
              }
              if (phase === PHASES.PLAN && startMoves.stops.length === 0) {
                vErr(errors, 'phase', 'PLAN 阶段但当前玩家从「' + t.startCityId + '」没有可走的票（应为 BLOCKED）');
              }
            } else {
              if (phase !== PHASES.PLAN) vErr(errors, 'turn.planColors', 'BLOCKED 阶段不应有已选票');
              var rep = engine.replayPlan(map, t.startCityId, planColors, activePlayer.tickets);
              if (!rep.ok) vErr(errors, 'turn.planColors', '已选票序无法从起点重放：' + rep.reason);
            }
          } else if (reviewStrict && activePlayer && planColors.length > 0) {
            // 复盘夹具也校验已排票序可重放（余额/路线/回访）
            var repR = engine.replayPlan(map, t.startCityId, planColors, activePlayer.tickets);
            if (repR.ok) {
              // 允许未掷骰（roll=null），其余同正式局
            } else {
              vErr(errors, 'turn.planColors', '已选票序无法从起点重放：' + repR.reason);
            }
          }
        } else if (COMMITTED_PHASES[phase] && earlyEndFlag) {
          // 提前结束：保留当前回合的普通回合数据即可（不要求 committedTurnId / outcomePhase / confirmedPath >= 2）
          if (committed) vErr(errors, 'turn.committedTurnId', '提前结束的终局不应再带 committedTurnId');
          if (planColors.length > 0) vErr(errors, 'turn.planColors', '终局时 planColors 应为空');
        } else if (COMMITTED_PHASES[phase]) {
          if (!committed) vErr(errors, 'turn.committedTurnId', phase + ' 阶段必须有 committedTurnId === turnId');
          if (!OUTCOME[outcomePhase]) vErr(errors, 'turn.outcomePhase', phase + ' 阶段必须有预计算的 outcomePhase（RESULT/WON/DRAW）');
          if (planColors.length > 0) vErr(errors, 'turn.planColors', phase + ' 阶段 planColors 应为空（已清空并保留 confirmedPath）');
          if (roll === null && !reviewStrict) vErr(errors, 'turn.roll', phase + ' 阶段应保留本回合骰面记录');
          if (goCount - goSelections.length > 0) vErr(errors, 'turn.goSelections', phase + ' 阶段 GO 选色应已完成');
          if (confirmedPath.length < 2) vErr(errors, 'turn.confirmedPath', phase + ' 阶段路径至少应有一段');
          if (phase === PHASES.RESULT && outcomePhase !== PHASES.RESULT) vErr(errors, 'turn.outcomePhase', 'RESULT 阶段的 outcomePhase 必须是 RESULT');
          if (phase === PHASES.WON && outcomePhase !== PHASES.WON) vErr(errors, 'turn.outcomePhase', 'WON 阶段的 outcomePhase 必须是 WON');
          if (phase === PHASES.DRAW && outcomePhase !== PHASES.DRAW) vErr(errors, 'turn.outcomePhase', 'DRAW 阶段的 outcomePhase 必须是 DRAW');
          if (activePlayer && confirmedPath.length > 0 && activePlayer.cityId !== confirmedPath[confirmedPath.length - 1]) {
            vErr(errors, 'players[' + activeIndex + '].cityId', '已提交移动的末站 ' + confirmedPath[confirmedPath.length - 1] + ' 与玩家所在城市 ' + activePlayer.cityId + ' 不一致');
          }
        } else {
          // 未知阶段已在上面报告
        }
        cleanTurn = {
          startCityId: t.startCityId,
          roll: roll,
          goSelections: goSelections,
          planColors: planColors,
          confirmedPath: confirmedPath,
          committedTurnId: committedTurnId,
          outcomePhase: outcomePhase
        };
      }
    }

    // ---- 分数一致性 ----
    function scoreOfClean(p) {
      var s = p.initialPoints || 0;
      for (var i = 0; i < p.earnedCardIds.length; i++) s += cityPts(map, p.earnedCardIds[i]);
      return s;
    }
    function remainingPoints() {
      var sum = 0, i;
      for (i = 0; i < cleanOffers.length; i++) if (cleanOffers[i]) sum += cityPts(map, cleanOffers[i]);
      for (i = 0; i < cleanDeck.length; i++) sum += cityPts(map, cleanDeck[i]);
      return sum;
    }

    // ---- 结算快照与赢家 ----
    var rawSet = raw.lastSettlement;
    var cleanSettlement = null;
    var cleanWinner = null;
    var committedNow = !!(cleanTurn && cleanTurn.committedTurnId !== null && cleanTurn.committedTurnId === raw.turnId);
    if (earlyEndFlag) committedNow = false; // 提前结束由 endSummary 校验，不是一次已提交的移动结算

    if (committedNow && activePlayer && cleanTurn) {
      if (!isObj(rawSet)) {
        vErr(errors, 'lastSettlement', '已提交回合必须带 lastSettlement');
      } else {
        var pathTail = cleanTurn.confirmedPath[cleanTurn.confirmedPath.length - 1];
        var curScore = scoreOfClean(activePlayer);
        // 沿 confirmedPath 推回用票
        var usedVec = [0, 0, 0, 0, 0];
        var pathEdgeOk = true;
        for (var pi = 0; pi + 1 < cleanTurn.confirmedPath.length; pi++) {
          var col = map.edgesByPair[cleanTurn.confirmedPath[pi] + '\u0000' + cleanTurn.confirmedPath[pi + 1]];
          if (!col) { pathEdgeOk = false; break; }
          var ci = engine.COLOR_INDEX[col];
          usedVec[ci] += 1;
        }
        if (!pathEdgeOk) vErr(errors, 'turn.confirmedPath', 'confirmedPath 中存在不相邻的城市');
        var checks = [
          ['gameId', rawSet.gameId, raw.gameId],
          ['turnId', rawSet.turnId, raw.turnId],
          ['seat', rawSet.seat, activePlayer.seat],
          ['playerIndex', rawSet.playerIndex, activeIndex],
          ['cityId', rawSet.cityId, pathTail],
          ['newPoints', rawSet.newPoints, curScore],
          ['earnedPoints', rawSet.earnedPoints, curScore]
        ];
        for (var ci2 = 0; ci2 < checks.length; ci2++) {
          if (rawSet[checks[ci2][0]] !== checks[ci2][2]) {
            vErr(errors, 'lastSettlement.' + checks[ci2][0], '结算值 ' + JSON.stringify(rawSet[checks[ci2][0]]) + ' 与局面不一致（应为 ' + JSON.stringify(checks[ci2][2]) + '）');
          }
        }
        if (!isInt(rawSet.oldPoints) || rawSet.oldPoints < 0) vErr(errors, 'lastSettlement.oldPoints', 'oldPoints 必须是非负整数');
        if (Array.isArray(rawSet.path)) {
          if (rawSet.path.length !== cleanTurn.confirmedPath.length || rawSet.path.some(function (c, i) { return c !== cleanTurn.confirmedPath[i]; })) {
            vErr(errors, 'lastSettlement.path', '结算路径与 confirmedPath 不一致');
          }
        } else {
          vErr(errors, 'lastSettlement.path', '必须是城市 ID 数组');
        }
        if (!Array.isArray(rawSet.usedColors) || rawSet.usedColors.length !== cleanTurn.confirmedPath.length - 1) {
          vErr(errors, 'lastSettlement.usedColors', '用票序列长度应等于路径段数 ' + (cleanTurn.confirmedPath.length - 1));
        }
        if (Array.isArray(rawSet.spentTickets)) {
          var st = rawSet.spentTickets;
          if (!Array.isArray(st) || st.length !== 5 || !st.every(isNonNegInt) || st.some(function (n, i) { return n !== usedVec[i]; })) {
            vErr(errors, 'lastSettlement.spentTickets', '扣除的票数 ' + JSON.stringify(rawSet.spentTickets) + ' 与路径用票 ' + JSON.stringify(usedVec) + ' 不一致');
          }
        } else {
          vErr(errors, 'lastSettlement.spentTickets', '必须是 5 个非负整数');
        }
        // 领卡与补卡
        var earnedCardId = rawSet.earnedCardId === undefined ? null : rawSet.earnedCardId;
        var cardPoints = rawSet.cardPoints;
        if (earnedCardId !== null) {
          if (!isDealable(map, earnedCardId)) {
            vErr(errors, 'lastSettlement.earnedCardId', '领取的卡 ' + JSON.stringify(earnedCardId) + ' 不在可发卡地点内');
          } else {
            if (earnedCardId !== pathTail) vErr(errors, 'lastSettlement.earnedCardId', '只能领取末站 ' + pathTail + ' 的悬赏，结算记为 ' + earnedCardId);
            if (activePlayer.earnedCardIds.length === 0 || activePlayer.earnedCardIds[activePlayer.earnedCardIds.length - 1] !== earnedCardId) {
              vErr(errors, 'players[' + activeIndex + '].earnedCardIds', '已领卡列表末项应为本次领取的 ' + earnedCardId);
            }
            if (cardPoints !== cityPts(map, earnedCardId)) vErr(errors, 'lastSettlement.cardPoints', '卡面分值 ' + JSON.stringify(cardPoints) + ' 与地图分值 ' + cityPts(map, earnedCardId) + ' 不一致');
          }
          if (isNonNegInt(rawSet.oldPoints) && rawSet.oldPoints + (isInt(cardPoints) ? cardPoints : 0) !== curScore) {
            vErr(errors, 'lastSettlement.newPoints', '旧分 ' + rawSet.oldPoints + ' + 卡分 ' + cardPoints + ' 不等于当前分数 ' + curScore);
          }
        } else {
          if (cardPoints !== 0) vErr(errors, 'lastSettlement.cardPoints', '未领卡时 cardPoints 应为 0');
          if (isNonNegInt(rawSet.oldPoints) && rawSet.oldPoints !== curScore) vErr(errors, 'lastSettlement.oldPoints', '未领卡时旧分应等于当前分数 ' + curScore);
        }
        var claimed = !!rawSet.claimedOffer;
        if (claimed !== (earnedCardId !== null)) vErr(errors, 'lastSettlement.claimedOffer', 'claimedOffer 与 earnedCardId 不一致');
        // 悬赏槽补卡一致性：若领了卡，槽位要么是补入的下一张（不在别处、无重复，已由守恒保证），要么为 null（已领完）
        var replacement = rawSet.replacementCardId === undefined ? null : rawSet.replacementCardId;
        if (earnedCardId !== null) {
          if (replacement !== null) {
            if (!isDealable(map, replacement)) vErr(errors, 'lastSettlement.replacementCardId', '补入的卡 ' + JSON.stringify(replacement) + ' 不在地图中');
            else if (rawSet.slotIndex === undefined || cleanOffers[rawSet.slotIndex] !== replacement) {
              vErr(errors, 'lastSettlement.replacementCardId', '补入的卡 ' + replacement + ' 应位于原槽位 offers[' + rawSet.slotIndex + ']');
            }
          } else if (rawSet.slotIndex !== undefined && isInt(rawSet.slotIndex) && rawSet.slotIndex >= 0 && rawSet.slotIndex < cleanOffers.length && cleanOffers[rawSet.slotIndex] !== null) {
            vErr(errors, 'lastSettlement.replacementCardId', '补卡为 null（已领完）但槽位 offers[' + rawSet.slotIndex + '] 仍有卡 ' + cleanOffers[rawSet.slotIndex]);
          }
        }
        // 判胜一致性
        var atGoalNow = activePlayer.goalCityId !== null && activePlayer.goalCityId === pathTail;
        var winNow = atGoalNow && curScore >= engine.WIN_POINTS;
        if (rawSet.win !== winNow) vErr(errors, 'lastSettlement.win', '判胜结果 ' + JSON.stringify(rawSet.win) + ' 与 D02 规则（停在自己的终点且累计 ' + engine.WIN_POINTS + ' 分）不一致，应为 ' + winNow);
        // 无赢家（DRAW）一致性
        if (cleanTurn.outcomePhase === PHASES.DRAW) {
          var rem = remainingPoints();
          for (var pj = 0; pj < cleanPlayers.length; pj++) {
            if (scoreOfClean(cleanPlayers[pj]) + rem >= engine.WIN_POINTS) {
              vErr(errors, 'turn.outcomePhase', 'DRAW 不成立：玩家 ' + cleanPlayers[pj].name + ' 理论最高分 ' + (scoreOfClean(cleanPlayers[pj]) + rem) + ' 仍可达 ' + engine.WIN_POINTS);
              break;
            }
          }
        } else if (cleanTurn.outcomePhase === PHASES.RESULT && !winNow) {
          var rem2 = remainingPoints();
          var anyCan = false;
          for (var pk = 0; pk < cleanPlayers.length; pk++) {
            if (scoreOfClean(cleanPlayers[pk]) + rem2 >= engine.WIN_POINTS) { anyCan = true; break; }
          }
          if (!anyCan) vErr(errors, 'turn.outcomePhase', '应为 DRAW：全部玩家理论最高分都不足 ' + engine.WIN_POINTS + '（可按 D03 判无赢家）');
        }
        cleanSettlement = {
          gameId: rawSet.gameId,
          turnId: rawSet.turnId,
          seat: rawSet.seat,
          playerIndex: rawSet.playerIndex,
          playerId: rawSet.playerId,
          playerName: rawSet.playerName,
          oldCityId: rawSet.oldCityId,
          cityId: rawSet.cityId,
          path: Array.isArray(rawSet.path) ? rawSet.path.slice() : [],
          usedColors: Array.isArray(rawSet.usedColors) ? rawSet.usedColors.slice() : [],
          spentTickets: Array.isArray(rawSet.spentTickets) ? rawSet.spentTickets.slice() : [],
          oldPoints: rawSet.oldPoints,
          newPoints: rawSet.newPoints,
          earnedPoints: rawSet.earnedPoints,
          earnedCardId: earnedCardId,
          cardPoints: cardPoints,
          claimedOffer: claimed,
          slotIndex: rawSet.slotIndex,
          replacedCardId: rawSet.replacedCardId === undefined ? null : rawSet.replacedCardId,
          replacementCardId: replacement,
          deckRemaining: rawSet.deckRemaining,
          win: rawSet.win,
          draw: !!rawSet.draw,
          resultPhase: rawSet.resultPhase,
          winner: rawSet.winner ? clone(rawSet.winner) : null
        };
        // atGoal 只在 A 模式或获胜时允许出现在对外快照中；B 模式未赢时若带 atGoal 视为非法泄露
        if (rawSet.atGoal !== undefined) {
          if (raw.mode === 'B' && rawSet.win !== true) {
            vErr(errors, 'lastSettlement.atGoal', 'B 模式未获胜的结算不得包含 atGoal（秘密终点关联）');
          } else {
            cleanSettlement.atGoal = rawSet.atGoal;
          }
        }
      }
    } else if (rawSet !== null && rawSet !== undefined && !isObj(rawSet)) {
      vErr(errors, 'lastSettlement', 'lastSettlement 必须是对象或 null');
    } else if (isObj(rawSet)) {
      cleanSettlement = clone(rawSet);
      if (raw.mode === 'B' && rawSet.atGoal !== undefined) {
        vErr(errors, 'lastSettlement.atGoal', 'B 模式快照不得包含 atGoal（秘密终点关联）');
      }
    }

    // 提前结束（END_GAME）的终局：用 endSummary 校验，不走“当前玩家停在终点”的普通获胜校验
    var earlyEnd = earlyEndFlag;
    var cleanEndSummary = null;
    if (raw.endSummary !== null && raw.endSummary !== undefined) {
      if (!isObj(raw.endSummary)) {
        vErr(errors, 'endSummary', 'endSummary 必须是对象或 null');
      } else if (raw.endSummary.endedEarly !== true) {
        vErr(errors, 'endSummary', 'endSummary 只用于提前结束的本局（endedEarly: true）');
      } else if (phase !== PHASES.WON && phase !== PHASES.DRAW) {
        vErr(errors, 'endSummary', 'endSummary 只允许出现在 WON / DRAW 阶段');
      } else if (cleanPlayers.length > 0) {
        var es = raw.endSummary;
        var esScores = {};
        cleanPlayers.forEach(function (p, i) { esScores[i] = scoreOfClean(p); });
        if (!Array.isArray(es.scores) || es.scores.length !== cleanPlayers.length) {
          vErr(errors, 'endSummary.scores', 'scores 长度应等于玩家数 ' + cleanPlayers.length);
        } else {
          es.scores.forEach(function (sc, i) {
            if (!isObj(sc) || sc.seat !== cleanPlayers[i].seat || sc.points !== esScores[i]) {
              vErr(errors, 'endSummary.scores[' + i + ']', '分数 ' + JSON.stringify(sc && sc.points) + ' 与玩家 ' + cleanPlayers[i].name + ' 的悬赏分 ' + esScores[i] + ' 不一致');
            }
          });
        }
        if (phase === PHASES.WON) {
          if (!isObj(es.winner)) vErr(errors, 'endSummary.winner', '提前结束且 WON 时必须给出 winner');
          else {
            var ew = es.winner;
            var ewi = ew.playerIndex;
            if (!isInt(ewi) || ewi < 0 || ewi >= cleanPlayers.length) vErr(errors, 'endSummary.winner.playerIndex', 'playerIndex 越界');
            else {
              if (ew.seat !== cleanPlayers[ewi].seat) vErr(errors, 'endSummary.winner.seat', 'seat 与玩家座位不一致');
              if (ew.finalPoints !== esScores[ewi]) vErr(errors, 'endSummary.winner.finalPoints', '赢家分数与悬赏分不一致（个人终点不加分）');
              if (ew.finalPoints < engine.WIN_POINTS) vErr(errors, 'endSummary.winner.finalPoints', '赢家分数不足 ' + engine.WIN_POINTS);
              cleanPlayers.forEach(function (p, i) { if (i !== ewi && esScores[i] > ew.finalPoints) vErr(errors, 'endSummary.winner', '玩家 ' + p.name + ' 分数更高，不应该是该赢家'); });
              if (raw.mode === 'B' && ew.endedEarly !== true && ew.goalCityId !== cleanPlayers[ewi].goalCityId) vErr(errors, 'endSummary.winner.goalCityId', '赢家终点与个人终点不一致');
            }
          }
        } else if (isObj(es.winner)) {
          vErr(errors, 'endSummary.winner', 'DRAW 阶段 endSummary.winner 必须为 null');
        }
        if (!Array.isArray(es.personalGoals) || es.personalGoals.length !== cleanPlayers.length) {
          vErr(errors, 'endSummary.personalGoals', 'personalGoals 长度应等于玩家数');
        } else {
          es.personalGoals.forEach(function (g, i) {
            if (!isObj(g) || g.seat !== cleanPlayers[i].seat) { vErr(errors, 'endSummary.personalGoals[' + i + ']', '座位不一致'); return; }
            if (g.goalBonus !== 0) vErr(errors, 'endSummary.personalGoals[' + i + '].goalBonus', '个人目标本身不加分（必须为 0）');
            if (raw.mode === 'B' && g.won !== true) {
              ['goalCityId', 'goalCityName', 'atGoal'].forEach(function (k) {
                if (g[k] !== undefined) vErr(errors, 'endSummary.personalGoals[' + i + '].' + k, 'B 模式未获胜玩家不得带个人终点字段');
              });
            }
          });
        }
        cleanEndSummary = clone(es);
      }
    }
    if (phase === PHASES.WON) {
      if (!isObj(raw.winner)) {
        vErr(errors, 'winner', 'WON 阶段必须有 winner');
      } else if (earlyEnd) {
        if (!isObj(raw.endSummary.winner) || raw.winner.seat !== raw.endSummary.winner.seat || raw.winner.finalPoints !== raw.endSummary.winner.finalPoints) {
          vErr(errors, 'winner', '提前结束的 WON：winner 必须与 endSummary.winner 一致');
        }
        cleanWinner = {
          seat: raw.winner.seat,
          playerIndex: raw.winner.playerIndex,
          playerId: raw.winner.playerId,
          name: raw.winner.name,
          cityId: raw.winner.cityId,
          finalPoints: raw.winner.finalPoints,
          earnedPoints: raw.winner.earnedPoints,
          goalCityId: raw.winner.goalCityId,
          cardPoints: 0,
          endedEarly: true
        };
      } else if (activePlayer && cleanTurn) {
        var w = raw.winner;
        var wScore = scoreOfClean(activePlayer);
        var tailW = cleanTurn.confirmedPath[cleanTurn.confirmedPath.length - 1];
        if (w.seat !== activePlayer.seat) vErr(errors, 'winner.seat', '赢家座位 ' + JSON.stringify(w.seat) + ' 应为当前玩家座位 ' + activePlayer.seat);
        if (w.playerIndex !== activeIndex) vErr(errors, 'winner.playerIndex', '赢家索引应为 ' + activeIndex);
        if (w.finalPoints !== wScore) vErr(errors, 'winner.finalPoints', '赢家最终分 ' + JSON.stringify(w.finalPoints) + ' 与已获卡累计分 ' + wScore + ' 不一致（个人终点不加分）');
        if (w.finalPoints < engine.WIN_POINTS) vErr(errors, 'winner.finalPoints', '赢家分数 ' + w.finalPoints + ' 不足 ' + engine.WIN_POINTS + ' 分');
        if (activePlayer.goalCityId === null || tailW !== activePlayer.goalCityId) vErr(errors, 'winner', '赢家并未停在自己的个人终点');
        if (w.cityId !== tailW) vErr(errors, 'winner.cityId', '赢家城市应为末站 ' + tailW);
        if (w.goalCityId !== undefined && w.goalCityId !== activePlayer.goalCityId) vErr(errors, 'winner.goalCityId', '赢家终点与当前玩家个人终点不一致');
        cleanWinner = {
          seat: w.seat,
          playerIndex: w.playerIndex,
          playerId: w.playerId,
          name: w.name,
          cityId: w.cityId,
          finalPoints: w.finalPoints,
          earnedPoints: w.earnedPoints,
          goalCityId: w.goalCityId,
          cardPoints: w.cardPoints
        };
      }
    } else if (phase === PHASES.DRAW) {
      if (raw.winner !== null && raw.winner !== undefined) vErr(errors, 'winner', 'DRAW 阶段 winner 必须为 null');
    } else if (phase === PHASES.MOVING && isObj(raw.winner)) {
      // 已提交的获胜结算在 MOVING（动画中）就已经写入 winner，恢复时据此进入 WON；校验其与 WON 相同的字段
      if (cleanTurn && cleanTurn.outcomePhase !== PHASES.WON) {
        vErr(errors, 'winner', 'MOVING 阶段仅当预计算结果为 WON 时才可携带 winner');
      } else if (activePlayer && cleanTurn) {
        var wm = raw.winner;
        var wmScore = scoreOfClean(activePlayer);
        var tailM = cleanTurn.confirmedPath[cleanTurn.confirmedPath.length - 1];
        if (wm.seat !== activePlayer.seat) vErr(errors, 'winner.seat', '赢家座位 ' + JSON.stringify(wm.seat) + ' 应为当前玩家座位 ' + activePlayer.seat);
        if (wm.finalPoints !== wmScore) vErr(errors, 'winner.finalPoints', '赢家最终分 ' + JSON.stringify(wm.finalPoints) + ' 与已获卡累计分 ' + wmScore + ' 不一致（个人终点不加分）');
        if (wm.finalPoints < engine.WIN_POINTS) vErr(errors, 'winner.finalPoints', '赢家分数 ' + wm.finalPoints + ' 不足 ' + engine.WIN_POINTS + ' 分');
        if (activePlayer.goalCityId === null || tailM !== activePlayer.goalCityId) vErr(errors, 'winner', '赢家并未停在自己的个人终点');
        if (wm.cityId !== tailM) vErr(errors, 'winner.cityId', '赢家城市应为末站 ' + tailM);
        cleanWinner = {
          seat: wm.seat,
          playerIndex: wm.playerIndex,
          playerId: wm.playerId,
          name: wm.name,
          cityId: wm.cityId,
          finalPoints: wm.finalPoints,
          earnedPoints: wm.earnedPoints,
          goalCityId: wm.goalCityId,
          cardPoints: wm.cardPoints
        };
      }
    } else if (raw.winner !== null && raw.winner !== undefined) {
      vErr(errors, 'winner', phase + ' 阶段 winner 必须为 null');
    }

    if (errors.length > 0) {
      return { ok: false, errors: errors, state: null };
    }

    var state = {
      schemaVersion: raw.schemaVersion,
      rulesVersion: raw.rulesVersion,
      mapId: raw.mapId,
      mapRevision: raw.mapRevision,
      gameId: raw.gameId,
      turnId: raw.turnId,
      revision: raw.revision,
      phase: raw.phase,
      mode: raw.mode,
      activeIndex: raw.activeIndex,
      players: cleanPlayers,
      offers: cleanOffers,
      deck: cleanDeck,
      turn: cleanTurn,
      winner: cleanWinner,
      lastSettlement: cleanSettlement
    };
    if (cleanEndSummary) state.endSummary = cleanEndSummary;
    if (isReview) state.review = true;
    if (isReview && !opts.allowReview) {
      return { ok: false, errors: [{ field: 'review', message: '快照字段 review：正式环境不允许载入复盘夹具快照（review:true）' }], state: null, reviewBlocked: true };
    }
    return { ok: true, errors: [], state: state };
  }

  /** 将 state 转成仅含契约字段的快照（深拷贝）。 */
  function toSnapshot(state) {
    var snap = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      mapId: state.mapId,
      mapRevision: state.mapRevision,
      rulesVersion: RULES_VERSION,
      gameId: state.gameId,
      turnId: state.turnId,
      revision: state.revision,
      phase: state.phase,
      mode: state.mode,
      activeIndex: state.activeIndex,
      players: state.players.map(function (p) {
        var out = {
          id: p.id,
          name: p.name,
          seat: p.seat,
          cityId: p.cityId,
          goalCityId: p.goalCityId === undefined ? null : p.goalCityId,
          tickets: p.tickets.slice(),
          earnedCardIds: p.earnedCardIds.slice()
        };
        if (isNonNegInt(p.initialPoints) && p.initialPoints > 0) out.initialPoints = p.initialPoints;
        return out;
      }),
      offers: state.offers.slice(),
      deck: state.deck.slice(),
      turn: state.turn ? clone(state.turn) : null,
      winner: state.winner ? clone(state.winner) : null,
      lastSettlement: state.lastSettlement ? clone(state.lastSettlement) : null
    };
    if (state.endSummary) snap.endSummary = clone(state.endSummary);
    if (state.review === true) snap.review = true;
    return snap;
  }

  // ───────────────────────────── 会话 / 存档 ─────────────────────────────

  /**
   * createSession(opts):
   *   opts.storage       storage-like 对象（getItem/setItem/removeItem）；缺省探测 localStorage，否则内存
   *   opts.loadMap       (mapId, revision) -> 已校验 map；缺省用 packs.loadExact
   *   opts.prefix        存储键前缀，默认 'mfj.v1.save.'
   *   opts.allowReview   是否允许 review:true 夹具快照（默认 false；可信测试会话可传 true）
   */
  function createSession(opts) {
    opts = opts || {};
    var prefix = opts.prefix || KEY_PREFIX;
    var allowReview = opts.allowReview === true;
    var loadMapFn = opts.loadMap || function (mapId, revision) {
      if (!packs || typeof packs.loadExact !== 'function') {
        var e = new Error('缺少地图包查找器');
        e.code = 'MAP_PACKAGE_MISSING';
        throw e;
      }
      return packs.loadExact(mapId, revision);
    };
    var memory = createMemoryStorage();
    var storage = null;
    var storageKind = 'memory';
    if (opts.storage) {
      storage = wrapStorage(opts.storage, opts.storage.kind || 'custom');
      if (storage) storageKind = storage.kind;
    } else {
      var ls = detectLocalStorage(root);
      if (ls) { storage = wrapStorage(ls, 'localStorage'); storageKind = 'localStorage'; }
      else storage = wrapStorage(memory, 'memory');
    }
    var lastSave = { ok: null, storage: storageKind, warning: null };

    function keyFor(mapId) { return prefix + mapId; }

    function readStored(mapId) {
      var key = keyFor(mapId);
      // 先查主存储
      if (storage) {
        try {
          var v = storage.getItem(key);
          if (v !== null && v !== undefined) return { ok: true, raw: String(v), source: storage.kind };
        } catch (e) {
          lastSave.warning = '读取存档失败（' + storage.kind + '）：' + (e && e.message ? e.message : e) + '；尝试内存副本';
        }
      }
      // 再查内存镜像（写入失败或主存储读取失败时的兜底）
      try {
        var mv = memory.getItem(key);
        if (mv !== null && mv !== undefined) return { ok: true, raw: String(mv), source: 'memory' };
      } catch (e2) { /* ignore */ }
      return { ok: true, raw: null, source: storageKind };
    }

    function writeStored(mapId, rawText) {
      var key = keyFor(mapId);
      var wrotePrimary = false;
      var warning = null;
      if (storage) {
        try {
          storage.setItem(key, rawText);
          wrotePrimary = true;
        } catch (e) {
          warning = '写入存档失败（' + storage.kind + '）：' + (e && e.message ? e.message : e) + '；已改存内存副本，本局可继续但关闭后可能丢失';
        }
      }
      try {
        memory.setItem(key, rawText);
      } catch (e2) { /* memory cannot fail */ }
      lastSave = { ok: true, storage: wrotePrimary ? storage.kind : 'memory', warning: warning };
      return lastSave;
    }

    function resolveMap(mapId, revision) {
      try {
        return { ok: true, map: loadMapFn(mapId, revision) };
      } catch (e) {
        var code = (e && e.code) || 'MAP_LOAD_FAILED';
        return {
          ok: false,
          error: code,
          requiredMapId: mapId,
          requiredRevision: revision,
          reason: (e && e.message) ? e.message : String(e)
        };
      }
    }

    /**
     * 从快照对象恢复（不读存储）。先加载精确地图版本 → 校验快照 → 中断恢复（MOVING→结果）。
     */
    function restoreSnapshot(snapshot, o) {
      o = o || {};
      if (!isObj(snapshot)) {
        return { ok: false, error: 'SNAPSHOT_INVALID', reason: '快照必须是 JSON 对象', errors: [] };
      }
      if (!isNonEmptyStr(snapshot.mapId) || !isNonEmptyStr(snapshot.mapRevision)) {
        return { ok: false, error: 'SNAPSHOT_INVALID', reason: '快照缺少 mapId 或 mapRevision，无法定位地图版本', errors: [{ field: 'mapId', message: '缺少 mapId / mapRevision' }] };
      }
      // 1) 精确地图版本优先
      var mapRes = resolveMap(snapshot.mapId, snapshot.mapRevision);
      if (!mapRes.ok) {
        return {
          ok: false,
          error: mapRes.error,
          reason: mapRes.reason,
          requiredMapId: mapRes.requiredMapId,
          requiredRevision: mapRes.requiredRevision,
          savePreserved: true
        };
      }
      var map = mapRes.map;
      // 1b) 正式环境拒绝复盘夹具快照（review:true），给出明确原因
      var reviewAllowed = (o.allowReview !== undefined) ? (o.allowReview === true) : allowReview;
      if (snapshot.review === true && !reviewAllowed) {
        return {
          ok: false,
          error: 'REVIEW_NOT_ALLOWED',
          reason: '正式环境不允许载入复盘夹具快照（review:true）；请使用正式开局；测试会话需显式开启 allowReview',
          errors: [{ field: 'review', message: '快照字段 review：正式环境不允许载入复盘夹具快照（review:true）' }],
          savePreserved: true
        };
      }
      // 2) 校验快照
      var val = validateSnapshot(snapshot, map, { allowReview: reviewAllowed });
      if (!val.ok) {
        return {
          ok: false,
          error: 'SNAPSHOT_INVALID',
          reason: '存档校验失败：' + val.errors.map(function (x) { return x.message; }).join('; '),
          errors: val.errors,
          savePreserved: true
        };
      }
      // 3) 已提交中断恢复：MOVING 且 committedTurnId === turnId → 预计算的 RESULT / WON / DRAW
      var resumed = engine.resumeCommitted(val.state);
      return {
        ok: true,
        map: map,
        state: resumed.state,
        resumed: resumed.resumed,
        effects: resumed.effects
      };
    }

    /** 读取并恢复 mapId 的存档。失败时保留原存档（不删除、不覆盖、不切图）。 */
    function load(mapId, o) {
      o = o || {};
      var read = readStored(mapId);
      if (read.raw === null) {
        return { ok: false, error: 'NO_SAVE', reason: '地图 ' + mapId + ' 没有已保存的存档', hasSave: false };
      }
      var parsed;
      try {
        parsed = JSON.parse(read.raw);
      } catch (e) {
        return { ok: false, error: 'SAVE_CORRUPT', reason: '存档不是合法 JSON，原记录已保留未改动：' + (e && e.message ? e.message : e), savePreserved: true };
      }
      var snap = parsed;
      if (isObj(parsed) && parsed.format === SAVE_FORMAT && isObj(parsed.snapshot)) snap = parsed.snapshot;
      // 快照里的 mapId 必须与读取的地图键一致；不一致时拒绝（不静默切图）
      if (snap && snap.mapId !== mapId) {
        return { ok: false, error: 'MAP_ID_MISMATCH', reason: '存档属于地图 ' + snap.mapId + '，不是 ' + mapId, requiredMapId: snap.mapId, requiredRevision: snap.mapRevision, savePreserved: true };
      }
      if (o.expectMapId !== undefined && snap && snap.mapId !== o.expectMapId) {
        return { ok: false, error: 'MAP_ID_MISMATCH', reason: '存档属于地图 ' + snap.mapId + '，不是 ' + o.expectMapId, requiredMapId: snap.mapId, requiredRevision: snap.mapRevision, savePreserved: true };
      }
      var res = restoreSnapshot(snap, o);
      if (!res.ok) { res.source = read.source; return res; }
      res.source = read.source;
      res.snapshot = snap;
      return res;
    }

    /** 保存局面（写前校验；校验失败不覆盖旧存档）。 */
    function save(state, map) {
      if (!isObj(state)) return { ok: false, error: 'BAD_STATE', reason: 'save: state 必须是对象' };
      var m = map;
      if (!m) {
        var mr = resolveMap(state.mapId, state.mapRevision);
        if (!mr.ok) return { ok: false, error: mr.error, reason: mr.reason, requiredMapId: mr.requiredMapId, requiredRevision: mr.requiredRevision };
        m = mr.map;
      }
      if (state.mapId !== m.mapId || state.mapRevision !== m.revision) {
        return { ok: false, error: 'MAP_MISMATCH', reason: '局面地图 ' + state.mapId + '@' + state.mapRevision + ' 与提供的地图 ' + m.mapId + '@' + m.revision + ' 不一致' };
      }
      var snap = toSnapshot(state);
      var val = validateSnapshot(snap, m, { allowReview: allowReview });
      if (!val.ok) {
        return { ok: false, error: 'SNAPSHOT_INVALID', reason: '拒绝保存不一致的局面：' + val.errors.map(function (x) { return x.message; }).join('; '), errors: val.errors };
      }
      if (state.phase === PHASES.SETUP) {
        // 设置阶段无需保存；清理该地图旧存档（明确重开时）
        remove(state.mapId);
        return { ok: true, key: keyFor(state.mapId), snapshot: snap, cleared: true };
      }
      var text = JSON.stringify({ format: SAVE_FORMAT, snapshot: snap });
      var w = writeStored(state.mapId, text);
      return { ok: true, key: keyFor(state.mapId), snapshot: snap, storage: w.storage, warning: w.warning };
    }

    function remove(mapId) {
      var key = keyFor(mapId);
      if (storage) { try { storage.removeItem(key); } catch (e) { /* ignore */ } }
      try { memory.removeItem(key); } catch (e2) { /* ignore */ }
    }

    function hasSave(mapId) {
      var read = readStored(mapId);
      return read.raw !== null;
    }

    function listSavedMapIds() {
      // 从主存储与内存镜像中收集已知 mapId
      var ids = [];
      var seen = {};
      function consider(raw) {
        if (!raw) return;
        try {
          var p = JSON.parse(raw);
          var snap = (isObj(p) && p.format === SAVE_FORMAT) ? p.snapshot : p;
          if (snap && typeof snap.mapId === 'string' && !seen[snap.mapId]) { seen[snap.mapId] = true; ids.push(snap.mapId); }
        } catch (e) { /* skip corrupt */ }
      }
      if (storage && typeof storage.listKeys === 'function') {
        storage.listKeys().forEach(function (k) { if (k.indexOf(prefix) === 0) consider(storage.getItem(k)); });
      }
      if (storage && storage.kind === 'localStorage') {
        try {
          var ls = root.localStorage;
          if (ls && typeof ls.length === 'number') {
            for (var i = 0; i < ls.length; i++) {
              var k = ls.key(i);
              if (k && k.indexOf(prefix) === 0) consider(ls.getItem(k));
            }
          }
        } catch (e3) { /* ignore */ }
      }
      memory.listKeys().forEach(function (k) { if (k.indexOf(prefix) === 0) consider(memory.getItem(k)); });
      return ids;
    }

    /** 执行动作并在成功后自动保存（失败无副作用、不写存档）。 */
    function apply(state, action, ctx) {
      var res = engine.reduce(state, action, ctx);
      if (!res.ok) {
        return { ok: false, error: res.error, reason: res.reason, saved: false };
      }
      var saved = { ok: true };
      try {
        saved = save(res.state, ctx && ctx.map);
      } catch (e) {
        saved = { ok: false, error: 'SAVE_FAILED', reason: String(e && e.message ? e.message : e) };
      }
      res.saved = saved.ok ? { ok: true, storage: saved.storage || null, warning: saved.warning || null } : { ok: false, error: saved.error, reason: saved.reason };
      res.savePoint = savePointOf(action);
      return res;
    }

    /** 导出为 JSON 字符串（含 format 包装）。导出前校验。 */
    function exportSave(state, map) {
      var m = map;
      if (!m) {
        var mr = resolveMap(state.mapId, state.mapRevision);
        if (!mr.ok) return { ok: false, error: mr.error, reason: mr.reason };
        m = mr.map;
      }
      var snap = toSnapshot(state);
      var val = validateSnapshot(snap, m, { allowReview: allowReview });
      if (!val.ok) {
        return { ok: false, error: 'SNAPSHOT_INVALID', reason: '导出前校验失败：' + val.errors.map(function (x) { return x.message; }).join('; '), errors: val.errors };
      }
      return { ok: true, json: JSON.stringify({ format: SAVE_FORMAT, snapshot: snap }) };
    }

    /** 导入 JSON 字符串：只按数据处理（JSON.parse），绝不执行或当 HTML 解析。 */
    function importSave(jsonText, o) {
      if (typeof jsonText !== 'string') {
        return { ok: false, error: 'IMPORT_NOT_TEXT', reason: '导入内容必须是 JSON 字符串' };
      }
      if (jsonText.length > 2 * 1024 * 1024) {
        return { ok: false, error: 'IMPORT_TOO_LARGE', reason: '导入内容过大（上限 2 MB）' };
      }
      var parsed;
      try {
        parsed = JSON.parse(jsonText);
      } catch (e) {
        return { ok: false, error: 'IMPORT_NOT_JSON', reason: '导入内容不是合法 JSON：' + (e && e.message ? e.message : e) };
      }
      var snap = parsed;
      if (isObj(parsed) && parsed.format !== undefined) {
        if (parsed.format !== SAVE_FORMAT) {
          return { ok: false, error: 'IMPORT_BAD_FORMAT', reason: '不支持的存档格式 ' + JSON.stringify(parsed.format) };
        }
        snap = parsed.snapshot;
      }
      return restoreSnapshot(snap, o);
    }

    return {
      storageKind: storageKind,
      keyFor: keyFor,
      save: save,
      load: load,
      restoreSnapshot: restoreSnapshot,
      remove: remove,
      hasSave: hasSave,
      readRaw: function (mapId) { return readStored(mapId).raw; },
      listSavedMapIds: listSavedMapIds,
      apply: apply,
      exportSave: exportSave,
      importSave: importSave,
      lastSaveInfo: function () { return clone(lastSave); }
    };
  }

  /** 动作对应的保存点标签（日志/诊断用）。 */
  function savePointOf(action) {
    var t = action && action.type;
    switch (t) {
      case engine.ACTIONS.START_GAME: return 'start';
      case engine.ACTIONS.ROLL_DICE: return 'roll';
      case engine.ACTIONS.CHOOSE_COLOR: return 'go';
      case engine.ACTIONS.PICK_COLOR: return 'plan';
      case engine.ACTIONS.UNDO: return 'plan-undo';
      case engine.ACTIONS.CLEAR: return 'plan-clear';
      case engine.ACTIONS.DEPART: return 'depart';
      case engine.ACTIONS.PASS: return 'pass';
      case engine.ACTIONS.FINISH_ANIMATION: return 'finish';
      case engine.ACTIONS.SKIP: return 'skip';
      case engine.ACTIONS.NEXT_PLAYER: return 'handoff';
      case engine.ACTIONS.NEW_GAME: return 'new-game';
      default: return 'action';
    }
  }

  return {
    RULES_VERSION: RULES_VERSION,
    SNAPSHOT_SCHEMA_VERSION: SNAPSHOT_SCHEMA_VERSION,
    KEY_PREFIX: KEY_PREFIX,
    SAVE_FORMAT: SAVE_FORMAT,
    createMemoryStorage: createMemoryStorage,
    detectLocalStorage: detectLocalStorage,
    createSession: createSession,
    validateSnapshot: validateSnapshot,
    toSnapshot: toSnapshot,
    savePointOf: savePointOf
  };
});
