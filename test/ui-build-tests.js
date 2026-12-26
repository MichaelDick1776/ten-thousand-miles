#!/usr/bin/env node
/*
 * MyFirstJourney v1.2 — 构建产物与浏览器冒烟测试（Node 9 兼容）
 *   node test/ui-build-tests.js
 * 检查：
 *   - 构建产物存在（dist/review、dist/release、dist/release-pwa、单文件 HTML）
 *   - 正式包不包含测试地图/注入/评审工具标记；评审包包含
 *   - 单文件 HTML 无外链、无 fetch/XHR/eval；脚本与样式全部内联
 *   - PWA 资源齐全、manifest 合法、图标为有效 PNG、SW 预缓存列表与文件一致
 *   - 若本机 Chrome 可用：headless 打开 file:// 正式包与评审包做 DOM 冒烟（可用 MFJ_SKIP_CHROME=1 跳过）
 */
'use strict';

var fs = require('fs');
var path = require('path');
var os = require('os');
var cp = require('child_process');

var ROOT = path.join(__dirname, '..');
var DIST = path.join(ROOT, 'dist');
var build = require(path.join(ROOT, 'tools', 'build.js'));

var passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name); console.log('      ' + (e && e.message ? e.message : e)); }
}
function read(p) { return fs.readFileSync(p, 'utf8'); }

// 先构建（覆盖已有 dist，保证测试的是当前源码）
var meta = build.build();

group('构建产物');
function group(n) { console.log('\n== ' + n); }

test('产物路径齐全：review/release 单文件 + 目录 + PWA', function () {
  [build.OUT.reviewDir, build.OUT.reviewSingle, build.OUT.releaseDir, build.OUT.releaseSingle,
    path.join(build.OUT.pwaDir, 'index.html'), path.join(build.OUT.pwaDir, 'manifest.webmanifest'),
    path.join(build.OUT.pwaDir, 'sw.js'), path.join(build.OUT.pwaDir, 'icon-192.png'), path.join(build.OUT.pwaDir, 'icon-512.png'),
    path.join(DIST, 'build-manifest.json')].forEach(function (p) {
    if (!fs.existsSync(p)) throw new Error('缺少产物 ' + p);
  });
  if (read(build.OUT.reviewDir) !== read(build.OUT.reviewSingle)) throw new Error('review 单文件与目录版不一致');
  if (read(build.OUT.releaseDir) !== read(build.OUT.releaseSingle)) throw new Error('release 单文件与目录版不一致');
  var relHtml = read(build.OUT.releaseDir), pwaHtml = read(path.join(build.OUT.pwaDir, 'index.html'));
  // PWA index 与 release 为同一正式内容，仅多 manifest / apple-touch-icon / SW 注册与 MFJ_PWA 标记
  if (pwaHtml.indexOf('rel="manifest"') === -1 || pwaHtml.indexOf('serviceWorker') === -1) throw new Error('PWA index 缺 manifest/SW');
  if (pwaHtml.indexOf('MFJ_BUILD_REVIEW = false') === -1) throw new Error('PWA index 必须为非评审构建');
  ['QA-harbor', 'V7-partial', 'rvDice', 'review-tools'].forEach(function (tok) { if (pwaHtml.indexOf(tok) !== -1) throw new Error('PWA index 含测试标记 ' + tok); });
  if (relHtml.length < 200000) throw new Error('release 过小');
});

test('构建标识：版本/构建号/规则版本写入 HTML 与 meta', function () {
  var v = require(path.join(ROOT, 'src/version.js'));
  var rel = read(build.OUT.releaseDir), rev = read(build.OUT.reviewDir);
  if (rel.indexOf(v.BUILD) === -1) throw new Error('release 缺构建号');
  if (rel.indexOf('window.MFJ_BUILD_REVIEW = false') === -1) throw new Error('release 缺 MFJ_BUILD_REVIEW=false');
  if (rev.indexOf('window.MFJ_BUILD_REVIEW = true') === -1) throw new Error('review 缺 MFJ_BUILD_REVIEW=true');
  if (rel.indexOf(v.VERSION) === -1 || rev.indexOf(v.VERSION) === -1) throw new Error('缺版本号');
  if (meta.buildId !== v.BUILD) throw new Error('manifest buildId 不符');
});

group('评审包 vs 正式包隔离（Q56）');

