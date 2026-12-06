/* Корзинка — движок: подбор меню, цены, акции, список покупок.
   Работает и в браузере (window.Engine), и в node (module.exports) для тестов. */
(function (root) {
  "use strict";

  var D = { products: {}, plist: [], depts: [], recipes: [], rmap: {}, cats: [], deals: null, rate: 11 };

  var SLOT_NAMES = { b: "Завтрак", l: "Обед", d: "Ужин", s: "Перекус" };
  var MAINS = ["myas", "ryba", "ovosh"];
  var BASIC_DEFAULT = ["salt", "blackpepper", "oil"];
  var DOW = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

  function init(data) {
    D.depts = data.depts || [];
    D.cats = data.cats || [];
    D.products = {}; D.plist = [];
    (data.products || []).concat((data.userRecipes && data.userRecipes.products) || []).forEach(function (p) {
      if (!p || !p.id || D.products[p.id]) return;
      p.packs = (p.packs && p.packs.length) ? p.packs : [[p.u === "pcs" ? 1 : 100, 3]];
      p.tags = p.tags || []; p.kw = p.kw || [];
      D.products[p.id] = p; D.plist.push(p);
    });
    D.recipes = []; D.rmap = {};
    (data.recipes || []).concat((data.userRecipes && data.userRecipes.recipes) || []).forEach(function (r) {
      if (!r || !r.id || D.rmap[r.id]) return;
      r.i = (r.i || []).filter(function (x) { return D.products[x[0]]; });
      if (!r.i.length) return;
      r.tags = r.tags || []; r.eq = r.eq || ""; r.st = r.st || [];
      D.recipes.push(r); D.rmap[r.id] = r;
    });
    D.deals = data.deals || { stores: {} };
    D.rate = (data.rate && data.rate.uah_per_pln) || 11;
    D.rateInfo = data.rate || {};
    // Сопоставление акций с продуктами (если робот не указал product_id — ищем по ключевым словам)
    Object.keys(D.deals.stores || {}).forEach(function (st) {
      (D.deals.stores[st].items || []).forEach(function (it) {
        if (!it.product_id || !D.products[it.product_id]) it.product_id = matchProduct(it.name);
      });
    });
  }

  function matchProduct(name) {
    if (!name) return null;
    var n = String(name).toLowerCase();
    var best = null, bestLen = 0;
    D.plist.forEach(function (p) {
      p.kw.forEach(function (k) {
        if (k && n.indexOf(k.toLowerCase()) >= 0 && k.length > bestLen) { best = p.id; bestLen = k.length; }
      });
    });
    return best;
  }

  /* ---------- утилиты ---------- */
  function rng(seed) { // mulberry32
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function iso(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function parseISO(s) { var p = String(s).split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
  function dowIdx(d) { return (d.getDay() + 6) % 7; } // Пн=0
  function shortDate(s) { var d = typeof s === "string" ? parseISO(s) : s; return d.getDate() + "." + pad(d.getMonth() + 1); }
  function portions(q) { return Math.max(1, (q.adults || 0) + 0.6 * (q.kids || 0)); }

  /* ---------- проверки рецептов ---------- */
  function equipOk(r, q) {
    if (!r.eq) return true;
    var have = q.equip || [];
    return r.eq.split(",").every(function (g) {
      return !g || g.split("|").some(function (a) { return have.indexOf(a) >= 0; });
    });
  }
  function missingEquip(r, q) {
    if (!r.eq) return [];
    var have = q.equip || [], miss = [];
    r.eq.split(",").forEach(function (g) {
      if (g && !g.split("|").some(function (a) { return have.indexOf(a) >= 0; })) miss.push(g.split("|")[0]);
    });
    return miss;
  }
  function recipeTags(r) { // m/pk/f по продуктам
    var t = {};
    r.i.forEach(function (x) { (D.products[x[0]].tags || []).forEach(function (g) { t[g] = 1; }); });
    return t;
  }
  function dietOk(r, q) {
    var diet = q.diet || [], t = recipeTags(r);
    if (diet.indexOf("veg") >= 0 && (t.m || t.f)) return false;
    if (diet.indexOf("pesc") >= 0 && t.m) return false;
    if (diet.indexOf("nopork") >= 0 && t.pk) return false;
    return true;
  }
  function dislikeOk(r, q) {
    var dl = q.dislikes || [];
    return !r.i.some(function (x) { return dl.indexOf(x[0]) >= 0; });
  }
  function recipeOk(r, q) { return equipOk(r, q) && dietOk(r, q) && dislikeOk(r, q); }

  /* ---------- цены и акции ---------- */
  function regUnit(p) { // самая выгодная цена за единицу среди упаковок
    var best = Infinity;
    p.packs.forEach(function (pk) { best = Math.min(best, pk[1] / pk[0]); });
    return best;
  }
  function dealUnitInfo(it, p) {
    var u = String(it.unit || "").toLowerCase();
    var loose = (u === "kg" || u === "l") && p.u !== "pcs";
    var size = loose ? null : (+it.size || p.packs[0][0]);
    var unit = loose ? it.price / 1000 : it.price / size;
    return { loose: loose, size: size, unit: unit };
  }
  function dealValid(it, date, q, allowSoon) {
    var d = iso(date);
    var to = it.to || "2999-01-01", from = it.from || "2000-01-01";
    if (to < d) return false;
    var lim = iso(addDays(date, allowSoon ? 7 : 1));
    if (from > lim) return false;
    if (it.card && q && !q.card) return false;
    return true;
  }
  function dealFor(pid, store, q, date) {
    var st = D.deals.stores && D.deals.stores[store];
    if (!st) return null;
    var p = D.products[pid], best = null, bu = Infinity;
    (st.items || []).forEach(function (it) {
      if (it.product_id !== pid || !(it.price > 0) || !dealValid(it, date, q)) return;
      var inf = dealUnitInfo(it, p);
      if (inf.unit < bu) { bu = inf.unit; best = { it: it, loose: inf.loose, size: inf.size, unit: inf.unit }; }
    });
    return best;
  }
  function effUnit(pid, store, q, date) {
    var p = D.products[pid], reg = regUnit(p), d = dealFor(pid, store, q, date);
    return d && d.unit < reg ? d.unit : reg;
  }

  function pantryHas(q, pid) { var v = (q.pantry || {})[pid]; return v === true ? Infinity : (+v || 0); }

  function recipeCost(r, q, store, date, P) {
    var c = 0, saving = 0;
    r.i.forEach(function (x) {
      var need = x[1] * P - pantryHas(q, x[0]);
      if (need <= 0) return;
      var p = D.products[x[0]], reg = regUnit(p), e = effUnit(x[0], store, q, date);
      c += need * e; saving += need * (reg - e);
    });
    return { cost: c, saving: saving };
  }

  /* ---------- даты плана ---------- */
  function planDays(q, start) {
    var days = (q.days || []).slice().sort(function (a, b) { return a - b; });
    var todayDow = dowIdx(start);
    return days.map(function (dw) {
      var off = (dw - todayDow + 7) % 7;
      var date = addDays(start, off);
      return { dow: dw, date: iso(date), label: DOW[dw] + " " + shortDate(date) };
    }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  }

  /* ---------- пулы блюд для приёмов пищи ---------- */
  function poolFor(slot) {
    if (slot === "b") return ["zav"];
    if (slot === "l") return ["perv"].concat(MAINS);
    if (slot === "d") return MAINS.concat(["salat"]);
    return ["perek", "desert", "vkus"];
  }
  function slotsForCat(c) {
    if (c === "zav") return ["b"];
    if (c === "perv") return ["l", "d"];
    if (MAINS.indexOf(c) >= 0) return ["d", "l"];
    if (c === "salat") return ["d", "l", "s"];
    if (c === "garn") return [];
    return ["s"];
  }

  /* ---------- генерация плана ---------- */
  function generate(q, opts) {
    opts = opts || {};
    var seed = opts.seed || (Date.now() % 1e9);
    var rand = rng(seed);
    var start = opts.start ? parseISO(opts.start) : new Date();
    start = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    var store = opts.store || q.store || "biedronka";
    var P = portions(q);
    var style = q.style || [], diet = q.diet || [];
    var meals = ["b", "l", "d", "s"].filter(function (m) { return (q.meals || []).indexOf(m) >= 0; });
    var days = planDays(q, start);
    var plan = { v: 2, seed: seed, created: iso(start), store: store, P: P, days: [], warn: [] };
    days.forEach(function (d) { plan.days.push({ dow: d.dow, date: d.date, label: d.label, e: {} }); });
    if (!days.length || !meals.length) return plan;

    var eligible = D.recipes.filter(function (r) { return recipeOk(r, q); });
    var quickOk = style.indexOf("quick") >= 0;
    var used = {}, planned = {};
    var bidN = 0;
    var avg = 0;
    eligible.forEach(function (r) { avg += recipeCost(r, q, store, start, 1).cost; });
    avg = Math.max(1, avg / Math.max(1, eligible.length));

    function addPlanned(r) { r.i.forEach(function (x) { planned[x[0]] = (planned[x[0]] || 0) + 1; }); }
    function nonBasic(r) { return r.i.filter(function (x) { return (D.products[x[0]].tags || []).indexOf("basic") < 0; }); }

    function score(r, slot, dayIdx) {
      var s = rand() * 1.4;
      var rc = recipeCost(r, q, store, start, 1);
      var nb = nonBasic(r), nbn = Math.max(1, nb.length);
      var home = nb.filter(function (x) { return pantryHas(q, x[0]) > 0; }).length / nbn;
      var ov = nb.filter(function (x) { return planned[x[0]]; }).length / nbn;
      s += (rc.saving / Math.max(0.5, rc.cost + rc.saving)) * (style.indexOf("deals") >= 0 ? 6 : 3);
      s += home * 1.5 + ov * 1.2;
      s -= (rc.cost / avg) * (style.indexOf("cheap") >= 0 ? 2.2 : 0.8);
      s -= (used[r.id] || 0) * 5;
      if (slot === "l" && r.c === "perv") s += 1.5;
      if (slot === "d" && r.c === "salat") s += (diet.indexOf("light") >= 0 ? 0.6 : -1.6);
      if (style.indexOf("classic") >= 0 && r.tags.indexOf("k") >= 0) s += 1;
      if (diet.indexOf("light") >= 0 && r.tags.indexOf("l") >= 0) s += 0.8;
      if (diet.indexOf("protein") >= 0 && r.tags.indexOf("b") >= 0) s += 1;
      if (quickOk) s += r.t <= 30 ? 0.8 : -1.8;
      if (style.indexOf("minimal") >= 0 && (!r.eq || r.eq.split(",").length <= 1)) s += 0.6;
      if (r.user) s += 0.4;
      // разнообразие: не то же самое направление два дня подряд
      if (dayIdx > 0) {
        var prev = plan.days[dayIdx - 1].e[slot];
        if (prev && D.rmap[prev.r] && D.rmap[prev.r].c === r.c && r.c !== "zav") s -= 0.5;
      }
      return s;
    }

    function pick(slot, dayIdx, cats) {
      var best = null, bs = -Infinity;
      eligible.forEach(function (r) {
        if ((cats || poolFor(slot)).indexOf(r.c) < 0) return;
        var sc = score(r, slot, dayIdx);
        if (sc > bs) { bs = sc; best = r; }
      });
      return best;
    }

    function pickSide(main, dayIdx) {
      var prevSide = null;
      if (dayIdx > 0) Object.keys(plan.days[dayIdx - 1].e).forEach(function (k) { var e = plan.days[dayIdx - 1].e[k]; if (e.side) prevSide = e.side; });
      var best = null, bs = -Infinity;
      eligible.forEach(function (r) {
        if (r.c !== "garn") return;
        var sc = score(r, "side", dayIdx) - (r.id === prevSide ? 3 : 0);
        if ((q.wishes || []).indexOf(r.id) >= 0) sc += 4;
        if (sc > bs) { bs = sc; best = r; }
      });
      return best ? best.id : null;
    }

    function place(dayIdx, slot, r, wish) {
      var batch = (r.c === "perv") || (style.indexOf("vprok") >= 0 && MAINS.indexOf(r.c) >= 0);
      var bid = "b" + (++bidN);
      var entry = { r: r.id, bid: bid, por: P, wish: !!wish };
      if (r.side) entry.side = pickSide(r, dayIdx);
      plan.days[dayIdx].e[slot] = entry;
      used[r.id] = (used[r.id] || 0) + 1;
      addPlanned(r);
      if (entry.side) { used[entry.side] = (used[entry.side] || 0) + 1; addPlanned(D.rmap[entry.side]); }
      if (batch && dayIdx + 1 < plan.days.length) {
        // остатки на следующий день: суп — на обед, «впрок» — на тот же приём
        var nd = plan.days[dayIdx + 1];
        var target = r.c === "perv" ? (meals.indexOf("l") >= 0 ? "l" : slot) : slot;
        if (!nd.e[target] && nextDayIsConsecutive(dayIdx)) {
          nd.e[target] = { r: r.id, bid: bid, lo: true, side: entry.side };
          entry.por = P * 2;
        }
      }
    }
    function nextDayIsConsecutive(i) {
      var a = parseISO(plan.days[i].date), b = parseISO(plan.days[i + 1].date);
      return (b - a) / 864e5 <= 1.5;
    }

    // 1) сначала ставим блюда, которые хочется
    var wishes = (q.wishes || []).map(function (id) { return D.rmap[id]; }).filter(Boolean);
    wishes.forEach(function (r) {
      if (r.c === "garn") return;
      if (!recipeOk(r, q)) { plan.warn.push("«" + r.n + "» не подходит под твою технику/питание"); return; }
      var slots = slotsForCat(r.c).filter(function (s) { return meals.indexOf(s) >= 0; });
      if (!slots.length) { plan.warn.push("«" + r.n + "» — нет подходящего приёма пищи"); return; }
      var done = false;
      slots.forEach(function (slot) {
        if (done) return;
        var order = plan.days.map(function (d, i) { return i; });
        // равномерно по неделе
        order.sort(function (a, b) {
          var wa = Object.keys(plan.days[a].e).filter(function (k) { return plan.days[a].e[k].wish; }).length;
          var wb = Object.keys(plan.days[b].e).filter(function (k) { return plan.days[b].e[k].wish; }).length;
          return wa - wb || a - b;
        });
        for (var k = 0; k < order.length; k++) {
          if (!plan.days[order[k]].e[slot]) { place(order[k], slot, r, true); done = true; break; }
        }
      });
    });

    // 2) заполняем остальное
    plan.days.forEach(function (d, i) {
      meals.forEach(function (slot) {
        if (d.e[slot]) return;
        var r = pick(slot, i);
        if (r) place(i, slot, r, false);
      });
    });

    // 3) подгоняем под бюджет
    if (q.budget && !opts.noBudget) fitBudget(plan, q, eligible);
    return plan;
  }

  function entries(plan) { // все записи
    var out = [];
    plan.days.forEach(function (d, di) {
      ["b", "l", "d", "s"].forEach(function (slot) { if (d.e[slot]) out.push({ di: di, slot: slot, e: d.e[slot] }); });
    });
    return out;
  }

  function setEntry(plan, di, slot, rid, q) {
    var e = plan.days[di].e[slot];
    if (!e) return;
    var bid = e.bid, r = D.rmap[rid];
    var side = null;
    if (r.side) side = (e.side && D.rmap[e.side]) ? e.side : firstSide(q);
    entries(plan).forEach(function (x) {
      if (x.e.bid === bid) { x.e.r = rid; if (side) x.e.side = side; else delete x.e.side; }
    });
  }
  function firstSide(q) {
    var s = D.recipes.filter(function (r) { return r.c === "garn" && recipeOk(r, q); });
    return s.length ? s[0].id : null;
  }

  function fitBudget(plan, q, eligible) {
    var store = plan.store, start = parseISO(plan.created);
    var locked = {};
    for (var iter = 0; iter < 80; iter++) {
      var total = buildList(plan, q, store).total;
      if (total <= q.budget) { plan.overBudget = false; return; }
      // самая дорогая замена, которая сильнее всего снижает итог
      var bestGain = 0, bestMove = null;
      entries(plan).forEach(function (x) {
        if (x.e.lo || x.e.wish || locked[x.e.bid]) return;
        var cur = D.rmap[x.e.r];
        var cands = eligible.filter(function (r) {
          return poolFor(x.slot).indexOf(r.c) >= 0 && r.id !== cur.id;
        });
        var curCost = recipeCost(cur, q, store, start, x.e.por).cost + (x.e.side ? recipeCost(D.rmap[x.e.side], q, store, start, x.e.por).cost : 0);
        cands.forEach(function (r) {
          var c = recipeCost(r, q, store, start, x.e.por).cost + (r.side ? 1.2 * x.e.por : 0);
          var gain = curCost - c;
          if (gain > bestGain) { bestGain = gain; bestMove = { x: x, r: r }; }
        });
        // попробовать дешевле гарнир
        if (x.e.side) {
          var sc = recipeCost(D.rmap[x.e.side], q, store, start, x.e.por).cost;
          eligible.forEach(function (r) {
            if (r.c !== "garn" || r.id === x.e.side) return;
            var g = sc - recipeCost(r, q, store, start, x.e.por).cost;
            if (g > bestGain) { bestGain = g; bestMove = { x: x, side: r }; }
          });
        }
      });
      if (!bestMove) break;
      if (bestMove.side) {
        var bid = bestMove.x.e.bid;
        entries(plan).forEach(function (y) { if (y.e.bid === bid) y.e.side = bestMove.side.id; });
      } else {
        setEntry(plan, bestMove.x.di, bestMove.x.slot, bestMove.r.id, q);
      }
      locked[bestMove.x.e.bid] = (locked[bestMove.x.e.bid] || 0) + 1;
      if (locked[bestMove.x.e.bid] > 2) locked[bestMove.x.e.bid] = true;
    }
    plan.overBudget = buildList(plan, q, store).total > q.budget;
  }

  /* ---------- список покупок ---------- */
  function needs(plan) {
    var n = {};
    entries(plan).forEach(function (x) {
      if (x.e.lo) return;
      [x.e.r, x.e.side].forEach(function (rid) {
        var r = rid && D.rmap[rid];
        if (!r) return;
        r.i.forEach(function (it) { n[it[0]] = (n[it[0]] || 0) + it[1] * x.e.por; });
      });
    });
    return n;
  }

  function buyOptions(p, need, deal) {
    var opts = [];
    if (p.loose) {
      var amt = Math.ceil(need / 50) * 50, u = regUnit(p);
      opts.push({ amt: amt, cost: amt * u, text: "≈ " + fmtAmt(amt, p) + " на развес", loose: true });
    }
    p.packs.forEach(function (pk) {
      var k = Math.ceil(need / pk[0]);
      opts.push({ amt: k * pk[0], cost: k * pk[1], k: k, size: pk[0], text: k + " × " + fmtAmt(pk[0], p) });
    });
    opts.sort(function (a, b) { return a.cost - b.cost || a.amt - b.amt; });
    var reg = opts[0];
    var best = reg, hint = null;
    if (deal) {
      var dopt;
      if (deal.loose) {
        var a2 = Math.ceil(need / 50) * 50;
        dopt = { amt: a2, cost: a2 * deal.unit, text: "≈ " + fmtAmt(a2, p) + " на развес", loose: true };
      } else {
        var k2 = Math.ceil(need / deal.size), mq = +deal.it.min_qty || 1;
        if (k2 >= mq) dopt = { amt: k2 * deal.size, cost: k2 * deal.it.price, k: k2, size: deal.size, text: k2 + " × " + fmtAmt(deal.size, p) };
        else {
          // выгоднее ли взять min_qty штук по акции, чем обычную упаковку?
          var cAt = mq * deal.it.price;
          if (cAt <= reg.cost + 0.01) dopt = { amt: mq * deal.size, cost: cAt, k: mq, size: deal.size, text: mq + " × " + fmtAmt(deal.size, p) };
          else hint = "При покупке " + mq + " шт. — по акции";
        }
      }
      if (dopt && dopt.cost < reg.cost - 0.001) { dopt.deal = deal.it; best = dopt; }
    }
    return { best: best, reg: reg, hint: hint };
  }

  function fmtAmt(a, p) {
    if (p.u === "pcs") return Math.round(a) + " шт";
    var u = p.u === "ml" ? "мл" : "г", U = p.u === "ml" ? "л" : "кг";
    if (a >= 1000) return (Math.round(a / 100) / 10).toString().replace(".", ",") + " " + U;
    return Math.round(a) + " " + u;
  }

  function buildList(plan, q, store) {
    var n = needs(plan), date = parseISO(plan.created);
    var rows = [], home = [], total = 0, regTotal = 0;
    Object.keys(n).forEach(function (pid) {
      var p = D.products[pid]; if (!p) return;
      var have = pantryHas(q, pid);
      var need = n[pid];
      if (have === Infinity) { home.push({ pid: pid, need: need, full: true }); return; }
      if (have > 0) {
        if (have >= need) { home.push({ pid: pid, need: need, full: true, part: have }); return; }
        need -= have;
      }
      var deal = dealFor(pid, store, q, date);
      var o = buyOptions(p, need, deal);
      var row = { pid: pid, dept: p.dept, need: need, total: n[pid], have: have, buy: o.best.amt, text: o.best.text,
        cost: o.best.cost, reg: o.reg.cost, deal: o.best.deal || null, hint: o.hint };
      // акция, которой не воспользовались из-за карты
      if (!row.deal && !q.card) {
        var cd = dealFor(pid, store, Object.assign({}, q, { card: true }), date);
        if (cd && cd.unit < regUnit(p)) row.cardHint = cd.it;
      }
      rows.push(row); total += row.cost; regTotal += row.reg;
    });
    var order = D.depts.map(function (d) { return d.id; });
    rows.sort(function (a, b) { return order.indexOf(a.dept) - order.indexOf(b.dept) || D.products[a.pid].ru.localeCompare(D.products[b.pid].ru); });
    return { rows: rows, home: home, total: round2(total), regTotal: round2(regTotal), saved: round2(regTotal - total) };
  }
  function round2(x) { return Math.round(x * 100) / 100; }

  /* ---------- альтернативы для «Заменить» ---------- */
  function alternatives(plan, q, di, slot, limit) {
    var e = plan.days[di].e[slot]; if (!e) return [];
    var cur = D.rmap[e.r], base = buildList(plan, q, plan.store).total;
    var cats = poolFor(slot);
    var res = D.recipes.filter(function (r) { return cats.indexOf(r.c) >= 0 && r.id !== cur.id && recipeOk(r, q); }).map(function (r) {
      var copy = JSON.parse(JSON.stringify(plan));
      setEntry(copy, di, slot, r.id, q);
      var t = buildList(copy, q, plan.store);
      var rc = recipeCost(r, q, plan.store, parseISO(plan.created), 1);
      return { r: r, delta: round2(t.total - base), deal: rc.saving > 0.05 };
    });
    var rand = rng(Date.now() % 1e6);
    res.forEach(function (x) { x.sc = -x.delta * 0.3 + (x.deal ? 1 : 0) + rand(); });
    res.sort(function (a, b) { return b.sc - a.sc; });
    return limit ? res.slice(0, limit) : res;
  }

  /* ---------- оценка бюджета ---------- */
  function estimate(q, store) {
    var s1 = 12345;
    var cheapQ = Object.assign({}, q, { style: (q.style || []).concat(["cheap"]), budget: 0 });
    var normQ = Object.assign({}, q, { budget: 0 });
    var cheap = generate(cheapQ, { seed: s1, store: store, noBudget: true });
    var norm = generate(normQ, { seed: s1, store: store, noBudget: true });
    var c1 = buildList(cheap, q, store).total, c2 = buildList(norm, q, store).total;
    var nMeals = entries(norm).length * portions(q);
    return { cheap: Math.min(c1, c2), normal: Math.max(c1, c2), portions: nMeals };
  }

  function money(x) { return (Math.round(x * 100) / 100).toFixed(2).replace(".", ","); }
  function uah(x) { return Math.round(x * D.rate); }

  var api = {
    init: init, generate: generate, buildList: buildList, alternatives: alternatives, setEntry: setEntry,
    estimate: estimate, recipeOk: recipeOk, missingEquip: missingEquip, recipeCost: recipeCost, entries: entries,
    dealFor: dealFor, dealValid: dealValid, effUnit: effUnit, regUnit: regUnit, portions: portions, fmtAmt: fmtAmt,
    money: money, uah: uah, matchProduct: matchProduct, planDays: planDays, parseISO: parseISO, iso: iso,
    shortDate: shortDate, needs: needs, poolFor: poolFor,
    D: D, SLOT_NAMES: SLOT_NAMES, DOW: DOW, BASIC_DEFAULT: BASIC_DEFAULT
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Engine = api;
})(this);
