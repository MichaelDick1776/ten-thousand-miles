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
      "    var app = window.MFJ_APP; function q(s){ return document.querySelector(s); } function act(n){ var el=q('[data-action=\"'+n+'\"]'); if(!el) throw new Error('no action '+n); el.click(); }\n" +
      "    q('[data-rv=\"use-map:V7-partial\"]').click();\n" +
      "    document.getElementById('rvDice').value='blue,red'; document.getElementById('rvTickets').value='2,2,1,1,1';\n" +
      "    document.getElementById('rvDeck').value='C07 C05 C11 C10 C25 C06 C23 C24'; document.getElementById('rvGoals').value='C10 C06 C05 C11';\n" +
      "    act('start-game'); log.push(['start', app.view.state && app.view.state.phase, document.querySelectorAll('#mapSvg .marker').length, document.querySelectorAll('#mapSvg .city-label').length]);\n" +
      "    act('roll'); log.push(['roll', app.view.state.phase, app.view.publicView.hand.tickets.join(',')]);\n" +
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
      if (by.start[1] !== 'ROLL' || by.start[2] !== 4 || by.start[3] !== 9) throw new Error('start 异常 ' + JSON.stringify(by.start));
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
}

console.log('\n========================================');
console.log('UI build tests: PASS ' + passed + '  FAIL ' + failed);
console.log('========================================');
if (failed > 0) process.exit(1);
