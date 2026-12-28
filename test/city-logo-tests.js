#!/usr/bin/env node
/*
 * MyFirstJourney v1.2 — 城市 Logo 资源接入测试（纯 Node，无浏览器，Node 9 兼容）
 *   node test/city-logo-tests.js
 * 检查：
 *   - 资源目录 src/assets/city-logos：66 个 city-Cxx.png（C01–C68，不含已删除的 C46 海东、C58 珠海）、fallback-map-pin.svg、manifest.json 齐全，清单引用的文件都存在；C66/C67 清单条目不含草稿 facts，且草稿事实不进入构建产物
 *   - SVG 无外部引用（无 href/url 指向网络、无 script/foreignObject）
 *   - 登记模块 src/ui/city-logos.js：按 artId 解析；C65 由清单识别（即使地图包尚未接入）；未知 artId 返回 null
 *   - 构建载荷：正式/评审包为内联 base64 data URL，内容与源文件一致；PWA 为相对地址
 *   - PWA：dist/release-pwa/sw.js 预缓存全部城市 Logo 资源与 fallback；缓存名随资源变化
 *   - 界面代码：城市占位不再使用 charAt(0) 首字；CN64 地图包本批不含 C65（不加台北节点）
 */
'use strict';

var fs = require('fs');
var path = require('path');
var assert = require('assert');

var ROOT = path.join(__dirname, '..');
var LOGO_DIR = path.join(ROOT, 'src', 'assets', 'city-logos');
var logos = require(path.join(ROOT, 'src', 'ui', 'city-logos.js'));
var build = require(path.join(ROOT, 'tools', 'build.js'));

var passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name); console.log('      ' + (e && e.message ? e.message : e)); }
}
function read(p) { return fs.readFileSync(p, 'utf8'); }

var manifest = JSON.parse(read(path.join(LOGO_DIR, 'manifest.json')));

test('资源齐全：manifest 66 条（city-C01..C68，不含已删除的 C46 海东、C58 珠海）+ fallback + 清单引用文件全部存在', function () {
  assert.strictEqual(manifest.assets.length, 66);
  for (var i = 1; i <= 67; i++) {
    if (i === 46 || i === 58) continue; // 海东、珠海已删除
    var id = 'city-C' + (i < 10 ? '0' : '') + i;
    var hit = manifest.assets.filter(function (a) { return a.artId === id; });
    assert.strictEqual(hit.length, 1, id + ' 在清单中应恰好一条');
    assert.ok(fs.existsSync(path.join(LOGO_DIR, hit[0].file)), '缺文件 ' + hit[0].file);
  }
  assert.strictEqual(manifest.assets.filter(function (a) { return a.artId === 'city-C58'; }).length, 0, '清单不应含 city-C58');
  assert.ok(!fs.existsSync(path.join(LOGO_DIR, 'city-C58.svg')), '珠海 Logo 应已删除');
  assert.ok(fs.existsSync(path.join(LOGO_DIR, manifest.fallback.file)), '缺 fallback 图标');
  assert.strictEqual(manifest.fallback.file, 'fallback-map-pin.svg');
});

