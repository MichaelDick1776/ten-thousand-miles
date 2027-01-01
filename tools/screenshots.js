#!/usr/bin/env node
/*
 * MyFirstJourney v1.2 — 截图脚本（可选开发工具；无外部依赖）
 * 用本机 Chrome headless 把 dist/review/index.html 驱动到指定状态并截图到 docs/screenshots/。
 *   node tools/screenshots.js
 * 若找不到 Chrome 或 headless 不可用，脚本会打印 SKIP 并退出 0（不阻塞构建）。
 */
'use strict';
var fs = require('fs');
var path = require('path');
var os = require('os');
var cp = require('child_process');

var ROOT = path.join(__dirname, '..');
var SRC = path.join(ROOT, 'dist', 'review', 'index.html');
var OUT = path.join(ROOT, 'docs', 'screenshots');
var CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'
];
var chrome = null;
for (var i = 0; i < CHROME_CANDIDATES.length; i++) if (fs.existsSync(CHROME_CANDIDATES[i])) { chrome = CHROME_CANDIDATES[i]; break; }
if (!chrome) { console.log('SKIP screenshots: Chrome not found'); process.exit(0); }
if (!fs.existsSync(SRC)) { console.log('SKIP screenshots: run node tools/build.js first'); process.exit(0); }
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT);

var html = fs.readFileSync(SRC, 'utf8');
var profile = null;
var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mfj-shots-'));

