// Firebase 저장소: 두 사람이 같은 데이터를 실시간으로 봅니다.
const V = "10.12.2";
const base = `https://www.gstatic.com/firebasejs/${V}`;

export async function createStore(config) {
  const { initializeApp } = await import(`${base}/firebase-app.js`);
  const A = await import(`${base}/firebase-auth.js`);
  const F = await import(`${base}/firebase-firestore.js`);

  const app = initializeApp(config);
  const auth = A.getAuth(app);
  const db = F.initializeFirestore(app, {
    localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() })
  });

  let current = null, authKnown = false;
  const authWaiters = [];
  // 저장된 로그인 상태를 확인한 뒤에만 화면을 정해요 (앱을 열 때 로그인 화면이 잠깐 번쩍이는 것 방지)
  A.onAuthStateChanged(auth, u => {
    current = u ? { uid: u.uid, name: u.displayName || u.email || "", email: u.email || "" } : null;
    authKnown = true;
    authWaiters.forEach(f => f(current));
  });
  A.getRedirectResult(auth).catch(() => {});

  const evCol = F.collection(db, "events");
  const logCol = F.collection(db, "babylogs");
  const settingsDoc = F.doc(db, "meta", "settings");
  const stamp = () => ({ byUid: current?.uid || "", byName: current?.name || "", updatedAt: F.serverTimestamp() });

  return {
    mode: "firebase",
    onAuth(cb) { authWaiters.push(cb); if (authKnown) cb(current); },
    async signIn() {
      const p = new A.GoogleAuthProvider();
      p.setCustomParameters({ prompt: "select_account" });
      try { await A.signInWithPopup(auth, p); }
      catch (e) {
        if (["auth/popup-blocked", "auth/operation-not-supported-in-this-environment", "auth/cancelled-popup-request"].includes(e.code)) {
          await A.signInWithRedirect(auth, p);
        } else throw e;
      }
    },
    signOut: () => A.signOut(auth),
    user: () => current,

    onEvents(cb, err) {
      return F.onSnapshot(evCol, s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err);
    },
    addEvent: e => F.addDoc(evCol, { ...e, ...stamp() }),
    updateEvent: (id, e) => F.updateDoc(F.doc(evCol, id), { ...e, ...stamp() }),
    deleteEvent: id => F.deleteDoc(F.doc(evCol, id)),

    onSettings(cb, err) {
      return F.onSnapshot(settingsDoc, s => cb(s.exists() ? s.data() : {}), err);
    },
    saveSettings: s => F.setDoc(settingsDoc, { ...s, ...stamp() }, { merge: true }),

    onLogs(sinceIso, cb, err) {
      const q = F.query(logCol, F.where("at", ">=", sinceIso), F.orderBy("at", "desc"));
      return F.onSnapshot(q, s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err);
    },
    async queryLogs(sinceIso) {
      const q = F.query(logCol, F.where("at", ">=", sinceIso), F.orderBy("at", "asc"));
      const snap = await F.getDocs(q);
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    },
    // 이 폰을 알림 받을 기기로 등록 (토큰은 기기마다 달라요)
    async enablePush() {
      const M = await import(`${base}/firebase-messaging.js`);
      if (!(await M.isSupported())) throw new Error("push-unsupported");
      const reg = await navigator.serviceWorker.ready;
      const token = await M.getToken(M.getMessaging(app), { vapidKey: config.vapidKey, serviceWorkerRegistration: reg });
      if (!token) throw new Error("no-token");
      const id = token.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 400);
      await F.setDoc(F.doc(db, "devices", id), { token, uid: current?.uid || "", name: current?.name || "", ua: navigator.userAgent.slice(0, 200), updatedAt: F.serverTimestamp() });
      return true;
    },
    addLog: l => F.addDoc(logCol, { ...l, ...stamp() }),
    deleteLog: id => F.deleteDoc(F.doc(logCol, id))
  };
}