test('SVG 无外部引用：无 href/url 指向网络，无 script / foreignObject / 外链图片（仅兜底图标为 SVG）', function () {
  var files = fs.readdirSync(LOGO_DIR).filter(function (f) { return /\.svg$/.test(f); });
  assert.deepStrictEqual(files, ['fallback-map-pin.svg']);
  files.forEach(function (f) {
    var s = read(path.join(LOGO_DIR, f));
    assert.ok(/^<svg[\s>]/.test(s), f + ' 不是 SVG 根元素');
    assert.ok(!/(href|src)\s*=\s*["']\s*https?:/i.test(s), f + ' 含远程 href/src');
    assert.ok(!/url\(\s*['"]?https?:/i.test(s), f + ' 含远程 url()');
    assert.ok(!/<script|foreignObject|<image/i.test(s), f + ' 含 script/foreignObject/image');
  });
});

test('登记模块：按 artId 解析；C65 由清单识别（地图包未接入）；未知与空值返回 null', function () {
  logos.load(build.logoPayload('review'));
  var c01 = logos.resolve('city-C01');
  assert.ok(c01 && c01.cityId === 'C01' && c01.name === '北京', 'C01 解析');
  assert.ok(/^data:image\/png;base64,/.test(c01.href), 'C01 为内联 PNG data URL');
  var c65 = logos.resolve('city-C65');
  assert.ok(c65 && c65.cityId === 'C65' && c65.name === '台北', 'C65 应可识别');
  assert.ok(logos.known('city-C65'), 'known(C65)');
  var c66 = logos.resolve('city-C66');
  assert.ok(c66 && c66.cityId === 'C66' && c66.name === '香港', 'C66 香港应可识别');
  var c67 = logos.resolve('city-C67');
  assert.ok(c67 && c67.cityId === 'C67' && c67.name === '澳门', 'C67 澳门应可识别');
  assert.strictEqual(logos.resolve('city-C69'), null, '未知 artId 应为 null');
  assert.strictEqual(logos.resolve('city-C58'), null, '珠海 C58 已删除，应无 Logo');
  assert.strictEqual(logos.resolve(''), null, '空 artId 应为 null');
  assert.strictEqual(logos.resolve(undefined), null, 'undefined 应为 null');
  assert.strictEqual(logos.ids().length, 66, 'ids 数量');
  var fb = logos.fallback();
  assert.ok(fb && fb.file === 'fallback-map-pin.svg' && /^data:image\/svg\+xml;base64,/.test(fb.href), 'fallback 为内联图标');
});

test('内联载荷与源文件一致（base64 解码后逐字相同）', function () {
  var p = build.logoPayload('release');
  p.assets.forEach(function (a) {
    var b64 = a.href.replace(/^data:image\/(png|svg\+xml);base64,/, '');
    assert.ok(Buffer.from(b64, 'base64').equals(fs.readFileSync(path.join(LOGO_DIR, a.file))), a.artId + ' 内容不一致');
  });
});

test('PWA 载荷使用相对地址（随 SW 预缓存），不内联 Logo', function () {
  var p = build.logoPayload('pwa');
  assert.strictEqual(p.assets[0].href, 'assets/city-logos/city-C01.png');
  assert.strictEqual(p.fallback.href, 'assets/city-logos/fallback-map-pin.svg');
  p.assets.forEach(function (a) { assert.ok(a.href.indexOf('data:') !== 0, a.artId + ' PWA 不应内联'); });
});

test('PWA 预缓存：构建后 sw.js 的 ASSETS 包含全部城市 Logo、fallback 与清单，文件存在；缓存名为版本化格式', function () {
  var meta = build.build();
  var pwaDir = build.OUT.pwaDir;
  var sw = read(path.join(pwaDir, 'sw.js'));
  var m = /var ASSETS = (\[[^\]]+\])/.exec(sw);
  assert.ok(m, 'sw 缺 ASSETS');
  var assets = JSON.parse(m[1]);
  manifest.assets.forEach(function (a) {
    assert.ok(assets.indexOf('./assets/city-logos/' + a.file) !== -1, 'ASSETS 缺 ' + a.file);
    assert.ok(fs.existsSync(path.join(pwaDir, 'assets', 'city-logos', a.file)), '缺 PWA 文件 ' + a.file);
  });
  assert.ok(assets.indexOf('./assets/city-logos/' + manifest.fallback.file) !== -1, 'ASSETS 缺 fallback');
  assert.ok(assets.indexOf('./assets/city-logos/manifest.json') !== -1, 'ASSETS 缺 manifest.json');
  assert.ok(/var CACHE = "mfj-1\.2\.0-[0-9a-f]{10}"/.test(sw), '缓存名应为版本化');
  assert.ok(meta.artifacts.cityLogos && meta.artifacts.cityLogos.count === 66, 'build-manifest 记录 Logo 数量');
  // 草稿事实不发布：C66/C67 的 facts 不进入 PWA 清单副本，也不进入正式/评审 HTML
  var pwaManifest = JSON.parse(read(path.join(pwaDir, 'assets', 'city-logos', 'manifest.json')));
  ['city-C66', 'city-C67'].forEach(function (id) {
    var e = pwaManifest.assets.filter(function (a) { return a.artId === id; })[0];
    assert.ok(e, 'PWA 清单缺 ' + id);
    assert.ok(!Object.prototype.hasOwnProperty.call(e, 'facts'), id + ' 的草稿 facts 不应进入 PWA 清单');
  });
  ['香港：资料表未收录', '澳门：资料表未收录', '维多利亚港两岸（待核验）', '澳门半岛、南湾水域（待核验）'].forEach(function (s) {
    assert.ok(read(path.join(pwaDir, 'assets', 'city-logos', 'manifest.json')).indexOf(s) === -1, 'PWA 清单含草稿事实：' + s);
    assert.ok(read(path.join(ROOT, 'dist', 'release', 'index.html')).indexOf(s) === -1, '正式包含草稿事实：' + s);
    assert.ok(read(path.join(ROOT, 'dist', 'review', 'index.html')).indexOf(s) === -1, '评审包含草稿事实：' + s);
  });
});

test('界面代码：城市占位不再使用 charAt(0) 首字或 glyph；地图包含 C65 台北（artId city-C65）', function () {
  var app = read(path.join(ROOT, 'src', 'ui', 'app.js'));
  assert.ok(app.indexOf('charAt(0)') === -1, 'app.js 仍含 charAt(0)');
  assert.ok(app.indexOf('.glyph') === -1, 'app.js 仍读取 glyph');
  var cn64 = JSON.parse(read(path.join(ROOT, 'src', 'content', 'packs', 'cn64.json')));
  var ids = cn64.cities.map(function (c) { return c.artId; });
  assert.ok(ids.indexOf('city-C65') !== -1, 'CN64 应包含 city-C65');
  assert.ok(ids.indexOf('city-C66') !== -1 && ids.indexOf('city-C67') !== -1, 'CN64 应包含 city-C66 香港、city-C67 澳门（7D1；Logo 未交付时走回退图标）');
  assert.strictEqual(cn64.cities.length, 66, 'CN64 城市数组为 66（不含 C46、C58）');
});

console.log('\nRESULT: PASS ' + passed + ' / FAIL ' + failed);
process.exit(failed ? 1 : 0);
