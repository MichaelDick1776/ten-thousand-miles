#!/usr/bin/env node
/*
 * MyFirstJourney v1.2 — 构建脚本（Node 9 兼容，无外部依赖）
 *
 *   node tools/build.js            生成全部产物（review / release / release-pwa）
 *   node tools/build.js --check    只校验产物（不重写）；用于测试
 *
 * 产物（同一份源码 + 编译期开关）：
 *   dist/review/index.html              评审包（含 QA-harbor / V7-partial 数据、固定骰面/发牌/手牌注入、复盘夹具、测试地图加载）
 *   dist/山河之旅-评审版.html            评审包单文件（同上，便于直接发给测试）
 *   dist/release/index.html             正式发行包（仅 CN64 数据；无任何测试/注入代码或数据）
 *   dist/山河之旅.html                   正式发行包单文件
 *   dist/release-pwa/                   iPad 同源 HTTPS 离线安装版：index.html + manifest.webmanifest + sw.js + icons + assets/city-logos/
 *
 * 构建注入：window.MFJ_BUILD_REVIEW (true/false)、版本号、构建标识；HTML <title> 与设置页页脚显示。
 * 所有脚本/样式/数据全部内联；不引用远程 url，不内联 frames/ 参考图。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

var ROOT = path.join(__dirname, '..');
var SRC = path.join(ROOT, 'src');
var DIST = path.join(ROOT, 'dist');
var LOGO_DIR = path.join(SRC, 'assets', 'city-logos'); // 城市 Logo 资源（只读源，构建时复制/内联）
var LOGO_URL_BASE = 'assets/city-logos/';          // PWA 中的相对地址（随 SW 预缓存）

var version = require(path.join(SRC, 'version.js'));

// ───────────── 产物命名（交付文档需一致） ─────────────
var OUT = {
  reviewDir: path.join(DIST, 'review', 'index.html'),
  reviewSingle: path.join(DIST, '山河之旅-评审版.html'),
  releaseDir: path.join(DIST, 'release', 'index.html'),
  releaseSingle: path.join(DIST, '山河之旅.html'),
  pwaDir: path.join(DIST, 'release-pwa')
};

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function readJson(rel) { return JSON.parse(read(rel)); }
function ensureDir(dir) { if (!fs.existsSync(dir)) fs.mkdirSync(dir); }
function rmrf(p) { if (!fs.existsSync(p)) return; var st = fs.statSync(p); if (st.isDirectory()) { fs.readdirSync(p).forEach(function (f) { rmrf(path.join(p, f)); }); fs.rmdirSync(p); } else { fs.unlinkSync(p); } }
function sha256(text) { return crypto.createHash('sha256').update(text).digest('hex'); }

// 内联进 <script> 的文本必须避免提前闭合：把 "</script" 转义为 "<\/script"（JSON 内合法）。
function safeScript(text) { return String(text).replace(/<\/script/gi, '<\\/script'); }
function safeJson(obj) { return safeScript(JSON.stringify(obj)); }

// ───────────── 公共脚本清单（两个包共用） ─────────────
var SHARED_SCRIPTS = [
  'src/version.js',
  'src/content/map-loader.js',
  'src/rules/random.js',
  'src/rules/engine.js',
  'src/content/packs.js',
  'src/rules/session.js',
  'src/ui/lod.js',
  'src/ui/city-logos.js',
  'src/ui/route-geometry.js',
  'src/ui/controller.js',
  'src/ui/app.js'
];

// 仅评审包内联（正式包绝不包含这些文件与数据）
var REVIEW_ONLY_SCRIPTS = ['src/review/v7-fixture.js', 'src/ui/review-tools.js'];
var REVIEW_ONLY_PACKS = ['qa-harbor.json', 'v7.json'];
var RELEASE_PACKS = ['cn64.json'];

function scriptTag(rel) {
  var code = read(rel);
  if (/<\/script/i.test(code)) throw new Error(rel + ' 含有 </script 字面量，不能直接内联');
  return '<script>\n/* ===== ' + rel + ' ===== */\n' + code + '\n</script>';
}

function inlineJsonTag(name, data) {
  return '<script>window.MFJ_RAW_PACKS = window.MFJ_RAW_PACKS || {}; window.MFJ_RAW_PACKS[' + safeJson(name) + '] = ' + safeJson(data) + ';</script>';
}