// 场景脚本：返回在页面内执行的 JS 字符串（可访问 window.MFJ_APP / window.MFJ_UI / window.MFJ_REVIEW_TOOLS）
var SCENES = [
  { name: 'M-01-setup', device: 'M', size: [1440, 900], js: "" },
  { name: 'M-01-setup-review-panel', device: 'M', size: [1440, 900], js: "function openPanel(){ var pp = document.getElementById('pluginPanel'); if (pp) pp.open = true; } openPanel(); window.addEventListener('resize', openPanel); window.addEventListener('blur', openPanel);" },
  { name: 'M-04-plan', device: 'M', size: [1440, 900], js: "useV7(); startV7();" },
  { name: 'M-00-selected', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('blue'); app.pickColor('red'); app.pickColor('blue'); app.pickColor('green'); app.setFocusOffer(null); MFJ_UI.render();" },
  { name: 'M-12-hint3', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('blue'); app.pickColor('red'); app.pickColor('blue'); app.setFocusOffer('C05'); app.cycleHint(); app.cycleHint(); app.cycleHint(); MFJ_UI.render();" },
  { name: 'M-15-wrong-color', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('red'); MFJ_UI.render();" },
  { name: 'M-16-hint1', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('blue'); app.pickColor('red'); app.pickColor('blue'); app.setFocusOffer('C05'); app.cycleHint(); MFJ_UI.render();" },
  { name: 'M-05-city', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.openCity('C05'); MFJ_UI.render();" },
  { name: 'M-14-confirm-stop', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('blue'); app.pickColor('red'); app.requestStop(); MFJ_UI.render();" },
  { name: 'M-10-arrival', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('blue'); app.pickColor('red'); app.pickColor('blue'); app.pickColor('green'); app.depart(); app.skipAnimation(); MFJ_UI.render();" },
  { name: 'M-11-handoff', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('blue'); app.pickColor('red'); app.pickColor('blue'); app.pickColor('green'); app.depart(); app.skipAnimation(); app.closeArrival(); MFJ_UI.render();" },
  { name: 'M-13-won', device: 'M', size: [1440, 900], js: "useV7(); winSetup(); app.pickColor('green'); app.depart(); app.skipAnimation(); MFJ_UI.render();" },
  { name: 'M-06-blocked', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); MFJ_UI.render();" },
  { name: 'M-03-go', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); MFJ_UI.render();" },
  { name: 'M-08-reveal', device: 'M', size: [1440, 900], js: "useV7(); startV7('B'); app.openReveal(); MFJ_UI.render();" },
  // M-09：Chrome --screenshot 会在截图前触发 visibilitychange→hidden，应用按规则（切后台立即遮盖）调用 revealRelease。
  // 仅在本截图页面内把 revealRelease 临时置为空实现，以便拍到“按住 2 秒后显露”的静态对照画面；不改动应用源码或构建产物。
  { name: 'M-09-reveal-shown', device: 'M', size: [1440, 900], js: "useV7(); startV7('B'); window.setInterval = function () { return 99999; }; app.openReveal(); app.revealPressStart(); app.view.reveal.startedAt -= 2100; app.revealTick(); app.revealRelease = function () { return { ok: true }; }; MFJ_UI.render();" },
  { name: 'M-20-moving', device: 'M', size: [1440, 900], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('blue'); app.pickColor('red'); app.pickColor('blue'); app.pickColor('green'); app.depart(); app.view.move.elapsed = 300; app.tick(0); MFJ_UI.render();" },
  { name: 'H-04-plan', device: 'H', size: [1180, 820], js: "useV7(); startV7();" },
  { name: 'H-10-arrival', device: 'H', size: [1180, 820], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('blue'); app.pickColor('red'); app.pickColor('blue'); app.pickColor('green'); app.depart(); app.skipAnimation(); MFJ_UI.render();" },
  { name: 'P-04-plan', device: 'P', size: [768, 1024], js: "useV7(); startV7();" },
  { name: 'P-10-arrival', device: 'P', size: [768, 1024], js: "useV7(); startV7(); app.roll({ reveal: true }); app.pickColor('blue'); app.pickColor('red'); app.pickColor('blue'); app.pickColor('green'); app.depart(); app.skipAnimation(); MFJ_UI.render();" },
  { name: 'P-13-won', device: 'P', size: [768, 1024], js: "useV7(); winSetup(); app.pickColor('green'); app.depart(); app.skipAnimation(); MFJ_UI.render();" }
];

function sceneScript(def) {
  // 每个场景独立页面：复用同一套 setup helpers
  return '<script>\n' +
    "(function(){\n" +
    "  var app, T;\n" +
    "  function ready(){\n" +
    "    app = window.MFJ_APP; if(!app || !window.MFJ_REVIEW_TOOLS || !window.MFJ_UI) return false; return true;\n" +
    "  }\n" +
    "  function useV7(){ if(app.view.mapId !== 'V7-partial'){ app.switchMap('V7-partial'); MFJ_UI.render(); } }\n" +
    "  function startV7(mode){\n" +
    "    var pp = document.getElementById('pluginPanel'); if(pp) pp.open = true;\n" +
    "    app.setSetup({count:4, names:['小雨','爸爸','妈妈','小满'], mode: mode || 'A'});\n" +
    "    MFJ_UI.render();\n" +
    "    setIn('rvDice', DICE_FOR_SCENE.join(','));\n" +
    "    setIn('rvTickets', '2,2,1,1,1');\n" +
    "    setIn('rvDeck', 'C07 C05 C11 C10 C25 C06 C23 C24');\n" +
    "    setIn('rvGoals', 'C10 C06 C05 C11');\n" +
    "    document.querySelector('[data-action=\"start-game\"]').click();\n" +
    "  }\n" +
    "  function setIn(id, v){ var el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', {bubbles:true})); }\n" +
    "  function winSetup(){\n" +
    "    T = window.MFJ_REVIEW_TOOLS;\n" +
    "    var st = MFJ.review.createV7ReviewState(app.view.map, {gameId:'shot-won'});\n" +
    "    st.players[0].initialPoints = 6; st.players[0].goalCityId = 'C05';\n" +
    "    st.players[0].cityId = 'C06'; st.turn.startCityId = 'C06'; st.turn.confirmedPath = ['C06'];\n" +
    "    st.offers = ['C05','C07','C11']; st.deck = ['C10']; st.players[0].tickets = [0,0,0,0,1];\n" +
    "    app.adoptState(st, {}); MFJ_UI.render();\n" +
    "  }\n" +
    "  var DICE_FOR_SCENE = " + JSON.stringify(def.dice || ['blue', 'red']) + ";\n" +
    "  var tries = 0;\n" +
    "  function run(){\n" +
    "    if(!ready()){ if(tries++ < 100) return setTimeout(run, 30); return; }\n" +
    "    try { " + def.js + " } catch(e) { document.title = 'SHOT_ERR:' + e.message; }\n" +
    "  }\n" +
    "  if (document.readyState === 'complete') run(); else window.addEventListener('load', run);\n" +
    "})();\n" +
    '</script>';
}

var ok = 0, fail = 0;
SCENES.forEach(function (def) {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mfj-shot-'));
  var dice = def.dice || (def.name === 'M-06-blocked' ? ['green', 'green'] : def.name === 'M-03-go' ? ['GO', 'GO'] : ['blue', 'red']);
  var page = html.replace('</body>', sceneScript({ js: def.js, dice: dice }) + '\n</body>');
  var pagePath = path.join(tmpDir, def.name + '.html');
  fs.writeFileSync(pagePath, page);
  var png = path.join(OUT, def.name + '.png');
  try {
    cp.execFileSync(chrome, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=1',
      '--user-data-dir=' + profile,
      '--window-size=' + def.size[0] + ',' + def.size[1],
      '--virtual-time-budget=2500',
      '--screenshot=' + png,
      'file://' + pagePath
    ], { stdio: 'ignore', timeout: 60000 });
    if (fs.existsSync(png) && fs.statSync(png).size > 5000) { ok++; console.log('shot  ' + path.relative(ROOT, png) + '  ' + fs.statSync(png).size + ' B'); }
    else { fail++; console.log('FAIL  ' + def.name + ' (empty screenshot)'); }
  } catch (e) {
    fail++; console.log('FAIL  ' + def.name + ': ' + (e && e.message ? e.message : e));
  }
  try { cp.execFileSync('rm', ['-rf', profile]); } catch (e) { /* ignore */ }
});
try { fs.readdirSync(tmpDir).forEach(function (f) { fs.unlinkSync(path.join(tmpDir, f)); }); fs.rmdirSync(tmpDir); } catch (e) { /* ignore */ }
console.log('screenshots: ' + ok + ' ok, ' + fail + ' failed');
