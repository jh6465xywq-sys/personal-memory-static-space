/* 离线外壳与密文分片分层缓存，零外部依赖。 */
"use strict";

var SHELL_CACHE = "paper-shell-v1";
var DATA_CACHE = "paper-data-v1";
var VALID_CACHES = [SHELL_CACHE, DATA_CACHE];

var SHELL_ASSETS = [
  "./",
  "./index.html",
  "./404.html",
  "./manifest.webmanifest",
  "./assets/css/style.css",
  "./assets/js/exif-lite.js",
  "./assets/js/album.js",
  "./assets/js/guestbook.js",
  "./assets/js/letters-studio.js",
  "./assets/js/vault-app.js",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/icon.svg"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return cache.addAll(SHELL_ASSETS);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return VALID_CACHES.indexOf(k) < 0; })
          .map(function (k) { return caches.delete(k); })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function networkFirstManifest(req) {
  return caches.open(DATA_CACHE).then(function (cache) {
    var net = fetch(req).then(function (res) {
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    });
    return net.catch(function () {
      return cache.match(req);
    });
  });
}

function cacheFirstDynamic(req, cacheName) {
  return caches.open(cacheName).then(function (cache) {
    return cache.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      });
    });
  });
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      caches.match("./index.html").then(function (hit) {
        return hit || fetch(req).catch(function () { return caches.match("./404.html"); });
      })
    );
    return;
  }

  if (url.pathname.endsWith("/manifest.enc")) {
    event.respondWith(networkFirstManifest(req));
    return;
  }

  if (url.pathname.endsWith(".enc")) {
    event.respondWith(cacheFirstDynamic(req, DATA_CACHE));
    return;
  }

  event.respondWith(cacheFirstDynamic(req, SHELL_CACHE));
});
