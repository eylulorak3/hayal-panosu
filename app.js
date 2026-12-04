/* =========================================================
   2027 Vision Board — uygulama

   Bölümler (dosyada bu sırayla):
   - Durum ve pano ölçekleme
   - Öğe görünümü, seçim, seçili öğe çubuğu, Unsplash atfı
   - Dokunma hareketleri (taşı, iki parmakla büyüt/döndür, tutamaç)
   - Alttan açılan paneller, bildirim
   - Arka plan, yazı kutuları
   - Galeriden fotoğraf yükleme (IndexedDB)
   - Onay penceresi, otomatik kayıt (localStorage), yeni pano
   - Unsplash arama, görsel kaynakları
   - PNG olarak indirme
   - Deneme modu (?demo) — gerçek panoya dokunmaz
   ========================================================= */
(() => {
  "use strict";

  // Pano mantıksal boyutu: telefon duvar kâğıdı (9:16)
  const BOARD_W = 1080;
  const BOARD_H = 1920;

  const MIN_SIDE = 70;      // öğenin en kısa kenarı en az (pano birimi)
  const MAX_SIDE = 3200;    // öğenin en uzun kenarı en çok
  const TAP_SLOP = 6;       // bu kadar pikselden az kayma = dokunma
  const SNAP_DEG = 4;       // 0/90/180 dereceye bu kadar yakınsa yapış

  // Deneme modu: gerçek panoya dokunmaz (yüklemez, kaydetmez, fotoğraf silmez)
  const DEMO = new URLSearchParams(location.search).has("demo");

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  const els = {
    stage: $("#stage"),
    frame: $("#boardFrame"),
    board: $("#board"),
    empty: $("#boardEmpty"),
    selbar: $("#selbar"),
    backdrop: $("#sheetBackdrop"),
    toast: $("#toast"),
  };

  /* ---------------------------------------------------------
     Durum (state)
     Öğe: { id, type, x, y, w, h, rot, ...türe özel alanlar }
     x, y = öğenin merkezi (pano birimi), rot = derece
     --------------------------------------------------------- */
  const state = {
    v: 1,
    background: { type: "color", value: "#F6E9E4" },
    items: [],
  };

  let selectedId = null;
  const itemEls = new Map();
  const changeListeners = [];
  const tapListeners = [];

  const uid = () =>
    Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-5);

  const getItem = (id) => state.items.find((i) => i.id === id) || null;

  function emitChange() {
    changeListeners.forEach((fn) => fn(state));
  }

  /* ---------------------------------------------------------
     Panoyu ekrana sığdırma
     --------------------------------------------------------- */
  let boardScale = 1;

  function fitBoard() {
    const style = getComputedStyle(els.stage);
    const availW = els.stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const availH = els.stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (availW <= 0 || availH <= 0) return;

    boardScale = Math.min(availW / BOARD_W, availH / BOARD_H);
    els.frame.style.width = `${Math.floor(BOARD_W * boardScale)}px`;
    els.frame.style.height = `${Math.floor(BOARD_H * boardScale)}px`;
    els.board.style.transform = `scale(${boardScale})`;
    els.board.style.setProperty("--inv", (1 / boardScale).toFixed(4));
  }

  new ResizeObserver(fitBoard).observe(els.stage);
  fitBoard();

  /* ---------------------------------------------------------
     Öğe görünümü
     Her tür kendi oluşturma/güncelleme işlevini kaydeder.
     --------------------------------------------------------- */
  const HANDLE_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4H4v5M15 20h5v-5M4 4l6.5 6.5M20 20l-6.5-6.5"/></svg>';

  // Görsel adresini çözer. Dize ya da Promise<dize> döndürebilir
  // (yüklenen fotoğraflar IndexedDB'den gelir; aşağıda tanımlanır).
  let resolveSrc = (item) => item.src;

  const renderers = {
    image: {
      create(el, item) {
        const img = document.createElement("img");
        img.alt = item.alt || "";
        img.draggable = false;
        img.decoding = "async";
        el.appendChild(img);

        const apply = (src) => {
          if (!src) {
            el.classList.add("is-missing");
            return;
          }
          // Unsplash görselleri CORS'a izin verir; PNG çıktısı "kirlenmesin" diye
          if (/^https?:/i.test(src)) img.crossOrigin = "anonymous";
          img.onerror = () => el.classList.add("is-missing");
          img.src = src;
        };
        const src = resolveSrc(item);
        if (src && typeof src.then === "function") src.then(apply, () => apply(""));
        else apply(src);
      },
      update() {},
    },
  };

  function createItemEl(item) {
    const el = document.createElement("div");
    el.className = `item item-${item.type}`;
    el.dataset.id = item.id;
    const r = renderers[item.type];
    if (r) r.create(el, item);

    const handle = document.createElement("div");
    handle.className = "item-handle";
    handle.dataset.handle = "resize";
    handle.innerHTML = HANDLE_SVG;
    el.appendChild(handle);
    return el;
  }

  function updateItemEl(el, item) {
    el.style.width = `${item.w}px`;
    el.style.height = `${item.h}px`;
    el.style.transform =
      `translate(${item.x - item.w / 2}px, ${item.y - item.h / 2}px) rotate(${item.rot}deg)`;
    el.classList.toggle("is-selected", item.id === selectedId);
    const r = renderers[item.type];
    if (r) r.update(el, item);
  }

  function render() {
    const ids = new Set(state.items.map((i) => i.id));
    for (const [id, el] of itemEls) {
      if (!ids.has(id)) {
        el.remove();
        itemEls.delete(id);
      }
    }
    state.items.forEach((item, idx) => {
      let el = itemEls.get(item.id);
      if (!el) {
        el = createItemEl(item);
        itemEls.set(item.id, el);
        els.board.appendChild(el);
      }
      el.style.zIndex = String(idx + 1);
      updateItemEl(el, item);
    });
    els.empty.hidden = state.items.length > 0;
    updateSelbar();
  }

  function refreshItem(item) {
    const el = itemEls.get(item.id);
    if (el) updateItemEl(el, item);
  }

  /* ---------------------------------------------------------
     Seçim ve seçili öğe çubuğu
     --------------------------------------------------------- */
  function select(id) {
    if (selectedId === id) return;
    const prev = selectedId;
    selectedId = id;
    [prev, id].forEach((x) => {
      const it = x && getItem(x);
      if (it) refreshItem(it);
    });
    updateSelbar();
  }

  function updateSelbar() {
    const item = getItem(selectedId);
    els.selbar.hidden = !item;
    updateCreditPill(item);
    if (!item) return;
    const editBtn = $('[data-action="edit"]', els.selbar);
    editBtn.hidden = item.type !== "text";
  }

  // Unsplash atıf kuralları: fotoğrafçı adı + Unsplash, ikisi de bağlantılı
  const UNSPLASH_APP_NAME = "hayal_panosu"; // Unsplash'te kayıtlı uygulama adıyla aynı olmalı

  function withUtm(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" || !/(^|\.)unsplash\.com$/.test(u.hostname)) return null;
      u.searchParams.set("utm_source", UNSPLASH_APP_NAME);
      u.searchParams.set("utm_medium", "referral");
      return u.toString();
    } catch (_) {
      return null;
    }
  }

  const UNSPLASH_HOME = withUtm("https://unsplash.com/");

  function updateCreditPill(item) {
    const pill = $("#creditPill");
    const credit = item && item.credit;
    const profile = credit && withUtm(credit.profile);
    pill.hidden = !profile;
    if (!profile) return;
    const name = $("#creditName");
    name.textContent = credit.name || "Unsplash";
    name.href = profile;
    $("#creditSource").href = withUtm(credit.photo) || UNSPLASH_HOME;
  }

  const actions = {
    front(item) {
      state.items = state.items.filter((i) => i !== item).concat(item);
    },
    back(item) {
      state.items = [item].concat(state.items.filter((i) => i !== item));
    },
    duplicate(item) {
      const copy = JSON.parse(JSON.stringify(item));
      copy.id = uid();
      copy.x = clamp(item.x + 48, 0, BOARD_W);
      copy.y = clamp(item.y + 48, 0, BOARD_H);
      state.items.push(copy);
      selectedId = copy.id;
    },
    delete(item) {
      state.items = state.items.filter((i) => i !== item);
      selectedId = null;
    },
    edit(item) {
      tapListeners.forEach((fn) => fn(item, true, "edit"));
    },
  };

  els.selbar.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    const item = getItem(selectedId);
    if (!btn || !item) return;
    const action = btn.dataset.action;
    actions[action](item);
    if (action !== "edit") {
      render();
      emitChange();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (openSheetEl || !selectedId) return;
    if (e.target.closest("input, textarea, [contenteditable='true']")) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      actions.delete(getItem(selectedId));
      render();
      emitChange();
    } else if (e.key === "Escape") {
      select(null);
    }
  });

  /* ---------------------------------------------------------
     Dokunma hareketleri
     - Tek parmak: taşı
     - İki parmak: büyüt/küçült + döndür (+ taşı)
     - Köşe tutamacı: büyüt/küçült + döndür
     - Boş alana dokunma: seçimi kaldır
     --------------------------------------------------------- */
  const pointers = new Map();
  let g = null; // etkin hareket

  function normalizeDeg(d) {
    d = ((d + 180) % 360 + 360) % 360 - 180;
    return d;
  }

  function snapRotation(d) {
    d = normalizeDeg(d);
    for (const t of [-180, -90, 0, 90, 180]) {
      if (Math.abs(d - t) < SNAP_DEG) return t === -180 ? 180 : t;
    }
    return d;
  }

  function snapshot(item) {
    return { ix: item.x, iy: item.y, iw: item.w, ih: item.h, irot: item.rot, ifs: item.fontSize };
  }

  function applyScale(item, s, f) {
    const minF = MIN_SIDE / Math.min(s.iw, s.ih);
    const maxF = MAX_SIDE / Math.max(s.iw, s.ih);
    f = clamp(f, minF, maxF);
    item.w = s.iw * f;
    item.h = s.ih * f;
    if (typeof s.ifs === "number") item.fontSize = s.ifs * f;
  }

  function twoPointers() {
    const pts = Array.from(pointers.values()).slice(0, 2);
    const [a, b] = pts;
    return {
      dist: Math.hypot(b.x - a.x, b.y - a.y),
      angle: Math.atan2(b.y - a.y, b.x - a.x),
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
    };
  }

  function startDrag(item, pid, p, wasSelected, moved = false) {
    g = { mode: "drag", item, pid, sx: p.x, sy: p.y, ...snapshot(item), moved, wasSelected };
  }

  function startPinch(item) {
    const t = twoPointers();
    if (t.dist < 1) return;
    g = { mode: "pinch", item, d0: t.dist, a0: t.angle, mx0: t.mx, my0: t.my, ...snapshot(item), moved: true };
    els.stage.classList.add("is-gesturing");
  }

  function startHandle(item, p) {
    const rect = els.board.getBoundingClientRect();
    const cx = rect.left + item.x * boardScale;
    const cy = rect.top + item.y * boardScale;
    const d0 = Math.hypot(p.x - cx, p.y - cy);
    if (d0 < 1) return;
    g = { mode: "handle", item, cx, cy, d0, a0: Math.atan2(p.y - cy, p.x - cx), ...snapshot(item), moved: true };
    els.stage.classList.add("is-gesturing");
  }

  function endGesture() {
    const changed = g && g.moved && g.item;
    g = null;
    els.stage.classList.remove("is-gesturing");
    if (changed) emitChange();
  }

  function onPointerDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    els.board.setPointerCapture(e.pointerId);
    const p = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, p);

    if (pointers.size === 1) {
      const itemEl = e.target.closest(".item");
      const item = itemEl && getItem(itemEl.dataset.id);
      if (item && e.target.closest("[data-handle]")) {
        startHandle(item, p);
      } else if (item) {
        const wasSelected = selectedId === item.id;
        select(item.id);
        startDrag(item, e.pointerId, p, wasSelected);
      } else {
        g = { mode: "empty", sx: p.x, sy: p.y, moved: false };
      }
    } else if (pointers.size === 2) {
      // İkinci parmak: sürüklenen ya da seçili öğe üzerinde iki parmak hareketi
      const item = (g && g.item) || getItem(selectedId);
      if (item) startPinch(item);
    }
  }

  function onPointerMove(e) {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (!g) return;

    if (g.mode === "drag" && e.pointerId === g.pid) {
      const dx = p.x - g.sx;
      const dy = p.y - g.sy;
      if (!g.moved) {
        if (Math.hypot(dx, dy) < TAP_SLOP) return;
        g.moved = true;
        els.stage.classList.add("is-gesturing");
      }
      g.item.x = clamp(g.ix + dx / boardScale, 0, BOARD_W);
      g.item.y = clamp(g.iy + dy / boardScale, 0, BOARD_H);
      refreshItem(g.item);
    } else if (g.mode === "pinch" && pointers.size >= 2) {
      const t = twoPointers();
      applyScale(g.item, g, t.dist / g.d0);
      g.item.rot = snapRotation(g.irot + ((t.angle - g.a0) * 180) / Math.PI);
      g.item.x = clamp(g.ix + (t.mx - g.mx0) / boardScale, 0, BOARD_W);
      g.item.y = clamp(g.iy + (t.my - g.my0) / boardScale, 0, BOARD_H);
      refreshItem(g.item);
    } else if (g.mode === "handle") {
      const d = Math.hypot(p.x - g.cx, p.y - g.cy);
      const a = Math.atan2(p.y - g.cy, p.x - g.cx);
      applyScale(g.item, g, d / g.d0);
      g.item.rot = snapRotation(g.irot + ((a - g.a0) * 180) / Math.PI);
      refreshItem(g.item);
    } else if (g.mode === "empty" && !g.moved) {
      if (Math.hypot(p.x - g.sx, p.y - g.sy) >= TAP_SLOP) g.moved = true;
    }
  }

  function onPointerUp(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (!g) return;

    if (g.mode === "pinch") {
      if (pointers.size === 1) {
        // Bir parmak kaldı: kaldığı yerden taşımaya devam et
        const [pid, p] = Array.from(pointers.entries())[0];
        startDrag(g.item, pid, p, true, true);
      } else if (pointers.size === 0) {
        endGesture();
      }
      return;
    }

    if (pointers.size > 0) return;

    if (g.mode === "drag" && !g.moved) {
      const { item, wasSelected } = g;
      g = null;
      tapListeners.forEach((fn) => fn(item, wasSelected, "tap"));
      return;
    }
    if (g.mode === "empty" && !g.moved) select(null);
    endGesture();
  }

  els.board.addEventListener("pointerdown", onPointerDown);
  els.board.addEventListener("pointermove", onPointerMove);
  els.board.addEventListener("pointerup", onPointerUp);
  els.board.addEventListener("pointercancel", onPointerUp);
  els.board.addEventListener("lostpointercapture", onPointerUp);

  // Panonun dışındaki boş alana dokunma da seçimi kaldırır
  els.stage.addEventListener("pointerdown", (e) => {
    if (e.target === els.stage || e.target === els.frame) select(null);
  });

  // iOS Safari'nin sayfa yakınlaştırma hareketini engelle
  ["gesturestart", "gesturechange"].forEach((t) =>
    document.addEventListener(t, (e) => e.preventDefault(), { passive: false })
  );

  /* ---------------------------------------------------------
     Öğe ekleme
     --------------------------------------------------------- */
  function placeNew(item) {
    // Üst üste binmesinler diye merkeze yakın, hafif rastgele konum
    item.x = BOARD_W / 2 + (Math.random() - 0.5) * 160;
    item.y = BOARD_H / 2 + (Math.random() - 0.5) * 240;
    state.items.push(item);
    selectedId = item.id;
    render();
    emitChange();
    return item;
  }

  // natW/natH: görselin gerçek boyutu (en-boy oranı için)
  function addImage({ src, natW, natH, ...extra }) {
    const box = 620;
    const ratio = natW && natH ? natW / natH : 1;
    const w = ratio >= 1 ? box : box * ratio;
    const h = ratio >= 1 ? box / ratio : box;
    return placeNew({ id: uid(), type: "image", src, w, h, rot: 0, natW, natH, ...extra });
  }

  /* ---------------------------------------------------------
     Alttan açılan paneller
     --------------------------------------------------------- */
  let openSheetEl = null;
  let lastFocus = null;

  function openSheet(name) {
    const sheet = $(`#sheet-${name}`);
    if (!sheet) return;
    if (openSheetEl) closeSheet(true);

    lastFocus = document.activeElement;
    openSheetEl = sheet;
    // Arka plan panelinde pano kararmasın ki seçilen renk net görünsün
    els.backdrop.classList.toggle("is-light", sheet.hasAttribute("data-light-backdrop"));
    els.backdrop.hidden = false;
    sheet.hidden = false;
    // Geçiş animasyonunun çalışması için bir kare bekle
    requestAnimationFrame(() => {
      els.backdrop.classList.add("is-open");
      sheet.classList.add("is-open");
    });
    const firstFocusable = $("textarea, input[type=text], button:not([data-close])", sheet) || $("[data-close]", sheet);
    setTimeout(() => firstFocusable && firstFocusable.focus({ preventScroll: true }), 280);
  }

  function closeSheet(immediate = false) {
    const sheet = openSheetEl;
    if (!sheet) return;
    openSheetEl = null;
    if (sheet._onClose) {
      const fn = sheet._onClose;
      sheet._onClose = null;
      fn();
    }
    sheet.classList.remove("is-open");
    sheet.style.transform = "";
    els.backdrop.classList.remove("is-open");

    const finish = () => {
      // Bu arada aynı panel yeniden açıldıysa gizleme
      if (openSheetEl !== sheet) sheet.hidden = true;
      if (!openSheetEl) els.backdrop.hidden = true;
    };
    if (immediate) finish();
    else setTimeout(finish, 280);

    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
  }

  // Aşağı kaydırarak kapatma (tutamaç ve başlık bölgesinden)
  function enableSwipeToClose(sheet) {
    const zones = [$(".sheet-handle", sheet), $(".sheet-head", sheet)];
    let startY = null;
    let dy = 0;

    const onDown = (e) => {
      if (e.target.closest("button")) return;
      startY = e.clientY;
      dy = 0;
      sheet.style.transition = "none";
      e.currentTarget.setPointerCapture(e.pointerId);
    };
    const onMove = (e) => {
      if (startY === null) return;
      dy = Math.max(0, e.clientY - startY);
      sheet.style.transform = `translateY(${dy}px)`;
    };
    const onUp = () => {
      if (startY === null) return;
      startY = null;
      sheet.style.transition = "";
      if (dy > 90) closeSheet();
      else sheet.style.transform = "";
    };

    zones.forEach((z) => {
      if (!z) return;
      z.style.touchAction = "none";
      z.addEventListener("pointerdown", onDown);
      z.addEventListener("pointermove", onMove);
      z.addEventListener("pointerup", onUp);
      z.addEventListener("pointercancel", onUp);
    });
  }

  $$(".sheet").forEach((sheet) => {
    enableSwipeToClose(sheet);
    $$("[data-close]", sheet).forEach((b) => b.addEventListener("click", () => closeSheet()));
  });

  els.backdrop.addEventListener("click", () => closeSheet());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSheet();
  });

  // Telefon klavyesi açılınca paneli klavyenin üstüne taşı
  if (window.visualViewport) {
    const vv = window.visualViewport;
    const root = document.documentElement;
    const updateKeyboard = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      root.style.setProperty("--kb", kb > 80 ? `${Math.round(kb)}px` : "0px");
      root.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
    };
    vv.addEventListener("resize", updateKeyboard);
    vv.addEventListener("scroll", updateKeyboard);
    updateKeyboard();
  }

  $$("[data-sheet]").forEach((btn) =>
    btn.addEventListener("click", () => openSheet(btn.dataset.sheet))
  );
  $("#menuBtn").addEventListener("click", () => openSheet("menu"));

  /* ---------------------------------------------------------
     Bildirim
     --------------------------------------------------------- */
  let toastTimer = null;

  function toast(message, ms = 2200) {
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("is-visible"), ms);
  }

  /* ---------------------------------------------------------
     Ortak: renk örneği düğmesi
     --------------------------------------------------------- */
  function makeSwatch(label, css, key, extraClass = "") {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `swatch ${extraClass}`.trim();
    if (css) b.style.background = css;
    b.dataset.key = key;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", label);
    b.setAttribute("aria-checked", "false");
    return b;
  }

  function markChecked(container, key) {
    $$("[data-key]", container).forEach((b) =>
      b.setAttribute("aria-checked", String(b.dataset.key === key))
    );
  }

  function isDarkColor(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!m) return false;
    const n = parseInt(m[1], 16);
    const [r, g2, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    return (0.299 * r + 0.587 * g2 + 0.114 * b) / 255 < 0.45;
  }

  /* ---------------------------------------------------------
     Arka plan
     Geçişler hep yukarıdan aşağıya (PNG çıktısında birebir çizilsin diye)
     --------------------------------------------------------- */
  const BG_COLORS = [
    ["Pudra", "#F6E9E4"], ["Krem", "#FBF7F2"], ["Beyaz", "#FFFFFF"], ["Gül", "#F4D6D6"],
    ["Şeftali", "#F8DDC8"], ["Kum", "#EFE6D8"], ["Adaçayı", "#D3DFCF"], ["Lavanta", "#DFD6EE"],
    ["Gökyüzü", "#D5E4EE"], ["Gece", "#2F2C33"],
  ];
  const BG_GRADIENTS = [
    ["Gün batımı", ["#F8DDC8", "#F4D6D6", "#DFD6EE"]],
    ["Bahar", ["#F6E9E4", "#D3DFCF"]],
    ["Rüya", ["#D5E4EE", "#DFD6EE"]],
    ["Şeftali", ["#FBF7F2", "#F8DDC8"]],
    ["Gül bahçesi", ["#FBF7F2", "#F4D6D6", "#E3B3B8"]],
  ];

  const bgCss = (bg) =>
    bg.type === "gradient" ? `linear-gradient(180deg, ${bg.stops.join(", ")})` : bg.value;
  const bgKey = (bg) =>
    bg.type === "gradient" ? `g:${bg.stops.join(",")}` : `c:${bg.value.toLowerCase()}`;

  const bgColorSw = $("#bgColorSw");
  const bgGradSw = $("#bgGradSw");
  const bgCustom = $("#bgCustom");

  BG_COLORS.forEach(([label, hex]) =>
    bgColorSw.appendChild(makeSwatch(label, hex, bgKey({ type: "color", value: hex })))
  );
  BG_GRADIENTS.forEach(([label, stops]) => {
    const bg = { type: "gradient", stops };
    bgGradSw.appendChild(makeSwatch(label, bgCss(bg), bgKey(bg)));
  });

  function applyBackground() {
    const bg = state.background;
    els.board.style.background = bgCss(bg);
    els.board.classList.toggle("is-dark", bg.type === "color" && isDarkColor(bg.value));
    const key = bgKey(bg);
    markChecked(bgColorSw, key);
    markChecked(bgGradSw, key);
    if (bg.type === "color" && /^#[0-9a-f]{6}$/i.test(bg.value)) bgCustom.value = bg.value;
  }

  function setBackground(bg) {
    state.background = bg;
    applyBackground();
    emitChange();
  }

  bgColorSw.addEventListener("click", (e) => {
    const b = e.target.closest("[data-key]");
    if (b) setBackground({ type: "color", value: b.dataset.key.slice(2).toUpperCase() });
  });
  bgGradSw.addEventListener("click", (e) => {
    const b = e.target.closest("[data-key]");
    if (b) setBackground({ type: "gradient", stops: b.dataset.key.slice(2).toUpperCase().split(",") });
  });
  bgCustom.addEventListener("input", () =>
    setBackground({ type: "color", value: bgCustom.value.toUpperCase() })
  );

  applyBackground();

  /* ---------------------------------------------------------
     Yazı / hedef kutuları
     Satırlar canvas ile ölçülüp bölünür; ekranda da PNG'de de
     aynı satır düzeni kullanılır. fontSize iki parmakla ölçeklenir.
     --------------------------------------------------------- */
  const TEXT_BASE = 72;    // ölçek 1'deki temel yazı boyutu (pano birimi)
  const TEXT_MAX_W = 820;  // ölçek 1'de kutunun en fazla genişliği

  const FONTS = {
    hand: { label: "El yazısı", family: '"Caveat", "Segoe Script", cursive', weight: 700, style: "normal", mult: 1.3, lh: 1.1 },
    serif: { label: "Zarif", family: '"Cormorant Garamond", Georgia, serif', weight: 600, style: "italic", mult: 1.1, lh: 1.12 },
    sans: { label: "Sade", family: '"Nunito Sans", system-ui, sans-serif', weight: 700, style: "normal", mult: 0.82, lh: 1.3 },
  };
  const TEXT_COLORS = [
    ["Koyu", "#3E3A3F"], ["Beyaz", "#FFFFFF"], ["Gül kurusu", "#A8606B"],
    ["Adaçayı", "#5F7A5A"], ["Lavanta", "#6E5E8C"], ["Altın", "#A9834A"],
  ];
  const TEXT_BGS = [
    ["Kutu yok", ""], ["Beyaz", "#FFFFFF"], ["Gül", "#F4D6D6"], ["Adaçayı", "#D3DFCF"],
    ["Lavanta", "#DFD6EE"], ["Şeftali", "#F8DDC8"], ["Koyu", "#3E3A3F"],
  ];
  const TEXT_SUGGESTIONS = [
    "2027 benim yılım", "Kendime iyi bakacağım", "Yeni bir ülke keşfet", "Her gün 10.000 adım",
    "Ayda 2 kitap", "Kendi işimi kuracağım", "Sakin sabahlar", "Sevdiklerime zaman",
    "Daha çok kahkaha", "Cesur ol", "Birikim hedefim",
  ];

  const fontCss = (key, px) => {
    const f = FONTS[key] || FONTS.serif;
    return `${f.style} ${f.weight} ${px}px ${f.family}`;
  };
  // İç boşluk (em cinsinden): kutu varken daha geniş
  const textPad = (bg) => (bg ? { x: 0.55, y: 0.32 } : { x: 0.12, y: 0.06 });

  const measureCtx = document.createElement("canvas").getContext("2d");

  function wrapText(ctx, text, maxW) {
    const out = [];
    const fits = (s) => ctx.measureText(s).width <= maxW;
    for (const para of text.replace(/\r/g, "").split("\n")) {
      let line = "";
      for (const word of para.split(" ")) {
        const candidate = line ? `${line} ${word}` : word;
        if (fits(candidate)) {
          line = candidate;
          continue;
        }
        if (line) out.push(line);
        // Kelime tek başına sığmıyorsa harf harf böl
        let chunk = "";
        for (const ch of word) {
          if (chunk && !fits(chunk + ch)) {
            out.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        line = chunk;
      }
      out.push(line);
    }
    while (out.length > 1 && !out[out.length - 1].trim()) out.pop();
    return out;
  }

  // k = ölçek (fontSize / TEXT_BASE)
  function layoutText(fields, k) {
    const f = FONTS[fields.font] || FONTS.serif;
    const em = TEXT_BASE * f.mult;
    const pad = textPad(fields.bg);
    measureCtx.font = fontCss(fields.font, em);
    const lines = wrapText(measureCtx, fields.text, TEXT_MAX_W - 2 * pad.x * em);
    const contentW = Math.max(em * 0.5, ...lines.map((l) => measureCtx.measureText(l).width));
    const w0 = contentW + 2 * pad.x * em + 4;
    const h0 = lines.length * f.lh * em + 2 * pad.y * em;
    return { lines, w: w0 * k, h: h0 * k };
  }

  renderers.text = {
    create(el) {
      const box = document.createElement("div");
      box.className = "text-box";
      el.appendChild(box);
    },
    update(el, item) {
      const box = el.firstChild;
      const f = FONTS[item.font] || FONTS.serif;
      const sig = [item.font, item.color, item.bg, item.align, item.lines.join("\n")].join("|");
      if (box._sig !== sig) {
        box._sig = sig;
        const pad = textPad(item.bg);
        box.textContent = item.lines.join("\n");
        box.style.fontFamily = f.family;
        box.style.fontWeight = f.weight;
        box.style.fontStyle = f.style;
        box.style.lineHeight = f.lh;
        box.style.color = item.color;
        box.style.textAlign = item.align;
        box.style.background = item.bg || "transparent";
        box.style.padding = `${pad.y}em ${pad.x}em`;
        box.style.borderRadius = item.bg ? "0.3em" : "0";
      }
      box.style.fontSize = `${item.fontSize * f.mult}px`;
    },
  };

  // --- Yazı düzenleme paneli ---
  const textInput = $("#textInput");
  const textSave = $("#textSave");
  const fontSeg = $("#fontSeg");
  const alignSeg = $("#alignSeg");
  const textColorSw = $("#textColorSw");
  const textBgSw = $("#textBgSw");
  const textChips = $("#textChips");

  let editingId = null;
  let lastStyle = { font: "serif", color: "#3E3A3F", bg: "", align: "center" };
  const draft = { text: "", ...lastStyle };

  Object.entries(FONTS).forEach(([key, f]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.key = key;
    b.setAttribute("role", "radio");
    b.innerHTML = `<span class="seg-sample">Aa</span>${f.label}`;
    const sample = b.firstChild;
    sample.style.fontFamily = f.family;
    sample.style.fontWeight = f.weight;
    sample.style.fontStyle = f.style;
    fontSeg.appendChild(b);
  });

  [
    ["left", "Sola yasla", '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>'],
    ["center", "Ortala", '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>'],
  ].forEach(([key, label, path]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.key = key;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", label);
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
    alignSeg.appendChild(b);
  });

  TEXT_COLORS.forEach(([label, hex]) => textColorSw.appendChild(makeSwatch(label, hex, hex)));
  TEXT_BGS.forEach(([label, hex]) =>
    textBgSw.appendChild(makeSwatch(label, hex, hex, hex ? "" : "swatch-none"))
  );

  TEXT_SUGGESTIONS.forEach((s) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = s;
    textChips.appendChild(b);
  });

  function syncTextControls() {
    markChecked(fontSeg, draft.font);
    markChecked(alignSeg, draft.align);
    markChecked(textColorSw, draft.color);
    markChecked(textBgSw, draft.bg);
    // Yazı alanı seçilen stilin önizlemesi olsun
    const f = FONTS[draft.font];
    textInput.style.fontFamily = f.family;
    textInput.style.fontWeight = f.weight;
    textInput.style.fontStyle = f.style;
    textInput.style.fontSize = `${Math.max(18, Math.round(24 * f.mult))}px`;
    textInput.style.color = draft.color;
    textInput.style.textAlign = draft.align;
    textInput.style.background = draft.bg || bgCss(state.background);
  }

  function openTextEditor(item) {
    editingId = item ? item.id : null;
    Object.assign(
      draft,
      item
        ? { text: item.text, font: item.font, color: item.color, bg: item.bg, align: item.align }
        : { ...lastStyle, text: "" }
    );
    textInput.value = draft.text;
    $("#textTitle").textContent = item ? "Yazıyı düzenle" : "Yazı ekle";
    textSave.textContent = item ? "Kaydet" : "Panoya ekle";
    syncTextControls();
    openSheet("text");
  }

  let savingText = false;

  async function saveText() {
    if (savingText) return; // çift dokunmada iki kutu eklenmesin
    savingText = true;
    try {
      await saveTextInner();
    } finally {
      savingText = false;
    }
  }

  async function saveTextInner() {
    const text = textInput.value.replace(/\s+$/, "").replace(/^\n+/, "");
    const existing = editingId && getItem(editingId);

    if (!text.trim()) {
      if (existing) {
        actions.delete(existing);
        render();
        emitChange();
        closeSheet();
      } else {
        toast("Önce bir şeyler yaz");
        textInput.focus();
      }
      return;
    }

    const fields = { text, font: draft.font, color: draft.color, bg: draft.bg, align: draft.align };
    // Ölçümden önce yazı tipinin yüklendiğinden emin ol
    try { await document.fonts.load(fontCss(fields.font, 40), text); } catch (_) { /* yedek yazı tipiyle devam */ }

    if (existing) {
      const k = existing.fontSize / TEXT_BASE;
      Object.assign(existing, fields, layoutText(fields, k));
      render();
      emitChange();
    } else {
      placeNew({ id: uid(), type: "text", ...fields, fontSize: TEXT_BASE, rot: 0, ...layoutText(fields, 1) });
    }
    lastStyle = { font: fields.font, color: fields.color, bg: fields.bg, align: fields.align };
    closeSheet();
  }

  const pickFrom = (container, prop) =>
    container.addEventListener("click", (e) => {
      const b = e.target.closest("[data-key]");
      if (!b) return;
      draft[prop] = b.dataset.key;
      syncTextControls();
    });
  pickFrom(fontSeg, "font");
  pickFrom(alignSeg, "align");
  pickFrom(textColorSw, "color");
  pickFrom(textBgSw, "bg");

  textChips.addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    textInput.value = b.textContent;
    textInput.focus();
  });

  textSave.addEventListener("click", saveText);
  $("#textBtn").addEventListener("click", () => {
    select(null);
    openTextEditor(null);
  });

  // Seçili yazıya tekrar dokunma ya da "Düzenle" düğmesi düzenleyiciyi açar
  tapListeners.push((item, wasSelected, kind) => {
    if (item.type === "text" && (wasSelected || kind === "edit")) openTextEditor(item);
  });

  /* ---------------------------------------------------------
     Galeriden fotoğraf yükleme
     - Fotoğraf en uzun kenarı 1600 px olacak şekilde küçültülür
     - Küçültülmüş hali IndexedDB'ye kaydedilir (localStorage yetmez)
     - Öğe yalnızca "idb:<anahtar>" referansı tutar
     --------------------------------------------------------- */
  const UPLOAD_MAX_PX = 1600;
  const UPLOAD_MAX_FILES = 10;

  const idb = (() => {
    const DB_NAME = "vision-board";
    const STORE = "images";
    let dbPromise = null;

    function open() {
      if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
          if (!("indexedDB" in window)) return reject(new Error("IndexedDB yok"));
          const req = indexedDB.open(DB_NAME, 1);
          req.onupgradeneeded = () => req.result.createObjectStore(STORE);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        dbPromise.catch(() => { dbPromise = null; });
      }
      return dbPromise;
    }

    async function run(mode, fn) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }

    return {
      put: (key, value) => run("readwrite", (s) => s.put(value, key)),
      get: (key) => run("readonly", (s) => s.get(key)),
      del: (key) => run("readwrite", (s) => s.delete(key)),
      keys: () => run("readonly", (s) => s.getAllKeys()),
    };
  })();

  // anahtar -> nesne adresi (blob: URL) ya da yüklenirken Promise
  const blobUrls = new Map();

  function loadBlobUrl(key) {
    if (blobUrls.has(key)) return blobUrls.get(key);
    const p = idb.get(key)
      .then((rec) => {
        if (!rec || !rec.blob) {
          blobUrls.delete(key);
          return "";
        }
        const url = URL.createObjectURL(rec.blob);
        blobUrls.set(key, url);
        return url;
      })
      .catch(() => {
        blobUrls.delete(key);
        return "";
      });
    blobUrls.set(key, p);
    return p;
  }

  resolveSrc = (item) => {
    if (item.src && item.src.startsWith("idb:")) return loadBlobUrl(item.src.slice(4));
    return item.src;
  };

  // Hep Promise döndüren sürüm (PNG çıktısı için)
  const resolveSrcAsync = (item) => Promise.resolve(resolveSrc(item));

  function canvasOf(w, h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }

  async function processFile(file) {
    const url = URL.createObjectURL(file);
    try {
      // Tarayıcı EXIF yönünü (dikey/yatay) kendisi uygular
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error("Görsel çözülemedi"));
        im.src = url;
      });
      const sw = img.naturalWidth;
      const sh = img.naturalHeight;
      if (!sw || !sh) throw new Error("Boş görsel");

      const k = Math.min(1, UPLOAD_MAX_PX / Math.max(sw, sh));
      const w = Math.round(sw * k);
      const h = Math.round(sh * k);

      // Büyük küçültmelerde yarıya yarıya inerek daha pürüzsüz sonuç al
      let src = img;
      let cw = sw;
      let ch = sh;
      while (cw > w * 2) {
        const nw = Math.round(cw / 2);
        const nh = Math.round(ch / 2);
        const step = canvasOf(nw, nh);
        const sctx = step.getContext("2d");
        sctx.imageSmoothingQuality = "high";
        sctx.drawImage(src, 0, 0, nw, nh);
        src = step;
        cw = nw;
        ch = nh;
      }

      const out = canvasOf(w, h);
      const ctx = out.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      // Saydamlık olabilecek türleri PNG tut, gerisini JPEG yap (daha küçük)
      const keepPng = /png|gif|webp/i.test(file.type);
      if (!keepPng) {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(src, 0, 0, w, h);

      const blob = await new Promise((resolve, reject) =>
        out.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Dönüştürülemedi"))),
          keepPng ? "image/png" : "image/jpeg",
          0.86
        )
      );
      return { blob, w, h };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  let askedPersist = false;

  async function handleFiles(fileList) {
    const files = Array.from(fileList).filter((f) => !f.type || f.type.startsWith("image/"));
    if (!files.length) return;
    if (files.length > UPLOAD_MAX_FILES) toast(`Tek seferde en fazla ${UPLOAD_MAX_FILES} fotoğraf eklenir`);
    const batch = files.slice(0, UPLOAD_MAX_FILES);

    // Tarayıcıdan verileri kendiliğinden silmemesini iste (destekleyenlerde)
    if (!askedPersist && navigator.storage && navigator.storage.persist) {
      askedPersist = true;
      navigator.storage.persist().catch(() => {});
    }

    toast(batch.length > 1 ? `${batch.length} fotoğraf hazırlanıyor…` : "Fotoğraf hazırlanıyor…", 15000);

    let added = 0;
    let failed = 0;
    let notSaved = false;

    for (const file of batch) {
      let result;
      try {
        result = await processFile(file);
      } catch (err) {
        console.warn("Fotoğraf açılamadı:", err);
        failed++;
        continue;
      }
      const key = `up_${uid()}`;
      try {
        // Veritabanı yanıt vermezse fotoğrafı yine de panoya ekle
        await Promise.race([
          idb.put(key, { blob: result.blob, w: result.w, h: result.h, created: Date.now() }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Zaman aşımı")), 6000)),
        ]);
      } catch (err) {
        console.warn("Fotoğraf kaydedilemedi:", err);
        notSaved = true;
      }
      blobUrls.set(key, URL.createObjectURL(result.blob));
      addImage({ src: `idb:${key}`, natW: result.w, natH: result.h, local: true });
      added++;
    }

    if (notSaved) toast("Fotoğraf eklendi ama bu tarayıcı kaydetmeye izin vermiyor; sayfayı kapatınca kaybolabilir", 4500);
    else if (failed && !added) toast("Fotoğraf açılamadı. JPG ya da PNG bir fotoğraf dener misin?", 3500);
    else if (failed) toast(`${added} fotoğraf eklendi, ${failed} tanesi açılamadı`, 3000);
    else toast(added > 1 ? `${added} fotoğraf eklendi` : "Fotoğraf eklendi");
  }

  const fileInput = $("#fileInput");
  $("#uploadBtn").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const files = fileInput.files;
    handleFiles(files).finally(() => { fileInput.value = ""; });
  });

  // Bilgisayarda: dosyayı panoya sürükleyip bırakma
  els.stage.addEventListener("dragover", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
  });
  els.stage.addEventListener("drop", (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    handleFiles(e.dataTransfer.files);
  });

  // Hiçbir öğenin kullanmadığı fotoğrafları veritabanından temizle
  // (silinen öğeler yer kaplamasın). Kopyalanan öğeler aynı anahtarı paylaşır.
  async function cleanupImages() {
    if (DEMO) return; // deneme panosu gerçek fotoğrafları bilmez, silmesin
    const used = new Set(
      state.items
        .filter((i) => i.type === "image" && i.src && i.src.startsWith("idb:"))
        .map((i) => i.src.slice(4))
    );
    let keys;
    try { keys = await idb.keys(); } catch (_) { return; }
    for (const key of keys) {
      if (used.has(key)) continue;
      try { await idb.del(key); } catch (_) { /* sonra tekrar denenir */ }
      const url = blobUrls.get(key);
      if (typeof url === "string") URL.revokeObjectURL(url);
      blobUrls.delete(key);
    }
  }

  let cleanupTimer = null;
  changeListeners.push(() => {
    clearTimeout(cleanupTimer);
    cleanupTimer = setTimeout(cleanupImages, 4000);
  });

  /* ---------------------------------------------------------
     Onay penceresi
     --------------------------------------------------------- */
  function confirmDialog({ title, text, okText = "Evet", cancelText = "Vazgeç" }) {
    return new Promise((resolve) => {
      const sheet = $("#sheet-confirm");
      const yes = $('[data-confirm="yes"]', sheet);
      const no = $('[data-confirm="no"]', sheet);
      $("#confirmTitle").textContent = title;
      $("#confirmText").textContent = text;
      yes.textContent = okText;
      no.textContent = cancelText;

      let answered = false;
      const done = (v) => {
        if (answered) return;
        answered = true;
        resolve(v);
      };
      yes.onclick = () => {
        done(true);
        closeSheet();
      };
      no.onclick = () => closeSheet();
      openSheet("confirm");
      // Dışarı dokunma, kaydırma ya da Esc = vazgeç
      sheet._onClose = () => done(false);
    });
  }

  /* ---------------------------------------------------------
     Otomatik kayıt
     - Pano bilgisi (konumlar, yazılar, arka plan) localStorage'da
     - Yüklenen fotoğrafların kendisi IndexedDB'de (4. adım)
     - Her değişiklikten kısa süre sonra ve sayfa gizlenirken kaydeder
     --------------------------------------------------------- */
  const STORE_KEY = "vision-board:v1";
  const SAVE_DELAY = 500;
  const DEFAULT_BG = { type: "color", value: "#F6E9E4" };
  const saveStatus = $("#saveStatus");

  const isHex = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
  const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);

  // Kayıttan gelen veriyi doğrula; bozuk öğeleri atla
  function sanitize(data) {
    if (!data || typeof data !== "object" || !Array.isArray(data.items)) return null;

    let background = DEFAULT_BG;
    const bg = data.background;
    if (bg && bg.type === "color" && isHex(bg.value)) background = { type: "color", value: bg.value };
    else if (bg && bg.type === "gradient" && Array.isArray(bg.stops) && bg.stops.length >= 2 && bg.stops.every(isHex)) {
      background = { type: "gradient", stops: bg.stops.slice(0, 5) };
    }

    const seen = new Set();
    const items = [];
    for (const it of data.items) {
      if (!it || typeof it !== "object" || typeof it.id !== "string" || seen.has(it.id)) continue;
      const base = {
        ...it,
        x: clamp(num(it.x, BOARD_W / 2), 0, BOARD_W),
        y: clamp(num(it.y, BOARD_H / 2), 0, BOARD_H),
        w: clamp(num(it.w, 400), 10, MAX_SIDE * 2),
        h: clamp(num(it.h, 400), 10, MAX_SIDE * 2),
        rot: num(it.rot, 0),
      };
      if (it.type === "image" && typeof it.src === "string" && it.src) {
        items.push(base);
      } else if (it.type === "text" && typeof it.text === "string" && Array.isArray(it.lines)) {
        base.fontSize = clamp(num(it.fontSize, TEXT_BASE), 4, 2000);
        if (!FONTS[base.font]) base.font = "serif";
        if (base.align !== "left") base.align = "center";
        if (!isHex(base.color)) base.color = "#3E3A3F";
        if (base.bg && !isHex(base.bg)) base.bg = "";
        base.lines = base.lines.map(String);
        items.push(base);
      } else {
        continue;
      }
      seen.add(it.id);
    }
    return { background, items };
  }

  function loadInto(data) {
    state.background = data.background;
    state.items = data.items;
    selectedId = null;
    applyBackground();
    render();
  }

  function readSaved() {
    let raw = null;
    try { raw = localStorage.getItem(STORE_KEY); } catch (_) { return null; }
    if (!raw) return null;
    try {
      return sanitize(JSON.parse(raw));
    } catch (err) {
      // Bozuk kaydı silmeden kenara al, temiz bir panoyla devam et
      console.warn("Kayıt okunamadı:", err);
      try { localStorage.setItem(`${STORE_KEY}:bozuk`, raw); } catch (_) { /* yer yoksa geç */ }
      return null;
    }
  }

  let saveTimer = null;
  let statusTimer = null;
  let warnedSaveFail = false;

  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (DEMO) return;
    const data = { v: state.v, savedAt: Date.now(), background: state.background, items: state.items };
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
      warnedSaveFail = false;
      saveStatus.textContent = "Kaydedildi";
      saveStatus.classList.add("is-visible");
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => saveStatus.classList.remove("is-visible"), 1600);
    } catch (err) {
      console.warn("Kaydedilemedi:", err);
      if (!warnedSaveFail) {
        warnedSaveFail = true;
        toast("Pano kaydedilemedi: tarayıcı depolaması dolu ya da kapalı", 4000);
      }
    }
  }

  changeListeners.push(() => {
    if (DEMO) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, SAVE_DELAY);
  });

  // Telefonda uygulama arka plana atılınca ya da sekme kapanınca bekleyen kaydı hemen yaz
  const flush = () => { if (saveTimer) saveNow(); };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
  window.addEventListener("pagehide", flush);

  // Aynı pano başka bir sekmede değişirse buraya da yansıt
  window.addEventListener("storage", (e) => {
    if (DEMO || e.key !== STORE_KEY || !e.newValue) return;
    try {
      const data = sanitize(JSON.parse(e.newValue));
      if (data) loadInto(data);
    } catch (_) { /* yok say */ }
  });

  // Açılışta kayıtlı panoyu geri getir
  if (!DEMO) {
    const saved = readSaved();
    if (saved) loadInto(saved);
  }
  /* ---------------------------------------------------------
     Yeni pano
     --------------------------------------------------------- */
  $("#resetBtn").addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: "Yeni pano başlatılsın mı?",
      text: state.items.length
        ? "Panondaki tüm görseller ve yazılar silinecek. Saklamak istersen önce PNG olarak indirebilirsin."
        : "Arka plan varsayılan renge dönecek.",
      okText: "Evet, temizle",
    });
    if (!ok) return;
    state.items = [];
    state.background = { ...DEFAULT_BG };
    selectedId = null;
    applyBackground();
    render();
    emitChange();
    saveNow();
    cleanupImages();
    toast("Yeni panon hazır");
  });

  /* ---------------------------------------------------------
     Unsplash görsel arama
     İstekler kendi sunucu fonksiyonumuza gider (/api/unsplash);
     anahtar sayfada yer almaz. Görseller Unsplash adreslerinden
     doğrudan gösterilir (hotlink) ve eklenince indirme bildirilir.
     --------------------------------------------------------- */
  const API_URL = "/api/unsplash";
  const TOPICS = [
    ["Seyahat", "travel"], ["Huzur", "calm aesthetic"], ["Sağlık", "healthy lifestyle"],
    ["Yoga", "yoga"], ["Kariyer", "workspace desk"], ["Birikim", "savings money"],
    ["Ev", "cozy home interior"], ["Aşk", "love couple"], ["Arkadaşlık", "friends"],
    ["Kitap", "books coffee"], ["Moda", "fashion"], ["Çiçek", "flowers pastel"],
    ["Deniz", "ocean"], ["Yemek", "healthy food"],
  ];

  const searchForm = $("#searchForm");
  const searchInput = $("#searchInput");
  const searchStatus = $("#searchStatus");
  const resultsCols = $$(".results-col");
  const moreBtn = $("#moreBtn");
  const topicChips = $("#topicChips");
  $("#unsplashHome").href = UNSPLASH_HOME;

  const search = { q: "", lang: "tr", page: 0, totalPages: 0, loading: false, ctrl: null, colH: [0, 0] };
  const addedPhotoIds = new Set();

  TOPICS.forEach(([label, q]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = label;
    b.dataset.q = q;
    topicChips.appendChild(b);
  });

  const SEARCH_ERRORS = {
    missing_key: "Görsel arama henüz hazır değil (Unsplash anahtarı eklenmemiş).",
    bad_key: "Görsel arama şu an çalışmıyor (Unsplash anahtarı geçersiz).",
    rate_limited: "Şu an çok fazla arama yapıldı. Birkaç dakika sonra tekrar dener misin?",
    offline: "İnternet bağlantısı yok gibi görünüyor.",
    local: "Görsel arama, site Vercel'de yayındayken çalışır.",
    generic: "Görseller yüklenemedi. Biraz sonra tekrar dener misin?",
  };

  function setSearchStatus(text) {
    searchStatus.textContent = text || "";
  }

  function clearResults() {
    resultsCols.forEach((c) => c.replaceChildren());
    search.colH = [0, 0];
    moreBtn.hidden = true;
  }

  function photoCard(photo) {
    const fig = document.createElement("figure");
    fig.className = "photo";
    if (addedPhotoIds.has(photo.id)) fig.classList.add("is-added");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "photo-btn";
    btn.setAttribute("aria-label", `Panoya ekle${photo.alt ? `: ${photo.alt}` : ""}`);
    const ratio = clamp(photo.w / photo.h || 1, 0.6, 1.6);
    btn.style.aspectRatio = String(ratio);
    btn.style.background = photo.color;

    const img = document.createElement("img");
    img.src = photo.thumb;
    img.alt = photo.alt || "";
    img.loading = "lazy";
    img.decoding = "async";
    btn.appendChild(img);

    const badge = document.createElement("span");
    badge.className = "photo-added";
    badge.textContent = "✓ Eklendi";
    btn.appendChild(badge);

    btn.addEventListener("click", () => {
      addFromUnsplash(photo);
      fig.classList.add("is-added");
    });

    const cap = document.createElement("figcaption");
    cap.className = "photo-credit";
    const who = document.createElement("a");
    who.href = withUtm(photo.user.link) || UNSPLASH_HOME;
    who.target = "_blank";
    who.rel = "noopener";
    who.textContent = photo.user.name;
    const src = document.createElement("a");
    src.href = withUtm(photo.link) || UNSPLASH_HOME;
    src.target = "_blank";
    src.rel = "noopener";
    src.textContent = "Unsplash";
    cap.append(who, " · ", src);

    fig.append(btn, cap);
    return { el: fig, ratio };
  }

  function appendPhotos(photos) {
    for (const photo of photos) {
      const { el, ratio } = photoCard(photo);
      // Kısa olan sütuna ekle (dengeli iki sütun)
      const i = search.colH[0] <= search.colH[1] ? 0 : 1;
      resultsCols[i].appendChild(el);
      search.colH[i] += 1 / ratio;
    }
  }

  async function runSearch(q, lang, append = false) {
    q = q.trim();
    if (!q) return;
    if (location.protocol === "file:" && !DEMO) {
      clearResults();
      setSearchStatus(SEARCH_ERRORS.local);
      return;
    }
    if (search.ctrl) search.ctrl.abort();
    const ctrl = new AbortController();
    search.ctrl = ctrl;

    if (!append) {
      search.q = q;
      search.lang = lang;
      search.page = 0;
      search.totalPages = 0;
      clearResults();
      $("#searchBody").scrollTop = 0;
    }
    const page = search.page + 1;
    search.loading = true;
    moreBtn.disabled = true;
    setSearchStatus(append ? "" : "Aranıyor…");
    if (append) moreBtn.textContent = "Yükleniyor…";

    try {
      const params = new URLSearchParams({ q: search.q, page: String(page), lang: search.lang });
      const res = await fetch(`${API_URL}?${params}`, { signal: ctrl.signal });
      let data = null;
      try { data = await res.json(); } catch (_) { /* boş yanıt */ }
      if (!res.ok) throw new Error((data && data.error) || "generic");

      search.page = page;
      search.totalPages = data.totalPages || 0;
      appendPhotos(data.results || []);
      if (!append && !(data.results || []).length) {
        setSearchStatus(`"${search.q}" için görsel bulunamadı. Başka bir kelime dener misin?`);
      } else {
        setSearchStatus("");
      }
      moreBtn.hidden = search.page >= search.totalPages;
    } catch (err) {
      if (err.name === "AbortError") return;
      const code = !navigator.onLine ? "offline" : err.message;
      setSearchStatus(SEARCH_ERRORS[code] || SEARCH_ERRORS.generic);
    } finally {
      if (search.ctrl === ctrl) {
        search.loading = false;
        search.ctrl = null;
        moreBtn.disabled = false;
        moreBtn.textContent = "Daha fazla göster";
      }
    }
  }

  function addFromUnsplash(photo) {
    addImage({
      src: photo.full,
      natW: photo.w,
      natH: photo.h,
      alt: photo.alt || "",
      source: "unsplash",
      credit: {
        id: photo.id,
        name: photo.user.name,
        profile: photo.user.link,
        photo: photo.link,
      },
    });
    addedPhotoIds.add(photo.id);
    toast("Panoya eklendi");
    // Unsplash kuralı: görsel kullanıldığında indirme uç noktasını tetikle
    if (photo.download) {
      fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: photo.download }),
        keepalive: true,
      }).catch(() => {});
    }
  }

  searchForm.addEventListener("submit", (e) => {
    e.preventDefault();
    searchInput.blur(); // klavyeyi kapat, sonuçlar görünsün
    runSearch(searchInput.value, "tr");
  });

  topicChips.addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    searchInput.value = b.textContent;
    runSearch(b.dataset.q, "en");
  });

  moreBtn.addEventListener("click", () => {
    if (!search.loading && search.q) runSearch(search.q, search.lang, true);
  });

  // İlk açılışta boş görünmesin: bir konu göster
  $('[data-sheet="search"]').addEventListener("click", () => {
    if (!search.q && !search.loading) runSearch(TOPICS[0][1], "en");
  });

  /* ---------------------------------------------------------
     Görsel kaynakları (panodaki Unsplash fotoğraflarının sahipleri)
     --------------------------------------------------------- */
  function openCredits() {
    const list = $("#creditsList");
    list.replaceChildren();
    const seen = new Set();
    for (const item of state.items) {
      const c = item.credit;
      const profile = c && withUtm(c.profile);
      if (!profile || seen.has(c.id)) continue;
      seen.add(c.id);
      const li = document.createElement("li");
      const who = document.createElement("a");
      who.href = profile;
      who.target = "_blank";
      who.rel = "noopener";
      who.textContent = c.name || "Fotoğrafçı";
      const src = document.createElement("a");
      src.href = withUtm(c.photo) || UNSPLASH_HOME;
      src.target = "_blank";
      src.rel = "noopener";
      src.textContent = "Unsplash";
      li.append("Fotoğraf: ", who, ", ", src);
      list.appendChild(li);
    }
    if (!seen.size) {
      const li = document.createElement("li");
      li.className = "credits-empty";
      li.textContent = "Panonda henüz Unsplash fotoğrafı yok. Kendi yüklediğin fotoğraflar burada listelenmez.";
      list.appendChild(li);
    }
    openSheet("credits");
  }

  $("#creditsBtn").addEventListener("click", openCredits);

  /* ---------------------------------------------------------
     PNG olarak indirme
     Pano, ekrandaki düzenle birebir aynı olacak şekilde 1080×1920
     bir canvas'a doğrudan çizilir (html2canvas kullanılmaz).
     --------------------------------------------------------- */
  const EXPORT_NAME = "vision-board-2027.png";
  const exportBtn = $("#exportBtn");
  const exportPreview = $("#exportPreview");
  const exportHint = $("#exportHint");
  const shareBtn = $("#shareBtn");
  const downloadLink = $("#downloadLink");
  const isTouchDevice = window.matchMedia("(pointer: coarse)").matches;
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  let exportUrl = null;
  let exportFile = null;
  let exporting = false;

  function loadImageEl(src) {
    return new Promise((resolve) => {
      if (!src) return resolve(null);
      const im = new Image();
      if (/^https?:/i.test(src)) im.crossOrigin = "anonymous";
      const timer = setTimeout(() => resolve(null), 15000);
      im.onload = () => { clearTimeout(timer); resolve(im); };
      im.onerror = () => { clearTimeout(timer); resolve(null); };
      im.src = src;
    });
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // Ekrandaki görselle aynı: 18px köşe, yumuşak gölge, object-fit: cover
  function drawImageItem(ctx, item, img) {
    const { w, h } = item;
    const x = -w / 2;
    const y = -h / 2;
    const r = 18;

    // Gölge: şekli tuval dışına çizip yalnızca gölgesini içeri düşür
    // (gölge, dolgu rengin saydamlığından etkilenmesin diye)
    const OFF = 10000;
    ctx.save();
    ctx.shadowColor = "rgba(62, 58, 63, 0.16)";
    ctx.shadowBlur = 30;
    ctx.shadowOffsetX = OFF;
    ctx.shadowOffsetY = 10;
    roundRectPath(ctx, x - OFF, y, w, h, r);
    ctx.fillStyle = "#000";
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRectPath(ctx, x, y, w, h, r);
    ctx.clip();
    if (!img) {
      ctx.fillStyle = "#F4D6D6";
      ctx.fillRect(x, y, w, h);
      ctx.restore();
      return false;
    }
    ctx.fillStyle = "rgba(255, 255, 255, 0.5)";
    ctx.fillRect(x, y, w, h);
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const s = Math.max(w / iw, h / ih);
    const sw = w / s;
    const sh = h / s;
    ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
    ctx.restore();
    return true;
  }

  // Ekrandaki yazıyla aynı: aynı satırlar, satır yüksekliği, iç boşluk ve kutu
  function drawTextItem(ctx, item) {
    const f = FONTS[item.font] || FONTS.serif;
    const em = item.fontSize * f.mult;
    const pad = textPad(item.bg);
    const { w, h } = item;

    if (item.bg) {
      roundRectPath(ctx, -w / 2, -h / 2, w, h, 0.3 * em);
      ctx.fillStyle = item.bg;
      ctx.fill();
    }

    ctx.font = fontCss(item.font, em);
    ctx.fillStyle = item.color;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = item.align === "left" ? "left" : "center";
    const x = item.align === "left" ? -w / 2 + pad.x * em : 0;

    // Tarayıcının satır kutusu gibi: yazı, satır yüksekliğinin ortasına oturur
    const m = ctx.measureText("Hg");
    const ascent = typeof m.fontBoundingBoxAscent === "number" ? m.fontBoundingBoxAscent : em * 0.8;
    const descent = typeof m.fontBoundingBoxDescent === "number" ? m.fontBoundingBoxDescent : em * 0.2;
    const lineH = f.lh * em;
    const top = -(item.lines.length * lineH) / 2;
    item.lines.forEach((line, i) => {
      const baseline = top + i * lineH + (lineH - (ascent + descent)) / 2 + ascent;
      ctx.fillText(line, x, baseline);
    });
  }

  async function renderBoard() {
    const canvas = canvasOf(BOARD_W, BOARD_H);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";

    // Yazı tipleri ve görseller hazır olsun
    // Yazının kendisi de verilir: Türkçe harfler (ğ, ş, ı, İ) yazı tipinin ayrı
    // bir dosyasında (latin-ext) olduğundan onların da yüklenmesi gerekir
    const textsByFont = new Map();
    state.items
      .filter((i) => i.type === "text")
      .forEach((i) => textsByFont.set(i.font, (textsByFont.get(i.font) || "") + i.lines.join("")));
    await Promise.all(
      Array.from(textsByFont, ([f, txt]) => document.fonts.load(fontCss(f, 40), txt || " ").catch(() => {}))
    );
    const images = await Promise.all(
      state.items.map(async (item) => {
        if (item.type !== "image") return null;
        const src = await resolveSrcAsync(item).catch(() => "");
        return loadImageEl(src);
      })
    );

    const bg = state.background;
    if (bg.type === "gradient") {
      const g = ctx.createLinearGradient(0, 0, 0, BOARD_H);
      bg.stops.forEach((c, i) => g.addColorStop(i / (bg.stops.length - 1), c));
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = bg.value;
    }
    ctx.fillRect(0, 0, BOARD_W, BOARD_H);

    let missing = 0;
    state.items.forEach((item, idx) => {
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.rotate((item.rot * Math.PI) / 180);
      if (item.type === "image") {
        if (!drawImageItem(ctx, item, images[idx])) missing++;
      } else if (item.type === "text") {
        drawTextItem(ctx, item);
      }
      ctx.restore();
    });
    return { canvas, missing };
  }

  function hideToast() {
    clearTimeout(toastTimer);
    els.toast.classList.remove("is-visible");
  }

  async function exportBoard() {
    if (exporting) return;
    exporting = true;
    exportBtn.disabled = true;
    toast("Panon hazırlanıyor…", 20000);

    try {
      const { canvas, missing } = await renderBoard();
      const blob = await new Promise((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG oluşturulamadı"))), "image/png")
      );
      if (exportUrl) URL.revokeObjectURL(exportUrl);
      exportUrl = URL.createObjectURL(blob);
      exportFile = new File([blob], EXPORT_NAME, { type: "image/png" });
      exportPreview.src = exportUrl;
      downloadLink.href = exportUrl;

      // Telefonda paylaşım menüsü (iPhone: "Resmi Kaydet", Android: Galeri / uygulamalar)
      let canShare = false;
      try {
        canShare = isTouchDevice && !!navigator.canShare && navigator.canShare({ files: [exportFile] });
      } catch (_) { /* desteklenmiyor */ }
      shareBtn.hidden = !canShare;
      downloadLink.className = canShare ? "btn-secondary btn-link" : "btn-primary btn-link";
      downloadLink.textContent = canShare ? "Dosya olarak indir" : "PNG olarak indir";

      if (isIOS) {
        exportHint.textContent = canShare
          ? "“Kaydet ya da paylaş” → “Resmi Kaydet” ile Fotoğraflar'a ekleyebilirsin. Görsele basılı tutmak da işe yarar."
          : "Görsele basılı tutup “Fotoğraflar'a Ekle”yi seçebilirsin.";
      } else if (canShare) {
        exportHint.textContent = "“Kaydet ya da paylaş” ile galeriye ya da istediğin uygulamaya gönderebilirsin.";
      } else {
        exportHint.textContent = "Görsel 1080×1920 PNG olarak kaydedilir; telefon duvar kâğıdı olarak da kullanabilirsin.";
      }

      hideToast();
      if (missing) toast(`${missing} görsel yüklenemediği için boş göründü`, 3500);
      openSheet("export");
    } catch (err) {
      console.error("Dışa aktarma hatası:", err);
      toast("Görsel oluşturulamadı. Tekrar dener misin?", 3000);
    } finally {
      exporting = false;
      exportBtn.disabled = false;
    }
  }

  shareBtn.addEventListener("click", async () => {
    if (!exportFile) return;
    try {
      await navigator.share({ files: [exportFile], title: "2027 Vision Board" });
    } catch (err) {
      if (err && err.name === "AbortError") return; // kullanıcı vazgeçti
      toast("Paylaşılamadı; “Dosya olarak indir”i deneyebilirsin", 3500);
    }
  });

  exportBtn.addEventListener("click", exportBoard);
  /* ---------------------------------------------------------
     Deneme modu: adrese ?demo eklenirse örnek kartlar gelir
     (görsel arama ve yükleme gelene kadar test için)
     --------------------------------------------------------- */
  if (DEMO) {
    // Deneme düzeni her açılışta aynı olsun (karşılaştırma için sabit tohumlu rastgele)
    let seed = 7;
    Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const card =(bg, fg, label, w, h) =>
      "data:image/svg+xml;charset=utf-8," +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
          `<rect width="100%" height="100%" fill="${bg}"/>` +
          `<text x="50%" y="52%" text-anchor="middle" font-family="Georgia,serif" font-style="italic" font-size="${Math.round(w / 8)}" fill="${fg}">${label}</text></svg>`
      );
    addImage({
      src: card("#DFD6EE", "#5E585F", "seyahat", 800, 1000), natW: 800, natH: 1000, source: "unsplash",
      credit: { id: "demo", name: "Örnek Fotoğrafçı", profile: "https://unsplash.com/@unsplash", photo: "https://unsplash.com/" },
    });

    // Sahte arama sonuçları (sunucu olmadan arama ekranını görmek için)
    const realFetch = window.fetch.bind(window);
    const palette = ["#F4D6D6", "#D3DFCF", "#DFD6EE", "#F8DDC8", "#D5E4EE", "#EFE6D8"];
    window.fetch = (url, opts) => {
      if (typeof url !== "string" || !url.startsWith(API_URL)) return realFetch(url, opts);
      if (opts && opts.method === "POST") return Promise.resolve(new Response('{"ok":true}'));
      const results = Array.from({ length: 12 }, (_, i) => {
        const w = [800, 1000, 900, 700][i % 4];
        const h = [1000, 700, 900, 1050][i % 4];
        const src = card(palette[i % palette.length], "#5E585F", `görsel ${i + 1}`, w, h);
        return {
          id: `mock${i}`, w, h, color: palette[i % palette.length], alt: `Örnek görsel ${i + 1}`,
          thumb: src, full: src, link: "https://unsplash.com/", download: "",
          user: { name: ["Ayşe Yılmaz", "Lena Park", "Marco Rossi", "Elif Demir"][i % 4], link: "https://unsplash.com/@unsplash" },
        };
      });
      return Promise.resolve(new Response(JSON.stringify({ page: 1, totalPages: 3, results })));
    };
    addImage({ src: card("#D3DFCF", "#5E585F", "sağlık", 1000, 700), natW: 1000, natH: 700 });
    addImage({ src: card("#F8DDC8", "#5E585F", "kariyer", 900, 900), natW: 900, natH: 900 });
    const demoText = { text: "2027 benim yılım", font: "hand", color: "#A8606B", bg: "", align: "center" };
    const demoGoal = { text: "Her sabah yoga\nve bol bol okumak", font: "sans", color: "#3E3A3F", bg: "#FFFFFF", align: "center" };
    document.fonts.ready.then(() => {
      placeNew({ id: uid(), type: "text", ...demoText, fontSize: 90, rot: -4, ...layoutText(demoText, 1.25) });
      const goal = placeNew({ id: uid(), type: "text", ...demoGoal, fontSize: TEXT_BASE, rot: 0, ...layoutText(demoGoal, 1) });
      goal.y = 1500;
      render();
      if (new URLSearchParams(location.search).has("uploadtest")) {
        // Büyük bir sahte "telefon fotoğrafı" üret ve yükleme akışından geçir
        const c = canvasOf(3000, 2000);
        const cx = c.getContext("2d");
        const grad = cx.createLinearGradient(0, 0, 3000, 2000);
        grad.addColorStop(0, "#E3B3B8");
        grad.addColorStop(1, "#D5E4EE");
        cx.fillStyle = grad;
        cx.fillRect(0, 0, 3000, 2000);
        cx.fillStyle = "#3E3A3F";
        cx.font = "italic 260px Georgia";
        cx.textAlign = "center";
        cx.fillText("test foto", 1500, 1100);
        c.toBlob((b) => handleFiles([new File([b], "test.jpg", { type: "image/jpeg" })]), "image/jpeg", 0.9);
        return;
      }
      const sheet = new URLSearchParams(location.search).get("sheet");
      if (sheet === "text") openTextEditor(goal);
      else if (sheet === "search") $('[data-sheet="search"]').click();
      else if (sheet === "credits") openCredits();
      else if (sheet === "pill") select(state.items[0].id);
      else if (sheet === "export") exportBoard();      else if (sheet) openSheet(sheet);
    });
  }

  /* ---------------------------------------------------------
     Sonraki adımlar için iç arayüz
     --------------------------------------------------------- */
  window.VB = {
    BOARD_W,
    BOARD_H,
    state,
    getScale: () => boardScale,
    getSelected: () => getItem(selectedId),
    uid,
    select,
    render,
    refreshItem,
    placeNew,
    addImage,
    emitChange,
    setBackground,
    applyBackground,
    bgCss,
    text: { FONTS, TEXT_BASE, textPad, fontCss, layoutText },
    onChange: (fn) => changeListeners.push(fn),
    onTap: (fn) => tapListeners.push(fn),
    registerRenderer: (type, r) => { renderers[type] = r; },
    resolveSrcAsync,
    idb,
    confirmDialog,
    saveNow,
    cleanupImages,
    openSheet,
    closeSheet,
    toast,
  };
})();