// ───────────── 城市 Logo（离线资源；清单驱动，不写死任何城市） ─────────────

/** 读取 src/assets/city-logos：manifest + 全部城市 Logo（PNG/SVG）+ fallback 图标（只读）。 */
function readLogoSource() {
  var manifest = JSON.parse(fs.readFileSync(path.join(LOGO_DIR, 'manifest.json'), 'utf8'));
  var names = manifest.assets.map(function (a) { return a.file; });
  names.push(manifest.fallback.file);
  names = names.filter(function (f, i) { return names.indexOf(f) === i; });
  var files = names.map(function (f) { return { file: f, buf: fs.readFileSync(path.join(LOGO_DIR, f)) }; });
  files.push({ file: 'manifest.json', buf: fs.readFileSync(path.join(LOGO_DIR, 'manifest.json')) });
  var sha = sha256(files.map(function (f) { return f.file + '\n' + f.buf.toString('base64'); }).join('\u0000'));
  return { manifest: manifest, files: files, sha: sha };
}

/**
 * 运行时载荷 window.MFJ_CITY_LOGOS：artId → href。
 * 正式包 / 评审包：Logo 以 base64 data URL 内联（单文件 HTML 可离线）；PWA：相对地址 assets/city-logos/（随 SW 预缓存）。
 */
function logoPayload(mode, src) {
  src = src || readLogoSource();
  var m = src.manifest;
  var bufs = {};
  src.files.forEach(function (f) { bufs[f.file] = f.buf; });
  function hrefOf(file) {
    if (mode === 'pwa') return LOGO_URL_BASE + file;
    var mime = /\.png$/.test(file) ? 'image/png' : 'image/svg+xml';
    return 'data:' + mime + ';base64,' + bufs[file].toString('base64');
  }
  return {
    schemaVersion: m.schemaVersion,
    designVersion: m.designVersion,
    viewBox: m.canvas.viewBox,
    fallback: { file: m.fallback.file, href: hrefOf(m.fallback.file) },
    assets: m.assets.map(function (a) { return { artId: a.artId, cityId: a.cityId, name: a.name, file: a.file, href: hrefOf(a.file) }; })
  };
}

