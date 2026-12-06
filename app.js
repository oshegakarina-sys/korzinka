/* Корзинка — интерфейс Telegram Mini App */
(function () {
  "use strict";
  var E = window.Engine;
  var tg = window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData ? window.Telegram.WebApp : null;
  var CFG = window.KORZINKA_CONFIG || {};

  var STORES = {
    biedronka: { name: "Biedronka", emoji: "🐞", color: "#E2231A", card: "Moja Biedronka" },
    kaufland: { name: "Kaufland", emoji: "🛒", color: "#D0021B", card: "Kaufland Card" }
  };
  var EQUIP = {
    p: "Кастрюля", s: "Сковородка", d: "Духовка", a: "Аэрогриль", m: "Микроволновка",
    v: "Мультиварка", b: "Блендер", t: "Тостер"
  };
  var SLOT_E = { b: "🍳", l: "🍲", d: "🍽", s: "🍪" };
  var STEPS = ["store", "people", "meals", "days", "kitchen", "diet", "style", "dislikes", "wishes", "pantry", "budget"];

  var S = defaults();
  var UI = { menuCat: "all", menuQ: "", menuProd: null, dealStore: null, showHome: false, ovs: [], estKey: "", est: null, pantryQ: "", dislikeQ: "", wishCat: "zav" };

  function defaults() {
    return {
      v: 2, ts: 0, view: "quiz", step: 0, tab: "plan",
      quiz: {
        store: "biedronka", card: false, adults: 2, kids: 0, meals: ["b", "l", "d"], days: [0, 1, 2, 3, 4, 5, 6],
        equip: ["p", "s"], diet: ["all"], style: [], dislikes: [], wishes: [],
        pantry: { salt: true, blackpepper: true, oil: true }, budget: 250
      },
      plan: null, checked: {}, cooked: {}, leftovers: {}, bought: false
    };
  }

  /* ================= Хранилище ================= */
  var Store = {
    KEY: "korzinka_state_v2",
    loadLocal: function () {
      try { var s = localStorage.getItem(this.KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; }
    },
    saveLocal: function (str) { try { localStorage.setItem(this.KEY, str); } catch (e) { } },
    cloud: function () { return tg && tg.CloudStorage && tg.isVersionAtLeast && tg.isVersionAtLeast("6.9") ? tg.CloudStorage : null; },
    loadCloud: function (cb) {
      var cs = this.cloud(); if (!cs) return cb(null);
      try {
        cs.getItem("st_n", function (err, n) {
          n = +n; if (err || !n) return cb(null);
          var keys = []; for (var i = 0; i < n; i++) keys.push("st_" + i);
          cs.getItems(keys, function (err2, vals) {
            if (err2 || !vals) return cb(null);
            try { cb(JSON.parse(keys.map(function (k) { return vals[k] || ""; }).join(""))); } catch (e) { cb(null); }
          });
        });
      } catch (e) { cb(null); }
    },
    saveCloud: function (str) {
      var cs = this.cloud(); if (!cs) return;
      try {
        var parts = []; for (var i = 0; i < str.length; i += 3800) parts.push(str.slice(i, i + 3800));
        parts.forEach(function (p, i) { cs.setItem("st_" + i, p); });
        cs.setItem("st_n", String(parts.length));
      } catch (e) { }
    }
  };
  var saveT = null;
  function save() {
    S.ts = Date.now();
    var str = JSON.stringify(S);
    Store.saveLocal(str);
    clearTimeout(saveT);
    saveT = setTimeout(function () { Store.saveCloud(str); }, 800);
  }

  /* ================= Загрузка данных ================= */
  function dataBase() {
    return CFG.repo ? "https://raw.githubusercontent.com/" + CFG.repo + "/" + (CFG.branch || "main") + "/data/" : "data/";
  }
  function getJSON(name) {
    if (window.KORZINKA_DATA && window.KORZINKA_DATA[name]) return Promise.resolve(window.KORZINKA_DATA[name]);
    var t = "?t=" + Math.floor(Date.now() / 60000);
    return fetch(dataBase() + name + ".json" + t).then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .catch(function () { return fetch("data/" + name + ".json" + t).then(function (r) { if (!r.ok) throw 0; return r.json(); }); })
      .catch(function (e) { var o = window.KORZINKA_OFFLINE; if (o && o[name]) return o[name]; throw e; });
  }
  function boot() {
    if (tg) {
      try { tg.ready(); tg.expand(); tg.setHeaderColor && tg.setHeaderColor("#FFF7EE"); tg.setBackgroundColor && tg.setBackgroundColor("#FFF7EE"); } catch (e) { }
      if (tg.BackButton) tg.BackButton.onClick(back);
    }
    var local = Store.loadLocal();
    if (local && local.v === 2) S = Object.assign(defaults(), local);
    Promise.all([
      getJSON("products"), getJSON("recipes"),
      getJSON("deals").catch(function () { return { stores: {} }; }),
      getJSON("rate").catch(function () { return { uah_per_pln: 11, date: "?" }; }),
      getJSON("user_recipes").catch(function () { return { recipes: [], products: [] }; })
    ]).then(function (a) {
      (a[4].recipes || []).forEach(function (r) { r.user = true; });
      E.init({ depts: a[0].depts, products: a[0].products, cats: a[1].cats, recipes: a[1].recipes, deals: a[2], rate: a[3], userRecipes: a[4] });
      UI.dealsMeta = a[2];
      render();
      Store.loadCloud(function (c) {
        if (c && c.v === 2 && c.ts > (S.ts || 0)) { S = Object.assign(defaults(), c); render(); }
      });
    }).catch(function () {
      document.getElementById("app").innerHTML = '<div class="err"><div class="big">😕</div><h2>Не загрузились данные</h2><p>Проверь интернет и открой приложение ещё раз.</p></div>';
    });
  }

  /* ================= Утилиты ================= */
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function money(x) { return E.money(x) + " zł <span class='uah'>(≈ " + E.uah(x).toLocaleString("ru-RU") + " грн)</span>"; }
  function moneyT(x) { return E.money(x) + " zł (≈ " + E.uah(x) + " грн)"; }
  function P() { return E.portions(S.quiz); }
  function prod(id) { return E.D.products[id]; }
  function rec(id) { return E.D.rmap[id]; }
  function cat(id) { for (var i = 0; i < E.D.cats.length; i++) if (E.D.cats[i].id === id) return E.D.cats[i]; return { ru: "", e: "🍽" }; }
  function haptic() { try { tg && tg.HapticFeedback && tg.HapticFeedback.selectionChanged(); } catch (e) { } }
  function toggle(arr, v) { var i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); else arr.push(v); }
  function toast(t) {
    var el = document.getElementById("toast"); el.textContent = t; el.classList.add("on");
    clearTimeout(toast.t); toast.t = setTimeout(function () { el.classList.remove("on"); }, 2200);
  }
  function today() { var d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function pct(it) { return it.old_price > it.price ? Math.round((1 - it.price / it.old_price) * 100) : 0; }
  function dealBadge(it) {
    if (!it) return "";
    var p = pct(it);
    return "<span class='badge deal'>🏷 " + (p ? "−" + p + "%" : "акция") + (it.to ? " до " + E.shortDate(it.to) : "") + "</span>" +
      (it.card ? "<span class='badge card'>с картой</span>" : "") + (it.cond ? "<span class='badge cond'>" + esc(it.cond) + "</span>" : "");
  }
  function recipeHasDeal(r) {
    var d = today();
    return r.i.some(function (x) { return E.dealFor(x[0], S.quiz.store, S.quiz, d); });
  }
  function costPer(r) { return E.recipeCost(r, S.quiz, S.quiz.store, today(), 1).cost; }

  /* ================= Рендер ================= */
  function render() {
    var app = document.getElementById("app");
    if (S.view === "quiz") app.innerHTML = renderQuiz();
    else if (S.view === "loading") app.innerHTML = renderLoading();
    else app.innerHTML = renderMain();
    renderOverlays();
    updateBack();
  }
  function updateBack() {
    if (!tg || !tg.BackButton) return;
    var need = UI.ovs.length || (S.view === "quiz" && (S.step > 0 || S.plan));
    try { need ? tg.BackButton.show() : tg.BackButton.hide(); } catch (e) { }
  }
  function back() {
    if (UI.ovs.length) { UI.ovs.pop(); renderOverlays(); updateBack(); return; }
    if (S.view === "quiz") {
      if (S.step > 0) { S.step--; save(); render(); }
      else if (S.plan) { S.view = "main"; save(); render(); }
    }
  }

  /* ---------- Анкета ---------- */
  function header(title, sub) {
    var prog = Math.round(((S.step + 1) / STEPS.length) * 100);
    return "<div class='qhead'>" +
      "<div class='qtop'>" + ((S.step > 0 || S.plan) ? "<button class='iconbtn' data-a='back'>‹</button>" : "<span class='iconbtn ghost'></span>") +
      "<div class='brand'>🧺 Корзинка</div><span class='stepn'>" + (S.step + 1) + "/" + STEPS.length + "</span></div>" +
      "<div class='prog'><i style='width:" + prog + "%'></i></div>" +
      "<h1>" + title + "</h1>" + (sub ? "<p class='sub'>" + sub + "</p>" : "") + "</div>";
  }
  function footer(label, disabled, act) {
    return "<div class='foot'><button class='cta' data-a='" + (act || "next") + "'" + (disabled ? " disabled" : "") + ">" + label + "</button></div>";
  }
  function renderQuiz() {
    var q = S.quiz, step = STEPS[S.step], h = "";
    if (step === "store") {
      h += header("Где закупаемся?", "Выбери один магазин. Цены в другом я тоже посчитаю — чтобы было видно, где дешевле.");
      h += "<div class='stores'>" + Object.keys(STORES).map(function (k) {
        var s = STORES[k];
        return "<button class='storecard" + (q.store === k ? " on" : "") + "' data-a='setStore' data-v='" + k + "'>" +
          "<span class='slogo' style='background:" + s.color + "'>" + s.emoji + "</span><b>" + s.name + "</b>" +
          "<small>" + dealsCount(k) + "</small></button>";
      }).join("") + "</div>";
      h += "<label class='switch'><input type='checkbox' data-in='card'" + (q.card ? " checked" : "") + "><span></span>" +
        "<div><b>Есть карта или приложение магазина</b><small>Moja Biedronka / Kaufland Card — тогда учитываю акции «только с картой»</small></div></label>";
      h += footer("Дальше");
    } else if (step === "people") {
      h += header("Кто будет есть?", "Каждое блюдо сразу считаю на всех.");
      h += stepper("Взрослые", "полные порции", "adults", q.adults, "🧑") + stepper("Дети", "≈ 60% порции", "kids", q.kids, "🧒");
      h += "<div class='note'>Порций на один приём: <b>" + String(Math.round(P() * 10) / 10).replace(".", ",") + "</b></div>";
      h += footer("Дальше", q.adults + q.kids < 1);
    } else if (step === "meals") {
      h += header("Какие приёмы пищи?", "Отметь, что планировать на каждый день. Можно одно или несколько.");
      h += [["b", "🍳", "Завтрак", "быстро и без хлопот"], ["l", "🍲", "Обед", "супы и вторые блюда"], ["d", "🍽", "Ужин", "главное блюдо дня"], ["s", "🍪", "Перекусы", "лёгкое, десерты, вкусняшки"]]
        .map(function (m) { return optRow(m[0], m[1], m[2], m[3], q.meals.indexOf(m[0]) >= 0, "meal"); }).join("");
      h += footer("Дальше", !q.meals.length);
    } else if (step === "days") {
      h += header("На какие дни закупаемся?", "Спланирую блюда только на выбранные дни — начиная с сегодня.");
      var days = E.planDays({ days: [0, 1, 2, 3, 4, 5, 6] }, today());
      h += "<div class='days'>" + days.map(function (d) {
        var on = q.days.indexOf(d.dow) >= 0;
        return "<button class='day" + (on ? " on" : "") + "' data-a='day' data-v='" + d.dow + "'><b>" + E.DOW[d.dow] + "</b><small>" + d.label.split(" ")[1] + "</small><i>" + (on ? "✓" : "") + "</i></button>";
      }).join("") + "</div>";
      h += "<div class='row gap'><button class='pill' data-a='daysAll'>Все 7</button><button class='pill' data-a='days3'>3 дня</button><button class='pill' data-a='daysNone'>Сбросить</button></div>";
      h += "<div class='note'>Планируем: <b>" + q.days.length + " " + plural(q.days.length, "день", "дня", "дней") + "</b></div>";
      h += footer("Дальше", !q.days.length);
    } else if (step === "kitchen") {
      h += header("Что есть на кухне?", "Нажми на технику, которая у тебя есть, — предложу только то, что получится приготовить.");
      h += kitchenSVG(q.equip);
      h += "<div class='chips'>" + Object.keys(EQUIP).map(function (k) {
        return "<button class='chip" + (q.equip.indexOf(k) >= 0 ? " on" : "") + "' data-a='eq' data-v='" + k + "'>" + EQUIP[k] + "</button>";
      }).join("") + "</div>";
      h += "<div class='note'>Доступно блюд: <b>" + E.D.recipes.filter(function (r) { return E.recipeOk(r, q); }).length + "</b> из " + E.D.recipes.length + "</div>";
      h += footer("Дальше");
    } else if (step === "diet") {
      h += header("Как ты питаешься?", "Можно выбрать несколько.");
      h += "<div class='grid2'>" + [["all", "🍽", "Без ограничений", "ем всё"], ["veg", "🥦", "Вегетарианское", "без мяса и рыбы"], ["pesc", "🐟", "С рыбой, без мяса", "рыба и морепродукты"],
      ["nopork", "🐖", "Без свинины", "курица, говядина, рыба"], ["protein", "💪", "Больше белка", "белок в каждом блюде"], ["light", "🥗", "Полегче", "больше лёгких блюд"]]
        .map(function (m) { return tile(m[0], m[1], m[2], m[3], q.diet.indexOf(m[0]) >= 0, "diet"); }).join("") + "</div>";
      h += footer("Дальше", !q.diet.length);
    } else if (step === "style") {
      h += header("Что тебе ближе?", "Как любишь готовить — можно несколько или ничего.");
      h += "<div class='grid2'>" + [["quick", "⚡", "Быстро и просто", "до 30 минут"], ["vprok", "🍱", "Готовлю впрок", "раз готовишь — ешь два дня"], ["classic", "🏠", "Домашняя классика", "сытно, как у мамы"],
      ["minimal", "🧽", "Минимум посуды", "одна сковорода или кастрюля"], ["cheap", "💸", "Максимально экономно", "самые дешёвые блюда"], ["deals", "🏷", "По максимуму из акций", "строю меню вокруг скидок"]]
        .map(function (m) { return tile(m[0], m[1], m[2], m[3], q.style.indexOf(m[0]) >= 0, "style"); }).join("") + "</div>";
      h += "<div class='note'>Суп всегда варю сразу на 2 дня — так дешевле и меньше готовки.</div>";
      h += footer("Дальше");
    } else if (step === "dislikes") {
      h += header("Что не любишь?", "Нажми, чтобы исключить. Блюда с этими продуктами не попадут в меню.");
      h += "<input class='search' placeholder='🔍 Найти продукт…' data-in='dislikeQ' value='" + esc(UI.dislikeQ) + "'>";
      h += "<div class='chips' id='dislikeChips'>" + dislikeChips() + "</div>";
      h += footer(q.dislikes.length ? "Дальше · исключено " + q.dislikes.length : "Дальше");
    } else if (step === "wishes") {
      h += header("Что хочется на эти дни?", "Отметь ♥ блюда — я обязательно поставлю их в меню. Остальное подберу сама. Можно пропустить.");
      h += catTabs(UI.wishCat, "wishCat", false);
      h += "<div class='rlist'>" + E.D.recipes.filter(function (r) { return r.c === UI.wishCat; }).map(function (r) { return recipeCard(r, true); }).join("") + "</div>";
      h += footer(q.wishes.length ? "Дальше · выбрано " + q.wishes.length : "Пропустить");
    } else if (step === "pantry") {
      h += header("Что уже есть дома?", "Отмеченное не попадёт в список покупок. Соль, перец и масло уже отмечены.");
      h += "<input class='search' placeholder='🔍 Найти продукт…' data-in='pantryQ' value='" + esc(UI.pantryQ) + "'>";
      h += "<div id='pantryGrid'>" + pantryGrid() + "</div>";
      h += footer("Дальше · дома " + Object.keys(q.pantry).length);
    } else if (step === "budget") {
      h += header("Твой бюджет", budgetSub());
      h += renderBudget();
      h += footer("Собрать мой план ✨", false, "build");
    }
    return "<div class='quiz'>" + h + "</div>";
  }
  function plural(n, a, b, c) { var m = n % 10, mm = n % 100; return m === 1 && mm !== 11 ? a : (m >= 2 && m <= 4 && (mm < 10 || mm >= 20) ? b : c); }
  function dealsCount(k) {
    var st = E.D.deals.stores && E.D.deals.stores[k]; if (!st) return "акции загрузятся";
    var d = today(), n = (st.items || []).filter(function (it) { return E.dealValid(it, d, null); }).length;
    return n ? n + " " + plural(n, "акция", "акции", "акций") + " сейчас" : "акций пока нет";
  }
  function stepper(t, s, key, v, em) {
    return "<div class='stepper'><span class='sem'>" + em + "</span><div><b>" + t + "</b><small>" + s + "</small></div>" +
      "<button data-a='dec' data-v='" + key + "'>−</button><span class='sv'>" + v + "</span><button class='plus' data-a='inc' data-v='" + key + "'>+</button></div>";
  }
  function optRow(id, em, t, s, on, act) {
    return "<button class='opt" + (on ? " on" : "") + "' data-a='" + act + "' data-v='" + id + "'><span class='oem'>" + em + "</span><span class='otx'><b>" + t + "</b><small>" + s + "</small></span><i class='chk'>" + (on ? "✓" : "") + "</i></button>";
  }
  function tile(id, em, t, s, on, act) {
    return "<button class='tile" + (on ? " on" : "") + "' data-a='" + act + "' data-v='" + id + "'><i class='chk'>" + (on ? "✓" : "") + "</i><span class='tem'>" + em + "</span><b>" + t + "</b><small>" + s + "</small></button>";
  }
  function dislikeChips() {
    var qq = UI.dislikeQ.toLowerCase();
    return E.D.plist.filter(function (p) { return p.tags.indexOf("basic") < 0 && (!qq || (p.ru + " " + p.pl).toLowerCase().indexOf(qq) >= 0); })
      .sort(function (a, b) { return (S.quiz.dislikes.indexOf(b.id) >= 0) - (S.quiz.dislikes.indexOf(a.id) >= 0); })
      .map(function (p) {
        var on = S.quiz.dislikes.indexOf(p.id) >= 0;
        return "<button class='chip" + (on ? " dark" : "") + "' data-a='dislike' data-v='" + p.id + "'>" + p.e + " " + esc(p.ru) + (on ? " ✕" : "") + "</button>";
      }).join("");
  }
  function pantryGrid() {
    var qq = UI.pantryQ.toLowerCase(), q = S.quiz;
    return E.D.depts.map(function (d) {
      var items = E.D.plist.filter(function (p) { return p.dept === d.id && (!qq || (p.ru + " " + p.pl).toLowerCase().indexOf(qq) >= 0); });
      if (!items.length) return "";
      return "<div class='dept'>" + esc(d.ru) + "</div><div class='pgrid'>" + items.map(function (p) {
        var v = q.pantry[p.id], on = v !== undefined;
        var sub = typeof v === "number" ? "≈ " + E.fmtAmt(v, p) : "";
        return "<button class='ptile" + (on ? " on" : "") + "' data-a='pantry' data-v='" + p.id + "'><span>" + p.e + "</span><b>" + esc(p.ru) + "</b>" + (sub ? "<small>" + sub + "</small>" : "") + "</button>";
      }).join("") + "</div>";
    }).join("");
  }
  function budgetSub() {
    var q = S.quiz;
    return q.adults + " " + plural(q.adults, "взрослый", "взрослых", "взрослых") + (q.kids ? " · " + q.kids + " " + plural(q.kids, "ребёнок", "ребёнка", "детей") : "") +
      " · " + q.days.length + " " + plural(q.days.length, "день", "дня", "дней") + " · " + q.meals.length + " " + plural(q.meals.length, "приём", "приёма", "приёмов") + " в день · " + STORES[q.store].name;
  }
  function getEstimate() {
    var q = S.quiz;
    var key = JSON.stringify([q.store, q.card, q.adults, q.kids, q.meals, q.days, q.equip, q.diet, q.style, q.dislikes, q.wishes, q.pantry]);
    if (UI.estKey !== key) { UI.estKey = key; UI.est = E.estimate(q, q.store); }
    return UI.est;
  }
  function renderBudget() {
    var q = S.quiz, est = getEstimate();
    var per = est.portions ? q.budget / est.portions : 0;
    var st, cls;
    if (q.budget < est.cheap * 0.97) { st = "Маловато: самая экономная корзина ≈ " + moneyT(est.cheap) + ". Постараюсь, но могу не уложиться."; cls = "warn"; }
    else if (q.budget < est.normal) { st = "Уложимся — выберу блюда подешевле и побольше из акций."; cls = "ok"; }
    else { st = "С запасом: " + moneyT(q.budget) + " — это на " + E.money(q.budget - est.normal) + " zł больше, чем обычно нужно на такую неделю (≈ " + E.money(est.normal) + " zł)."; cls = "ok"; }
    return "<div class='budget'><div class='bnum'><input type='number' inputmode='decimal' data-in='budgetNum' value='" + q.budget + "'><span>zł</span></div>" +
      "<div class='buah'>≈ " + E.uah(q.budget).toLocaleString("ru-RU") + " грн</div>" +
      "<input type='range' min='30' max='1500' step='5' value='" + Math.min(1500, q.budget) + "' data-in='budget' class='range'>" +
      "<div class='rlab'><span>30 zł</span><span>1500 zł</span></div>" +
      "<div class='bstat " + cls + "' id='bstat'>" + st + "</div>" +
      "<div class='bcards'><div><b>" + E.money(est.normal) + " zł</b><small>обычно нужно</small></div><div><b>" + E.money(per) + " zł</b><small>на порцию</small></div><div><b>" + Math.round(est.portions) + "</b><small>порций</small></div></div>" +
      "<div class='row gap'><button class='pill' data-a='setBudget' data-v='" + Math.ceil(est.cheap / 5) * 5 + "'>Экономно</button><button class='pill' data-a='setBudget' data-v='" + Math.ceil(est.normal / 5) * 5 + "'>Обычно</button><button class='pill' data-a='setBudget' data-v='" + Math.ceil(est.normal * 1.2 / 5) * 5 + "'>С запасом</button></div></div>";
  }

  function kitchenSVG(eq) {
    var items = [
      ["m", 18, 40, 92, 52, 64, 30, "<rect width='92' height='52' rx='8' fill='#3B3B3B'/><rect x='8' y='8' width='56' height='36' rx='4' fill='#1F2328'/><rect x='12' y='12' width='22' height='28' rx='2' fill='#2E3640'/><circle cx='78' cy='16' r='4' fill='#9AA'/><circle cx='78' cy='30' r='4' fill='#9AA'/><rect x='72' y='38' width='12' height='4' rx='2' fill='#9AA'/>"],
      ["t", 122, 58, 54, 34, 27, 48, "<rect width='54' height='34' rx='10' fill='#D6D6D6'/><rect x='10' y='4' width='14' height='4' rx='2' fill='#888'/><rect x='30' y='4' width='14' height='4' rx='2' fill='#888'/><rect x='46' y='14' width='10' height='5' rx='2' fill='#777'/>"],
      ["b", 190, 22, 48, 70, 24, 12, "<path d='M8 0 H40 L35 50 H13 Z' fill='#CFEAF6' stroke='#9CC9DD' stroke-width='2'/><rect x='5' y='50' width='38' height='20' rx='5' fill='#5A5A5A'/><circle cx='24' cy='60' r='4' fill='#BBB'/>"],
      ["a", 252, 30, 70, 62, 35, 20, "<rect width='70' height='62' rx='14' fill='#2F2F2F'/><circle cx='35' cy='16' r='7' fill='#777'/><rect x='10' y='32' width='50' height='22' rx='7' fill='#454545'/><rect x='26' y='40' width='18' height='5' rx='2' fill='#888'/>"],
      ["v", 18, 112, 82, 66, 41, 102, "<rect x='0' y='14' width='82' height='52' rx='18' fill='#ECECEC'/><ellipse cx='41' cy='16' rx='41' ry='12' fill='#D3D3D3'/><rect x='29' y='34' width='24' height='12' rx='3' fill='#7CC6C0'/>"],
      ["p", 146, 112, 82, 58, 41, 102, "<rect x='6' y='16' width='70' height='42' rx='6' fill='#9AA5B1'/><rect x='2' y='9' width='78' height='9' rx='4' fill='#7D8894'/><rect x='34' y='2' width='14' height='8' rx='3' fill='#5E6873'/><rect x='-6' y='24' width='12' height='7' rx='3' fill='#7D8894'/><rect x='76' y='24' width='12' height='7' rx='3' fill='#7D8894'/>"],
      ["s", 238, 144, 118, 26, 50, 134, "<ellipse cx='44' cy='14' rx='42' ry='11' fill='#2B2B2B'/><ellipse cx='44' cy='12' rx='36' ry='7' fill='#3A3A3A'/><rect x='84' y='9' width='34' height='7' rx='3' fill='#6B4A33'/>"],
      ["d", 130, 196, 210, 88, 105, 186, "<rect width='210' height='88' rx='8' fill='#2F2F2F'/><rect x='20' y='8' width='170' height='7' rx='3' fill='#8A8A8A'/><rect x='20' y='24' width='170' height='52' rx='6' fill='#1C1C1C'/><rect x='30' y='32' width='150' height='4' rx='2' fill='#3A2A20' opacity='.7'/>"]
    ];
    var s = "<svg class='kitchen' viewBox='0 0 360 296' xmlns='http://www.w3.org/2000/svg'>" +
      "<rect width='360' height='296' rx='18' fill='#FBEFE2'/>" +
      "<rect x='10' y='92' width='340' height='8' rx='4' fill='#E3CDB6'/>" +
      "<rect x='10' y='178' width='340' height='12' rx='4' fill='#E3CDB6'/>" +
      "<rect x='130' y='170' width='220' height='8' rx='3' fill='#3A3A3A'/>" +
      "<rect x='10' y='190' width='340' height='100' rx='6' fill='#F3E4D4'/>" +
      "<rect x='20' y='204' width='96' height='36' rx='5' fill='#EAD7C3'/><rect x='20' y='246' width='96' height='36' rx='5' fill='#EAD7C3'/>" +
      "<rect x='58' y='220' width='20' height='4' rx='2' fill='#CDB59C'/><rect x='58' y='262' width='20' height='4' rx='2' fill='#CDB59C'/>";
    items.forEach(function (it) {
      var on = eq.indexOf(it[0]) >= 0, lw = EQUIP[it[0]].length * 7 + 18;
      s += "<g class='eq" + (on ? " on" : "") + "' data-a='eq' data-v='" + it[0] + "' transform='translate(" + it[1] + "," + it[2] + ")'>" +
        "<rect class='hl' x='-6' y='-6' width='" + (it[3] + 12) + "' height='" + (it[4] + 12) + "' rx='12'/>" + it[7] +
        "<rect class='hit' x='-6' y='-6' width='" + (it[3] + 12) + "' height='" + (it[4] + 12) + "' fill='transparent'/>" +
        (on ? "<g class='lbl' transform='translate(" + (it[5] - lw / 2) + "," + (it[6] - it[2] - 16) + ")'><rect width='" + lw + "' height='20' rx='10'/><text x='" + lw / 2 + "' y='14' text-anchor='middle'>" + EQUIP[it[0]] + "</text></g>" : "") +
        "</g>";
    });
    return s + "</svg>";
  }

  function catTabs(active, act, withAll) {
    var cats = E.D.cats.slice();
    var hasUser = E.D.recipes.some(function (r) { return r.user; });
    var tabs = (withAll ? [{ id: "all", ru: "Все", e: "📖" }] : []).concat(cats);
    if (hasUser && withAll) tabs.push({ id: "user", ru: "Из видео", e: "🎬" });
    return "<div class='tabs-h'>" + tabs.map(function (c) {
      return "<button class='ctab" + (active === c.id ? " on" : "") + "' data-a='" + act + "' data-v='" + c.id + "'>" + c.e + " " + c.ru + "</button>";
    }).join("") + "</div>";
  }

  function recipeCard(r, wishMode) {
    var q = S.quiz, ok = E.recipeOk(r, q), miss = E.missingEquip(r, q);
    var wish = q.wishes.indexOf(r.id) >= 0;
    var why = "";
    if (!ok) why = miss.length ? "нужна " + miss.map(function (m) { return EQUIP[m].toLowerCase(); }).join(", ") : "не подходит под питание";
    var c = cat(r.c);
    return "<div class='rcard" + (ok ? "" : " off") + "'>" +
      "<button class='rmain' data-a='openRecipe' data-v='" + r.id + "'><span class='remoji c-" + r.c + "'>" + c.e + "</span>" +
      "<span class='rtx'><b>" + esc(r.n) + "</b><small>⏱ " + r.t + " мин · " + E.money(costPer(r)) + " zł/порц." + (r.side ? " · + гарнир" : "") + "</small>" +
      "<span class='rbadges'>" + (recipeHasDeal(r) ? "<span class='badge deal'>🏷 акция</span>" : "") + (r.user ? "<span class='badge vid'>🎬 из видео</span>" : "") + (why ? "<span class='badge cond'>" + why + "</span>" : "") + "</span></span></button>" +
      "<button class='heart" + (wish ? " on" : "") + "' data-a='wish' data-v='" + r.id + "'>" + (wish ? "♥" : "♡") + "</button></div>";
  }

  /* ---------- Загрузка ---------- */
  function renderLoading() {
    var steps = ["Смотрим скидки недели…", "Подбираем рецепты…", "Считаем корзину…", "Сверяем с бюджетом…", "Собираем план…"];
    return "<div class='loading'><div class='orbit'><span>🥕</span><span>🍅</span><span>🥦</span><span>🧀</span><span>🍋</span><span>🌽</span><div class='core'>🧺</div></div>" +
      "<h2>Корзинка</h2><div class='lsteps'>" + steps.map(function (s, i) { return "<div class='ls' style='animation-delay:" + (i * 0.45) + "s'><i></i>" + s + "</div>"; }).join("") + "</div></div>";
  }

  /* ---------- Главный экран ---------- */
  function renderMain() {
    var h = "<div class='main'>";
    if (S.tab === "plan") h += tabPlan();
    else if (S.tab === "list") h += tabList();
    else if (S.tab === "menu") h += tabMenu();
    else if (S.tab === "deals") h += tabDeals();
    else h += tabMore();
    h += "</div><nav class='bnav'>" + [["plan", "🗓", "План"], ["list", "🛒", "Список"], ["menu", "📖", "Меню"], ["deals", "🏷", "Акции"], ["more", "⚙️", "Ещё"]].map(function (t) {
      return "<button class='" + (S.tab === t[0] ? "on" : "") + "' data-a='tab' data-v='" + t[0] + "'><span>" + t[1] + "</span>" + t[2] + "</button>";
    }).join("") + "</nav>";
    return h;
  }
  function sampleBanner() {
    return UI.dealsMeta && UI.dealsMeta.sample ? "<div class='banner'>🧪 Сейчас показаны <b>примерные акции</b>. Настоящие появятся после первого запуска робота (см. инструкцию).</div>" : "";
  }
  function tabPlan() {
    var plan = S.plan, q = S.quiz;
    if (!plan) return "<div class='empty'>Плана пока нет.<br><button class='cta' data-a='restart'>Собрать план</button></div>";
    var L = E.buildList(plan, q, plan.store);
    var other = plan.store === "biedronka" ? "kaufland" : "biedronka";
    var L2 = E.buildList(plan, q, other);
    var spentPct = Math.min(100, Math.round(L.total / Math.max(1, q.budget) * 100));
    var h = "<div class='hero'><div class='htop'><h1>Твоя неделя готова!</h1><span class='storechip' style='background:" + STORES[plan.store].color + "'>" + STORES[plan.store].emoji + " " + STORES[plan.store].name + "</span></div>" +
      "<div class='hcards'><div class='hc'><small>Потрачу из " + E.money(q.budget) + " zł</small><b>" + E.money(L.total) + " zł</b><span class='uah'>≈ " + E.uah(L.total).toLocaleString("ru-RU") + " грн</span>" +
      "<div class='bar'><i style='width:" + spentPct + "%' class='" + (L.total > q.budget ? "over" : "") + "'></i></div>" +
      (L.saved > 0.01 ? "<span class='saved'>сэкономлено на акциях " + E.money(L.saved) + " zł</span>" : "") + "</div>" +
      "<button class='hc small' data-a='tab' data-v='list'><span class='bigem'>🛒</span><b>Список покупок</b><small>" + L.rows.length + " " + plural(L.rows.length, "позиция", "позиции", "позиций") + "</small></button></div>";
    var diff = L2.total - L.total;
    if (Math.abs(diff) >= 0.5) {
      h += diff < 0 ? "<div class='cmp good'>💡 В " + STORES[other].name + " эта же корзина вышла бы на <b>" + E.money(-diff) + " zł</b> дешевле <button class='pill' data-a='switchStore'>Переключить</button></div>"
        : "<div class='cmp'>✅ В " + STORES[other].name + " было бы дороже на " + E.money(diff) + " zł — " + STORES[plan.store].name + " выгоднее.</div>";
    }
    if (L.total > q.budget) h += "<div class='banner warn'>Не уложились в бюджет на " + E.money(L.total - q.budget) + " zł. Замени дорогие блюда или увеличь бюджет.</div>";
    (plan.warn || []).forEach(function (w) { h += "<div class='banner'>" + esc(w) + "</div>"; });
    h += sampleBanner() + "</div>";

    plan.days.forEach(function (d, di) {
      h += "<div class='dayh'>" + d.label + "</div>";
      ["b", "l", "d", "s"].forEach(function (slot) {
        var e = d.e[slot]; if (!e) return;
        var r = rec(e.r); if (!r) return;
        var side = e.side && rec(e.side);
        var key = d.date + slot, cooked = S.cooked[key];
        var sub = e.lo ? "остатки со вчера — только разогреть" : "⏱ " + (r.t + (side ? side.t : 0)) + " мин · " + E.money((costPer(r) + (side ? costPer(side) : 0))) + " zł/порц.";
        h += "<div class='meal" + (cooked ? " done" : "") + "'>" +
          "<button class='mcheck' data-a='cook' data-v='" + key + "'>" + (cooked ? "✓" : "") + "</button>" +
          "<button class='mbody' data-a='openRecipe' data-v='" + r.id + "' data-di='" + di + "' data-slot='" + slot + "'>" +
          "<span class='remoji c-" + r.c + "'>" + cat(r.c).e + "</span><span class='rtx'><small class='slot'>" + E.SLOT_NAMES[slot].toUpperCase() + (e.wish ? " · ♥" : "") + "</small>" +
          "<b>" + esc(r.n) + (side ? " <span class='plus'>+ " + esc(side.n.toLowerCase()) + "</span>" : "") + "</b><small>" + sub + "</small>" +
          (!e.lo && (recipeHasDeal(r) || (side && recipeHasDeal(side))) ? "<span class='rbadges'><span class='badge deal'>🏷 есть продукты по акции</span></span>" : "") + "</span></button>" +
          (e.lo ? "" : "<button class='mrep' data-a='replace' data-di='" + di + "' data-slot='" + slot + "'>⇄</button>") + "</div>";
      });
    });
    h += "<div class='row center'><button class='pill' data-a='regen'>🔄 Другое меню</button><button class='pill' data-a='restart'>✏️ Изменить ответы</button></div>";
    return h;
  }

  function tabList() {
    var plan = S.plan, q = S.quiz;
    if (!plan) return "<div class='empty'>Сначала собери план.</div>";
    var L = E.buildList(plan, q, plan.store);
    var done = L.rows.filter(function (r) { return S.checked[r.pid]; }).length;
    var h = "<div class='lhead'><h1>Список покупок</h1><div class='lsub'>" + STORES[plan.store].emoji + " " + STORES[plan.store].name + " · куплено " + done + " из " + L.rows.length + "</div>" +
      "<div class='ltotal'>" + money(L.total) + (L.saved > 0.01 ? "<span class='saved'>−" + E.money(L.saved) + " zł по акциям</span>" : "") + "</div>" +
      "<div class='bar'><i style='width:" + (L.rows.length ? Math.round(done / L.rows.length * 100) : 0) + "%'></i></div>" +
      "<div class='row gap'><button class='pill' data-a='copyList'>📋 Скопировать</button>" + (tg ? "<button class='pill' data-a='shareList'>✈️ Отправить</button>" : "") +
      "<button class='pill' data-a='bought'>" + (S.bought ? "✅ Куплено" : "🧾 Всё купила") + "</button></div></div>";
    h += sampleBanner();
    var dept = null;
    L.rows.forEach(function (r) {
      var p = prod(r.pid);
      if (r.dept !== dept) {
        dept = r.dept; var dd = E.D.depts.filter(function (x) { return x.id === dept; })[0] || { ru: "Другое", pl: "" };
        h += "<div class='dept'>" + esc(dd.ru) + " <span>· " + esc(dd.pl) + "</span></div>";
      }
      var on = S.checked[r.pid];
      h += "<button class='li" + (on ? " on" : "") + "' data-a='check' data-v='" + r.pid + "'><i class='lchk'>" + (on ? "✓" : "") + "</i><span class='lem'>" + p.e + "</span>" +
        "<span class='ltx'><b>" + esc(p.ru) + "</b><small class='pl'>" + esc(p.pl) + "</small><small>" + esc(r.text) + (r.have > 0 ? " · дома уже ≈ " + E.fmtAmt(r.have, p) : "") + "</small>" +
        (r.deal ? "<span class='rbadges'>" + dealBadge(r.deal) + "</span>" : "") +
        (r.hint ? "<span class='rbadges'><span class='badge cond'>" + esc(r.hint) + "</span></span>" : "") +
        (r.cardHint ? "<span class='rbadges'><span class='badge card'>с картой было бы дешевле</span></span>" : "") + "</span>" +
        "<span class='lprice'>" + E.money(r.cost) + " zł<small>≈ " + E.uah(r.cost) + " грн</small>" + (r.deal && r.reg > r.cost ? "<s>" + E.money(r.reg) + "</s>" : "") + "</span></button>";
    });
    if (L.home.length) {
      h += "<button class='dept toggle' data-a='toggleHome'>🏠 Уже есть дома (" + L.home.length + ") " + (UI.showHome ? "▲" : "▼") + "</button>";
      if (UI.showHome) h += "<div class='homel'>" + L.home.map(function (x) { var p = prod(x.pid); return "<span class='chip'>" + p.e + " " + esc(p.ru) + "</span>"; }).join("") + "</div>";
    }
    h += "<p class='fine'>Цены без акций примерные: обычные цены магазинов в приложение надёжно не подтянуть. Соль, перец и масло считаю домашними, если они отмечены.</p>";
    return h;
  }

  function tabMenu() {
    var h = "<div class='lhead'><h1>Меню</h1><div class='lsub'>" + E.D.recipes.length + " " + plural(E.D.recipes.length, "рецепт", "рецепта", "рецептов") + " · ♥ — хочу в следующий план</div></div>";
    h += "<input class='search' placeholder='🔍 Найти блюдо или продукт…' data-in='menuQ' value='" + esc(UI.menuQ) + "'>";
    if (UI.menuProd) h += "<div class='banner'>Блюда с продуктом: <b>" + esc(prod(UI.menuProd).ru) + "</b> <button class='pill' data-a='clearProd'>✕</button></div>";
    h += catTabs(UI.menuCat, "menuCat", true);
    h += "<div class='rlist' id='menuList'>" + menuList() + "</div>";
    if (CFG.botName) h += "<p class='fine'>🎬 Хочешь рецепт из TikTok? Отправь ссылку или видео боту @" + esc(CFG.botName) + " — он добавит рецепт сюда.</p>";
    return h;
  }
  function menuList() {
    var qq = UI.menuQ.toLowerCase();
    var list = E.D.recipes.filter(function (r) {
      if (UI.menuCat === "user" && !r.user) return false;
      if (UI.menuCat !== "all" && UI.menuCat !== "user" && r.c !== UI.menuCat) return false;
      if (UI.menuProd && !r.i.some(function (x) { return x[0] === UI.menuProd; })) return false;
      if (qq) {
        var txt = (r.n + " " + r.i.map(function (x) { var p = prod(x[0]); return p.ru + " " + p.pl; }).join(" ")).toLowerCase();
        if (txt.indexOf(qq) < 0) return false;
      }
      return true;
    });
    if (!list.length) return "<div class='empty small'>Ничего не нашлось</div>";
    return list.map(function (r) { return recipeCard(r, false); }).join("");
  }

  function tabDeals() {
    var st = UI.dealStore || S.quiz.store;
    var h = "<div class='lhead'><h1>Акции</h1>";
    var meta = UI.dealsMeta || {};
    h += "<div class='lsub'>" + (meta.updated ? "Обновлено " + new Date(meta.updated).toLocaleDateString("ru-RU") : "Ещё не обновлялось") + " · робот проверяет 2 раза в неделю</div></div>";
    h += "<div class='seg'>" + Object.keys(STORES).map(function (k) { return "<button class='" + (st === k ? "on" : "") + "' data-a='dealStore' data-v='" + k + "'>" + STORES[k].emoji + " " + STORES[k].name + "</button>"; }).join("") + "</div>";
    h += sampleBanner();
    var items = ((E.D.deals.stores && E.D.deals.stores[st] && E.D.deals.stores[st].items) || []).slice();
    var d = today();
    var now = items.filter(function (it) { return E.dealValid(it, d, null); });
    var soon = items.filter(function (it) { return !E.dealValid(it, d, null) && E.dealValid(it, d, null, true); });
    now.sort(function (a, b) { return (!!b.product_id - !!a.product_id) || pct(b) - pct(a); });
    if (!now.length && !soon.length) h += "<div class='empty small'>Акций пока нет — робот ещё не собирал данные для этого магазина.</div>";
    h += now.map(dealRow).join("");
    if (soon.length) h += "<div class='dept'>Скоро</div>" + soon.map(dealRow).join("");
    var src = E.D.deals.stores && E.D.deals.stores[st] && E.D.deals.stores[st].sources;
    if (src && src.length) h += "<p class='fine'>Источники: " + src.slice(0, 5).map(function (s) { return "<a href='" + esc(s.uri) + "' target='_blank' rel='noopener'>" + esc(s.title || s.uri) + "</a>"; }).join(", ") + "</p>";
    h += "<p class='fine'>Акции собирает ИИ из газеток и новостей — перед покупкой стоит глянуть ценник.</p>";
    return h;
  }
  function dealRow(it) {
    var p = it.product_id && prod(it.product_id);
    var n = p ? E.D.recipes.filter(function (r) { return r.i.some(function (x) { return x[0] === p.id; }); }).length : 0;
    var unit = it.unit === "kg" ? "/кг" : it.unit === "l" ? "/л" : "";
    return "<div class='dealrow'><span class='lem'>" + (p ? p.e : "🏷") + "</span><span class='ltx'><b>" + esc(it.name) + "</b>" +
      "<small>" + (it.from ? "с " + E.shortDate(it.from) + " " : "") + (it.to ? "до " + E.shortDate(it.to) : "") + "</small>" +
      "<span class='rbadges'>" + (pct(it) ? "<span class='badge deal'>−" + pct(it) + "%</span>" : "") + (it.card ? "<span class='badge card'>с картой</span>" : "") + (it.cond ? "<span class='badge cond'>" + esc(it.cond) + "</span>" : "") + "</span>" +
      (n ? "<button class='pill sm' data-a='prodRecipes' data-v='" + p.id + "'>Блюда с этим (" + n + ")</button>" : "") + "</span>" +
      "<span class='lprice'>" + E.money(it.price) + " zł" + unit + "<small>≈ " + E.uah(it.price) + " грн</small>" + (it.old_price ? "<s>" + E.money(it.old_price) + "</s>" : "") + "</span></div>";
  }

  function tabMore() {
    var meta = UI.dealsMeta || {}, rate = E.D.rateInfo || {};
    var h = "<div class='lhead'><h1>Ещё</h1></div><div class='menu-list'>" +
      "<button class='opt' data-a='restart'><span class='oem'>✏️</span><span class='otx'><b>Изменить ответы</b><small>магазин, дни, бюджет — и собрать заново</small></span></button>" +
      "<button class='opt' data-a='regen'><span class='oem'>🔄</span><span class='otx'><b>Другое меню</b><small>те же ответы, другие блюда</small></span></button>" +
      "<button class='opt' data-a='openPantry'><span class='oem'>🏠</span><span class='otx'><b>Что есть дома</b><small>" + Object.keys(S.quiz.pantry).length + " продуктов отмечено</small></span></button>" +
      "<div class='opt info'><span class='oem'>🎬</span><span class='otx'><b>Рецепт из TikTok / Reels</b><small>Отправь боту" + (CFG.botName ? " @" + esc(CFG.botName) : "") + " ссылку на видео (или само видео / скриншот). Через пару минут рецепт появится в «Меню» → «Из видео».</small></span></div>" +
      "<div class='opt info'><span class='oem'>💱</span><span class='otx'><b>1 zł ≈ " + String(E.D.rate).replace(".", ",") + " грн</b><small>курс НБУ" + (rate.date ? " на " + esc(rate.date) : "") + " — обновляется каждый день</small></span></div>" +
      "<div class='opt info'><span class='oem'>🏷</span><span class='otx'><b>Акции</b><small>" + (meta.sample ? "пока примерные" : (meta.updated ? "обновлены " + new Date(meta.updated).toLocaleString("ru-RU") : "—")) + "</small></span></div>" +
      "<button class='opt' data-a='reset'><span class='oem'>🗑</span><span class='otx'><b>Сбросить всё</b><small>удалить план и ответы</small></span></button></div>";
    return h;
  }

  /* ---------- Оверлеи ---------- */
  function renderOverlays() {
    var el = document.getElementById("ov");
    if (!UI.ovs.length) { el.innerHTML = ""; document.body.classList.remove("noscroll"); return; }
    document.body.classList.add("noscroll");
    var o = UI.ovs[UI.ovs.length - 1], h = "";
    if (o.t === "recipe") h = ovRecipe(o);
    else if (o.t === "cook") h = ovCook(o);
    else if (o.t === "replace") h = ovReplace(o);
    else if (o.t === "pantry") h = "<div class='sheet'><div class='shead'><h2>Что есть дома</h2><button class='iconbtn' data-a='close'>✕</button></div>" +
      "<input class='search' placeholder='🔍 Найти продукт…' data-in='pantryQ' value='" + esc(UI.pantryQ) + "'><div id='pantryGrid'>" + pantryGrid() + "</div>" +
      "<div class='foot'><button class='cta' data-a='close'>Готово</button></div></div>";
    el.innerHTML = "<div class='ovbg' data-a='close'></div>" + h;
  }
  function ovRecipe(o) {
    var r = rec(o.rid); if (!r) return "";
    var e = o.di != null && S.plan ? S.plan.days[o.di].e[o.slot] : null;
    var por = e ? (e.lo ? (S.plan.P || P()) : e.por) : P();
    var c = cat(r.c), q = S.quiz, d = today();
    var wish = q.wishes.indexOf(r.id) >= 0;
    var h = "<div class='sheet recipe'><div class='rhero c-" + r.c + "'><button class='iconbtn' data-a='close'>✕</button><span>" + c.e + "</span></div>" +
      "<div class='rbody'><small class='slot'>" + esc(c.ru) + (r.user ? " · 🎬 из видео" : "") + "</small><h2>" + esc(r.n) + "</h2>" +
      "<div class='rmeta'><span>⏱ " + r.t + " мин</span><span>🍽 " + String(Math.round(por * 10) / 10).replace(".", ",") + " " + plural(Math.round(por), "порция", "порции", "порций") + "</span>" +
      (r.eq ? "<span>" + r.eq.split(",").map(function (g) { return g.split("|").map(function (a) { return EQUIP[a]; }).join(" или "); }).join(" + ") + "</span>" : "<span>без готовки</span>") + "</div>" +
      "<div class='rcost'>≈ " + money(costPer(r)) + " за порцию</div>";
    if (e && e.lo) h += "<div class='banner'>Это остатки — приготовлено накануне на два дня. Просто разогрей.</div>";
    if (r.src) h += "<p class='fine'>Источник: <a href='" + esc(r.src) + "' target='_blank' rel='noopener'>видео</a></p>";
    h += "<div class='row gap'>" +
      "<button class='pill' data-a='cookMode' data-v='" + r.id + "'>▶ Готовить по шагам</button>" +
      "<button class='pill" + (wish ? " on" : "") + "' data-a='wish' data-v='" + r.id + "'>" + (wish ? "♥ Хочу" : "♡ Хочу") + "</button>" +
      (e && !e.lo ? "<button class='pill' data-a='replace' data-di='" + o.di + "' data-slot='" + o.slot + "'>⇄ Заменить</button>" : "") +
      (e && e.side && !e.lo ? "<button class='pill' data-a='replaceSide' data-di='" + o.di + "' data-slot='" + o.slot + "'>⇄ Гарнир</button>" : "") + "</div>";
    h += "<h3>Ингредиенты</h3><div class='ings'>" + r.i.map(function (x) {
      var p = prod(x[0]), dl = E.dealFor(x[0], q.store, q, d), home = q.pantry[x[0]] !== undefined;
      var approx = r.approx && r.approx.indexOf(x[0]) >= 0;
      return "<div class='ing'><span>" + p.e + "</span><b>" + esc(p.ru) + "</b><em>" + (approx ? "≈ " : "") + E.fmtAmt(x[1] * por, p) + "</em>" +
        (home ? "<span class='badge home'>дома</span>" : dl ? "<span class='badge deal'>🏷</span>" : "") + "</div>";
    }).join("") + "</div>";
    if (e && e.side && rec(e.side)) {
      var sd = rec(e.side);
      h += "<div class='sidebox'><b>Гарнир: " + esc(sd.n) + "</b><small>" + sd.i.map(function (x) { var p = prod(x[0]); return esc(p.ru.toLowerCase()) + " " + E.fmtAmt(x[1] * por, p); }).join(", ") + "</small>" +
        "<button class='pill sm' data-a='openRecipe' data-v='" + sd.id + "'>Рецепт гарнира</button></div>";
    }
    h += "<h3>Приготовление</h3><ol class='steps'>" + r.st.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") + "</ol>";
    h += "<p class='fine'>Соль и перец — по вкусу. Количества рассчитаны на " + String(Math.round(por * 10) / 10).replace(".", ",") + " порц." + (r.approx && r.approx.length ? " «≈» — граммовка примерная, в видео её не назвали." : "") + "</p></div></div>";
    return h;
  }
  function ovCook(o) {
    var r = rec(o.rid), i = o.i || 0, n = r.st.length;
    return "<div class='sheet cook'><div class='shead'><small>" + esc(r.n) + "</small><button class='iconbtn' data-a='close'>✕</button></div>" +
      "<div class='dots'>" + r.st.map(function (_, k) { return "<i class='" + (k <= i ? "on" : "") + "'></i>"; }).join("") + "</div>" +
      "<div class='cstep'><span>Шаг " + (i + 1) + " из " + n + "</span><p>" + esc(r.st[i]) + "</p></div>" +
      "<div class='foot two'><button class='cta ghost' data-a='cookPrev'" + (i === 0 ? " disabled" : "") + ">‹ Назад</button>" +
      (i < n - 1 ? "<button class='cta' data-a='cookNext'>Дальше ›</button>" : "<button class='cta' data-a='close'>Готово! 🎉</button>") + "</div></div>";
  }
  function ovReplace(o) {
    var h = "<div class='sheet'><div class='shead'><h2>" + (o.side ? "Другой гарнир" : "Чем заменить?") + "</h2><button class='iconbtn' data-a='close'>✕</button></div>";
    if (o.side) {
      var e = S.plan.days[o.di].e[o.slot];
      h += "<div class='rlist'>" + E.D.recipes.filter(function (r) { return r.c === "garn" && E.recipeOk(r, S.quiz) && r.id !== e.side; }).map(function (r) {
        return "<button class='alt' data-a='pickSide' data-v='" + r.id + "'><span class='remoji c-garn'>🍚</span><span class='rtx'><b>" + esc(r.n) + "</b><small>⏱ " + r.t + " мин · " + E.money(costPer(r)) + " zł/порц.</small></span></button>";
      }).join("") + "</div></div>";
      return h;
    }
    var cur = rec(S.plan.days[o.di].e[o.slot].r);
    h += "<p class='sub'>Сейчас: <b>" + esc(cur.n) + "</b>. Цена — как изменится вся корзина.</p>";
    if (!o.alts) o.alts = E.alternatives(S.plan, S.quiz, o.di, o.slot);
    var list = o.all ? o.alts : o.alts.slice(0, 8);
    h += "<div class='rlist'>" + list.map(function (a) {
      var r = a.r, dl = a.delta;
      return "<button class='alt' data-a='pickAlt' data-v='" + r.id + "'><span class='remoji c-" + r.c + "'>" + cat(r.c).e + "</span><span class='rtx'><b>" + esc(r.n) + "</b>" +
        "<small>⏱ " + r.t + " мин · " + esc(cat(r.c).ru) + (a.deal ? " · 🏷 акция" : "") + "</small></span>" +
        "<span class='delta " + (dl > 0.005 ? "up" : dl < -0.005 ? "down" : "") + "'>" + (dl > 0.005 ? "+" : dl < -0.005 ? "−" : "±") + E.money(Math.abs(dl)) + " zł</span></button>";
    }).join("") + "</div>";
    if (!o.all && o.alts.length > 8) h += "<div class='row center'><button class='pill' data-a='allAlts'>Показать все (" + o.alts.length + ")</button></div>";
    return h + "</div>";
  }

  /* ================= Действия ================= */
  var A = {
    back: back,
    next: function () { haptic(); if (S.step < STEPS.length - 1) { S.step++; save(); render(); window.scrollTo(0, 0); } },
    setStore: function (v) { S.quiz.store = v; haptic(); save(); render(); },
    inc: function (v) { S.quiz[v] = Math.min(12, S.quiz[v] + 1); haptic(); save(); render(); },
    dec: function (v) { S.quiz[v] = Math.max(v === "adults" ? 0 : 0, S.quiz[v] - 1); haptic(); save(); render(); },
    meal: function (v) { toggle(S.quiz.meals, v); haptic(); save(); render(); },
    day: function (v) { toggle(S.quiz.days, +v); haptic(); save(); render(); },
    daysAll: function () { S.quiz.days = [0, 1, 2, 3, 4, 5, 6]; save(); render(); },
    days3: function () { S.quiz.days = E.planDays({ days: [0, 1, 2, 3, 4, 5, 6] }, today()).slice(0, 3).map(function (d) { return d.dow; }); save(); render(); },
    daysNone: function () { S.quiz.days = []; save(); render(); },
    eq: function (v) { toggle(S.quiz.equip, v); haptic(); save(); render(); },
    diet: function (v) {
      var d = S.quiz.diet;
      if (v === "all") S.quiz.diet = ["all"];
      else {
        var i = d.indexOf("all"); if (i >= 0) d.splice(i, 1);
        toggle(d, v);
        if (v === "veg" && d.indexOf("veg") >= 0) { ["pesc"].forEach(function (x) { var k = d.indexOf(x); if (k >= 0) d.splice(k, 1); }); }
        if (v === "pesc" && d.indexOf("pesc") >= 0) { var k2 = d.indexOf("veg"); if (k2 >= 0) d.splice(k2, 1); }
        if (!d.length) S.quiz.diet = ["all"];
      }
      haptic(); save(); render();
    },
    style: function (v) { toggle(S.quiz.style, v); haptic(); save(); render(); },
    dislike: function (v) { toggle(S.quiz.dislikes, v); haptic(); save(); var c = document.getElementById("dislikeChips"); if (c) { c.innerHTML = dislikeChips(); var b = document.querySelector(".foot .cta"); if (b) b.textContent = S.quiz.dislikes.length ? "Дальше · исключено " + S.quiz.dislikes.length : "Дальше"; } },
    wishCat: function (v) { UI.wishCat = v; render(); },
    wish: function (v) {
      toggle(S.quiz.wishes, v); haptic(); save();
      if (UI.ovs.length) renderOverlays();
      if (S.view === "quiz" || S.tab === "menu") { var y = window.scrollY; render(); window.scrollTo(0, y); }
      if (S.view === "main") toast(S.quiz.wishes.indexOf(v) >= 0 ? "♥ Добавлю в следующий план" : "Убрала из желаемого");
    },
    pantry: function (v) {
      var p = S.quiz.pantry; if (p[v] !== undefined) delete p[v]; else p[v] = true; haptic(); save();
      var g = document.getElementById("pantryGrid"); if (g) g.innerHTML = pantryGrid();
      var b = document.querySelector(".quiz .foot .cta"); if (b) b.textContent = "Дальше · дома " + Object.keys(p).length;
    },
    setBudget: function (v) { S.quiz.budget = +v; save(); render(); },
    build: function () {
      haptic();
      S.view = "loading"; render();
      setTimeout(function () {
        S.plan = E.generate(S.quiz, { store: S.quiz.store });
        S.checked = {}; S.cooked = {}; S.bought = false; S.tab = "plan"; S.view = "main"; S.step = 0;
        save(); render(); window.scrollTo(0, 0);
        try { tg && tg.HapticFeedback && tg.HapticFeedback.notificationOccurred("success"); } catch (e) { }
      }, 2600);
    },
    restart: function () {
      // остатки после покупки — в «есть дома»
      Object.keys(S.leftovers || {}).forEach(function (k) { if (S.quiz.pantry[k] !== true) S.quiz.pantry[k] = S.leftovers[k]; });
      S.leftovers = {};
      S.view = "quiz"; S.step = 0; save(); render(); window.scrollTo(0, 0);
    },
    regen: function () { A.build(); },
    tab: function (v) { S.tab = v; save(); render(); window.scrollTo(0, 0); },
    switchStore: function () { S.plan.store = S.quiz.store = (S.plan.store === "biedronka" ? "kaufland" : "biedronka"); S.checked = {}; save(); render(); toast("Переключила на " + STORES[S.plan.store].name); },
    check: function (v) { S.checked[v] = !S.checked[v]; haptic(); save(); var y = window.scrollY; render(); window.scrollTo(0, y); },
    toggleHome: function () { UI.showHome = !UI.showHome; render(); },
    cook: function (v) { S.cooked[v] = !S.cooked[v]; haptic(); save(); var y = window.scrollY; render(); window.scrollTo(0, y); },
    copyList: function () { copyText(listText()); },
    shareList: function () {
      try { tg.openTelegramLink("https://t.me/share/url?url=" + encodeURIComponent(" ") + "&text=" + encodeURIComponent(listText())); } catch (e) { copyText(listText()); }
    },
    bought: function () {
      if (S.bought) return;
      var L = E.buildList(S.plan, S.quiz, S.plan.store), lo = {};
      L.rows.forEach(function (r) { var left = Math.round(r.buy - r.need); if (left > 0 && prod(r.pid).tags.indexOf("basic") < 0) lo[r.pid] = left; S.checked[r.pid] = true; });
      L.home.forEach(function (x) { if (x.part && x.part !== Infinity) { var left = Math.round(x.part - x.need); if (left > 0) lo[x.pid] = left; } });
      S.leftovers = lo; S.bought = true; save(); render();
      toast("Остатки перенесу в «есть дома» для следующего плана");
    },
    menuCat: function (v) { UI.menuCat = v; render(); },
    clearProd: function () { UI.menuProd = null; render(); },
    prodRecipes: function (v) { UI.menuProd = v; UI.menuCat = "all"; UI.menuQ = ""; S.tab = "menu"; render(); window.scrollTo(0, 0); },
    dealStore: function (v) { UI.dealStore = v; render(); },
    openPantry: function () { UI.pantryQ = ""; UI.ovs.push({ t: "pantry" }); renderOverlays(); updateBack(); },
    openRecipe: function (v, el) {
      var o = { t: "recipe", rid: v };
      if (el.dataset.di != null) { o.di = +el.dataset.di; o.slot = el.dataset.slot; }
      UI.ovs.push(o); renderOverlays(); updateBack();
      var sh = document.querySelector("#ov .sheet"); if (sh) sh.scrollTop = 0;
    },
    cookMode: function (v) { UI.ovs.push({ t: "cook", rid: v, i: 0 }); renderOverlays(); updateBack(); },
    cookNext: function () { var o = UI.ovs[UI.ovs.length - 1]; o.i++; haptic(); renderOverlays(); },
    cookPrev: function () { var o = UI.ovs[UI.ovs.length - 1]; o.i = Math.max(0, o.i - 1); haptic(); renderOverlays(); },
    replace: function (v, el) { UI.ovs.push({ t: "replace", di: +el.dataset.di, slot: el.dataset.slot }); renderOverlays(); updateBack(); },
    replaceSide: function (v, el) { UI.ovs.push({ t: "replace", side: true, di: +el.dataset.di, slot: el.dataset.slot }); renderOverlays(); updateBack(); },
    allAlts: function () { UI.ovs[UI.ovs.length - 1].all = true; renderOverlays(); },
    pickAlt: function (v) {
      var o = UI.ovs[UI.ovs.length - 1];
      E.setEntry(S.plan, o.di, o.slot, v, S.quiz);
      UI.ovs = []; save(); render(); toast("Заменила на «" + rec(v).n + "»");
    },
    pickSide: function (v) {
      var o = UI.ovs[UI.ovs.length - 1], bid = S.plan.days[o.di].e[o.slot].bid;
      E.entries(S.plan).forEach(function (x) { if (x.e.bid === bid) x.e.side = v; });
      UI.ovs = []; save(); render(); toast("Гарнир: " + rec(v).n);
    },
    close: function () { UI.ovs.pop(); renderOverlays(); updateBack(); if (S.view !== "quiz") { var y = window.scrollY; render(); window.scrollTo(0, y); } },
    reset: function () {
      var go = function (ok) { if (!ok) return; S = defaults(); save(); render(); };
      if (tg && tg.showConfirm) tg.showConfirm("Удалить план и все ответы?", go); else go(window.confirm("Удалить план и все ответы?"));
    }
  };

  function listText() {
    var L = E.buildList(S.plan, S.quiz, S.plan.store), out = ["🛒 " + STORES[S.plan.store].name + " — список покупок", ""], dept = null;
    L.rows.forEach(function (r) {
      var p = prod(r.pid);
      if (r.dept !== dept) { dept = r.dept; var dd = E.D.depts.filter(function (x) { return x.id === dept; })[0]; out.push(""); out.push((dd ? dd.ru : "") + ":"); }
      out.push("• " + p.ru + " (" + p.pl + ") — " + r.text + (r.deal ? " 🏷" : ""));
    });
    out.push(""); out.push("Итого ≈ " + moneyT(L.total));
    return out.join("\n");
  }
  function copyText(t) {
    var done = function () { toast("Список скопирован"); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, fallback); else fallback();
    function fallback() {
      var ta = document.createElement("textarea"); ta.value = t; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); done(); } catch (e) { toast("Не получилось скопировать"); }
      document.body.removeChild(ta);
    }
  }

  document.addEventListener("click", function (ev) {
    var el = ev.target.closest("[data-a]"); if (!el || el.disabled) return;
    var fn = A[el.getAttribute("data-a")]; if (!fn) return;
    ev.preventDefault();
    fn(el.getAttribute("data-v"), el);
  });
  document.addEventListener("input", function (ev) {
    var el = ev.target, k = el.getAttribute("data-in"); if (!k) return;
    if (k === "card") { S.quiz.card = el.checked; save(); render(); }
    else if (k === "dislikeQ") { UI.dislikeQ = el.value; document.getElementById("dislikeChips").innerHTML = dislikeChips(); }
    else if (k === "pantryQ") { UI.pantryQ = el.value; document.getElementById("pantryGrid").innerHTML = pantryGrid(); }
    else if (k === "menuQ") { UI.menuQ = el.value; document.getElementById("menuList").innerHTML = menuList(); }
    else if (k === "budget" || k === "budgetNum") {
      var v = Math.max(0, Math.round(+el.value || 0)); S.quiz.budget = v; save();
      var box = document.querySelector(".budget");
      if (k === "budget") { var num = box.querySelector("[data-in=budgetNum]"); num.value = v; }
      else { var rg = box.querySelector("[data-in=budget]"); rg.value = Math.min(1500, v); }
      var tmp = document.createElement("div"); tmp.innerHTML = renderBudget();
      box.querySelector(".buah").innerHTML = tmp.querySelector(".buah").innerHTML;
      box.querySelector("#bstat").outerHTML = tmp.querySelector("#bstat").outerHTML;
      box.querySelector(".bcards").innerHTML = tmp.querySelector(".bcards").innerHTML;
    }
  });
  document.addEventListener("change", function (ev) {
    if (ev.target.getAttribute("data-in") === "card") { S.quiz.card = ev.target.checked; save(); render(); }
  });

  window.addEventListener("DOMContentLoaded", boot);
})();
