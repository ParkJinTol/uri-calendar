// 앱 화면 파일을 저장해 두어 인터넷이 약해도 빨리 열리게 합니다.
// 앱을 고친 뒤에는 VERSION 숫자를 올려 주세요.
const VERSION = "uri-v3";
const SHELL = ["./", "index.html", "style.css", "app.js", "store-firebase.js", "store-demo.js", "firebase-config.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Firebase 프로그램 파일(gstatic)은 한 번 받으면 저장해 두어, 인터넷이 없어도 앱이 열리게 해요
  if (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/")) {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
      return r;
    })));
    return;
  }
  if (url.origin !== location.origin || url.pathname.startsWith("/__/")) return;
  // 화면 파일: 네트워크 먼저, 안 되면 저장본
  e.respondWith(
    fetch(e.request).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request).then(r => r || caches.match("index.html")))
  );
});
