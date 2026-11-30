/* 纸笺手札前端逻辑：本地分片读取与阅读器，零外部依赖。 */
(function () {
  "use strict";

  var ITER = 210000;
  var STORE_KEY = "paper.journal.pass.v1";
  var MANIFEST_URL = "./items/manifest.enc";

  var gateWrap = document.getElementById("gateWrap");
  var gateCard = document.getElementById("gateCard");
  var gateForm = document.getElementById("gateForm");
  var phraseInput = document.getElementById("phraseInput");
  var gateBtn = document.getElementById("gateBtn");
  var gateMsg = document.getElementById("gateMsg");

  var journalShell = document.getElementById("journalShell");
  var journalHead = document.getElementById("journalHead");
  var lettersBar = document.getElementById("lettersBar");
  var featuredSlot = document.getElementById("featuredSlot");
  var cardsSlot = document.getElementById("cardsSlot");

  var readerStage = document.getElementById("readerStage");
  var readerMount = document.getElementById("readerMount");
  var readerBackBtn = document.getElementById("readerBackBtn");
  var momentOverlay = document.getElementById("momentOverlay");
  var momentCard = document.getElementById("momentCard");

  var activePhrase = "";
  var keyCache = {};
  var manifestCache = null;
  var staticItems = [];
  var localItems = [];
  var searchQuery = "";
  var currentOpenId = "";
  var busy = false;
  var lastFocus = null;

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function deriveKey(phrase, saltB64) {
    var cacheId = phrase + "::" + saltB64;
    if (keyCache[cacheId]) return Promise.resolve(keyCache[cacheId]);
    var enc = new TextEncoder();
    return crypto.subtle
      .importKey("raw", enc.encode(phrase), { name: "PBKDF2" }, false, ["deriveKey"])
      .then(function (base) {
        return crypto.subtle.deriveKey(
          { name: "PBKDF2", salt: b64ToBytes(saltB64), iterations: ITER, hash: "SHA-256" },
          base,
          { name: "AES-GCM", length: 256 },
          false,
          ["decrypt"]
        );
      })
      .then(function (key) {
        keyCache[cacheId] = key;
        return key;
      });
  }

  function deriveScopedKey(phrase, scope) {
    var enc = new TextEncoder();
    return crypto.subtle
      .importKey("raw", enc.encode(phrase), { name: "PBKDF2" }, false, ["deriveKey"])
      .then(function (base) {
        return crypto.subtle.deriveKey(
          { name: "PBKDF2", salt: enc.encode(scope), iterations: ITER, hash: "SHA-256" },
          base,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"]
        );
      });
  }

  function openChunk(payload, phrase) {
    return deriveKey(phrase, payload.salt).then(function (key) {
      return crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64ToBytes(payload.iv) },
        key,
        b64ToBytes(payload.ct)
      );
    }).then(function (buf) {
      return new TextDecoder().decode(buf);
    });
  }

  function fetchChunk(url) {
    return fetch(url, { cache: "no-store" }).then(function (res) {
      if (!res.ok) throw new Error("LOAD_FAILED");
      return res.json();
    });
  }

  function savePhrase(phrase) {
    try { localStorage.setItem(STORE_KEY, btoa(unescape(encodeURIComponent(phrase)))); } catch (e) {}
  }

  function loadPhrase() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      return raw ? decodeURIComponent(escape(atob(raw))) : "";
    } catch (e) { return ""; }
  }

  function clearPhrase() {
    try { localStorage.removeItem(STORE_KEY); } catch (e) {}
  }

  function eraseUrlHash() {
    if (location.hash) {
      try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
    }
  }

  function setGateMsg(text, isError) {
    if (!gateMsg) return;
    gateMsg.textContent = text || "";
    gateMsg.classList.toggle("is-error", Boolean(isError));
  }

  function shakeGate() {
    if (!gateCard) return;
    gateCard.classList.remove("is-shaking");
    void gateCard.offsetWidth;
    gateCard.classList.add("is-shaking");
  }

  function setGateBusy(on, text) {
    busy = on;
    if (gateBtn) {
      gateBtn.disabled = on;
      gateBtn.textContent = on ? "请 稍 候" : "确 认";
    }
    if (text !== undefined) setGateMsg(text, false);
  }

  function enterWithPhrase(phrase, fromAuto) {
    if (busy) return Promise.resolve(false);
    if (!phrase) {
      setGateMsg("请输入通行短语", true);
      shakeGate();
      return Promise.resolve(false);
    }
    if (!window.crypto || !crypto.subtle) {
      setGateMsg("请在安全连接下打开本页", true);
      return Promise.resolve(false);
    }

    setGateBusy(true, fromAuto ? "正在展开纸页…" : "");
    var rawPromise = manifestCache
      ? Promise.resolve(manifestCache)
      : fetchChunk(MANIFEST_URL).then(function (d) { manifestCache = d; return d; });

    return rawPromise
      .then(function (payload) { return openChunk(payload, phrase); })
      .then(function (text) {
        var data = JSON.parse(text);
        activePhrase = phrase;
        savePhrase(phrase);
        eraseUrlHash();
        setGateBusy(false, "");
        showJournal(data);
        return true;
      })
      .catch(function (err) {
        setGateBusy(false);
        if (err && (err.message === "LOAD_FAILED" || err.name === "TypeError")) {
          setGateMsg("暂时无法读取内容，请检查网络后重试", true);
          return false;
        }
        clearPhrase();
        if (!fromAuto) {
          setGateMsg("短语不匹配", true);
          shakeGate();
          if (phraseInput) { phraseInput.select(); phraseInput.focus(); }
        } else {
          setGateMsg("", false);
          if (phraseInput) phraseInput.focus();
        }
        return false;
      });
  }

  function stampSvg() {
    return (
      '<svg class="featured-card__stamp" viewBox="0 0 88 88" aria-hidden="true">' +
        '<circle cx="44" cy="44" r="38" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="3 3"/>' +
        '<circle cx="44" cy="44" r="28" fill="none" stroke="currentColor" stroke-width="0.9"/>' +
        '<path d="M44 26 q5 -1 7 3 q4 0 5 4 q3 2 2 6 q2 4 -2 6 q-1 4 -5 4 q-2 3 -7 2 q-5 1 -7 -2 q-4 0 -5 -4 q-3 -2 -2 -6 q-2 -4 2 -6 q1 -4 5 -4 q2 -4 7 -3 z" fill="currentColor" opacity="0.22"/>' +
        '<text x="44" y="48" text-anchor="middle" font-size="14" fill="currentColor" font-family="Songti SC, serif">笺</text>' +
      "</svg>"
    );
  }

  function typeLabel(t) { return t === "moment" ? "日常图文" : "手札信笺"; }

  function bindCardAction(el, item) {
    function open() { openEntry(item); }
    el.addEventListener("click", open);
    el.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
    });
  }

  function sortStamp(it) {
    if (it && it.updatedAt) return Number(it.updatedAt) || 0;
    var d = Date.parse(String((it && it.date) || "").replace(/\./g, "-"));
    return isNaN(d) ? 0 : d;
  }

  function mountLettersBar() {
    if (!lettersBar || !activePhrase) return;
    lettersBar.innerHTML =
      '<input id="lettersSearch" class="letters-search" type="search" placeholder="按时间或标题检索手札…" aria-label="按时间或标题检索手札">' +
      '<button type="button" class="btn btn--ghost letters-compose" id="lettersComposeBtn">执笔 · 新建手札</button>';
    lettersBar.hidden = false;
    var inp = document.getElementById("lettersSearch");
    var btn = document.getElementById("lettersComposeBtn");
    if (inp) {
      inp.value = searchQuery;
      inp.addEventListener("input", function () {
        searchQuery = inp.value.trim().toLowerCase();
        renderMergedLetters();
      });
    }
    if (btn && window.LetterStudio) {
      btn.addEventListener("click", function () { window.LetterStudio.openEditor(null); });
    }
  }

  function exportStaticItem(item) {
    if (!item || !item.file || !activePhrase || !window.LetterStudio) return;
    var url = "./items/" + item.file.replace(/^\/+/, "");
    fetchChunk(url)
      .then(function (payload) { return openChunk(payload, activePhrase); })
      .then(function (plain) { window.LetterStudio.exportLetter(item, plain); });
  }

  function appendManageBar(cardEl, item) {
    if (!window.LetterStudio || !activePhrase) return;
    var bar = document.createElement("div");
    bar.className = "card-manage";
    bar.addEventListener("click", function (e) { e.stopPropagation(); });
    var isLocal = item.origin === "local";
    if (isLocal) {
      var bEdit = document.createElement("button");
      bEdit.type = "button";
      bEdit.className = "ls-btn-subtle";
      bEdit.textContent = "编辑";
      bEdit.onclick = function (e) { e.stopPropagation(); window.LetterStudio.openEditor(item); };
      bar.appendChild(bEdit);
    }
    var bExp = document.createElement("button");
    bExp.type = "button";
    bExp.className = "ls-btn-subtle";
    bExp.textContent = "导出分片";
    bExp.onclick = function (e) {
      e.stopPropagation();
      if (isLocal) window.LetterStudio.exportLetter(item);
      else exportStaticItem(item);
    };
    bar.appendChild(bExp);
    if (isLocal) {
      var bDel = document.createElement("button");
      bDel.type = "button";
      bDel.className = "ls-btn-subtle is-danger";
      bDel.textContent = "删除";
      bDel.onclick = function (e) { e.stopPropagation(); window.LetterStudio.openConfirm(item); };
      bar.appendChild(bDel);
    }
    var foot = cardEl.querySelector(".card-foot");
    if (foot) foot.appendChild(bar);
    else cardEl.appendChild(bar);
  }

  function renderMergedLetters() {
    var all = staticItems.concat(localItems);
    all.sort(function (a, b) {
      var diff = sortStamp(b) - sortStamp(a);
      return diff !== 0 ? diff : String(b.date || "").localeCompare(String(a.date || ""));
    });
    if (searchQuery) {
      all = all.filter(function (it) {
        var hay = [it.title, it.date, it.city].join(" ").toLowerCase();
        return hay.indexOf(searchQuery) >= 0;
      });
    }

    var featured = null;
    var rest = [];
    if (!searchQuery) {
      all.forEach(function (it) {
        if (!featured && it.featured) featured = it;
        else rest.push(it);
      });
      if (!featured && rest.length) featured = rest.shift();
    } else {
      rest = all;
    }

    featuredSlot.innerHTML = "";
    if (featured) {
      var fc = document.createElement("article");
      fc.className = "featured-card";
      fc.setAttribute("role", "button");
      fc.setAttribute("tabindex", "0");
      fc.dataset.id = featured.id || "";
      var fBadge = featured.origin === "local" ? '<span class="origin-tag">本机</span>' : "";
      fc.innerHTML =
        stampSvg() +
        '<p class="card-meta"><span>' + escapeHtml(typeLabel(featured.type)) + "</span><span>·</span><span>" +
          escapeHtml(featured.date || "") + "</span>" + fBadge + "</p>" +
        '<h2 class="featured-card__title">' + escapeHtml(featured.title || "") + "</h2>" +
        '<p class="featured-card__summary">' + escapeHtml(featured.summary || "") + "</p>" +
        '<div class="card-foot"><span class="featured-card__cta">展开阅读 →</span></div>';
      appendManageBar(fc, featured);
      bindCardAction(fc, featured);
      featuredSlot.appendChild(fc);
      featuredSlot.hidden = false;
    } else {
      featuredSlot.hidden = true;
    }

    cardsSlot.innerHTML = "";
    if (rest.length) {
      var grid = document.createElement("div");
      grid.className = "cards-grid";
      rest.forEach(function (it) {
        var c = document.createElement("article");
        c.className = "entry-card";
        c.setAttribute("role", "button");
        c.setAttribute("tabindex", "0");
        c.dataset.id = it.id || "";
        var badge = it.origin === "local" ? '<span class="origin-tag">本机</span>' : "";
        c.innerHTML =
          '<p class="card-meta"><span>' + escapeHtml(typeLabel(it.type)) + "</span><span>·</span><span>" +
            escapeHtml(it.date || "") + "</span>" + badge + "</p>" +
          '<h3 class="entry-card__title">' + escapeHtml(it.title || "") + "</h3>" +
          '<p class="entry-card__summary">' + escapeHtml(it.summary || "") + "</p>" +
          '<div class="card-foot"><span class="entry-card__cta">翻开 →</span></div>';
        appendManageBar(c, it);
        bindCardAction(c, it);
        grid.appendChild(c);
      });
      cardsSlot.appendChild(grid);
      cardsSlot.hidden = false;
    } else if (searchQuery) {
      cardsSlot.innerHTML = '<p class="letters-empty">未找到匹配的手札</p>';
      cardsSlot.hidden = false;
    } else {
      cardsSlot.hidden = true;
    }
  }

  function refreshLocalLetters(action, changedId) {
    if (!window.LetterStudio || !activePhrase) return Promise.resolve();
    return window.LetterStudio.loadLocalLetters().then(function (list) {
      localItems = list || [];
      renderMergedLetters();
      if (action === "deleted" && changedId && currentOpenId === changedId) {
        closeLetterReader();
      } else if (action === "saved" && changedId && currentOpenId === changedId && readerStage.classList.contains("is-open")) {
        var found = localItems.find(function (x) { return x.id === changedId; });
        if (found) openEntry(found);
      }
    });
  }

  function showJournal(manifest) {
    var head = manifest.header || {};
    staticItems = (Array.isArray(manifest.items) ? manifest.items : []).map(function (it) {
      var copy = Object.assign({}, it);
      copy.origin = "static";
      return copy;
    });

    journalHead.innerHTML =
      '<p class="journal-sub">' + escapeHtml(head.subtitle || "") + "</p>" +
      '<h1 class="journal-quote">' + escapeHtml(head.headline || "") + "</h1>" +
      '<div class="journal-rule"></div>';

    mountLettersBar();
    renderMergedLetters();

    if (gateWrap) {
      gateWrap.classList.add("is-leaving");
      setTimeout(function () {
        gateWrap.hidden = true;
        document.body.classList.remove("is-shell");
        journalShell.hidden = false;
      }, 280);
    }

    var gbCfg = manifest.guestbook || {};
    if (window.LetterStudio && activePhrase) {
      deriveScopedKey(activePhrase, "for-her-letters-v1").then(function (ltKey) {
        window.LetterStudio.mount({
          key: ltKey,
          phrase: activePhrase,
          onChange: refreshLocalLetters
        });
        refreshLocalLetters();
      });
    }
    if (window.Guestbook && activePhrase) {
      deriveScopedKey(activePhrase, "for-her-guestbook-v1").then(function (gbKey) {
        window.Guestbook.mount({
          key: gbKey,
          authors: gbCfg.authors || [],
          categories: gbCfg.categories || []
        });
      });
    }
    if (window.Album && activePhrase) {
      deriveScopedKey(activePhrase, "for-her-album-v1").then(function (albumKey) {
        window.Album.mount({
          key: albumKey,
          authors: gbCfg.authors || []
        });
      });
    }
  }

  function openEntry(item) {
    if (!item || !activePhrase) return;
    lastFocus = document.activeElement;
    if (item.origin === "local" && window.LetterStudio) {
      var html = window.LetterStudio.buildLetterHtml(item);
      openLetterReader(html, item.title, item);
      return;
    }
    if (!item.file) return;
    var url = "./items/" + item.file.replace(/^\/+/, "");
    fetchChunk(url)
      .then(function (payload) { return openChunk(payload, activePhrase); })
      .then(function (plain) {
        if (item.type === "moment") {
          openMomentModal(JSON.parse(plain), item);
        } else {
          openLetterReader(plain, item.title, item);
        }
      })
      .catch(function () {
        openMomentModal({ title: item.title || "提示", date: item.date || "", note: "内容暂时无法展开，请稍后再试。", photos: [] }, item);
      });
  }

  function openLetterReader(html, title, item) {
    currentOpenId = (item && item.id) || "";
    readerMount.innerHTML = "";
    var frame = document.createElement("iframe");
    frame.className = "reader-frame";
    frame.setAttribute("title", title || "手札");
    frame.srcdoc = html;
    readerMount.appendChild(frame);
    journalShell.style.visibility = "hidden";
    readerStage.hidden = false;
    readerStage.classList.add("is-open");
    readerStage.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
    if (readerBackBtn) readerBackBtn.focus();
  }

  function closeLetterReader() {
    if (!readerStage.classList.contains("is-open")) return;
    currentOpenId = "";
    var frame = readerMount.querySelector("iframe");
    if (frame) {
      try { frame.srcdoc = ""; } catch (e) {}
      frame.remove();
    }
    readerMount.innerHTML = "";
    readerStage.classList.remove("is-open");
    readerStage.setAttribute("aria-hidden", "true");
    readerStage.hidden = true;
    journalShell.style.visibility = "";
    document.body.style.overflow = "";
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function openMomentModal(data, fallback) {
    var photos = Array.isArray(data.photos) ? data.photos : [];
    var idx = 0;
    var title = data.title || (fallback && fallback.title) || "";
    var date = data.date || (fallback && fallback.date) || "";
    var paras = String(data.note || "").split(/\n+/).filter(Boolean);

    function renderGallery() {
      var stage = momentCard.querySelector("[data-stage]");
      if (!stage || !photos.length) return;
      var cur = photos[idx];
      var src = typeof cur === "string" ? cur : (cur.dataUrl || cur.src || "");
      var cap = typeof cur === "string" ? "" : (cur.caption || "");
      stage.innerHTML =
        '<img src="' + src + '" alt="' + escapeHtml(cap || title) + '">' +
        (cap ? '<p class="moment__caption">' + escapeHtml(cap) + "</p>" : "") +
        (photos.length > 1
          ? '<div class="moment__nav">' +
              '<button type="button" data-prev>← 上一张</button>' +
              "<span>" + (idx + 1) + " / " + photos.length + "</span>" +
              '<button type="button" data-next>下一张 →</button>' +
            "</div>"
          : "");
    }

    momentCard.innerHTML =
      '<button class="moment__close" type="button" data-close aria-label="关闭">×</button>' +
      (photos.length ? '<div class="moment__stage" data-stage></div>' : "") +
      '<p class="card-meta"><span>日常图文</span><span>·</span><span>' + escapeHtml(date) + "</span></p>" +
      '<h2 class="moment__title" id="momentTitle">' + escapeHtml(title) + "</h2>" +
      '<div class="moment__body">' + paras.map(function (p) { return "<p>" + escapeHtml(p) + "</p>"; }).join("") + "</div>";

    renderGallery();
    momentCard.onclick = function (e) {
      if (e.target.closest("[data-close]")) { closeMomentModal(); return; }
      if (e.target.closest("[data-prev]")) { idx = (idx - 1 + photos.length) % photos.length; renderGallery(); }
      if (e.target.closest("[data-next]")) { idx = (idx + 1) % photos.length; renderGallery(); }
    };

    momentCard.scrollTop = 0;
    momentOverlay.classList.add("is-open");
    momentOverlay.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
    var closeBtn = momentCard.querySelector(".moment__close");
    if (closeBtn) closeBtn.focus();
  }

  function closeMomentModal() {
    if (!momentOverlay.classList.contains("is-open")) return;
    momentOverlay.classList.remove("is-open");
    momentOverlay.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function readHashPhrase() {
    if (!location.hash) return "";
    try { return decodeURIComponent(location.hash.slice(1)).trim(); } catch (e) { return ""; }
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    if (location.protocol !== "http:" && location.protocol !== "https:") return;
    try {
      navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(function () {});
    } catch (e) {}
  }

  document.addEventListener("DOMContentLoaded", function () {
    registerServiceWorker();
    var tabs = document.getElementById("sectionTabs");
    var lettersPane = document.getElementById("lettersPane");
    var albumPane = document.getElementById("albumPane");
    if (tabs && lettersPane && albumPane) {
      tabs.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-tab]");
        if (!btn) return;
        var which = btn.dataset.tab;
        tabs.querySelectorAll("[data-tab]").forEach(function (b) { b.classList.toggle("is-on", b === btn); });
        lettersPane.hidden = which !== "letters";
        albumPane.hidden = which !== "album";
      });
    }
    if (readerBackBtn) readerBackBtn.addEventListener("click", closeLetterReader);
    if (momentOverlay) {
      momentOverlay.addEventListener("click", function (e) {
        if (e.target === momentOverlay) closeMomentModal();
      });
    }
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        if (readerStage.classList.contains("is-open")) closeLetterReader();
        else if (momentOverlay.classList.contains("is-open")) closeMomentModal();
      }
    });
    if (gateForm) {
      gateForm.addEventListener("submit", function (e) {
        e.preventDefault();
        enterWithPhrase(phraseInput ? phraseInput.value.trim() : "", false);
      });
    }

    window.addEventListener("hashchange", function () {
      var hp = readHashPhrase();
      if (hp && !activePhrase) enterWithPhrase(hp, true);
    });

    var hashPhrase = readHashPhrase();
    if (hashPhrase) {
      enterWithPhrase(hashPhrase, true);
      return;
    }
    var saved = loadPhrase();
    if (saved) {
      enterWithPhrase(saved, true);
      return;
    }
    if (phraseInput) setTimeout(function () { phraseInput.focus(); }, 200);
  });
})();
