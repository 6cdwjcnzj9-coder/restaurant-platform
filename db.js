/* طبقة البيانات: تربط المنصة بقاعدة بيانات Supabase مشتركة بين الشريكين، مع تحديث فوري */
(function () {
  'use strict';
  var LS_URL = 'rp_sb_url', LS_KEY = 'rp_sb_key';
  var CFG = self.APP_CONFIG || {};
  var sb = null, session = null;
  var cache = {};          // col -> { id: data }
  var listeners = [];      // {col, docId, filter, cb}
  var loaded = false;

  function $(s) { return document.querySelector(s); }
  function lsGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function uid() {
    if (self.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    var s = ''; for (var i = 0; i < 20; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'.charAt(Math.floor(Math.random() * 36));
    return s;
  }
  /* يقبل الرابط بأي شكل نُسخ به (مع /rest/v1 أو رابط لوحة التحكم) ويعيده إلى https://REF.supabase.co */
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
  function mkErr(e) { var x = new Error(((e && e.code) ? e.code + ': ' : '') + ((e && e.message) || 'db')); x.code = (e && e.code === '42501') ? 'invalid_argument' : 'unavailable'; return x; }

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

  /* ---------- واجهة شبيهة بـ Firestore يستعملها التطبيق ---------- */
  function write(c, id, data) {
    var prev = col(c)[id];
    col(c)[id] = clone(data); fire(c);
    return sb.from('records').upsert({ col: c, id: id, date: data.date || null, data: data, updated_at: new Date().toISOString() })
      .then(function (r) {
        if (r.error) { if (prev) col(c)[id] = prev; else delete col(c)[id]; fire(c); throw mkErr(r.error); }
      });
  }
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
    importAll: function (rows) { // rows: [{col,id,data}]
      rows.forEach(function (r) { col(r.col)[r.id] = clone(r.data); });
      Object.keys(cache).forEach(fire);
      var body = rows.map(function (r) { return { col: r.col, id: r.id, date: r.data.date || null, data: r.data, updated_at: new Date().toISOString() }; });
      var chain = Promise.resolve();
      for (var i = 0; i < body.length; i += 500) (function (part) {
        chain = chain.then(function () { return sb.from('records').upsert(part).then(function (r) { if (r.error) throw mkErr(r.error); }); });
      })(body.slice(i, i + 500));
      return chain;
    }
  };

  function loadAll() {
    var out = [];
    function page(from) {
      return sb.from('records').select('col,id,data').range(from, from + 999).then(function (r) {
        if (r.error) throw mkErr(r.error);
        out = out.concat(r.data);
        return r.data.length === 1000 ? page(from + 1000) : out;
      });
    }
    return page(0).then(function (rows) {
      cache = {};
      rows.forEach(function (r) { col(r.col)[r.id] = r.data; });
      loaded = true;
      Object.keys(cache).forEach(fire);
      ['config', 'meals', 'ingredients', 'counts', 'sales', 'expenses', 'withdrawals', 'moves'].forEach(function (c) { col(c); fire(c); });
    });
  }
  function subscribe() {
    sb.channel('records-live').on('postgres_changes', { event: '*', schema: 'public', table: 'records' }, function (p) {
      var r = p.new && p.new.col ? p.new : p.old; if (!r || !r.col) return;
      if (p.eventType === 'DELETE') delete col(r.col)[r.id]; else col(r.col)[r.id] = r.data;
      fire(r.col);
    }).subscribe(function (status) {
      if (status === 'SUBSCRIBED' && loaded) loadAll(); // إعادة المزامنة بعد انقطاع
    });
    document.addEventListener('visibilitychange', function () { if (!document.hidden && loaded) loadAll().catch(function () {}); });
  }

  /* ---------- المستخدم والتنزيلات ---------- */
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
    var inf = $('#au-info'); if (inf) inf.textContent = 'v6 • ' + url + ' • ' + key.slice(0, 14) + '…';
    sb = self.supabase.createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } });
    return sb.auth.getSession().then(function (r) {
      session = r.data && r.data.session;
      if (session) return start(); show('#au-login');
    });
  }
  function start() {
    show(null);
    return loadAll().then(function () {
      subscribe();
      var p = col('profiles')[session.user.id];
      if (!p || p.name !== myName()) write('profiles', session.user.id, { name: myName(), email: session.user.email }).catch(function () {});
      readyRes({ use: function (n) { return Promise.resolve(n === 'db' ? db : n === 'user' ? user : n === 'downloads' ? downloads : null); } });
    }).catch(function (e) {
      console.error(e); show('#au-login');
      msg('تعذّر الوصول إلى البيانات. تأكد من تنفيذ ملف schema.sql في Supabase ومن الإنترنت. (' + ((e && (e.message || e.code)) || '') + ')', true);
    });
  }
  function init() {
    if (!self.supabase) { show('#au-setup'); msg('تعذّر تحميل مكتبة Supabase. تأكد من الإنترنت ثم أعد تحميل الصفحة.', true); return; }
    var url = fixUrl(CFG.SUPABASE_URL || lsGet(LS_URL)), key = CFG.SUPABASE_ANON_KEY || lsGet(LS_KEY);
    if (!url || !key) { show('#au-setup'); if (url) { $('#au-url').value = url; $('#au-url').closest('label').hidden = true; } return; }
    connect(url, key).catch(function (e) { console.error(e); show('#au-setup'); msg('بيانات الربط غير صحيحة.', true); });
  }
  document.addEventListener('DOMContentLoaded', function () {
    $('#au-setup').addEventListener('submit', function (e) {
      e.preventDefault();
      var url = fixUrl($('#au-url').value), key = $('#au-key').value.trim();
      if (!/^https:\/\/[^\/]+$/.test(url) || key.length < 20) { msg('أدخل رابط المشروع ومفتاح anon/publishable كما هما في Supabase.', true); return; }
      lsSet(LS_URL, url); lsSet(LS_KEY, key); msg('');
      connect(url, key).catch(function () { msg('تعذّر الاتصال. تحقق من الرابط والمفتاح.', true); });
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
        if (r.error) { msg(r.error.message === 'Invalid login credentials' ? 'البريد أو كلمة المرور غير صحيحة.' : r.error.message, true); return; }
        if (!r.data.session) { msg('تم إنشاء الحساب. فعّله من الرسالة التي وصلت بريدك، أو عطّل «Confirm email» في Supabase، ثم سجّل الدخول.'); return; }
        session = r.data.session; $('#au-pass').value = ''; msg(''); start();
      });
    });
    $('#au-reset').addEventListener('click', function () { lsSet(LS_URL, ''); lsSet(LS_KEY, ''); location.reload(); });
    init();
  });

  self.AppDB = {
    ready: function () { return ready; },
    logout: function () { if (sb) sb.auth.signOut().then(function () { location.reload(); }); },
    db: function () { return db; },
    myId: function () { return session && session.user.id; }
  };
})();
