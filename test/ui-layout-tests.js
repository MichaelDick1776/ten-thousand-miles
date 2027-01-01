/*
 * MyFirstJourney v1.2 — 布局回归测试（第 3 小批）
 * 运行: node test/ui-layout-tests.js
 *   A. 纯 Node：CSS 源码与构建产物中的昵称栏防溢出规则（minmax(0,1fr) + .name-field min-width:0）
 *   B. 浏览器 DOM 级（本机 headless Chrome + CDP 设备指标模拟；无 npm 依赖；MFJ_SKIP_CHROME=1 可跳过）
 *      注意：B 是「浏览器模拟」，不是真机测试；真机 iPad / Mac 未验证（见末尾未验证说明）。
 * 覆盖：
 *   1. 视口 1440x900 DPR1、1180x820 DPR2、1024x768 DPR2（iPad 横）、768x1024 DPR2（iPad 竖）、
 *      2560x1440 DPR2（2K）、3840x2160 DPR2（4K）× 2/3/4 人：
 *      - 开局设置页（新开、无续局卡）：昵称格在卡片内、等宽、不越界、控件在卡片内、无横向滚动
 *      - 开局设置页（带续局卡）：同上且续局卡出现
 *      - 局内初始（ROLL）：玩家栏座位卡、卡片细节文字、回合区子项、悬赏卡、地图工具均在舞台内
 *      - 局内中段（已掷骰并点一张可用票：进入 PLAN 显示票序 chip；骰面无可用票时为 BLOCKED）：同上
 *      每个检查项同时确认舞台设备档位（M/H/P）、DPR、人数与视口一致。
 */
'use strict';

var path = require('path');
var fs = require('fs');
var ROOT = path.join(__dirname, '..');
var build = require(path.join(ROOT, 'tools/build.js'));
var passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name); console.log('      ' + (e && e.message ? e.message : e)); if (process.env.STACK) console.log(e.stack); }
}
function assertTrue(cond, msg) { if (!cond) throw new Error(msg); }
function eq(actual, expected, msg) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(msg + '：期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual));
}

console.log('== A. CSS 源码与产物（Node）');

test('A1 style.css：.name-inputs 2/3/4 列均为 minmax(0,1fr)，.name-field 含 min-width:0', function () {
  var css = fs.readFileSync(path.join(ROOT, 'src/ui/style.css'), 'utf8');
  assertTrue(/\.name-inputs\{[^}]*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/.test(css), '.name-inputs 4 列应为 repeat(4,minmax(0,1fr))');
  assertTrue(/\.name-inputs\.n2\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/.test(css), '.name-inputs.n2 应为 repeat(2,minmax(0,1fr))');
  assertTrue(/\.name-inputs\.n3\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/.test(css), '.name-inputs.n3 应为 repeat(3,minmax(0,1fr))');
  assertTrue(/\.name-field\{[^}]*min-width:0/.test(css), '.name-field 应含 min-width:0');
  assertTrue(!/\.name-inputs(\.n[234])?\{[^}]*grid-template-columns:repeat\([234],1fr\)/.test(css), '不得残留无 minmax(0,1fr) 的旧列定义');
});

test('A2 构建产物：正式包/评审包/PWA 内联样式均含修复规则', function () {
  var files = [build.OUT.releaseDir, build.OUT.reviewDir, path.join(build.OUT.pwaDir, 'index.html')];
  files.forEach(function (f) {
    var html = fs.readFileSync(f, 'utf8');
    ['repeat(4,minmax(0,1fr))', 'repeat(3,minmax(0,1fr))', 'repeat(2,minmax(0,1fr))', '.name-field{display:flex;align-items:center;gap:6px;min-width:0;'].forEach(function (tok) {
      assertTrue(html.indexOf(tok) !== -1, path.relative(ROOT, f) + ' 缺少 ' + tok);
    });
  });
});

