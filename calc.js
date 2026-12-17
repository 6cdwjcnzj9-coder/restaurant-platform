/* محرك الحسابات — دوال نقية قابلة للاختبار. كل المبالغ تُحسب بالخُمس/السنتيم كأعداد صحيحة لتفادي أخطاء الكسور العشرية */
(function (root) {
  'use strict';
  const toC = x => Math.round((Number(x) || 0) * 100);      // إلى وحدات صحيحة
  const fromC = c => c / 100;
  const r2 = x => fromC(toC(x));
  const qtyOf = q => { const n = Math.floor(Number(q)); return Number.isFinite(n) && n > 0 ? n : 0; };
  const live = d => d && !d.void;

  /* حساب مبيعات قائمة وجبات: items = [{mealId,name,price,cost,qty}] */
  function saleTotals(items) {
    let s = 0, c = 0, n = 0; const lines = [];
    for (const it of items || []) {
      const q = qtyOf(it.qty); if (!q) continue;
      const ls = toC(it.price) * q, lc = toC(it.cost) * q;
      s += ls; c += lc; n += q;
      lines.push({ mealId: it.mealId, name: it.name, price: r2(it.price), cost: r2(it.cost), qty: q,
        sales: fromC(ls), costTotal: fromC(lc), profit: fromC(ls - lc) });
    }
    return { sales: fromC(s), cost: fromC(c), profit: fromC(s - c), count: n, lines };
  }

  const inRange = (d, from, to) => d.date >= from && d.date <= to;

  /* ملخص فترة. rawCats: تصنيفات المواد الخام التي تدخل في تكلفة الوجبات (تُخصم من الصندوق لا من الربح مرتين) */
  function summarize(data, from, to, rawCats) {
    const raw = new Set(rawCats || []);
    const sales = (data.sales || []).filter(d => live(d) && inRange(d, from, to));
    const exps = (data.expenses || []).filter(d => live(d) && inRange(d, from, to));
    const wds = (data.withdrawals || []).filter(d => live(d) && inRange(d, from, to));
    const moves = (data.moves || []).filter(d => live(d) && inRange(d, from, to));
    let s = 0, c = 0, n = 0, op = 0, rw = 0, wd = 0, mi = 0, mo = 0;
    const meals = {}, cats = {}, byPartner = {}, days = {};
    const day = k => days[k] || (days[k] = { sales: 0, cost: 0, op: 0 });
    for (const d of sales) {
      const t = saleTotals(d.items);
      s += toC(t.sales); c += toC(t.cost); n += t.count;
      const dd = day(d.date); dd.sales += toC(t.sales); dd.cost += toC(t.cost);
      for (const l of t.lines) {
        const k = l.mealId || l.name;
        const m = meals[k] || (meals[k] = { name: l.name, qty: 0, sales: 0, cost: 0 });
        m.qty += l.qty; m.sales += toC(l.sales); m.cost += toC(l.costTotal);
      }
    }
    for (const d of exps) {
      const a = toC(d.amount);
      cats[d.category] = (cats[d.category] || 0) + a;
      if (raw.has(d.category)) rw += a; else { op += a; day(d.date).op += a; }
    }
    for (const d of wds) { const a = toC(d.amount); wd += a; byPartner[d.partner] = (byPartner[d.partner] || 0) + a; }
    for (const d of moves) { const a = toC(d.amount); if (d.dir === 'in') mi += a; else mo += a; }
    const gross = s - c, net = gross - op;
    const cashIn = s + mi, cashOut = op + rw + wd + mo;
    const conv = o => { const r = {}; for (const k in o) r[k] = fromC(o[k]); return r; };
    return {
      from, to,
      sales: fromC(s), mealCost: fromC(c), gross: fromC(gross), count: n,
      opExpenses: fromC(op), rawPurchases: fromC(rw), allExpenses: fromC(op + rw),
      net: fromC(net), withdrawals: fromC(wd), byPartner: conv(byPartner),
      movesIn: fromC(mi), movesOut: fromC(mo),
      cashIn: fromC(cashIn), cashOut: fromC(cashOut), cashNet: fromC(cashIn - cashOut),
      byCategory: conv(cats),
      meals: Object.values(meals).map(m => ({ name: m.name, qty: m.qty, sales: fromC(m.sales), cost: fromC(m.cost), profit: fromC(m.sales - m.cost) }))
        .sort((a, b) => b.sales - a.sales),
      days: Object.keys(days).sort().map(k => ({ date: k, sales: fromC(days[k].sales), profit: fromC(days[k].sales - days[k].cost - days[k].op) }))
    };
  }

  /* أثر عملية على الصندوق بالوحدات الصحيحة */
  function cashEffect(kind, d) {
    if (!live(d)) return 0;
    if (kind === 'sales') return toC(saleTotals(d.items).sales);
    if (kind === 'expenses' || kind === 'withdrawals') return -toC(d.amount);
    if (kind === 'moves') return d.dir === 'in' ? toC(d.amount) : -toC(d.amount);
    return 0;
  }

  /* آخر نقطة ارتكاز (جرد فعلي) حتى تاريخ معين، أو الرصيد الافتتاحي */
  function anchorFor(counts, config, upto) {
    let best = null;
    for (const k of counts || []) {
      if (!live(k) || k.date > upto) continue;
      if (!best || k.date > best.date || (k.date === best.date && (k.at || 0) > (best.at || 0))) best = k;
    }
    if (best) return { date: best.date, at: best.at || 0, amount: Number(best.counted) || 0, fromCount: true };
    const sd = (config && config.startDate) || '0000-01-01';
    return { date: prevDay(sd), at: Infinity, amount: Number(config && config.openingCash) || 0, fromCount: false, startDate: sd };
  }

  /* الرصيد المحاسبي حتى نهاية تاريخ upto (شاملاً). upToAt: لاحتساب الحركات المسجلة قبل لحظة معينة في نفس اليوم */
  function balance(data, counts, config, upto, upToAt) {
    const a = anchorFor(counts, config, upto);
    let c = toC(a.amount);
    for (const kind of ['sales', 'expenses', 'withdrawals', 'moves']) {
      for (const d of data[kind] || []) {
        if (!live(d) || d.date > upto) continue;
        let after;
        if (a.fromCount) after = d.date > a.date || (d.date === a.date && (d.at || 0) > a.at);
        else after = d.date >= a.startDate;
        if (!after) continue;
        if (upToAt != null && d.date === upto && (d.at || 0) > upToAt) continue;
        c += cashEffect(kind, d);
      }
    }
    return { balance: fromC(c), anchor: a };
  }

  /* توزيع الأرباح على الشركاء: partners=[{id,name,pct}]; آخر شريك يأخذ باقي التقريب حتى يتطابق المجموع */
  function splitProfit(net, partners, withdrawnBy) {
    const total = toC(net); let used = 0;
    return (partners || []).map((p, i, arr) => {
      const share = i === arr.length - 1 ? total - used : Math.round(total * (Number(p.pct) || 0) / 100);
      used += share;
      const w = toC((withdrawnBy || {})[p.id] || 0);
      return { id: p.id, name: p.name, pct: Number(p.pct) || 0, share: fromC(share), withdrawn: fromC(w), remaining: fromC(share - w) };
    });
  }

  /* سعر الوحدة لمكوّن: سعر الشراء ÷ الكمية المشتراة */
  function unitPrice(i) { const q = Number(i && i.packQty); return q > 0 ? (Number(i.packPrice) || 0) / q : 0; }
  /* تكلفة وصفة: recipe=[{ingId,qty}] لعدد yieldN من الوجبات، + extra لكل وجبة */
  function recipeCost(recipe, ings, yieldN, extra) {
    const by = {}; for (const i of ings || []) by[i.id] = i;
    let t = 0; const lines = [];
    (recipe || []).forEach((r, k) => {
      const i = by[r.ingId], q = Number(r.qty);
      if (!i || !(q > 0)) return;
      const up = unitPrice(i), lc = up * q; t += lc;
      lines.push({ k, ingId: i.id, name: i.name, unit: i.unit, qty: q, unitPrice: r2(up), cost: r2(lc) });
    });
    const y = Math.max(1, Math.floor(Number(yieldN)) || 1), ex = r2(Math.max(0, Number(extra) || 0));
    return { lines, total: r2(t), yield: y, extra: ex, perMeal: r2(t / y + ex) };
  }

  function validateMeal(m) {
    const e = [];
    if (!m.name || !String(m.name).trim()) e.push('اسم الوجبة مطلوب');
    if (!(Number(m.price) > 0)) e.push('سعر البيع يجب أن يكون أكبر من صفر');
    if (!(Number(m.cost) >= 0) || m.cost === '' || m.cost == null) e.push('تكلفة الإعداد يجب أن تكون صفراً أو أكثر');
    return e;
  }
  function validateAmount(a) { return Number(a) > 0 && Number.isFinite(Number(a)) ? [] : ['المبلغ يجب أن يكون رقماً أكبر من صفر']; }
  function validatePartners(ps) {
    const sum = (ps || []).reduce((t, p) => t + toC(p.pct), 0);
    return sum === 10000 ? [] : ['مجموع نسب الملكية يجب أن يساوي 100%'];
  }

  /* تواريخ محلية بصيغة YYYY-MM-DD */
  const pad = n => String(n).padStart(2, '0');
  const fmtD = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parseD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return fmtD(d); };
  function prevDay(s) { return s === '0000-01-01' ? s : addDays(s, -1); }
  function period(kind, ref) {
    const d = parseD(ref);
    if (kind === 'day') return { from: ref, to: ref };
    if (kind === 'week') { const wd = (d.getDay() + 6) % 7; const f = addDays(ref, -wd); return { from: f, to: addDays(f, 6) }; } // الأسبوع من الاثنين
    if (kind === 'month') { const f = new Date(d.getFullYear(), d.getMonth(), 1), t = new Date(d.getFullYear(), d.getMonth() + 1, 0); return { from: fmtD(f), to: fmtD(t) }; }
    if (kind === 'year') return { from: d.getFullYear() + '-01-01', to: d.getFullYear() + '-12-31' };
    throw new Error('period');
  }

  const C = { r2, toC, fromC, qtyOf, saleTotals, summarize, balance, anchorFor, splitProfit,
    validateMeal, validateAmount, unitPrice, recipeCost, validatePartners, fmtD, parseD, addDays, period };
  if (typeof module !== 'undefined' && module.exports) module.exports = C; else root.Calc = C;
})(typeof self !== 'undefined' ? self : this);
