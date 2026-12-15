// Firebase 저장소: 달력방(rooms)마다 초대된 이메일만 같은 데이터를 실시간으로 봅니다.
// rooms/{방}            : name, owner, members(이메일 목록, 소문자), names{이메일: 구글 이름}, nicks{이메일: 직접 정한 닉네임}, settings{...}
// rooms/{방}/events     : 일정
// rooms/{방}/babylogs   : 육아 기록
// rooms/{방}/cycles     : 주기 기록 { start, end } (생리 시작·끝난 날)
// rooms/{방}/intimacy   : 관계 기록 { date, time, prot[], note, who[두 사람 이메일], feedback{이메일: {...}} } — who에 든 두 사람만 볼 수 있어요
// 예전 구조(events, babylogs, meta/settings)는 처음 한 번 '우리 집' 방으로 옮겨요.
const V = "10.12.2";
const base = `https://www.gstatic.com/firebasejs/${V}`;

// 개발자 = 처음 만든 달력방의 주인 (firestore.rules 의 isAdmin 과 같아요)
const ADMIN_ROOM = "ks80HvZFRKJgCtT5rQbH";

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

  let roomId = null, roomDoc = null, evCol = null, logCol = null, cyCol = null, inCol = null;
  const myEmail = () => (current?.email || "").trim().toLowerCase();
  const cleanEmail = e => String(e || "").trim().toLowerCase();
  const stamp = () => ({ byUid: current?.uid || "", byName: current?.name || "", byEmail: myEmail(), updatedAt: F.serverTimestamp() });
  const roomsCol = F.collection(db, "rooms");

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

    /* ----- 달력방 ----- */
    onRooms(cb, err) {
      const q = F.query(roomsCol, F.where("members", "array-contains", myEmail()));
      return F.onSnapshot(q, s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err);
    },
    async createRoom(name, emails = []) {
      const members = [...new Set([myEmail(), ...emails.map(cleanEmail)].filter(Boolean))];
      const r = await F.addDoc(roomsCol, { name: name || "부부대공", owner: current.uid, ownerEmail: myEmail(), members, names: { [myEmail()]: current.name || myEmail() }, settings: {}, createdAt: F.serverTimestamp() });
      return r.id;
    },
    useRoom(id) {
      roomId = id; roomDoc = F.doc(roomsCol, id);
      evCol = F.collection(roomDoc, "events"); logCol = F.collection(roomDoc, "babylogs"); cyCol = F.collection(roomDoc, "cycles"); inCol = F.collection(roomDoc, "intimacy");
      // 다른 멤버에게 내 이름이 보이도록 기록 (이메일에 점이 있어 FieldPath 사용)
      F.updateDoc(roomDoc, new F.FieldPath("names", myEmail()), current?.name || myEmail()).catch(() => {});
    },
    roomId: () => roomId,
    onRoom(cb, err) { return F.onSnapshot(roomDoc, s => cb(s.exists() ? { id: s.id, ...s.data() } : null), err); },
    invite: email => F.updateDoc(roomDoc, { members: F.arrayUnion(cleanEmail(email)) }),
    removeMember: email => F.updateDoc(roomDoc, { members: F.arrayRemove(cleanEmail(email)) }),
    renameRoom: name => F.updateDoc(roomDoc, { name }),
    // 멤버 닉네임 (달력방 안에서 보이는 이름). 비우면 구글 이름으로 돌아가요
    setNick: (email, nick) => F.updateDoc(roomDoc, new F.FieldPath("nicks", String(email).toLowerCase()), nick ? nick.slice(0, 20) : F.deleteField()),
    myEmail,

    /* ----- 베타 허가 (개발자가 허가한 계정만 들어올 수 있어요) ----- */
    // allow/{이메일} 문서가 있으면 허가된 계정 (목록·추가·삭제는 개발자만).
    // 허가 여부는 보안 규칙이 정해요: 허가되지 않은 계정은 달력방 목록을 읽을 수 없어요
    async checkAccess() {
      try { await F.getDocs(F.query(roomsCol, F.where("members", "array-contains", myEmail()), F.limit(1))); return true; }
      catch (e) { return e?.code !== "permission-denied"; }
    },
    async isAdminNow() {
      try { const d = await F.getDoc(F.doc(roomsCol, ADMIN_ROOM)); return d.exists() && d.data().owner === current?.uid; } catch { return false; }
    },
    onAllowList(cb, err) { return F.onSnapshot(F.collection(db, "allow"), s => cb(s.docs.map(d => ({ email: d.id, ...d.data() }))), err); },
    allowAdd: email => F.setDoc(F.doc(db, "allow", cleanEmail(email)), { addedAt: F.serverTimestamp(), by: myEmail() }),
    allowRemove: email => F.deleteDoc(F.doc(db, "allow", cleanEmail(email))),

    /* ----- 예전 데이터 옮기기 (한 번만) ----- */
    async legacyInfo() {
      try {
        const m = await F.getDoc(F.doc(db, "meta", "migrated"));
        if (m.exists()) return { migrated: true, to: m.data().to };
        const [ev, st] = await Promise.all([F.getDocs(F.query(F.collection(db, "events"), F.limit(1))), F.getDoc(F.doc(db, "meta", "settings"))]);
        return { has: !ev.empty || st.exists() };
      } catch { return null; }            // 예전 데이터를 볼 권한이 없는 사람
    },
    async migrateLegacy(name, partnerEmail) {
      const rid = await this.createRoom(name || "우리 집", partnerEmail ? [partnerEmail] : []);
      const room = F.doc(roomsCol, rid);
      const st = await F.getDoc(F.doc(db, "meta", "settings"));
      if (st.exists()) { const { byUid, byName, updatedAt, ...s } = st.data(); await F.updateDoc(room, { settings: s }); }
      for (const name2 of ["events", "babylogs"]) {
        const snap = await F.getDocs(F.collection(db, name2));
        for (let i = 0; i < snap.docs.length; i += 400) {
          const b = F.writeBatch(db);
          snap.docs.slice(i, i + 400).forEach(d => b.set(F.doc(room, name2, d.id), d.data()));
          await b.commit();
        }
      }
      await F.setDoc(F.doc(db, "meta", "migrated"), { to: rid, at: F.serverTimestamp(), by: myEmail() });
      return rid;
    },

    onEvents(cb, err) {
      return F.onSnapshot(evCol, s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err);
    },
    addEvent: e => F.addDoc(evCol, { ...e, ...stamp(), createdAt: F.serverTimestamp() }),   // createdAt: 상대방에게 "일정 추가" 알림을 보내는 데 써요
    updateEvent: (id, e) => F.updateDoc(F.doc(evCol, id), { ...e, ...stamp() }),
    deleteEvent: id => F.deleteDoc(F.doc(evCol, id)),

    onSettings(cb, err) {
      return F.onSnapshot(roomDoc, s => cb(s.exists() ? (s.data().settings || {}) : {}), err);
    },
    saveSettings: s => F.updateDoc(roomDoc, Object.fromEntries(Object.entries(s).map(([k, v]) => ["settings." + k, v]))),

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
      await F.setDoc(F.doc(db, "devices", id), { token, uid: current?.uid || "", email: myEmail(), name: current?.name || "", ua: navigator.userAgent.slice(0, 200), updatedAt: F.serverTimestamp() });
      try { localStorage.setItem("uri-dev-id", id); } catch {}
      return id;
    },
    // 진짜 서버 알림 시험: 이 폰 기기 문서에 시험 요청을 남기면 1분 안에 알림 서버가 이 폰으로만 보내요
    async testPush() {
      const id = await this.enablePush();
      await F.updateDoc(F.doc(db, "devices", id), { testAt: F.serverTimestamp() });
    },
    /* ----- 주기 기록 ----- */
    onCycles(cb, err) { return F.onSnapshot(cyCol, s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err); },
    addCycle: c => F.addDoc(cyCol, { ...c, ...stamp() }),
    updateCycle: (id, c) => F.updateDoc(F.doc(cyCol, id), { ...c, ...stamp() }),
    deleteCycle: id => F.deleteDoc(F.doc(cyCol, id)),
    /* ----- 관계 기록 (두 사람만) ----- */
    onIntimacy(cb, err) {
      if (!myEmail()) { cb([]); return () => {}; }
      return F.onSnapshot(F.query(inCol, F.where("who", "array-contains", myEmail())), s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err);
    },
    addIntimacy: r => F.addDoc(inCol, { ...r, ...stamp(), createdAt: F.serverTimestamp() }),
    updateIntimacy: (id, r) => F.updateDoc(F.doc(inCol, id), { ...r, ...stamp() }),
    deleteIntimacy: id => F.deleteDoc(F.doc(inCol, id)),
    // 피드백: 내 이메일 칸에 저장하고, 알림 서버가 상대방 폰으로 "피드백이 도착했어요"를 보내요
    sendFeedback: (id, fb) => F.updateDoc(F.doc(inCol, id), new F.FieldPath("feedback", myEmail()), { ...fb, at: F.serverTimestamp() },
      "fbAt", F.serverTimestamp(), "fbBy", myEmail(), "updatedAt", F.serverTimestamp()),
    addLog: l => F.addDoc(logCol, { ...l, ...stamp() }),
    deleteLog: id => F.deleteDoc(F.doc(logCol, id)),

    /* ----- 생활 기능 공용 (할 일·장보기·지출·피임약·증상 기록·키몸무게·가져온 일정) -----
       name: todos | expenses | pills | daylogs | growth | external */
    onCol(name, cb, err) { return F.onSnapshot(F.collection(roomDoc, name), s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err); },
    addTo: (name, data) => F.addDoc(F.collection(roomDoc, name), { ...data, ...stamp(), createdAt: F.serverTimestamp() }),
    setIn: (name, id, data) => F.setDoc(F.doc(F.collection(roomDoc, name), id), { ...data, ...stamp() }, { merge: true }),
    updateIn: (name, id, data) => F.updateDoc(F.doc(F.collection(roomDoc, name), id), { ...data, ...stamp() }),
    delFrom: (name, id) => F.deleteDoc(F.doc(F.collection(roomDoc, name), id))
  };
}
