// Minimal Chrome DevTools Protocol driver for MyFirstJourney UI tests (Node 9 compatible, no npm deps).
// Spawns headless Chrome with --remote-debugging-pipe; one browser, many pages, real input events.
'use strict';
var cp = require('child_process');
var fs = require('fs');
var os = require('os');
var path = require('path');

function findChrome() {
  if (process.env.MFJ_CHROME && fs.existsSync(process.env.MFJ_CHROME)) return process.env.MFJ_CHROME;
  var list = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  for (var i = 0; i < list.length; i++) if (fs.existsSync(list[i])) return list[i];
  return null;
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function rmrf(p) {
  var st; try { st = fs.lstatSync(p); } catch (e) { return; }
  if (st.isDirectory()) { fs.readdirSync(p).forEach(function (f) { rmrf(path.join(p, f)); }); try { fs.rmdirSync(p); } catch (e) {} }
  else { try { fs.unlinkSync(p); } catch (e) {} }
}

function CDP(opts) {
  opts = opts || {};
  this.chrome = opts.chrome || findChrome();
  this.prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mfj-cdp-'));
  this.proc = cp.spawn(this.chrome, ['--headless=new', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--user-data-dir=' + this.prof, '--window-size=1440,900', '--hide-scrollbars', '--disable-gpu', '--allow-file-access-from-files',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  this.wr = this.proc.stdio[3]; this.rd = this.proc.stdio[4];
  this.id = 0; this.pending = new Map(); this.buf = Buffer.alloc(0); this.listeners = [];
  var self = this;
  this.rd.on('data', function (chunk) { self._onData(chunk); });
}
CDP.prototype._onData = function (chunk) {
  this.buf = Buffer.concat([this.buf, chunk]);
  var idx;
  while ((idx = this.buf.indexOf(0)) !== -1) {
    var msg = this.buf.slice(0, idx).toString('utf8'); this.buf = this.buf.slice(idx + 1);
    var obj; try { obj = JSON.parse(msg); } catch (e) { continue; }
    if (obj.id && this.pending.has(obj.id)) { var p = this.pending.get(obj.id); this.pending.delete(obj.id); if (obj.error) p.reject(new Error(obj.error.message)); else p.resolve(obj.result); }
    else if (obj.method) { for (var i = 0; i < this.listeners.length; i++) { try { this.listeners[i](obj); } catch (e) {} } }
  }
};
CDP.prototype.send = function (method, params, sessionId) {
  var self = this;
  return new Promise(function (resolve, reject) {
    var id = ++self.id; var m = { id: id, method: method, params: params || {} }; if (sessionId) m.sessionId = sessionId;
    self.pending.set(id, { resolve: resolve, reject: reject }); self.wr.write(JSON.stringify(m) + '\0');
  });
};
CDP.prototype.close = function () {
  var self = this;
  return this.send('Browser.close').catch(function () {}).then(function () { try { self.proc.kill(); } catch (e) {} return sleep(120); }).then(function () {
    rmrf(self.prof);
  });
};
/**
 * Open url in a new tab. opts: { width, height, dpr, mobile, touch }
 * Returns page object with eval/mouse/wheel/touch/metrics/screenshot/close.
 */
CDP.prototype.page = function (url, opts) {
  opts = opts || {};
  var self = this;
  var s = {};
  return this.send('Target.createTarget', { url: 'about:blank' }).then(function (t) {
    s.targetId = t.targetId;
    return self.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  }).then(function (a) {
    s.sessionId = a.sessionId;
    return self.send('Page.enable', {}, s.sessionId);
  }).then(function () { return self.send('Runtime.enable', {}, s.sessionId); }).then(function () {
    return self.send('Emulation.setDeviceMetricsOverride', { width: opts.width || 1440, height: opts.height || 900, deviceScaleFactor: opts.dpr || 1, mobile: !!opts.mobile, screenWidth: opts.width || 1440, screenHeight: opts.height || 900 }, s.sessionId);
  }).then(function () {
    if (opts.touch) return self.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s.sessionId);
  }).then(function () {
    s.metrics = function (m) {
      return self.send('Emulation.setDeviceMetricsOverride', { width: m.width, height: m.height, deviceScaleFactor: m.dpr || 1, mobile: !!m.mobile, screenWidth: m.width, screenHeight: m.height }, s.sessionId);
    };
    s.eval = function (expr) {
      return self.send('Runtime.evaluate', { expression: expr, returnByValue: true, userGesture: true, awaitPromise: true }, s.sessionId).then(function (r) {
        if (r.exceptionDetails) throw new Error('eval error: ' + JSON.stringify(r.exceptionDetails).slice(0, 700));
        return r.result ? r.result.value : undefined;
      });
    };
    s.mouse = function (type, x, y, extra) {
      return self.send('Input.dispatchMouseEvent', Object.assign({ type: type, x: x, y: y, button: 'left', clickCount: (type === 'mousePressed' || type === 'mouseReleased') ? 1 : 0 }, extra || {}), s.sessionId);
    };
    s.wheel = function (x, y, deltaX, deltaY, modifiers) {
      return self.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: x, y: y, deltaX: deltaX, deltaY: deltaY, modifiers: modifiers || 0 }, s.sessionId);
    };
    s.touch = function (type, pts) { return self.send('Input.dispatchTouchEvent', { type: type, touchPoints: pts || [] }, s.sessionId); };
    s.close = function () { return self.send('Target.closeTarget', { targetId: s.targetId }).catch(function () {}); };
    return self.send('Page.navigate', { url: url }, s.sessionId);
  }).then(function () { return sleep(opts.wait || 650); }).then(function () { return s; });
};

module.exports = { CDP: CDP, sleep: sleep, findChrome: findChrome, rmrf: rmrf };