function buildHtml(mode, opts) {
  opts = opts || {};
  var isReview = mode === 'review'; // pwa 基于正式包：不含任何测试/注入代码
  var buildId = version.BUILD;
  var css = read('src/ui/style.css') + ((mode === 'review') ? '\n' + read('src/ui/plugin.css') : '');
  var title = (mode === 'release' || mode === 'pwa') ? '山河之旅 · 我的第一段旅程' : '山河之旅 v1.2 · 评审版';
  var head = [];
  head.push('<!doctype html>');
  head.push('<html lang="zh-CN">');
  head.push('<head>');
  head.push('<meta charset="utf-8">');
  head.push('<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">');
  head.push('<meta name="format-detection" content="telephone=no">');
  head.push('<meta name="theme-color" content="#1B4545">');
  head.push('<meta name="apple-mobile-web-app-capable" content="yes">');
  head.push('<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">');
  head.push('<meta name="apple-mobile-web-app-title" content="山河之旅">');
  if (mode === 'pwa') { head.push('<link rel="manifest" href="manifest.webmanifest">'); head.push('<link rel="apple-touch-icon" href="icon-192.png">'); }
  head.push('<meta name="mfj-build" content="' + buildId + '">');
  head.push('<title>' + title + '</title>');
  head.push('<style>\n' + css + '\n</style>');
  head.push('</head>');
  head.push('<body>');
  head.push('<div class="stage-wrap" id="stageWrap"><div class="stage" id="stage" data-device="M"><main id="app"><div class="loading" role="status">正在加载本地地图…</div></main></div></div>');
  head.push('<div id="offlineReady" role="status" aria-live="polite" hidden style="position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:#164F46;color:#FFFCF1;font:700 14px/1.4 -apple-system,BlinkMacSystemFont,\'PingFang SC\',sans-serif;padding:10px 18px;border-radius:999px;box-shadow:0 6px 18px rgba(0,0,0,.3);z-index:99">已可离线使用</div>');

  // 构建期常量
  var consts = '<script>window.MFJ_BUILD_REVIEW = ' + (isReview ? 'true' : 'false') + '; window.MFJ_BUILD_ID = ' + safeJson(buildId) + '; window.MFJ_VERSION = ' + safeJson(version.VERSION) + '; window.MFJ_RULES_VERSION = ' + safeJson(version.RULES_VERSION) + ';' + '</script>';
  head.push(consts);

  // 地图数据（编译期内联）
  var packFiles = isReview ? RELEASE_PACKS.concat(REVIEW_ONLY_PACKS) : RELEASE_PACKS;
  var rawPacks = [];
  var manifest = [];
  packFiles.forEach(function (f) {
    var data = readJson('src/content/packs/' + f);
    rawPacks.push({ name: data.mapId, data: data });
    manifest.push({ file: f, mapId: data.mapId, revision: data.revision, testOnly: data.testOnly === true });
  });
  // 评审包：数据放最后内联（确保 review-tools 运行时有 rawPacks）；顺序对 packs.js 的读取无影响
  head.push('<script>window.MFJ = window.MFJ || {}; window.MFJ._build = { mode: ' + safeJson(mode) + ', buildId: ' + safeJson(buildId) + ', version: ' + safeJson(version.VERSION) + ', rulesVersion: ' + safeJson(version.RULES_VERSION) + ' };</script>');
  rawPacks.forEach(function (p) { head.push(inlineJsonTag(p.name, p.data)); });
  var bootPacks = '<script>(function(){var rp=window.MFJ_RAW_PACKS||{};window.MFJ.rawPacks=rp;})();</script>';
  head.push(bootPacks);
  head.push('<script>window.MFJ_CITY_LOGOS = ' + safeJson(logoPayload(mode)) + ';</script>');

  // 公共脚本
  SHARED_SCRIPTS.forEach(function (rel) { head.push(scriptTag(rel)); });
  // 评审专用脚本（仅 isReview）
  if (isReview) REVIEW_ONLY_SCRIPTS.forEach(function (rel) { head.push(scriptTag(rel)); });

  if (mode === 'pwa') {
    head.push('<script>window.MFJ_PWA = true; if ("serviceWorker" in navigator) { window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () {}); }); }</script>');
  }
  head.push('</body>');
  head.push('</html>');
  return {
    html: head.join('\n'),
    manifest: manifest,
    sha: sha256(head.join('\n'))
  };
}

// ───────────── PWA 资源 ─────────────

function pngIcon(size, seedColor) {
  // 生成简洁的纯色 PNG（无外部依赖）。仅用 zlib 写入 valid PNG。
  var zlib = require('zlib');
  var w = size, h = size;
  var raw = Buffer.alloc((w * 4 + 1) * h);
  var bg = [0x1B, 0x45, 0x45], fg = [0xFF, 0xDA, 0x84], dot = [0xBA, 0x43, 0x2B];
  for (var y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (var x = 0; x < w; x++) {
      var o = y * (w * 4 + 1) + 1 + x * 4;
      var c = bg;
      var cx = x - w / 2, cy = y - h / 2;
      var rr = cx * cx + cy * cy;
      // 圆角方底 + 中央圆 + 小圆点（抽象棋子/星）
      if (rr < (w * 0.30) * (w * 0.30)) c = fg;
      if (rr < (w * 0.17) * (w * 0.17)) c = dot;
      if (rr < (w * 0.08) * (w * 0.08)) c = fg;
      raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = 255;
    }
  }
  function chunk(type, data) {
    var len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    var td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    var crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0, 0);
    return Buffer.concat([len, td, crc]);
  }
  function crc32(buf) {
    var c, crc = 0xFFFFFFFF;
    for (var n = 0; n < buf.length; n++) {
      c = (crc ^ buf[n]) & 0xFF;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xFFFFFFFF);
  }
  var sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  var ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  var idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function pwaCacheName(pwaHtml, logoSha) {
  return 'mfj-' + version.VERSION + '-' + sha256(pwaHtml + version.BUILD + logoSha).slice(0, 10);
}

