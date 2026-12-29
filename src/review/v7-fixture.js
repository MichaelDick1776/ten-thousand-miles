/*
 * MyFirstJourney v1.2 — V7 固定复测局夹具与“复盘/Review”模式 (T02 review / 05-Acceptance 固定复测输入)
 *
 * 生产版规则与组件不出现调试注入或固定赢家；本模块只在评审/测试环境加载，
 * 通过 review 选项（fixed offers / fixed tickets / fixed dice）创建独立于正式开局的复测局面。
 * 正式开局仍走 START_GAME + rng。
 *
 * V7 参数（四人，家庭公开 A）:
 *   小雨 北京 4 分（个人终点 重庆），爸爸 南京 6 分，妈妈 济南 3 分，小满 南京 5 分
 *   小雨票夹 红 2 蓝 2 黄 1 紫 1 绿 1；卡槽 西安 2 / 成都 4 / 武汉 3；补位南京 2。
 *   仅小雨一回合；其他三人只作示例，不据此推断他们的开局手票。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module !== null && !!module.exports;
  var mfj = root.MFJ = root.MFJ || {};
  var api;
  if (isNode) {
    api = factory(root, require('../rules/engine.js'), require('../version.js'), require('../rules/random.js'));
    module.exports = api;
  } else {
    api = factory(root, mfj.engine, mfj.version, mfj.random);
    mfj.review = api;
  }
})(typeof self !== 'undefined' ? self : (typeof global !== 'undefined' ? global : this), function (root, engine, version, random) {
  'use strict';

  var V7_FIXTURE_MAP_ID = 'V7-partial';
  var V7_FIXTURE_REVISION = 'v7-1';

  // V7 夹具（城市 ID 对应 05-V7-Cases.json 与 06-Map-Notes.md 的城市编号）
  var V7_FIXTURE = {
    fixtureId: 'V7',
    description: 'V7 单回合复测局：9 城 11 边，仅小雨一回合',
    mapId: V7_FIXTURE_MAP_ID,
    mapRevision: V7_FIXTURE_REVISION,
    ticketOrder: ['red', 'blue', 'yellow', 'purple', 'green'],
    players: [
      { name: '小雨', seat: 1, cityId: 'C01', goalCityId: 'C06', points: 4, tickets: [2, 2, 1, 1, 1] },
      { name: '爸爸', seat: 2, cityId: 'C10', goalCityId: null, points: 6 },
      { name: '妈妈', seat: 3, cityId: 'C23', goalCityId: null, points: 3 },
      { name: '小满', seat: 4, cityId: 'C10', goalCityId: null, points: 5 }
    ],
    offers: ['C07', 'C05', 'C11'],
    nextCard: 'C10',
    cases: {
      Q10: { pick: ['blue', 'red', 'blue', 'green'], path: ['C01', 'C25', 'C07', 'C06', 'C05'], tickets: [1, 0, 1, 1, 0], score: 8, offers: ['C07', 'C10', 'C11'] },
      Q11: { pick: ['blue', 'yellow', 'purple', 'blue', 'green'], path: ['C01', 'C25', 'C24', 'C07', 'C06', 'C05'], tickets: [2, 0, 0, 0, 0], score: 8, offers: ['C07', 'C10', 'C11'] },
      Q12: { pick: ['blue', 'red'], path: ['C01', 'C25', 'C07'], tickets: [1, 1, 1, 1, 1], score: 6, offers: ['C10', 'C05', 'C11'] }
    }
  };

  /**
   * 创建 V7 复盘局面（phase = PLAN，小雨的回合，骰面/GO 已结算，手票按夹具注入）。
   * opts: { gameId?, mode? (默认 'A'), turnId?, revision? }
   * 注意：该局面“未掷骰”（turn.roll = null），只允许规划/出发/停留；若要测试掷骰请用正式开局。
   */
  function createV7ReviewState(map, opts) {
    opts = opts || {};
    if (!map || map.mapId !== V7_FIXTURE.mapId) {
      throw new Error('V7 复盘需要地图 ' + V7_FIXTURE.mapId + '（' + V7_FIXTURE.mapRevision + '），实际 ' + (map ? map.mapId + '@' + map.revision : '未提供'));
    }
    if (map.revision !== V7_FIXTURE.mapRevision) {
      throw new Error('V7 复盘地图版本不匹配：需要 ' + V7_FIXTURE.mapRevision + '，实际 ' + map.revision);
    }
    var players = V7_FIXTURE.players.map(function (p) {
      var tickets = p.tickets ? p.tickets.slice() : [0, 0, 0, 0, 0];
      var earned = [];
      var totalFromCards = 0;
      // 夹具中的分数是“已获悬赏累计分”。用 earnedCardIds 表达：给每人预置等价分值的已领卡，
      // 其他玩家不在公开卡槽/牌堆里的分数用 initialPoints 仅作夹具基线（见 docs）。
      var initialPoints = typeof p.points === 'number' ? p.points : 0;
      return {
        id: 'p' + p.seat,
        name: p.name,
        seat: p.seat,
        cityId: p.cityId,
        goalCityId: p.goalCityId,
        tickets: tickets,
        earnedCardIds: earned,
        initialPoints: initialPoints
      };
    });
    // 悬赏卡守恒：V7 夹具 9 城里，槽位 西安/成都/武汉，补充牌堆 = 南京 2 分（夹具“下一张”）。
    // 仅测试/复盘局面；牌堆只放补位南京，保证 Q10/Q12“只补第二槽一次”。
    var deck = opts.deck ? opts.deck.slice() : [V7_FIXTURE.nextCard];
    return {
      schemaVersion: version.SNAPSHOT_SCHEMA_VERSION || 1,
      rulesVersion: version.RULES_VERSION || '1.2',
      mapId: map.mapId,
      mapRevision: map.revision,
      gameId: opts.gameId || 'v7-review-1',
      turnId: opts.turnId !== undefined ? opts.turnId : 0,
      revision: opts.revision || 0,
      phase: engine.PHASES.PLAN,
      mode: opts.mode === 'B' ? 'B' : 'A',
      activeIndex: 0,
      review: true,
      players: players,
      offers: V7_FIXTURE.offers.slice(),
      deck: deck,
      turn: {
        startCityId: 'C01',
        roll: null, // 夹具手票为注入值，不是掷骰所得
        goSelections: [],
        planColors: [],
        confirmedPath: ['C01'],
        committedTurnId: null,
        outcomePhase: null
      },
      winner: null,
      lastSettlement: null
    };
  }

  /**
   * 用给定手票调用。仅测试/复盘模式使用。正式规则不提供固定世界状态入口。
   */
  function reviewWithTicketsAndOffers(map, patch) {
    var s = createV7ReviewState(map, patch);
    if (patch && Array.isArray(patch.offers)) s.offers = patch.offers.slice();
    if (patch && Array.isArray(patch.deck)) s.deck = patch.deck.slice();
    if (patch && Array.isArray(patch.tickets)) s.players[s.activeIndex].tickets = patch.tickets.slice();
    if (patch && patch.points !== undefined) s.players[s.activeIndex].initialPoints = patch.points;
    if (patch && patch.goalCityId) s.players[s.activeIndex].goalCityId = patch.goalCityId;
    if (patch && patch.cityId) s.players[s.activeIndex].cityId = patch.cityId;
    if (patch && typeof patch.mode === 'string') s.mode = patch.mode;
    return s;
  }

  /** 固定的洗牌/发牌结果工厂（仅测试）：按给定顺序返回 rng。 */
  function fixedRng(opts) {
    return random.createRng(opts);
  }

  return {
    V7_FIXTURE: V7_FIXTURE,
    createV7ReviewState: createV7ReviewState,
    reviewWithTicketsAndOffers: reviewWithTicketsAndOffers,
    fixedRng: fixedRng
  };
});