test('A3 GO 选色面板：挂在地图右下角（不整舞台居中），无 aria-modal，收起为窄条', function () {
  var app = fs.readFileSync(path.join(ROOT, 'src/ui/app.js'), 'utf8');
  var css = fs.readFileSync(path.join(ROOT, 'src/ui/style.css'), 'utf8');
  assertTrue(app.indexOf('h += renderGoPanel(v, pv);') !== -1, 'GO 面板应在地图区（renderMap）内渲染');
  assertTrue(app.indexOf('aria-modal="true" aria-label="GO 选色"') === -1, 'GO 面板不应保留 aria-modal 遮罩语义');
  assertTrue(app.indexOf('data-action="go-collapse"') !== -1 && app.indexOf('data-action="go-expand"') !== -1, 'GO 面板应提供收起/展开动作');
  assertTrue(/\.map-area \.go-card\{position:absolute;right:20px;bottom:66px;/.test(css), '.go-card 应为地图区右下角定位的面板');
  assertTrue(css.indexOf('top:48%') === -1, '不得残留整舞台居中的旧定位（top:48%）');
  assertTrue(/\.map-area \.go-strip\{[^}]*height:42px/.test(css), '收起后应有 42px 高的窄条 .map-area .go-strip');
});

test('A4 SVG 纹理 mfjTexture 视觉层已删除（源码与三个产物均无引用），省级多边形底图保留', function () {
  var app = fs.readFileSync(path.join(ROOT, 'src/ui/app.js'), 'utf8');
  assertTrue(app.indexOf('mfjTexture') === -1, 'app.js 不应再引用 mfjTexture');
  [build.OUT.releaseDir, build.OUT.reviewDir, path.join(build.OUT.pwaDir, 'index.html')].forEach(function (f) {
    assertTrue(fs.readFileSync(f, 'utf8').indexOf('mfjTexture') === -1, path.relative(ROOT, f) + ' 不应含 mfjTexture');
  });
  assertTrue(app.indexOf('backdrop-layer') !== -1, '省级多边形底图（backdrop-layer）应保留');
});

// ───────────── B. 浏览器 DOM 级（headless Chrome 设备模拟） ─────────────

console.log('\n== B. 浏览器 DOM 级（headless Chrome 设备模拟；非真机）');

var cdp = require(path.join(ROOT, 'test/support/cdp.js'));
var CHROME = process.env.MFJ_CHROME && fs.existsSync(process.env.MFJ_CHROME) ? process.env.MFJ_CHROME : cdp.findChrome();
var skipChrome = process.env.MFJ_SKIP_CHROME === '1' || !CHROME;

function problemsOf(m, spec, count, kind) {
  var bad = [];
  var isSetup = m.mode === 'setup';
  if (!m.viewportOK) bad.push('舞台超出视口');
  if (m.stageDevice !== spec.device) bad.push('设备档位=' + m.stageDevice + '（期望 ' + spec.device + '）');
  if (m.dpr !== spec.dpr) bad.push('DPR=' + m.dpr + '（期望 ' + spec.dpr + '）');
  if (m.count !== count) bad.push('座位数=' + m.count + '（期望 ' + count + '）');
  if (isSetup) {
    if (m.over && m.over.length) bad.push('昵称格越界 ' + JSON.stringify(m.over));
    if (m.controlsOutside && m.controlsOutside.length) bad.push('控件越界 ' + JSON.stringify(m.controlsOutside));
    if (m.setupOverflowX || m.cardOverflowX) bad.push('出现横向滚动');
    if (!(typeof m.widestDiff === 'number' && m.widestDiff <= 0.5)) bad.push('昵称格不等宽（最大差 ' + m.widestDiff + ' CSS px）');
    if ((kind === 'resumed') !== !!m.resume) bad.push('续局卡状态不符 resume=' + m.resume);
  } else {
    if (m.over && m.over.length) bad.push('玩家栏座位卡越界 ' + JSON.stringify(m.over));
    if (m.detailOutside && m.detailOutside.length) bad.push('座位卡细节越界 ' + JSON.stringify(m.detailOutside));
    if (m.playersOverflowX) bad.push('玩家栏横向溢出');
    if (m.dockChildrenOutside && m.dockChildrenOutside.length) bad.push('回合区子项越界 ' + JSON.stringify(m.dockChildrenOutside));
    if (m.dockOverflowX || m.dockOverflowY) bad.push('回合区溢出 ' + JSON.stringify(m.dockScroll));
    if (m.offersOutside && m.offersOutside.length) bad.push('悬赏卡越界 ' + JSON.stringify(m.offersOutside));
    if (m.mapToolsOutside && m.mapToolsOutside.length) bad.push('地图工具/说明越界 ' + JSON.stringify(m.mapToolsOutside));
    if (m.mainOverflowX || m.mainOverflowY) bad.push('主列溢出');
    if (m.resume) bad.push('局内不应出现续局卡');
  }
  return bad;
}

function checkDomResult(data) {
  assertTrue(data && !data.__err, 'CDP 驱动异常: ' + (data && data.__err));
  assertTrue(data.simulatedOnly === true && data.realDeviceVerified === false, '结果须标明仅为浏览器模拟');
  eq(data.viewports.length, 6, '视口数量');
  var total = 0, problems = [];
  data.viewports.forEach(function (v) {
    var spec = v.spec;
    eq(v.counts.length, 3, spec.label + ' 人数档位数');
    v.counts.forEach(function (c) {
      var checks = [
        ['initial', c.initial, '设置页（新开）'],
        ['game', c.game, '局内初始'],
        ['gameMid', c.gameMid, '局内中段（票序）'],
        ['resumed', c.resumed, '设置页（带续局卡）']
      ];
      checks.forEach(function (it) {
        var kind = it[0], m = it[1], label = it[2];
        total++;
        assertTrue(!!m, spec.label + ' ' + c.count + ' 人 ' + label + ' 无测量结果');
        if (kind === 'game') assertTrue(m.phase === 'ROLL' && !m.modal, spec.label + ' ' + c.count + ' 人 局内初始应为 ROLL 且无弹层，实际 ' + m.phase + '/' + m.modal);
        // 局内中段：随机骰面可能一张票都用不上（BLOCKED，无票序 chip）；允许 PLAN 或 BLOCKED，但不得有弹层
        if (kind === 'gameMid') assertTrue((m.phase === 'PLAN' || m.phase === 'BLOCKED') && !m.modal, spec.label + ' ' + c.count + ' 人 局内中段应为 PLAN/BLOCKED 且无弹层，实际 ' + m.phase + '/' + m.modal);
        var bad = problemsOf(m, spec, c.count, kind);
        if (bad.length) problems.push(spec.label + ' ' + c.count + ' 人 ' + label + '：' + bad.join('；'));
      });
    });
  });
  if (problems.length) throw new Error('共 ' + problems.length + ' 处布局问题：\n      - ' + problems.slice(0, 20).join('\n      - '));
  eq(total, 72, '检查状态总数（6 视口 × 3 人数 × 4 状态）');
}

function runDomTests() {
  if (skipChrome) {
    console.log('SKIP  Chrome 不可用或 MFJ_SKIP_CHROME=1，跳过浏览器 DOM 级布局回归测试（真机 iPad/Mac 仍未验证）');
    return Promise.resolve();
  }
  var ok = build.check();
  if (!ok) {
    failed++;
    console.log('FAIL  dist 产物与源码不一致：请先运行 node tools/build.js');
    return Promise.resolve();
  }
  var cp = require('child_process');
  var script = path.join(__dirname, 'support', 'layout-cdp.js');
  return new Promise(function (resolve) {
    var done = false;
    function finish() { if (done) return; done = true; resolve(); }
    var child;
    try {
      child = cp.spawn(process.execPath, [script, build.OUT.releaseSingle], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      failed++;
      console.log('FAIL  DOM 级布局回归（启动 CDP 驱动失败）: ' + (e && e.message ? e.message : e));
      finish();
      return;
    }
    var stdout = '', stderr = '';
    child.stdout.on('data', function (d) { stdout += d.toString('utf8'); });
    child.stderr.on('data', function (d) { stderr += d.toString('utf8'); });
    child.on('error', function (e) {
      failed++;
      console.log('FAIL  DOM 级布局回归（CDP 驱动错误）: ' + (e && e.message ? e.message : e));
      finish();
    });
    child.on('close', function () {
      var line = String(stdout).trim().split('\n').pop();
      var data = null;
      try { data = JSON.parse(line); } catch (e) { /* fallthrough */ }
      test('DOM 浏览器级（模拟）：6 视口 × 2/3/4 人 × 开局设置（新开/带续局卡）/局内初始/局内中段 共 72 状态不溢出、不截断', function () {
        if (!data) throw new Error('CDP 驱动输出解析失败: stdout=' + String(stdout).slice(-300) + ' stderr=' + String(stderr).slice(-300));
        if (data.__skip) throw new Error('Chrome 不可用（__skip）');
        checkDomResult(data);
      });
      finish();
    });
  });
}

runDomTests().then(function () {
  console.log('');
  console.log('未验证（真机）：iPad（横/竖）、Mac Safari/Chrome 真机渲染未测，以上仅为 headless Chrome 设备指标模拟结果。');
  console.log('UI layout tests: PASS ' + passed + '  FAIL ' + failed);
  if (failed > 0) process.exit(1);
});
