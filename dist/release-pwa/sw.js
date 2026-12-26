/* 山河之旅 v1.2 离线缓存 Service Worker（版本化缓存；全部资源预缓存成功后 ready） */
'use strict';
var CACHE = "mfj-1.2.0-c4133849d0";
var ASSETS = ["./index.html","./manifest.webmanifest","./sw.js","./icon-192.png","./icon-512.png","./assets/city-logos/city-C01.svg","./assets/city-logos/city-C02.svg","./assets/city-logos/city-C03.svg","./assets/city-logos/city-C04.svg","./assets/city-logos/city-C05.svg","./assets/city-logos/city-C06.svg","./assets/city-logos/city-C07.svg","./assets/city-logos/city-C08.svg","./assets/city-logos/city-C09.svg","./assets/city-logos/city-C10.svg","./assets/city-logos/city-C11.svg","./assets/city-logos/city-C12.svg","./assets/city-logos/city-C13.svg","./assets/city-logos/city-C14.svg","./assets/city-logos/city-C15.svg","./assets/city-logos/city-C16.svg","./assets/city-logos/city-C17.svg","./assets/city-logos/city-C18.svg","./assets/city-logos/city-C19.svg","./assets/city-logos/city-C20.svg","./assets/city-logos/city-C21.svg","./assets/city-logos/city-C22.svg","./assets/city-logos/city-C23.svg","./assets/city-logos/city-C24.svg","./assets/city-logos/city-C25.svg","./assets/city-logos/city-C26.svg","./assets/city-logos/city-C27.svg","./assets/city-logos/city-C28.svg","./assets/city-logos/city-C29.svg","./assets/city-logos/city-C30.svg","./assets/city-logos/city-C31.svg","./assets/city-logos/city-C32.svg","./assets/city-logos/city-C33.svg","./assets/city-logos/city-C34.svg","./assets/city-logos/city-C35.svg","./assets/city-logos/city-C36.svg","./assets/city-logos/city-C37.svg","./assets/city-logos/city-C38.svg","./assets/city-logos/city-C39.svg","./assets/city-logos/city-C40.svg","./assets/city-logos/city-C41.svg","./assets/city-logos/city-C42.svg","./assets/city-logos/city-C43.svg","./assets/city-logos/city-C44.svg","./assets/city-logos/city-C45.svg","./assets/city-logos/city-C46.svg","./assets/city-logos/city-C47.svg","./assets/city-logos/city-C48.svg","./assets/city-logos/city-C49.svg","./assets/city-logos/city-C50.svg","./assets/city-logos/city-C51.svg","./assets/city-logos/city-C52.svg","./assets/city-logos/city-C53.svg","./assets/city-logos/city-C54.svg","./assets/city-logos/city-C55.svg","./assets/city-logos/city-C56.svg","./assets/city-logos/city-C57.svg","./assets/city-logos/city-C58.svg","./assets/city-logos/city-C59.svg","./assets/city-logos/city-C60.svg","./assets/city-logos/city-C61.svg","./assets/city-logos/city-C62.svg","./assets/city-logos/city-C63.svg","./assets/city-logos/city-C64.svg","./assets/city-logos/city-C65.svg","./assets/city-logos/fallback-map-pin.svg","./assets/city-logos/manifest.json"];
self.addEventListener("install", function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) { return cache.addAll(ASSETS); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (event) {
  event.waitUntil(caches.keys().then(function (keys) { return Promise.all(keys.filter(function (k) { return k.indexOf("mfj-") === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (event) {
  if (event.request.method !== "GET") return;
  event.respondWith(caches.match(event.request, { ignoreSearch: true }).then(function (hit) {
    if (hit) return hit;
    return fetch(event.request).catch(function () { return caches.match("./index.html"); });
  }));
});