function buildPwa(releaseHtml, releaseSha) {
  var dir = OUT.pwaDir;
  ensureDir(dir);
  var logos = readLogoSource();
  // PWA index 基于正式包内容，但额外加 manifest 链接、apple-touch-icon、SW 注册与 MFJ_PWA 标记
  var pwa = buildHtml('pwa');
  var pwaHtml = pwa.html;
  fs.writeFileSync(path.join(dir, 'index.html'), pwaHtml);
  fs.writeFileSync(path.join(dir, 'icon-192.png'), pngIcon(192));
  fs.writeFileSync(path.join(dir, 'icon-512.png'), pngIcon(512));
  ensureDir(path.join(dir, 'assets'));
  ensureDir(path.join(dir, 'assets', 'city-logos'));
  logos.files.forEach(function (f) { fs.writeFileSync(path.join(dir, 'assets', 'city-logos', f.file), f.buf); });
  var assets = ['index.html', 'manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png'].concat(logos.files.map(function (f) { return 'assets/city-logos/' + f.file; }));
  // 版本化缓存名含构建标识 + 内容哈希（含城市 Logo 资源哈希，资源变化即换缓存）
  var cacheName = pwaCacheName(pwaHtml, logos.sha);
  var manifest = {
    name: '山河之旅 · 我的第一段旅程',
    short_name: '山河之旅',
    lang: 'zh-CN',
    start_url: './index.html',
    scope: './',
    display: 'standalone',
    orientation: 'any',
    background_color: '#1B4545',
    theme_color: '#1B4545',
    description: '离线 64 城中国地图旅行桌游（家庭同屏）',
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
    ]
  };
  fs.writeFileSync(path.join(dir, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2) + '\n');
  var sw = [
    '/* 山河之旅 v1.2 离线缓存 Service Worker（版本化缓存；全部资源预缓存成功后 ready） */',
    "'use strict';",
    'var CACHE = ' + JSON.stringify(cacheName) + ';',
    'var ASSETS = ' + JSON.stringify(assets.map(function (a) { return './' + a; })) + ';',
    'self.addEventListener("install", function (event) {',
    '  event.waitUntil(caches.open(CACHE).then(function (cache) { return cache.addAll(ASSETS); }).then(function () { return self.skipWaiting(); }));',
    '});',
    'self.addEventListener("activate", function (event) {',
    '  event.waitUntil(caches.keys().then(function (keys) { return Promise.all(keys.filter(function (k) { return k.indexOf("mfj-") === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));',
    '});',
    'self.addEventListener("fetch", function (event) {',
    '  if (event.request.method !== "GET") return;',
    '  event.respondWith(caches.match(event.request, { ignoreSearch: true }).then(function (hit) {',
    '    if (hit) return hit;',
    '    return fetch(event.request).catch(function () { return caches.match("./index.html"); });',
    '  }));',
    '});'
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'sw.js'), sw);
  return { cacheName: cacheName, assets: assets, sha: pwa.sha };
}

// ───────────── 主流程 ─────────────

function build() {
  ensureDir(DIST);
  ensureDir(path.join(DIST, 'review'));
  ensureDir(path.join(DIST, 'release'));
  var review = buildHtml('review');
  var release = buildHtml('release');
  fs.writeFileSync(OUT.reviewDir, review.html);
  fs.writeFileSync(OUT.reviewSingle, review.html);
  fs.writeFileSync(OUT.releaseDir, release.html);
  fs.writeFileSync(OUT.releaseSingle, release.html);
  var pwa = buildPwa(release.html, release.sha);
  // 清单（构建记录）：不写入任何测试地图数据，仅元数据
  var meta = {
    buildId: version.BUILD,
    version: version.VERSION,
    rulesVersion: version.RULES_VERSION,
    generatedAt: new Date().toISOString(),
    artifacts: {
      review: { dir: 'dist/review/index.html', single: 'dist/山河之旅-评审版.html', bytes: Buffer.byteLength(review.html), sha256: review.sha, gzipBytes: require('zlib').gzipSync(review.html, { level: 9 }).length, packs: review.manifest },
      release: { dir: 'dist/release/index.html', single: 'dist/山河之旅.html', bytes: Buffer.byteLength(release.html), sha256: release.sha, gzipBytes: require('zlib').gzipSync(release.html, { level: 9 }).length, packs: release.manifest },
      pwa: { dir: 'dist/release-pwa/', cache: pwa.cacheName, assets: pwa.assets, bytes: fs.statSync(path.join(OUT.pwaDir, 'index.html')).size },
      cityLogos: { source: 'src/assets/city-logos', count: logoCount(), fallback: 'fallback-map-pin.svg', sha256: readLogoSource().sha }
    }
  };
  fs.writeFileSync(path.join(DIST, 'build-manifest.json'), JSON.stringify(meta, null, 2) + '\n');
  return meta;
}

