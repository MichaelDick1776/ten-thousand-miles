// 缺陷 D-1 回归用 CDP 驱动（Node 9 兼容，无 npm 依赖；只用 Chrome DevTools Protocol 真实鼠标/触摸输入）。
// 用法：node test/support/map-click-cdp.js <release.html> <review.html>   结果以单行 JSON 打印到 stdout。
'use strict';
var cp = require('child_process');
var fs = require('fs');
var os = require('os');
var path = require('path');

var CHROME = process.env.MFJ_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(function (p) { return fs.existsSync(p); })[0];
if (!CHROME) { console.log(JSON.stringify({ __skip: true })); process.exit(0); }

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function CDP() {
  var prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mfj-cdp-'));
  this.prof = prof;
  this.proc = cp.spawn(CHROME, ['--headless=new', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--user-data-dir=' + prof, '--window-size=1440,900', '--hide-scrollbars', '--disable-gpu', '--allow-file-access-from-files',
    '--disable-background-timer-throttling', '--force-device-scale-factor=1', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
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
CDP.prototype.page = function (url) {
  var self = this;
  return this.send('Target.createTarget', { url: 'about:blank' }).then(function (t) {
    return self.send('Target.attachToTarget', { targetId: t.targetId, flatten: true }).then(function (a) {
      var s = { sessionId: a.sessionId, targetId: t.targetId };
      return self.send('Page.enable', {}, s.sessionId).then(function () { return self.send('Runtime.enable', {}, s.sessionId); }).then(function () {
        return self.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, s.sessionId);
      }).then(function () {
        s.eval = function (expr) {
          return self.send('Runtime.evaluate', { expression: expr, returnByValue: true, userGesture: true }, s.sessionId).then(function (r) {
            if (r.exceptionDetails) throw new Error('eval error: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
            return r.result ? r.result.value : undefined;
          });
        };
        s.mouse = function (type, x, y, extra) {
          return self.send('Input.dispatchMouseEvent', Object.assign({ type: type, x: x, y: y, button: 'left', clickCount: (type === 'mousePressed' || type === 'mouseReleased') ? 1 : 0 }, extra || {}), s.sessionId);
        };
        s.touch = function (type, pts) { return self.send('Input.dispatchTouchEvent', { type: type, touchPoints: pts || [] }, s.sessionId); };
        s.close = function () { return self.send('Target.closeTarget', { targetId: s.targetId }).catch(function () {}); };
        return s;
      }).then(function (s) {
        return self.send('Page.navigate', { url: url }, s.sessionId).then(function () { return sleep(700); }).then(function () { return s; });
      });
    });
  });
};
CDP.prototype.close = function () {
  var self = this;
  return this.send('Browser.close').catch(function () {}).then(function () { try { self.proc.kill(); } catch (e) {} try { fs.readdirSync(self.prof).forEach(function (f) { try { fs.unlinkSync(path.join(self.prof, f)); } catch (e) {} }); fs.rmdirSync(self.prof); } catch (e) {} });
};
function center(p, sel) { return p.eval('(function(){var el=document.querySelector(' + JSON.stringify(sel) + '); if(!el) return null; var b=el.getBoundingClientRect(); return {x:b.x+b.width/2,y:b.y+b.height/2};})()'); }
function clickAt(p, x, y) { return p.mouse('mouseMoved', x, y).then(function () { return p.mouse('mousePressed', x, y); }).then(function () { return p.mouse('mouseReleased', x, y); }).then(function () { return sleep(40); }); }
function click(p, sel) { return center(p, sel).then(function (r) { if (!r) throw new Error('no element ' + sel); return clickAt(p, r.x, r.y); }); }
function modal(p) { return p.eval('window.MFJ_APP.view.modal + "/" + (window.MFJ_APP.view.cityCard && window.MFJ_APP.view.cityCard.id)'); }
function closeCity(p) { return p.eval('(function(){var m=document.querySelector(\'[data-action="close-city"]\'); if(m) m.click();})()').then(function () { return sleep(70); }); }
function drag(p, x, y, dx, dy) {
  return p.mouse('mouseMoved', x, y).then(function () { return p.mouse('mousePressed', x, y); }).then(function () {
    var chain = Promise.resolve();
    for (var i = 1; i <= 5; i++) (function (k) { chain = chain.then(function () { return p.mouse('mouseMoved', x + dx * k / 5, y + dy * k / 5, { buttons: 1 }); }); })(i);
    return chain;
  }).then(function () { return p.mouse('mouseReleased', x + dx, y + dy); }).then(function () { return sleep(160); });
}

var releaseFile = process.argv[2], reviewFile = process.argv[3];
var out = {};
var c = new CDP();
c.page('file://' + releaseFile).then(function (p1) {
  return click(p1, '[data-action="start-game"]').then(function () { return sleep(300); }).then(function () {
    return p1.eval('window.MFJ_APP.view.state && window.MFJ_APP.view.state.phase');
  }).then(function (ph) {
    out.startPhase = ph;
    return center(p1, '[data-city="C01"].spot-label');
  }).then(function (r) { return clickAt(p1, r.x, r.y); }).then(function () { return sleep(150); }).then(function () { return modal(p1); }).then(function (m) {
    out.releaseC01 = m; return closeCity(p1);
  }).then(function () {
    // 从城市标签起手拖动：应平移、不开卡
    return p1.eval('document.querySelector("#mapViewport").getAttribute("transform")').then(function (before) {
      return center(p1, '[data-city="C01"].spot-label').then(function (r5) {
        return drag(p1, r5.x, r5.y, 70, 26).then(function () { return p1.eval('document.querySelector("#mapViewport").getAttribute("transform")'); }).then(function (after) {
          return p1.eval('window.MFJ_APP.view.modal').then(function (m) { out.releaseDragStartCity = { changed: before !== after, modal: m }; });
        });
      });
    });
  }).then(function () {
    return click(p1, '[data-action="map-reset"]').then(function () { return sleep(150); }).then(function () { return center(p1, '[data-city="C01"].spot-label'); }).then(function (r4) {
      return clickAt(p1, r4.x, r4.y).then(function () { return sleep(150); }).then(function () { return modal(p1); }).then(function (m) { out.releaseC01AfterDrag = m; });
    });
  }).then(function () { return p1.close(); });
}).then(function () {
  return c.page('file://' + reviewFile);
}).then(function (p2) {
  return p2.eval('(function(){var d=document.querySelector("#pluginPanel"); if(d) d.open=true;})()').then(function () { return sleep(150); })
    .then(function () { return click(p2, '[data-rv="use-map:QA-harbor"]'); }).then(function () { return sleep(220); })
    .then(function () { return click(p2, '[data-action="set-count:2"]'); })
    .then(function () { return click(p2, '[data-action="start-game"]'); }).then(function () { return sleep(320); })
    .then(function () {
      out.harborLabels = {};
      var ids = ['pier', 'park', 'books', 'C01', 'stage', 'clock'];
      var chain = Promise.resolve();
      ids.forEach(function (id) {
        chain = chain.then(function () { return center(p2, '[data-city="' + id + '"].spot-label'); }).then(function (rr) {
          if (!rr) { out.harborLabels[id] = 'missing'; return; }
          return clickAt(p2, rr.x, rr.y).then(function () { return sleep(130); }).then(function () { return modal(p2); }).then(function (m) {
            out.harborLabels[id] = m; return closeCity(p2);
          }).then(function () { return rr; });
        }).then(function (rr) { if (id === 'park') out._rr = rr; });
      });
      return chain;
    }).then(function () {
      return center(p2, '[data-city="C01"].spot').then(function (rc) { return clickAt(p2, rc.x, rc.y).then(function () { return sleep(150); }); }).then(function () { return modal(p2); }).then(function (m) { out.harborSpotC01 = m; return closeCity(p2); });
    }).then(function () {
      // 触摸 tap 后：仅移动鼠标不开卡；再单击可开卡
      var rr = out._rr; delete out._rr;
      return c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, p2.sessionId).then(function () {
        return p2.touch('touchStart', [{ x: rr.x, y: rr.y, id: 1 }]);
      }).then(function () { return p2.touch('touchEnd', []); }).then(function () { return sleep(200); }).then(function () { return modal(p2); }).then(function (m) {
        out.touchPark = m; return closeCity(p2);
      }).then(function () { return p2.mouse('mouseMoved', rr.x, rr.y); }).then(function () { return sleep(120); }).then(function () { return p2.eval('window.MFJ_APP.view.modal'); }).then(function (m) {
        out.afterTouchMoveOnly = m; return clickAt(p2, rr.x, rr.y);
      }).then(function () { return sleep(150); }).then(function () { return modal(p2); }).then(function (m) { out.mouseAfterTouch = m; return closeCity(p2); });
    }).then(function () { return p2.close(); });
}).then(function () {
  // V7 夹具：真实鼠标点“成都”标签；关闭后规划/手票不变
  return c.page('file://' + reviewFile);
}).then(function (p3) {
  return p3.eval('(function(){var d=document.querySelector("#pluginPanel"); if(d) d.open=true;})()').then(function () { return sleep(150); })
    .then(function () { return click(p3, '[data-rv="load-v7"]'); }).then(function () { return sleep(350); })
    .then(function () { return center(p3, '[data-city="C05"].spot-label'); })
    .then(function (r) { return clickAt(p3, r.x, r.y).then(function () { return sleep(160); }); })
    .then(function () { return modal(p3); }).then(function (m) { out.v7C05 = m; return closeCity(p3); })
    .then(function () {
      return p3.eval('(function(){var v=window.MFJ_APP.view; return v.modal + ":" + v.state.phase + ":" + v.state.players[0].tickets.join("");})()').then(function (s) { out.v7AfterClose = s; });
    }).then(function () { return p3.close(); });
}).then(function () {
  return c.close();
}).then(function () {
  console.log(JSON.stringify(out));
}).catch(function (e) {
  console.log(JSON.stringify({ __err: String(e && e.stack || e) }));
  try { c.close(); } catch (e2) {}
  process.exit(0);
});
