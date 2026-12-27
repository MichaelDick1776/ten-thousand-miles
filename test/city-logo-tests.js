#!/usr/bin/env node
/*
 * MyFirstJourney v1.2 — 城市 Logo 资源接入测试（纯 Node，无浏览器，Node 9 兼容）
 *   node test/city-logo-tests.js
 * 检查：
 *   - 资源目录 src/assets/city-logos：65 个 city-Cxx.svg、fallback-map-pin.svg、manifest.json 齐全，清单引用的文件都存在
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

test('资源齐全：manifest 65 条（city-C01..C65）+ fallback + 清单引用文件全部存在', function () {
  assert.strictEqual(manifest.assets.length, 65);
  for (var i = 1; i <= 65; i++) {
    var id = 'city-C' + (i < 10 ? '0' : '') + i;
    var hit = manifest.assets.filter(function (a) { return a.artId === id; });
    assert.strictEqual(hit.length, 1, id + ' 在清单中应恰好一条');
    assert.ok(fs.existsSync(path.join(LOGO_DIR, hit[0].file)), '缺文件 ' + hit[0].file);
  }
  assert.ok(fs.existsSync(path.join(LOGO_DIR, manifest.fallback.file)), '缺 fallback 图标');
  assert.strictEqual(manifest.fallback.file, 'fallback-map-pin.svg');
});

test('SVG 无外部引用：无 href/url 指向网络，无 script / foreignObject / 外链图片', function () {
  var files = fs.readdirSync(LOGO_DIR).filter(function (f) { return /\.svg$/.test(f); });
  assert.strictEqual(files.length, 66);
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
  assert.ok(/^data:image\/svg\+xml;base64,/.test(c01.href), 'C01 为内联 data URL');
  var c65 = logos.resolve('city-C65');
  assert.ok(c65 && c65.cityId === 'C65' && c65.name === '台北', 'C65 应可识别');
  assert.ok(logos.known('city-C65'), 'known(C65)');
  assert.strictEqual(logos.resolve('city-C66'), null, '未知 artId 应为 null');
  assert.strictEqual(logos.resolve(''), null, '空 artId 应为 null');
  assert.strictEqual(logos.resolve(undefined), null, 'undefined 应为 null');
  assert.strictEqual(logos.ids().length, 65, 'ids 数量');
  var fb = logos.fallback();
  assert.ok(fb && fb.file === 'fallback-map-pin.svg' && /^data:image\/svg\+xml;base64,/.test(fb.href), 'fallback 为内联图标');
});

test('内联载荷与源文件一致（base64 解码后逐字相同）', function () {
  var p = build.logoPayload('release');
  p.assets.forEach(function (a) {
    var b64 = a.href.replace(/^data:image\/svg\+xml;base64,/, '');
    assert.strictEqual(Buffer.from(b64, 'base64').toString('utf8'), read(path.join(LOGO_DIR, a.file)), a.artId + ' 内容不一致');
  });
});

test('PWA 载荷使用相对地址（随 SW 预缓存），不内联 SVG', function () {
  var p = build.logoPayload('pwa');
  assert.strictEqual(p.assets[0].href, 'assets/city-logos/city-C01.svg');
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
  assert.ok(meta.artifacts.cityLogos && meta.artifacts.cityLogos.count === 65, 'build-manifest 记录 Logo 数量');
});

test('界面代码：城市占位不再使用 charAt(0) 首字或 glyph；地图包含 C65 台北（artId city-C65）', function () {
  var app = read(path.join(ROOT, 'src', 'ui', 'app.js'));
  assert.ok(app.indexOf('charAt(0)') === -1, 'app.js 仍含 charAt(0)');
  assert.ok(app.indexOf('.glyph') === -1, 'app.js 仍读取 glyph');
  var cn64 = JSON.parse(read(path.join(ROOT, 'src', 'content', 'packs', 'cn64.json')));
  var ids = cn64.cities.map(function (c) { return c.artId; });
  assert.ok(ids.indexOf('city-C65') !== -1, 'CN64 应包含 city-C65');
  assert.ok(ids.indexOf('city-C66') !== -1 && ids.indexOf('city-C67') !== -1, 'CN64 应包含 city-C66 香港、city-C67 澳门（7D1；Logo 未交付时走回退图标）');
  assert.strictEqual(cn64.cities.length, 67, 'CN64 城市数组为 67');
});

console.log('\nRESULT: PASS ' + passed + ' / FAIL ' + failed);
process.exit(failed ? 1 : 0);