// ───────────── 只校验（不重写） ─────────────

function check() {
  var review = buildHtml('review');
  var release = buildHtml('release');
  var pwa = buildHtml('pwa');
  var pwaHtml = pwa.html;
  var logos = readLogoSource();
  var cacheName = pwaCacheName(pwaHtml, logos.sha);
  var expected = [
    { path: OUT.reviewDir, kind: 'text', value: review.html },
    { path: OUT.reviewSingle, kind: 'text', value: review.html },
    { path: OUT.releaseDir, kind: 'text', value: release.html },
    { path: OUT.releaseSingle, kind: 'text', value: release.html },
    { path: path.join(OUT.pwaDir, 'index.html'), kind: 'text', value: pwaHtml },
    { path: path.join(OUT.pwaDir, 'sw.js'), kind: 'contains', value: 'var CACHE = ' + JSON.stringify(cacheName) + ';' },
    { path: path.join(OUT.pwaDir, 'manifest.webmanifest'), kind: 'exists' },
    { path: path.join(OUT.pwaDir, 'icon-192.png'), kind: 'exists' },
    { path: path.join(OUT.pwaDir, 'icon-512.png'), kind: 'exists' }
  ];
  logos.files.forEach(function (f) { expected.push({ path: path.join(OUT.pwaDir, 'assets', 'city-logos', f.file), kind: 'buffer', value: f.buf }); });
  var problems = [];
  expected.forEach(function (e) {
    if (!fs.existsSync(e.path)) { problems.push('缺少产物 ' + path.relative(ROOT, e.path)); return; }
    if (e.kind === 'text' && fs.readFileSync(e.path, 'utf8') !== e.value) problems.push('内容与源码不一致 ' + path.relative(ROOT, e.path));
    if (e.kind === 'buffer' && !fs.readFileSync(e.path).equals(e.value)) problems.push('内容与源码不一致 ' + path.relative(ROOT, e.path));
    if (e.kind === 'contains' && fs.readFileSync(e.path, 'utf8').indexOf(e.value) === -1) problems.push('缓存名不一致 ' + path.relative(ROOT, e.path));
  });
  if (problems.length) {
    console.log('build check FAILED: ' + problems.length + ' 项需要重新构建（node tools/build.js）');
    problems.forEach(function (p) { console.log('  - ' + p); });
    return false;
  }
  console.log('build check ok: ' + version.BUILD + '（产物与源码一致，未重写）');
  return true;
}

if (require.main === module) {
  if (process.argv.indexOf('--check') !== -1) {
    process.exit(check() ? 0 : 1);
  }
  var meta = build();
  console.log('build ok: ' + meta.buildId);
  console.log('  review  dir    ' + OUT.reviewDir + '  (' + meta.artifacts.review.bytes + ' B)');
  console.log('  review  single ' + OUT.reviewSingle + '  (' + meta.artifacts.review.bytes + ' B)');
  console.log('  release dir    ' + OUT.releaseDir + '  (' + meta.artifacts.release.bytes + ' B, gzip ' + meta.artifacts.release.gzipBytes + ' B)');
  console.log('  release single ' + OUT.releaseSingle + '  (' + meta.artifacts.release.bytes + ' B)');
  console.log('  pwa            ' + OUT.pwaDir + '  cache=' + meta.artifacts.pwa.cache);
}

function logoCount() { return readLogoSource().manifest.assets.length; }

module.exports = { build: build, check: check, buildHtml: buildHtml, readLogoSource: readLogoSource, logoPayload: logoPayload, OUT: OUT, REVIEW_ONLY_SCRIPTS: REVIEW_ONLY_SCRIPTS, REVIEW_ONLY_PACKS: REVIEW_ONLY_PACKS, SHARED_SCRIPTS: SHARED_SCRIPTS };