test('正式包不含测试地图数据、注入入口、评审工具', function () {
  var rel = read(build.OUT.releaseDir);
  ['QA-harbor', 'V7-partial', 'harbor-replay', 'v7-fixture', 'rvDice', 'rvTickets', 'fixedRngFactory',
    'applyFixedTickets', 'MFJ_REVIEW_TOOLS', 'review-tools', 'V7_FIXTURE', 'V7_DECK', 'plugin-panel', 'plugin-btn', '测试图', '评审工具'].forEach(function (tok) {
    if (rel.indexOf(tok) !== -1) throw new Error('正式包出现禁用标记: ' + tok);
  });
  if (rel.indexOf('"mapId":"CN64"') === -1 && rel.indexOf('"mapId": "CN64"') === -1) throw new Error('正式包缺 CN64 数据');
  if (rel.indexOf('"mapId":"QA-harbor"') !== -1 || rel.indexOf('"mapId":"V7-partial"') !== -1) throw new Error('正式包含测试地图数据');
  // 正式包内联的可发卡地点应为 63 个（仅 CN64）；不含 V7 夹具专用的 C25→C07 固定布局不成立？C25/C07 是 CN64 真实城市，改用结构检查：
  // 正式包应只有 1 个 rawPacks 注入
  var packsCount = (rel.match(/window\.MFJ_RAW_PACKS\["/g) || []).length;
  if (packsCount !== 1) throw new Error('正式包 rawPacks 注入数量应为 1，实际 ' + packsCount);
});

test('评审包包含测试地图、V7 夹具与注入入口', function () {
  var rev = read(build.OUT.reviewDir);
  ['QA-harbor', 'V7-partial', 'rvDice', 'rvTickets', 'fixedRngFactory', 'applyFixedTickets', 'MFJ_REVIEW_TOOLS', 'plugin-panel', '评审工具', '载入 V7 复盘夹具'].forEach(function (tok) {
    if (rev.indexOf(tok) === -1) throw new Error('评审包缺少: ' + tok);
  });
  var packsCount = (rev.match(/window\.MFJ_RAW_PACKS\["/g) || []).length;
  if (packsCount !== 3) throw new Error('评审包 rawPacks 注入数量应为 3，实际 ' + packsCount);
  // 评审包不内联 frames/ 参考图
  if (/frames\/[MHP]-\d\d\.svg/.test(rev)) throw new Error('评审包不应引用 V8 frames');
});

test('单文件 HTML 无外链、无 fetch/XHR/eval，脚本与样式全部内联', function () {
  [build.OUT.releaseDir, build.OUT.reviewDir].forEach(function (p) {
    var s = read(p);
    if (/https?:\/\//.test(s)) throw new Error(path.basename(p) + ' 含远程 URL: ' + /https?:\/\/[^\s"'<)]+/.exec(s)[0]);
    ['fetch(', 'XMLHttpRequest', 'new Function(', 'eval(', 'import(', '@import', 'url(http'].forEach(function (tok) {
      if (s.indexOf(tok) !== -1) throw new Error(path.basename(p) + ' 含 ' + tok);
    });
    if (/<script[^>]+src=/.test(s)) throw new Error(path.basename(p) + ' 含外部脚本');
    if (/<link[^>]+stylesheet/.test(s)) throw new Error(path.basename(p) + ' 含外部样式');
    if (/<img[^>]+src="http/.test(s)) throw new Error(path.basename(p) + ' 含远程图片');
    // 内联样式 + 脚本
    if ((s.match(/<style>/g) || []).length !== 1) throw new Error(path.basename(p) + ' 应内联 1 份 <style>');
    if ((s.match(/<script>/g) || []).length < 8) throw new Error(path.basename(p) + ' 内联脚本数量异常');
    // 所有内联 script 不含 </script 字面量（已被 safeScript 处理）
    var scripts = s.split('<script>').slice(1);
    scripts.forEach(function (chunk, i) {
      var body = chunk.split('</script>')[0];
      if (body.length < 10) throw new Error('空脚本 ' + i);
    });
  });
});

group('PWA（iPad 同源 HTTPS 离线安装）');

test('manifest：名称/开始地址/图标/主题色', function () {
  var m = JSON.parse(read(path.join(build.OUT.pwaDir, 'manifest.webmanifest')));
  if (m.name.indexOf('山河之旅') === -1) throw new Error('manifest name');
  if (m.display !== 'standalone') throw new Error('display');
  if (m.start_url !== './index.html') throw new Error('start_url');
  if (!Array.isArray(m.icons) || m.icons.length !== 2) throw new Error('icons');
  m.icons.forEach(function (ic) { if (!fs.existsSync(path.join(build.OUT.pwaDir, ic.src))) throw new Error('缺图标 ' + ic.src); });
  if (m.icons.some(function (ic) { return /https?:/.test(ic.src); })) throw new Error('图标不得为远程地址');
});

test('sw.js：版本化 cache 名 + 预缓存全部 5 个本地资源；无远程 URL', function () {
  var sw = read(path.join(build.OUT.pwaDir, 'sw.js'));
  if (!/var CACHE = "mfj-1\.2\.0-[0-9a-f]{10}"/.test(sw)) throw new Error('缓存名不是版本化的: ' + (/var CACHE = [^;]+/.exec(sw) || [''])[0]);
  if (/https?:\/\//.test(sw)) throw new Error('sw 含远程 URL');
  var m = /var ASSETS = (\[[^\]]+\])/.exec(sw);
  if (!m) throw new Error('sw 缺 ASSETS');
  var assets = JSON.parse(m[1]);
  var expect = ['./index.html', './manifest.webmanifest', './sw.js', './icon-192.png', './icon-512.png'];
  expect.forEach(function (a) { if (assets.indexOf(a) === -1) throw new Error('ASSETS 缺 ' + a); });
  expect.forEach(function (a) { if (!fs.existsSync(path.join(build.OUT.pwaDir, a.replace('./', '')))) throw new Error('缺文件 ' + a); });
  ['install', 'activate', 'fetch', 'caches.open', 'cache.addAll', 'skipWaiting', 'clients.claim'].forEach(function (tok) {
    if (sw.indexOf(tok) === -1) throw new Error('sw 缺 ' + tok);
  });
  var idx = read(path.join(build.OUT.pwaDir, 'index.html'));
  if (idx.indexOf('manifest.webmanifest') === -1) throw new Error('index 缺 manifest 链接');
  if (idx.indexOf('serviceWorker.register("sw.js")') === -1) throw new Error('index 缺 SW 注册');
  if (idx.indexOf('已可离线使用') === -1) throw new Error('index 缺“已可离线使用”提示');
  // 版本化缓存名与 build-manifest 记录一致
  var bm = JSON.parse(read(path.join(DIST, 'build-manifest.json')));
  if (sw.indexOf(bm.artifacts.pwa.cache) === -1) throw new Error('sw 缓存名与 build-manifest 不一致');
  // 两次构建缓存名稳定（内容相同 → 名字相同，资源变动 → 名字变化）
  var m2 = build.build();
  if (m2.artifacts.pwa.cache !== bm.artifacts.pwa.cache) throw new Error('相同源码两次构建缓存名不一致');
});

test('PNG 图标：合法 PNG 签名、尺寸 192/512、RGBA', function () {
  [['icon-192.png', 192], ['icon-512.png', 512]].forEach(function (pair) {
    var b = fs.readFileSync(path.join(build.OUT.pwaDir, pair[0]));
    var sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    for (var i = 0; i < 8; i++) if (b[i] !== sig[i]) throw new Error(pair[0] + ' PNG 签名错误');
    var w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    if (w !== pair[1] || h !== pair[1]) throw new Error(pair[0] + ' 尺寸 ' + w + 'x' + h);
    if (b[24] !== 8 || b[25] !== 6) throw new Error(pair[0] + ' 应为 8-bit RGBA');
  });
});

group('Chrome headless 冒烟（file://）');

var CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(function (p) { return fs.existsSync(p); })[0];
var skipChrome = process.env.MFJ_SKIP_CHROME === '1' || !CHROME;

function chromeDump(filePath, size) {
  var prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mfj-prof-'));
  try {
    return cp.execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + prof,
      '--window-size=' + (size || '1440,900'), '--virtual-time-budget=4000', '--dump-dom', 'file://' + filePath],
      { encoding: 'utf8', timeout: 45000, maxBuffer: 30 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } finally {
    try { fs.readdirSync(prof).forEach(function (f) { try { fs.unlinkSync(path.join(prof, f)); } catch (e) {} }); fs.rmdirSync(prof); } catch (e) { /* ignore */ }
  }
}

if (skipChrome) {
  console.log('SKIP  Chrome 不可用或 MFJ_SKIP_CHROME=1，跳过浏览器冒烟');
} else {
  test('正式包 file:// 打开：设置页渲染、无评审工具、标题正确', function () {
    var dom = chromeDump(build.OUT.releaseDir);
    var body = dom.slice(dom.indexOf('<body>'));
    if (body.indexOf('id="setupScreen"') === -1) throw new Error('未渲染设置页');
    if (body.indexOf('开始旅行') === -1) throw new Error('缺“开始旅行”按钮');
    if (body.indexOf('评审工具') !== -1 || body.indexOf('rvDice') !== -1 || body.indexOf('plugin-panel') !== -1) throw new Error('正式包出现评审入口');
    if (body.indexOf('版本 v1.2.0') === -1) throw new Error('设置页未显示版本');
    if (!/<title>山河之旅/.test(dom)) throw new Error('标题异常');
    // 无“已可离线使用”提示显示的脚本错误迹象
    if (/DRIVER_ERROR|Uncaught/.test(body)) throw new Error('页面脚本错误');
  });

  test('评审包 file:// 打开：设置页 + 评审工具面板（默认折叠）', function () {
    var dom = chromeDump(build.OUT.reviewDir);
    var body = dom.slice(dom.indexOf('<body>'));
    if (body.indexOf('id="rvDice"') === -1) throw new Error('评审面板未渲染');
    if (!/<details class="plugin-panel" id="pluginPanel"/.test(body)) throw new Error('评审面板应为折叠 details');
    if (body.indexOf('载入 V7 复盘夹具') === -1) throw new Error('缺 V7 夹具按钮');
    if (body.indexOf('QA-harbor') === -1) throw new Error('缺 QA-harbor 地图条目');
    if (body.indexOf('rvDice') !== -1 && body.indexOf('value=""') === -1 && body.indexOf('id="rvDice"') === -1) throw new Error('unreachable');
  });

  test('评审包驱动：固定骰面+手票开新局 → 掷骰 → 排票 → 出发 → 跳过 → 结算 → 下一位（DOM 级）', function () {
    var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfj-smoke-'));
    var driver = '<pre id="driverLog" style="position:fixed;left:-9999px">pending</pre>\n<script>\n' +
      "window.addEventListener('load', function () { setTimeout(function () {\n" +
      "  var log = []; try {\n" +
      "    var app = window.MFJ_APP; function q(s){ return document.querySelector(s); } function act(n){ var el=q('[data-action=\"'+n+'\"]'); if(!el) throw new Error('no action '+n); el.click(); } function reveal(){ if(app.view.diceRoll && !app.view.diceRoll.revealed){ var sk=q('[data-action=\"skip-dice\"]'); if(sk) sk.click(); else MFJ_UI.handleAction('skip-dice'); } }\n" +
      "    q('[data-rv=\"use-map:V7-partial\"]').click();\n" +
      "    document.getElementById('rvDice').value='blue,red'; document.getElementById('rvTickets').value='2,2,1,1,1';\n" +
      "    document.getElementById('rvDeck').value='C07 C05 C11 C10 C25 C06 C23 C24'; document.getElementById('rvGoals').value='C10 C06 C05 C11';\n" +
      "    act('start-game'); log.push(['start', app.view.state && app.view.state.phase, document.querySelectorAll('#mapSvg .marker').length, document.querySelectorAll('#mapSvg .dot-layer .city-dot').length, document.querySelector('#mapSvg .city-label[data-city=C01]') ? 1 : 0]);\n" +
      "    act('roll'); reveal(); log.push(['roll', app.view.state.phase, app.view.publicView.hand.tickets.join(',')]);\n" +
      "    act('pick:red'); log.push(['wrong', app.view.message]);\n" +
      "    act('pick:blue'); act('pick:red'); log.push(['plan', app.view.publicView.route.path.join('>')]);\n" +
      "    act('depart'); log.push(['moving', app.view.state.phase, app.frameOf()]);\n" +
      "    act('skip'); log.push(['result', app.view.state.phase, app.view.modal, app.view.toast && app.view.toast.text, app.view.state.offers.join(',')]);\n" +
      "    act('next'); log.push(['handoff', app.view.state.activeIndex, app.view.modal]);\n" +
      "    act('handoff-ready'); log.push(['ready', app.view.state.activeIndex, app.view.state.turnId]);\n" +
      "    document.getElementById('driverLog').textContent = JSON.stringify(log); document.title='DRIVER_DONE';\n" +
      "  } catch (e) { document.getElementById('driverLog').textContent = JSON.stringify({error:String(e&&e.stack||e), log: log}); document.title='DRIVER_ERROR:'+e.message; }\n" +
      "}, 300); });\n</script>\n";
    var page = path.join(tmp, 'smoke.html');
    fs.writeFileSync(page, read(build.OUT.reviewDir).replace('</body>', driver + '</body>'));
    try {
      var dom = chromeDump(page);
      var m = /<pre id="driverLog"[^>]*>([\s\S]*?)<\/pre>/.exec(dom);
      if (!m) throw new Error('驱动日志缺失');
      var text = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      var log = JSON.parse(text);
      if (log && log.error) throw new Error('驱动异常: ' + log.error);
      var by = {}; log.forEach(function (e) { by[e[0]] = e; });
      // 新局：4 枚棋子、9 个城市点（V7 9 城）；全局档只显示优先标签（起点 C01 必显示）
      if (by.start[1] !== 'ROLL' || by.start[2] !== 4 || by.start[3] !== 9 || by.start[4] !== 1) throw new Error('start 异常 ' + JSON.stringify(by.start));
      if (by.roll[1] !== 'PLAN' || by.roll[2] !== '3,3,1,1,1') throw new Error('roll 异常 ' + JSON.stringify(by.roll));
      if (!/接不上北京/.test(by.wrong[1])) throw new Error('错色提示异常 ' + JSON.stringify(by.wrong));
      if (by.plan[1] !== 'C01>C25>C07') throw new Error('路线异常 ' + JSON.stringify(by.plan));
      if (by.moving[1] !== 'MOVING' || by.moving[2] !== '20') throw new Error('moving 异常 ' + JSON.stringify(by.moving));
      if (by.result[1] !== 'RESULT' || by.result[2] !== 'arrival' || !/抵达西安！悬赏 ＋2 分/.test(by.result[3]) || by.result[4] !== 'C10,C05,C11') throw new Error('result 异常 ' + JSON.stringify(by.result));
      if (by.handoff[1] !== 1 || by.handoff[2] !== 'handoff') throw new Error('handoff 异常');
      if (by.ready[1] !== 1 || by.ready[2] !== 1) throw new Error('ready 异常');
    } finally {
      try { fs.unlinkSync(page); fs.rmdirSync(tmp); } catch (e) { /* ignore */ }
    }
  });

  // ── 以下为收尾回归：评审工具固定骰面序列 / 覆盖确认 / 减少动态效果 ──

  function runDriver(htmlFile, driverBody, opts) {
    opts = opts || {};
    var prof = opts.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'mfj-prof-'));
    var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfj-smoke-'));
    var wrapper = '<pre id="driverLog" style="position:fixed;left:-9999px">pending</pre>\n<script>\n' +
      "window.addEventListener('load', function () { setTimeout(function () {\n" +
      "  var log = []; try {\n" + driverBody + "\n" +
      "  } catch (e) { log.push(['__error__', String(e && e.stack || e)]); }\n" +
      "  document.getElementById('driverLog').textContent = JSON.stringify(log);\n" +
      "}, 300); });\n</script>\n";
    var page = path.join(tmp, 'smoke.html');
    fs.writeFileSync(page, read(htmlFile).replace('</body>', wrapper + '</body>'));
    try {
      var dom = cp.execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + prof,
        '--window-size=' + (opts.size || '1440,900'), '--virtual-time-budget=' + (opts.budget || 4000), '--dump-dom', 'file://' + page],
        { encoding: 'utf8', timeout: 45000, maxBuffer: 30 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      var m = /<pre id="driverLog"[^>]*>([\s\S]*?)<\/pre>/.exec(dom);
      if (!m) throw new Error('驱动日志缺失');
      var text = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      var log = JSON.parse(text);
      var err = null;
      log.forEach(function (e) { if (e[0] === '__error__') err = e[1]; });
      if (err) throw new Error('驱动异常: ' + err);
      var by = {}; log.forEach(function (e) { by[e[0]] = e; });
      return { log: log, by: by };
    } finally {
      try { fs.unlinkSync(page); fs.rmdirSync(tmp); } catch (e) { /* ignore */ }
      if (!opts.profile) { try { fs.readdirSync(prof).forEach(function (f) { try { fs.unlinkSync(path.join(prof, f)); } catch (e) {} }); fs.rmdirSync(prof); } catch (e) {} }
    }
  }

  test('评审工具：固定骰面按回合序列取用 —— QA-harbor 晴港 Q47 全程回放（DOM 级）', function () {
    var driver = [
      "var app = window.MFJ_APP;",
      "function q(s){ return document.querySelector(s); }",
      "function act(n){ var el=q('[data-action=\"'+n+'\"]'); if(!el) throw new Error('no action '+n); el.click(); }",
      "function reveal(){ if(app.view.diceRoll && !app.view.diceRoll.revealed){ var sk=q('[data-action=\"skip-dice\"]'); if(sk) sk.click(); else MFJ_UI.handleAction('skip-dice'); } }",
      "function slots(){ return app.view.publicView.offers.map(function(o){ return o?o.cityId:'null'; }).join(','); }",
      "function pos(){ return app.view.publicView.players.map(function(p){ return p.name+'@'+p.cityId+':'+p.points; }).join(' ; '); }",
      "function setIn(id,v){ var el=document.getElementById(id); el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); }",
      "var panel=q('#pluginPanel'); if(panel) panel.open=true;",
      "var useBtn=[].slice.call(document.querySelectorAll('[data-rv]')).filter(function(el){ return el.getAttribute('data-rv')==='use-map:QA-harbor'; })[0];",
      "if(!useBtn) throw new Error('no QA-harbor use button'); useBtn.click();",
      "setIn('rvDice','blue,yellow; purple,purple; red,green; purple,purple; blue,yellow');",
      "setIn('rvDeck','park books C01 stage clock'); setIn('rvGoals','C01 stage');",
      "app.setSetup({ count: 2, names: ['小雨','爸爸'], mode: 'A' }); MFJ_UI.render();",
      "panel=q('#pluginPanel'); if(panel) panel.open=true;",
      "act('start-game');",
      "log.push(['S', app.view.mapId, slots(), pos(), app.view.publicView.hand.total]);",
      "act('roll'); reveal(); log.push(['R1', app.view.state.phase, app.view.publicView.hand.tickets.join('')]);",
      "act('pick:blue'); act('depart'); act('skip'); log.push(['T1', app.view.state.phase, slots(), pos()]);",
      "act('next'); act('handoff-ready');",
      "act('roll'); reveal(); log.push(['R2', app.view.state.phase, app.view.publicView.hand.tickets.join('')]);",
      "act('stop'); log.push(['T2', app.view.state.phase, app.view.modal, slots(), pos()]);",
      "var hr=q('[data-action=\"handoff-ready\"]'); if(hr) hr.click();",
      "act('roll'); reveal(); log.push(['R3', app.view.state.phase, app.view.publicView.hand.tickets.join('')]);",
      "act('pick:red'); act('depart'); act('skip'); log.push(['T3', slots(), pos()]);",
      "act('next'); act('handoff-ready');",
      "act('roll'); reveal(); log.push(['R4', app.view.state.phase, app.view.publicView.hand.tickets.join('')]);",
      "act('stop'); log.push(['T4', app.view.state.phase, app.view.modal, slots(), pos()]);",
      "hr=q('[data-action=\"handoff-ready\"]'); if(hr) hr.click();",
      "act('roll'); reveal(); log.push(['R5', app.view.state.phase, app.view.publicView.hand.tickets.join('')]);",
      "act('pick:blue'); act('depart'); act('skip');",
      "log.push(['T5', app.view.state.phase, slots(), pos(), app.view.modal, app.view.toast && app.view.toast.text, app.view.publicView.winner && app.view.publicView.winner.seat, app.view.publicView.hand.tickets.join('')]);"
    ].join('\n');
    var r = runDriver(build.OUT.reviewDir, driver);
    var by = r.by;
    if (by.S[1] !== 'QA-harbor' || by.S[2] !== 'park,books,C01' || by.S[4] !== 0) throw new Error('开局异常 ' + JSON.stringify(by.S));
    if (by.R1[1] !== 'PLAN' || by.R1[2] !== '01100') throw new Error('回合1 骰面异常 ' + JSON.stringify(by.R1));
    if (by.T1[1] !== 'RESULT' || by.T1[2] !== 'stage,books,C01' || !/小雨@park:3/.test(by.T1[3])) throw new Error('回合1 结算异常 ' + JSON.stringify(by.T1));
    if (by.R2[1] !== 'BLOCKED' || by.R2[2] !== '00020') throw new Error('回合2 骰面异常 ' + JSON.stringify(by.R2));
    if (by.T2[1] !== 'ROLL' || by.T2[2] !== 'handoff' || !/小雨@park:3/.test(by.T2[4]) || !/爸爸@pier:0/.test(by.T2[4])) throw new Error('回合2 停留异常 ' + JSON.stringify(by.T2));
    if (by.R3[1] !== 'PLAN' || by.R3[2] !== '10101') throw new Error('回合3 骰面异常 ' + JSON.stringify(by.R3));
    if (by.T3[1] !== 'stage,clock,C01' || !/小雨@books:6/.test(by.T3[2])) throw new Error('回合3 结算异常 ' + JSON.stringify(by.T3));
    if (by.R4[1] !== 'BLOCKED' || by.R4[2] !== '00040') throw new Error('回合4 骰面异常 ' + JSON.stringify(by.R4));
    if (by.T4[1] !== 'ROLL' || by.T4[2] !== 'handoff' || !/爸爸@pier:0/.test(by.T4[4])) throw new Error('回合4 停留异常 ' + JSON.stringify(by.T4));
    if (by.R5[1] !== 'PLAN' || by.R5[2] !== '01201') throw new Error('回合5 骰面异常 ' + JSON.stringify(by.R5));
    if (by.T5[1] !== 'WON' || by.T5[2] !== 'stage,clock,null' || !/小雨@C01:10/.test(by.T5[3]) || by.T5[6] !== 1) throw new Error('回合5 胜利异常 ' + JSON.stringify(by.T5));
  });

  test('评审工具：parseDiceGroups / 数字段校验（纯函数）', function () {
    var html = read(build.OUT.reviewDir);
    // 通过 runDriver 在页面内直接调用插件导出函数，避免依赖 Node 解析浏览器脚本
    var r = runDriver(build.OUT.reviewDir, [
      "var T = window.MFJ_REVIEW_TOOLS;",
      "log.push(['g1', JSON.stringify(T.parseDiceGroups('blue,yellow; purple,purple; 红,绿'))]);",
      "log.push(['g2', JSON.stringify(T.parseDiceGroups('red,GO'))]);",
      "log.push(['g3', T.parseDiceGroups('red') === null, T.parseDiceGroups('red,blue,green') === null, T.parseDiceGroups('红,紫\\n蓝,黄') !== null]);"
    ].join('\n'));
    if (r.by.g1[1] !== '[["blue","yellow"],["purple","purple"],["red","green"]]') throw new Error('多组解析异常 ' + r.by.g1[1]);
    if (r.by.g2[1] !== '[["red","GO"]]') throw new Error('单组解析异常 ' + r.by.g2[1]);
    if (r.by.g3[1] !== true || r.by.g3[2] !== true || r.by.g3[3] !== true) throw new Error('校验异常 ' + JSON.stringify(r.by.g3));
    if (html.indexOf('parseDiceGroups') === -1) throw new Error('评审包缺少 parseDiceGroups');
    if (read(build.OUT.releaseDir).indexOf('parseDiceGroups') !== -1) throw new Error('正式包含评审解析函数');
  });

  test('新局覆盖旧局先弹确认：取消保留上一局，确认才开新局（DOM 级，同浏览器档案两次打开）', function () {
    var prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mfj-prof-'));
    try {
      var first = runDriver(build.OUT.reviewDir, [
        "var app = window.MFJ_APP;",
        "function act(n){ var el=document.querySelector('[data-action=\"'+n+'\"]'); if(!el) throw new Error('no action '+n); el.click(); }",
        "act('start-game'); log.push(['started', app.view.screen, app.view.state && app.view.state.phase]);"
      ].join('\n'), { profile: prof });
      if (first.by.started[1] !== 'game' || first.by.started[2] !== 'ROLL') throw new Error('首次开局异常 ' + JSON.stringify(first.by.started));
      var second = runDriver(build.OUT.reviewDir, [
        "var app = window.MFJ_APP;",
        "function q(s){ return document.querySelector(s); } function act(n){ var el=q('[data-action=\"'+n+'\"]'); if(!el) throw new Error('no action '+n); el.click(); }",
        "log.push(['setup', !!q('#setupScreen'), !!q('#resumeBox'), !!q('#overwriteLayer')]);",
        "act('start-game'); log.push(['afterStart', !!q('#overwriteLayer'), app.view.screen, app.view.state && app.view.state.phase]);",
        "var c=q('[data-action=\"overwrite-cancel\"]'); log.push(['confirmBtn', !!c]); if(c) c.click();",
        "log.push(['afterCancel', !!q('#overwriteLayer'), app.view.screen, !!q('#resumeBox')]);",
        "act('start-game'); var ok=q('[data-action=\"overwrite-confirm\"]'); log.push(['confirm2', !!ok]); if(ok) ok.click();",
        "log.push(['afterConfirm', app.view.screen, app.view.state && app.view.state.phase]);"
      ].join('\n'), { profile: prof });
      var b = second.by;
      if (b.setup[1] !== true || b.setup[2] !== true || b.setup[3] !== false) throw new Error('重开设置页异常 ' + JSON.stringify(b.setup));
      if (b.afterStart[1] !== true || b.afterStart[2] !== 'setup') throw new Error('未弹覆盖确认 ' + JSON.stringify(b.afterStart));
      if (b.confirmBtn[1] !== true) throw new Error('缺“继续上一局”按钮');
      if (b.afterCancel[1] !== false || b.afterCancel[2] !== 'setup' || b.afterCancel[3] !== true) throw new Error('取消后状态异常 ' + JSON.stringify(b.afterCancel));
      if (b.confirm2[1] !== true) throw new Error('第二次未弹确认');
      if (b.afterConfirm[1] !== 'game' || b.afterConfirm[2] !== 'ROLL') throw new Error('确认后未开新局 ' + JSON.stringify(b.afterConfirm));
      // 正式包也应具备覆盖确认（非评审专属）
      if (read(build.OUT.releaseDir).indexOf('overwrite-confirm') === -1) throw new Error('正式包缺少覆盖确认');
    } finally {
      try { fs.readdirSync(prof).forEach(function (f) { try { fs.unlinkSync(path.join(prof, f)); } catch (e) {} }); fs.rmdirSync(prof); } catch (e) { /* ignore */ }
    }
  });

  test('减少动态效果（prefers-reduced-motion）：出发后直接到结算，跳过动画入口不再需要（DOM 级）', function () {
    var driver = [
      "var app = window.MFJ_APP;",
      "function q(s){ return document.querySelector(s); } function act(n){ var el=q('[data-action=\"'+n+'\"]'); if(!el) throw new Error('no action '+n); el.click(); }",
      "function reveal(){ if(app.view.diceRoll && !app.view.diceRoll.revealed){ var sk=q('[data-action=\"skip-dice\"]'); if(sk) sk.click(); else MFJ_UI.handleAction('skip-dice'); } }",
      "var useBtn=[].slice.call(document.querySelectorAll('[data-rv]')).filter(function(el){ return el.getAttribute('data-rv')==='use-map:V7-partial'; })[0]; useBtn.click();",
      "var panel=q('#pluginPanel'); if(panel) panel.open=true;",
      "function setIn(id,v){ var el=document.getElementById(id); el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); }",
      "setIn('rvDice','blue,red'); setIn('rvDeck','C07 C05 C11 C10 C25 C06 C23 C24'); setIn('rvGoals','C10 C06 C05 C11');",
      "app.setSetup({ count: 2, names: ['小雨','爸爸'], mode: 'A' }); MFJ_UI.render();",
      "window.matchMedia = function (qy) { return { matches: qy.indexOf('prefers-reduced-motion') !== -1, media: qy, addListener: function(){}, removeListener: function(){} }; };",
      "act('start-game'); act('roll'); reveal(); act('pick:blue');",
      "log.push(['before', app.view.state.phase]);",
      "act('depart');",
      "log.push(['after', app.view.state.phase, app.view.modal, app.view.toast && app.view.toast.text, app.view.state.lastSettlement && app.view.state.lastSettlement.newPoints]);",
      "act('next'); log.push(['next', app.view.state.phase, app.view.state.activeIndex, app.view.modal]);"
    ].join('\n');
    var r = runDriver(build.OUT.reviewDir, driver);
    var b = r.by;
    if (b.before[1] !== 'PLAN') throw new Error('出发前阶段异常 ' + JSON.stringify(b.before));
    // 终点太原(C25)不在公开悬赏里：只到达、不得分（newPoints 仍为 0）
    if (b.after[1] !== 'RESULT' || b.after[2] !== 'arrival' || !/抵达太原/.test(b.after[3]) || b.after[4] !== 0) throw new Error('减少动态效果未直接结算 ' + JSON.stringify(b.after));
    if (b.next[1] !== 'ROLL' || b.next[2] !== 1 || b.next[3] !== 'handoff') throw new Error('下一位交接异常 ' + JSON.stringify(b.next));
  });

  // ── 缺陷 D-1 回归：真实鼠标（CDP Input.dispatchMouseEvent，非 dispatchEvent）单击地图城市 ──
  // 背景：svg.setPointerCapture 会把随后 click 的 target 重定向为 #mapSvg，onMapClick 需回退到 pointerdown 命中。
  test('缺陷 D-1：真实鼠标单击城市标签/圆点打开地理卡（正式包 CN64 + 评审包 QA-harbor 6 城），拖动不误开（CDP 真实输入）', function () {
    var script = path.join(__dirname, 'support', 'map-click-cdp.js');
    var txt = cp.execFileSync(process.execPath, [script, build.OUT.releaseSingle, build.OUT.reviewSingle], { encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    var all;
    try { all = JSON.parse(txt.trim().split('\n').pop()); } catch (e) { throw new Error('CDP 结果解析失败: ' + txt.slice(-400)); }
    if (all.__err) throw new Error('CDP 驱动异常: ' + all.__err);
    if (all.startPhase !== 'ROLL') throw new Error('正式包未进入 ROLL: ' + all.startPhase);
    if (all.releaseC01 !== 'city/C01') throw new Error('正式包鼠标单击北京标签未打开地理卡: ' + all.releaseC01);
    if (!all.releaseDragStartCity.changed || all.releaseDragStartCity.modal !== null) throw new Error('从城市起手拖动异常: ' + JSON.stringify(all.releaseDragStartCity));
    if (all.releaseC01AfterDrag !== 'city/C01') throw new Error('拖动复位后单击异常: ' + all.releaseC01AfterDrag);
    ['pier', 'park', 'books', 'C01', 'stage', 'clock'].forEach(function (id) {
      if (all.harborLabels[id] !== 'city/' + id) throw new Error('QA-harbor 鼠标单击 ' + id + ' 异常: ' + all.harborLabels[id]);
    });
    if (all.harborSpotC01 !== 'city/C01') throw new Error('QA-harbor 圆点单击异常: ' + all.harborSpotC01);
    if (all.touchPark !== 'city/park') throw new Error('触摸 tap 异常: ' + all.touchPark);
    if (all.afterTouchMoveOnly !== null) throw new Error('触摸后仅移动鼠标不应打开城市卡: ' + all.afterTouchMoveOnly);
    if (all.mouseAfterTouch !== 'city/park') throw new Error('触摸后鼠标单击异常: ' + all.mouseAfterTouch);
    if (all.v7C05 !== 'city/C05') throw new Error('V7 夹具单击成都标签异常: ' + all.v7C05);
    if (all.v7AfterClose !== 'null:PLAN:22111') throw new Error('关闭地理卡后规划/手票异常: ' + all.v7AfterClose);
  });
}

console.log('\n========================================');
console.log('UI build tests: PASS ' + passed + '  FAIL ' + failed);
console.log('========================================');
if (failed > 0) process.exit(1);
