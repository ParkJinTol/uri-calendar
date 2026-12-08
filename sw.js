// 앱 화면 파일을 저장해 두어 인터넷이 약해도 빨리 열리게 합니다.
// 앱을 고친 뒤에는 VERSION 숫자를 올려 주세요.
const VERSION = "uri-v30";
const SHELL = ["./", "index.html", "style.css", "app.js", "holidays-rules.js", "holidays.json", "store-firebase.js", "store-demo.js", "firebase-config.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];

// 일정 알림(푸시) 받기: 앱이 꺼져 있어도 알림을 띄워요
try {
  importScripts(
    "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js",
    "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js"
  );
  firebase.initializeApp({
    apiKey: "AIzaSyAI4HX1D63hQSQMol5-CIG455UMY-YUn_0",
    authDomain: "woodybori.firebaseapp.com",
    projectId: "woodybori",
    storageBucket: "woodybori.firebasestorage.app",
    messagingSenderId: "83581286818",
    appId: "1:83581286818:web:e2618665b7bac69d711afb"
  });
  firebase.messaging();
} catch (e) { /* 인터넷이 없으면 다음에 다시 시도해요 */ }

// 알림을 누르면 앱을 열어요
self.addEventListener("notificationclick", e => {
  if (e.notification.data && e.notification.data.FCM_MSG) return; // 서버 알림은 Firebase가 처리해요
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.includes("/uri-calendar/"));
    return open ? open.focus() : self.clients.openWindow("./");
  }));
});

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
    fetch(e.request, { cache: "no-cache" }).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request).then(r => r || caches.match("index.html")))
  );
});
