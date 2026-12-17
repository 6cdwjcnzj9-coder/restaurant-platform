/* طبقة البيانات: تربط المنصة بقاعدة بيانات Supabase مشتركة بين الشريكين، مع تحديث فوري،
   وتعمل بدون إنترنت: البيانات محفوظة على الجهاز، والعمليات المسجلة بدون اتصال تُرسل تلقائياً عند عودته. */
(function () {
  'use strict';
  var LS_URL = 'rp_sb_url', LS_KEY = 'rp_sb_key', LS_DATA = 'rp_data', LS_OUT = 'rp_outbox', LS_USER = 'rp_user';
  var CFG = self.APP_CONFIG || {};
  var sb = null, session = null, offlineUser = false;
  var cache = {};          // col -> { id: data }
  var outbox = {};         // "col/id" -> row بانتظار الإرسال
  var listeners = [];
  var loaded = false, online = false, syncing = false, lastErr = '';

  function $(s) { return document.querySelector(s); }
  function lsGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function uid() {
    if (self.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    var s = ''; for (var i = 0; i < 20; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'.charAt(Math.floor(Math.random() * 36));
    return s;
  }
  /* يقبل الرابط بأي شكل نُسخ به ويعيده إلى https://REF.supabase.co */
  function fixUrl(u) {
    u = String(u || '').trim();
    var m = u.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)/i);
    if (m) return 'https://' + m[1] + '.supabase.co';
    if (!/^https?:\/\//i.test(u) && /^[a-z0-9]{10,}$/i.test(u)) return 'https://' + u + '.supabase.co';
    m = u.match(/^(https?:\/\/[^\/?#\s]+)/i);
    return m ? m[1].replace(/^http:/i, 'https:') : u;
  }
  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function col(c) { return cache[c] || (cache[c] = {}); }

  /* ---------- رسائل الأخطاء بالعربية ---------- */
  function isNet(e) {
    var m = String((e && (e.message || e.details)) || e || '');
    return !navigator.onLine || /fetch|network|load failed|timed? ?out|offline|ERR_/i.test(m) || (e && e.status === 0);
  }
  function arMsg(e) {
    var m = String((e && (e.message || e.error_description)) || e || ''), c = e && e.code;
    if (isNet(e)) return 'لا يوجد اتصال بالإنترنت.';
    if (/Invalid login credentials/i.test(m)) return 'البريد أو كلمة المرور غير صحيحة.';
    if (/already registered|already been registered|user_already_exists/i.test(m)) return 'هذا البريد مسجّل من قبل. اضغط «لديك حساب؟ سجّل الدخول».';
    if (/Email not confirmed/i.test(m)) return 'البريد لم يُفعَّل بعد. افتح رسالة Supabase في بريدك واضغط رابط التفعيل، أو عطّل «Confirm email» في Supabase.';
    if (/Signups? not allowed|signup.*disabled/i.test(m)) return 'إنشاء حسابات جديدة مغلق. يفتحه المالك من Supabase عند الحاجة.';
    if (/Password should be|weak.?password/i.test(m)) return 'كلمة المرور قصيرة: 6 أحرف على الأقل.';
    if (/invalid format|validate email|email_address_invalid/i.test(m)) return 'صيغة البريد الإلكتروني غير صحيحة.';
    if (/rate limit|only request this after|too many/i.test(m)) return 'محاولات كثيرة في وقت قصير. انتظر دقيقة ثم أعد المحاولة.';
    if (/Invalid API key|No API key|apikey/i.test(m)) return 'المفتاح العام غير صحيح. اضغط «تغيير قاعدة البيانات» وألصقه من جديد.';
    if (/Invalid path specified/i.test(m)) return 'رابط المشروع غير صحيح.';
    if (c === '42501' || /permission denied|row-level security/i.test(m)) return 'لا توجد صلاحية للوصول إلى الجدول. نفّذ ملف schema.sql كاملاً في Supabase.';
    if (c === '42P01' || c === 'PGRST205' || /does not exist|Could not find the table/i.test(m)) return 'جدول البيانات غير موجود. نفّذ ملف schema.sql في Supabase.';
    if (/JWT|token.*expired|refresh_token/i.test(m)) return 'انتهت الجلسة. سجّل الدخول من جديد.';
    return 'حدث خطأ غير متوقع' + (m ? ' (' + m + ')' : '') + '.';
  }
  function mkErr(e) { var x = new Error(arMsg(e)); x.code = (e && e.code === '42501') ? 'invalid_argument' : 'unavailable'; return x; }

  /* ---------- الحفظ على الجهاز ---------- */
  var saveT = 0;
  function saveLocal() { clearTimeout(saveT); saveT = setTimeout(function () { lsSet(LS_DATA, JSON.stringify(cache)); lsSet(LS_OUT, JSON.stringify(outbox)); }, 250); }
  function saveNow() { clearTimeout(saveT); lsSet(LS_DATA, JSON.stringify(cache)); lsSet(LS_OUT, JSON.stringify(outbox)); }
  addEventListener('pagehide', saveNow);

  /* ---------- مؤشر الاتصال ---------- */
  function pending() { return Object.keys(outbox).length; }
  function status() {
    var el = $('#net'); if (!el) return;
    var n = pending(), dot = $('#dot');
    if (!online) { el.textContent = 'بدون إنترنت' + (n ? ' — ' + n + ' عملية بانتظار الإرسال' : ' — البيانات المحفوظة على الجهاز'); el.className = 'net off'; if (dot) dot.className = 'dot err'; }
    else if (n) { el.textContent = 'جارٍ إرسال ' + n + ' عملية…'; el.className = 'net sync'; }
    else if (lastErr) { el.textContent = lastErr; el.className = 'net off'; }
    else { el.textContent = ''; el.className = 'net'; if (dot) dot.className = 'dot on'; }
    el.hidden = !el.textContent;
  }

  /* ---------- الإشعارات ---------- */
  function docSnap(c, id) { var d = col(c)[id]; return { exists: !!d, id: id, data: function () { return clone(d); }, metadata: { fromCache: false } }; }
  function colSnap(c, filters) {
    var all = col(c), docs = [];
    for (var id in all) {
      var d = all[id], ok = true;
      for (var i = 0; i < filters.length; i++) {
        var f = filters[i], v = d[f[0]];
        if (f[1] === '>=' && !(v >= f[2])) ok = false;
        if (f[1] === '<=' && !(v <= f[2])) ok = false;
        if (f[1] === '==' && !(v === f[2])) ok = false;
      }
      if (ok) docs.push({ id: id, data: (function (dd) { return function () { return clone(dd); }; })(d) });
    }
    return { docs: docs, size: docs.length, metadata: { fromCache: false } };
  }
  function fire(c) {
    listeners.forEach(function (l) {
      if (l.col !== c) return;
      try { l.cb(l.docId ? docSnap(c, l.docId) : colSnap(c, l.filters)); } catch (e) { console.error(e); }
    });
  }
  var ALL = ['config', 'meals', 'ingredients', 'counts', 'sales', 'expenses', 'withdrawals', 'moves', 'profiles'];
  function fireAll() { ALL.concat(Object.keys(cache)).forEach(function (c, i, a) { if (a.indexOf(c) === i) { col(c); fire(c); } }); }

  /* ---------- الكتابة: تُحفظ فوراً على الجهاز ثم تُرسل ---------- */
  function row(c, id, data) { return { col: c, id: id, date: data.date || null, data: data, updated_at: new Date().toISOString() }; }
  function write(c, id, data) {
    col(c)[id] = clone(data); outbox[c + '/' + id] = row(c, id, data);
    fire(c); saveLocal(); status();
    return flush();
  }
  var flushing = null;
  function flush() {
    if (flushing) return flushing.then(function () { return pending() && online && !offlineUser ? flush() : null; });
    if (!pending() || !online || offlineUser || !sb) { status(); return Promise.resolve(); }
    var keys = Object.keys(outbox), sent = {}, body = keys.map(function (k) { sent[k] = JSON.stringify(outbox[k]); return outbox[k]; });
    var chain = Promise.resolve();
    for (var i = 0; i < body.length; i += 500) (function (part) {
      chain = chain.then(function () { return sb.from('records').upsert(part).then(function (r) { if (r.error) throw r.error; }); });
    })(body.slice(i, i + 500));
    flushing = chain.then(function () {
      keys.forEach(function (k) { if (outbox[k] && JSON.stringify(outbox[k]) === sent[k]) delete outbox[k]; });
      lastErr = ''; saveLocal();
    }, function (e) {
      if (isNet(e)) { online = false; return; }
      // خطأ حقيقي (صلاحيات مثلاً): نُبقي العمليات محفوظة ونُظهر السبب
      lastErr = arMsg(e) + ' العمليات محفوظة على الجهاز ولم تُرسل.';
      var x = mkErr(e); throw x;
    }).then(function () { flushing = null; status(); }, function (e) { flushing = null; status(); throw e; });
    return flushing;
  }

  /* ---------- واجهة شبيهة بـ Firestore يستعملها التطبيق ---------- */
  function docRef(c, id) {
    return {
      id: id,
      set: function (data) { return write(c, id, data); },
      get: function () { return Promise.resolve(docSnap(c, id)); },
      onSnapshot: function (cb) { var l = { col: c, docId: id, cb: cb }; listeners.push(l); if (loaded) cb(docSnap(c, id)); return function () { listeners = listeners.filter(function (x) { return x !== l; }); }; }
    };
  }
  function query(c, filters) {
    return {
      where: function (f, op, v) { return query(c, filters.concat([[f, op, v]])); },
      get: function () { return Promise.resolve(colSnap(c, filters)); },
      onSnapshot: function (cb) { var l = { col: c, filters: filters, cb: cb }; listeners.push(l); if (loaded) cb(colSnap(c, filters)); return function () { listeners = listeners.filter(function (x) { return x !== l; }); }; },
      doc: function (id) { return docRef(c, id || uid()); }
    };
  }
  var db = {
    collection: function (c) { return query(c, []); },
    doc: function (path) { var p = path.split('/'); return docRef(p[0], p[1]); },
    importAll: function (rows) {
      rows.forEach(function (r) { col(r.col)[r.id] = clone(r.data); outbox[r.col + '/' + r.id] = row(r.col, r.id, r.data); });
      fireAll(); saveLocal(); status();
      return flush();
    }
  };

  /* ---------- التحميل من الخادم ---------- */
  function loadAll() {
    var out = [];
    function page(from) {
      return sb.from('records').select('col,id,data').range(from, from + 999).then(function (r) {
        if (r.error) throw r.error;
        out = out.concat(r.data);
        return r.data.length === 1000 ? page(from + 1000) : out;
      });
    }
    return page(0).then(function (rows) {
      var next = {};
      rows.forEach(function (r) { (next[r.col] || (next[r.col] = {}))[r.id] = r.data; });
      for (var k in outbox) { var o = outbox[k]; (next[o.col] || (next[o.col] = {}))[o.id] = o.data; } // العمليات غير المرسلة تبقى
      cache = next; online = true; lastErr = '';
      fireAll(); saveLocal(); status();
    });
  }
  var subscribed = false;
  function subscribe() {
    if (subscribed) return; subscribed = true;
    sb.channel('records-live').on('postgres_changes', { event: '*', schema: 'public', table: 'records' }, function (p) {
      var r = p.new && p.new.col ? p.new : p.old; if (!r || !r.col) return;
      if (outbox[r.col + '/' + r.id]) return; // تعديل محلي لم يُرسل بعد
      if (p.eventType === 'DELETE') delete col(r.col)[r.id]; else col(r.col)[r.id] = r.data;
      fire(r.col); saveLocal();
    }).subscribe(function (s) { if (s === 'SUBSCRIBED' && loaded) sync(); });
  }
  var syncP = null;
  function sync() {
    if (syncP) return syncP;
    syncP = refreshSession().then(function (ok) {
      if (!ok) return;
      return flush().catch(function () {}).then(loadAll).then(function () { subscribe(); return flush(); });
    }).catch(function (e) {
      if (isNet(e)) online = false; else lastErr = arMsg(e);
      status();
    }).then(function () { syncP = null; });
    return syncP;
  }
  function refreshSession() {
    return sb.auth.getSession().then(function (r) {
      var s = r.data && r.data.session;
      if (s) { session = s; offlineUser = false; online = true; rememberUser(); return true; }
      if (r.error && isNet(r.error)) { online = false; status(); return false; }
      if (offlineUser && navigator.onLine) { lastErr = 'انتهت الجلسة. اضغط «خروج» ثم سجّل الدخول لإرسال العمليات المحفوظة.'; status(); }
      return false;
    }, function (e) { online = false; status(); return false; });
  }
  addEventListener('online', function () { if (loaded) sync(); });
  addEventListener('offline', function () { online = false; status(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && loaded) sync(); });
  setInterval(function () { if (loaded && (pending() || !online) && navigator.onLine) sync(); }, 20000);

  /* ---------- المستخدم والتنزيلات ---------- */
  function rememberUser() { if (session && session.user) lsSet(LS_USER, JSON.stringify({ id: session.user.id, email: session.user.email, user_metadata: session.user.user_metadata || {} })); }
  function cfgDoc() { return col('config').main || null; }
  var user = {
    id: function () { return Promise.resolve(session.user.id); },
    isOwner: function () { var c = cfgDoc(); return Promise.resolve(!c || !c.ownerId || c.ownerId === session.user.id); },
    me: function () { return Promise.resolve({ name: myName() }); },
    profiles: function (ids) { var o = {}; ids.forEach(function (i) { var p = col('profiles')[i]; o[i] = p ? { name: p.name } : null; }); return Promise.resolve(o); }
  };
  function myName() { var m = session.user.user_metadata || {}; return m.name || (session.user.email || '').split('@')[0]; }
  var downloads = {
    save: function (o) {
      var blob = o.data instanceof Blob ? o.data : new Blob([o.data], { type: /\.json$/.test(o.filename) ? 'application/json' : 'application/octet-stream' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = o.filename;
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
      return Promise.resolve({ status: 'saved' });
    }
  };

  /* ---------- شاشة الإعداد والدخول ---------- */
  var readyRes; var ready = new Promise(function (r) { readyRes = r; });
  function show(id) { ['#au-setup', '#au-login'].forEach(function (s) { $(s).hidden = s !== id; }); $('#auth').hidden = !id; }
  function msg(t, bad) { var m = $('#au-msg'); m.textContent = t || ''; m.className = bad ? 'bad' : 'mut'; }
  function connect(url, key) {
    sb = self.supabase.createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } });
    return sb.auth.getSession().then(function (r) {
      var s = r.data && r.data.session;
      if (s) { session = s; online = true; rememberUser(); return start(); }
      var u = lsJSON(LS_USER);
      if (u && (isNet(r.error) || !navigator.onLine)) { session = { user: u }; offlineUser = true; online = false; return start(); }
      show('#au-login');
    }, function () {
      var u = lsJSON(LS_USER);
      if (u) { session = { user: u }; offlineUser = true; online = false; return start(); }
      show('#au-setup'); msg('لا يوجد اتصال بالإنترنت.', true);
    });
  }
  function start() {
    show(null);
    var saved = lsJSON(LS_DATA), u = lsJSON(LS_USER);
    var mine = saved && u && session && u.id === session.user.id;
    cache = mine ? saved : {}; outbox = (mine && lsJSON(LS_OUT)) || {};
    loaded = true; fireAll(); status();
    var p = col('profiles')[session.user.id];
    if (!p || p.name !== myName()) write('profiles', session.user.id, { name: myName(), email: session.user.email }).catch(function () {});
    var go = function () { readyRes({ use: function (n) { return Promise.resolve(n === 'db' ? db : n === 'user' ? user : n === 'downloads' ? downloads : null); } }); };
    if (mine && saved.config) { go(); sync(); }   // البيانات موجودة على الجهاز: افتح فوراً ثم زامن
    else sync().then(function () {
      if (!online && !mine) { show('#au-login'); msg('لا يوجد اتصال بالإنترنت. أول دخول يحتاج اتصالاً لتحميل البيانات.', true); return; }
      if (lastErr) { show('#au-login'); msg(lastErr, true); return; }
      go();
    });
  }
  function init() {
    if (!self.supabase) {
      var u = lsJSON(LS_USER);
      show('#au-setup'); msg(u ? 'تعذّر تحميل المنصة بدون إنترنت هذه المرة. افتحها مرة واحدة مع الاتصال لتُحفظ على الجهاز.' : 'تعذّر تحميل مكتبة Supabase. تأكد من الإنترنت ثم أعد تحميل الصفحة.', true); return;
    }
    var url = fixUrl(CFG.SUPABASE_URL || lsGet(LS_URL)), key = CFG.SUPABASE_ANON_KEY || lsGet(LS_KEY);
    if (!url || !key) { show('#au-setup'); if (url) { $('#au-url').value = url; $('#au-url').closest('label').hidden = true; } return; }
    connect(url, key).catch(function (e) { console.error(e); show('#au-setup'); msg(arMsg(e), true); });
  }
  document.addEventListener('DOMContentLoaded', function () {
    var who = $('.who'); if (who && !$('#net')) { var n = document.createElement('span'); n.id = 'net'; n.hidden = true; who.parentNode.insertBefore(n, who.nextSibling); }
    $('#au-setup').addEventListener('submit', function (e) {
      e.preventDefault();
      var url = fixUrl($('#au-url').value), key = $('#au-key').value.trim();
      if (!/^https:\/\/[^\/]+$/.test(url) || key.length < 20) { msg('أدخل رابط المشروع والمفتاح العام كما هما في Supabase.', true); return; }
      lsSet(LS_URL, url); lsSet(LS_KEY, key); msg('');
      connect(url, key).catch(function (e) { msg(arMsg(e), true); });
    });
    var mode = 'in';
    $('#au-toggle').addEventListener('click', function () {
      mode = mode === 'in' ? 'up' : 'in';
      $('#au-namel').hidden = mode === 'in';
      $('#au-go').textContent = mode === 'in' ? 'دخول' : 'إنشاء الحساب';
      $('#au-toggle').textContent = mode === 'in' ? 'ليس لديك حساب؟ أنشئ حساباً' : 'لديك حساب؟ سجّل الدخول';
      msg('');
    });
    $('#au-login').addEventListener('submit', function (e) {
      e.preventDefault();
      var em = $('#au-email').value.trim(), pw = $('#au-pass').value, nm = $('#au-name').value.trim();
      if (mode === 'up' && !nm) { msg('أدخل اسمك.', true); return; }
      $('#au-go').disabled = true; msg('جارٍ…');
      var p = mode === 'in' ? sb.auth.signInWithPassword({ email: em, password: pw }) : sb.auth.signUp({ email: em, password: pw, options: { data: { name: nm } } });
      p.then(function (r) {
        $('#au-go').disabled = false;
        if (r.error) { msg(arMsg(r.error), true); return; }
        if (!r.data.session) { msg('تم إنشاء الحساب. فعّله من الرسالة التي وصلت بريدك، أو عطّل «Confirm email» في Supabase، ثم سجّل الدخول.'); return; }
        session = r.data.session; offlineUser = false; online = true; rememberUser(); $('#au-pass').value = ''; msg('');
        if (loaded) { show(null); sync(); } else start();
      }, function (e) { $('#au-go').disabled = false; msg(arMsg(e), true); });
    });
    $('#au-reset').addEventListener('click', function () { lsSet(LS_URL, ''); lsSet(LS_KEY, ''); location.reload(); });
    init();
  });

  self.AppDB = {
    ready: function () { return ready; },
    logout: function () {
      if (pending() && !confirm('توجد ' + pending() + ' عملية لم تُرسل بعد بسبب انقطاع الإنترنت. إن خرجت الآن ستضيع. هل تريد الخروج؟')) return;
      [LS_DATA, LS_OUT, LS_USER].forEach(function (k) { lsSet(k, ''); });
      var done = function () { location.reload(); };
      if (sb) sb.auth.signOut().then(done, done); else done();
    },
    db: function () { return db; },
    myId: function () { return session && session.user.id; }
  };
})();
