/* 双向纸条留言板：AES-GCM 本地封装 + 双阶段存储适配器，零外部依赖。 */
(function () {
  "use strict";

  var SYNC_CONFIG = {
    mode: "local", // "local" | "remote"
    endpoint: "",
    token: ""
  };

  var STORAGE_KEY = "for_her_guestbook_v1";
  var AUTHOR_KEY = "gb_author";
  var SEEN_KEY = "gb_last_seen";

  var state = {
    key: null,
    authors: [],
    categories: [],
    author: "",
    composeCat: "",
    filterCat: "全部",
    records: [],      // 原始存储记录 {id, updatedAt, iv, ct}
    entries: [],      // 本地解开后的条目 {id, updatedAt, author, category, content, createdAt, replies}
    replyOpenId: "",
    expanded: {},
    drawerOpen: false
  };

  function esc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function bytesToB64(bytes) {
    var bin = "", chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function b64ToBytes(b64) {
    var bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function pad2(n) { return String(n).padStart(2, "0"); }
  function nowStamp(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
      " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function makeNoteId() {
    var d = new Date();
    var rnd = Math.random().toString(16).slice(2, 6);
    return "note_" + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      "_" + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + "_" + rnd;
  }

  function sealEntry(entry) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var plain = JSON.stringify({
      author: entry.author,
      category: entry.category,
      content: entry.content,
      createdAt: entry.createdAt,
      replies: entry.replies || []
    });
    return crypto.subtle
      .encrypt({ name: "AES-GCM", iv: iv }, state.key, new TextEncoder().encode(plain))
      .then(function (buf) {
        return {
          id: entry.id,
          updatedAt: entry.updatedAt,
          iv: bytesToB64(iv),
          ct: bytesToB64(new Uint8Array(buf))
        };
      });
  }

  function unsealRecord(rec) {
    return crypto.subtle
      .decrypt({ name: "AES-GCM", iv: b64ToBytes(rec.iv) }, state.key, b64ToBytes(rec.ct))
      .then(function (buf) {
        var obj = JSON.parse(new TextDecoder().decode(buf));
        obj.id = rec.id;
        obj.updatedAt = rec.updatedAt || 0;
        obj.replies = Array.isArray(obj.replies) ? obj.replies : [];
        return obj;
      });
  }

  /* ---------- 双阶段存储适配器 ---------- */

  var StorageAdapter = {
    loadAll: function () {
      if (SYNC_CONFIG.mode === "remote" && SYNC_CONFIG.endpoint) {
        var headers = SYNC_CONFIG.token ? { Authorization: "Bearer " + SYNC_CONFIG.token } : {};
        return fetch(SYNC_CONFIG.endpoint, { headers: headers, cache: "no-store" })
          .then(function (r) { if (!r.ok) throw new Error("REMOTE_FAIL"); return r.json(); })
          .then(function (list) { return Array.isArray(list) ? list : []; })
          .catch(function () { return StorageAdapter.loadLocal(); });
      }
      return Promise.resolve(StorageAdapter.loadLocal());
    },
    loadLocal: function () {
      try {
        var raw = localStorage.getItem(STORAGE_KEY);
        var arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
      } catch (e) { return []; }
    },
    saveAll: function (records, changedRecord) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(records)); } catch (e) {}
      if (SYNC_CONFIG.mode === "remote" && SYNC_CONFIG.endpoint && changedRecord) {
        var headers = { "Content-Type": "application/json" };
        if (SYNC_CONFIG.token) headers.Authorization = "Bearer " + SYNC_CONFIG.token;
        return fetch(SYNC_CONFIG.endpoint, {
          method: "POST",
          headers: headers,
          body: JSON.stringify(changedRecord)
        }).catch(function () {});
      }
      return Promise.resolve();
    }
  };

  function getEl(id) { return document.getElementById(id); }

  function saveAuthor(name) {
    state.author = name;
    try { localStorage.setItem(AUTHOR_KEY, name); } catch (e) {}
  }

  function markSeen() {
    var latest = state.entries.reduce(function (m, e) { return Math.max(m, e.updatedAt || 0); }, Date.now());
    try { localStorage.setItem(SEEN_KEY, String(latest)); } catch (e) {}
    updateUnreadDots();
  }

  function hasUnreadFromPartner() {
    var seen = 0;
    try { seen = Number(localStorage.getItem(SEEN_KEY) || "0"); } catch (e) {}
    return state.entries.some(function (e) {
      if ((e.updatedAt || 0) <= seen) return false;
      var lastReply = e.replies.length ? e.replies[e.replies.length - 1] : null;
      var lastAuthor = lastReply ? lastReply.author : e.author;
      return lastAuthor && state.author && lastAuthor !== state.author;
    });
  }

  function updateUnreadDots() {
    var show = !state.drawerOpen && hasUnreadFromPartner();
    var mobDot = getEl("gbMobDot"), deskDot = getEl("gbDeskDot");
    if (mobDot) mobDot.hidden = !show;
    if (deskDot) deskDot.hidden = !(document.body.classList.contains("gb-collapsed") && hasUnreadFromPartner());
  }

  function openMobileDrawer() {
    var aside = getEl("gbAside"), backdrop = getEl("gbBackdrop");
    if (!aside) return;
    state.drawerOpen = true;
    aside.classList.add("is-drawer-open");
    if (backdrop) backdrop.hidden = false;
    document.body.style.overflow = "hidden";
    markSeen();
  }

  function closeMobileDrawer() {
    var aside = getEl("gbAside"), backdrop = getEl("gbBackdrop");
    if (!aside) return;
    state.drawerOpen = false;
    aside.classList.remove("is-drawer-open");
    if (backdrop) backdrop.hidden = true;
    document.body.style.overflow = "";
    updateUnreadDots();
  }

  function badgeClass(author) {
    return author === state.authors[0] ? "gb-badge gb-badge--a" : "gb-badge gb-badge--b";
  }

  function renderFrame() {
    var aside = getEl("gbAside");
    if (!aside) return;
    aside.innerHTML =
      '<div class="gb-top">' +
        '<h2 class="gb-top__title">纸条 · 留言</h2>' +
        '<button class="gb-fold" type="button" id="gbFoldBtn">× 收起</button>' +
      "</div>" +
      '<div class="gb-filters" id="gbFilters"></div>' +
      '<div class="gb-compose">' +
        '<div class="gb-compose__bar">' +
          '<div class="gb-switch" id="gbAuthorSwitch" role="group" aria-label="身份切换"></div>' +
          '<span class="gb-compose__hint" id="gbCountHint"></span>' +
        "</div>" +
        '<div class="gb-cats" id="gbComposeCats"></div>' +
        '<textarea class="gb-input" id="gbTextarea" rows="2" placeholder="留一张纸条，写下此刻想说的话…"></textarea>' +
        '<div class="gb-compose__foot">' +
          '<span class="gb-compose__hint" id="gbMsgHint"></span>' +
          '<button class="btn btn--primary gb-send" type="button" id="gbSendBtn">贴上纸条</button>' +
        "</div>" +
      "</div>" +
      '<div class="gb-list" id="gbList"></div>' +
      '<div class="gb-foot">' +
        '<span>' + (SYNC_CONFIG.mode === "remote" ? "云端同步" : "本地保存") + "</span>" +
        '<button class="gb-export" type="button" id="gbExportBtn">导出纸条备份</button>' +
      "</div>";

    bindFrameEvents();
    renderControls();
    renderList();
  }

  function renderControls() {
    var filters = getEl("gbFilters");
    if (filters) {
      var list = ["全部"].concat(state.categories);
      filters.innerHTML = list.map(function (c) {
        return '<button type="button" class="gb-pill' + (state.filterCat === c ? " is-on" : "") +
          '" data-fcat="' + esc(c) + '">' + esc(c) + "</button>";
      }).join("");
    }
    var sw = getEl("gbAuthorSwitch");
    if (sw) {
      sw.innerHTML = state.authors.map(function (a) {
        return '<button type="button" class="' + (state.author === a ? "is-on" : "") +
          '" data-author="' + esc(a) + '">' + esc(a) + "</button>";
      }).join("");
    }
    var cats = getEl("gbComposeCats");
    if (cats) {
      cats.innerHTML = state.categories.map(function (c) {
        return '<button type="button" class="gb-pill' + (state.composeCat === c ? " is-on" : "") +
          '" data-ccat="' + esc(c) + '">' + esc(c) + "</button>";
      }).join("");
    }
    var countEl = getEl("gbCountHint");
    if (countEl) countEl.textContent = state.entries.length + " 张纸条";
  }

  function renderRepliesHtml(entry) {
    var reps = entry.replies || [];
    if (!reps.length) return "";
    var isExp = Boolean(state.expanded[entry.id]);
    var hiddenCount = reps.length > 3 && !isExp ? reps.length - 2 : 0;
    var shown = hiddenCount > 0 ? reps.slice(-2) : reps;
    return (
      '<div class="gb-replies">' +
        (hiddenCount > 0
          ? '<button type="button" class="gb-more" data-expand="' + esc(entry.id) + '">展开其余 ' + hiddenCount + " 条对话</button>"
          : "") +
        shown.map(function (r) {
          return (
            '<div class="gb-reply">' +
              '<div class="gb-reply__head"><span class="' + badgeClass(r.author) + '">' + esc(r.author) + '</span><span>' + esc(r.createdAt) + "</span></div>" +
              '<p class="gb-reply__body">' + esc(r.content) + "</p>" +
            "</div>"
          );
        }).join("") +
      "</div>"
    );
  }

  function renderList() {
    var box = getEl("gbList");
    if (!box) return;
    var items = state.entries.filter(function (e) {
      return state.filterCat === "全部" || e.category === state.filterCat;
    });
    if (!items.length) {
      box.innerHTML = '<p class="gb-empty">这一类还没有纸条，写下第一张吧。</p>';
      return;
    }
    box.innerHTML = items.map(function (e) {
      var openBox = state.replyOpenId === e.id;
      return (
        '<article class="gb-note" data-nid="' + esc(e.id) + '">' +
          '<div class="gb-note__head">' +
            '<span class="' + badgeClass(e.author) + '">' + esc(e.author) + "</span>" +
            '<span class="gb-cat-tag">' + esc(e.category) + "</span>" +
            '<span class="gb-time">' + esc(e.createdAt) + "</span>" +
          "</div>" +
          '<p class="gb-note__body">' + esc(e.content) + "</p>" +
          '<div class="gb-note__bar"><button type="button" class="gb-reply-btn" data-reply="' + esc(e.id) + '">' + (openBox ? "收起回复" : "回复") + "</button></div>" +
          renderRepliesHtml(e) +
          (openBox
            ? '<form class="gb-reply-box" data-rform="' + esc(e.id) + '">' +
                '<input type="text" placeholder="回复 ' + esc(e.author) + '..." aria-label="回复内容" autocomplete="off">' +
                '<button type="submit" class="btn btn--primary">发送</button>' +
              "</form>"
            : "") +
        "</article>"
      );
    }).join("");
  }

  function addNote() {
    var ta = getEl("gbTextarea"), hint = getEl("gbMsgHint");
    var text = ta ? ta.value.trim() : "";
    if (!text) { if (hint) hint.textContent = "先写几句话再贴上去吧"; return; }
    if (hint) hint.textContent = "";
    var now = new Date();
    var entry = {
      id: makeNoteId(),
      updatedAt: now.getTime(),
      author: state.author,
      category: state.composeCat,
      content: text,
      createdAt: nowStamp(now),
      replies: []
    };
    sealEntry(entry).then(function (rec) {
      state.entries.unshift(entry);
      state.records.unshift(rec);
      return StorageAdapter.saveAll(state.records, rec);
    }).then(function () {
      ta.value = "";
      ta.style.height = "";
      markSeen();
      renderControls();
      renderList();
    });
  }

  function addReply(noteId, text) {
    var content = text.trim();
    if (!content) return;
    var entry = state.entries.find(function (e) { return e.id === noteId; });
    if (!entry) return;
    var now = new Date();
    entry.replies.push({
      id: "rep_" + pad2(entry.replies.length + 1) + "_" + Math.random().toString(16).slice(2, 5),
      author: state.author,
      content: content,
      createdAt: nowStamp(now)
    });
    entry.updatedAt = now.getTime();
    sealEntry(entry).then(function (rec) {
      var idx = state.records.findIndex(function (r) { return r.id === noteId; });
      if (idx >= 0) state.records[idx] = rec;
      else state.records.unshift(rec);
      return StorageAdapter.saveAll(state.records, rec);
    }).then(function () {
      state.replyOpenId = "";
      markSeen();
      renderList();
    });
  }

  function exportBackup() {
    var d = new Date();
    var name = "guestbook-backup-" + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + ".enc";
    var blob = new Blob([JSON.stringify({ v: 1, exportedAt: nowStamp(d), records: state.records }, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = name; a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function bindFrameEvents() {
    var aside = getEl("gbAside");
    var ta = getEl("gbTextarea");
    if (ta) {
      ta.addEventListener("input", function () {
        ta.style.height = "auto";
        ta.style.height = Math.min(128, Math.max(60, ta.scrollHeight)) + "px";
      });
    }
    aside.addEventListener("click", function (e) {
      var fbtn = e.target.closest("[data-fcat]");
      if (fbtn) { state.filterCat = fbtn.dataset.fcat; renderControls(); renderList(); return; }
      var abtn = e.target.closest("[data-author]");
      if (abtn) { saveAuthor(abtn.dataset.author); renderControls(); renderList(); updateUnreadDots(); return; }
      var cbtn = e.target.closest("[data-ccat]");
      if (cbtn) { state.composeCat = cbtn.dataset.ccat; renderControls(); return; }
      if (e.target.closest("#gbSendBtn")) { addNote(); return; }
      if (e.target.closest("#gbExportBtn")) { exportBackup(); return; }
      if (e.target.closest("#gbFoldBtn")) {
        if (window.matchMedia("(max-width: 900px)").matches) closeMobileDrawer();
        else { document.body.classList.add("gb-collapsed"); updateUnreadDots(); }
        return;
      }
      var rbtn = e.target.closest("[data-reply]");
      if (rbtn) {
        var nid = rbtn.dataset.reply;
        state.replyOpenId = state.replyOpenId === nid ? "" : nid;
        renderList();
        if (state.replyOpenId) {
          var inp = aside.querySelector('[data-rform="' + state.replyOpenId + '"] input');
          if (inp) inp.focus();
        }
        return;
      }
      var ebtn = e.target.closest("[data-expand]");
      if (ebtn) { state.expanded[ebtn.dataset.expand] = true; renderList(); }
    });
    aside.addEventListener("submit", function (e) {
      var form = e.target.closest("[data-rform]");
      if (!form) return;
      e.preventDefault();
      var inp = form.querySelector("input");
      if (inp) addReply(form.dataset.rform, inp.value);
    });
  }

  function bindGlobalTriggers() {
    var fab = getEl("gbFabBtn"), reopen = getEl("gbReopenBtn"), backdrop = getEl("gbBackdrop");
    if (fab) { fab.hidden = false; fab.onclick = openMobileDrawer; }
    if (reopen) {
      reopen.hidden = false;
      reopen.onclick = function () { document.body.classList.remove("gb-collapsed"); markSeen(); };
    }
    if (backdrop) backdrop.onclick = closeMobileDrawer;
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.drawerOpen) closeMobileDrawer();
    });
  }

  window.Guestbook = {
    SYNC_CONFIG: SYNC_CONFIG,
    mount: function (opts) {
      state.key = opts.key;
      state.authors = Array.isArray(opts.authors) && opts.authors.length ? opts.authors : ["A", "B"];
      state.categories = Array.isArray(opts.categories) && opts.categories.length ? opts.categories : ["随记"];
      var savedAuthor = "";
      try { savedAuthor = localStorage.getItem(AUTHOR_KEY) || ""; } catch (e) {}
      state.author = state.authors.indexOf(savedAuthor) >= 0 ? savedAuthor : state.authors[0];
      state.composeCat = state.categories[0];
      state.filterCat = "全部";

      bindGlobalTriggers();
      renderFrame();

      return StorageAdapter.loadAll().then(function (records) {
        state.records = records;
        return Promise.all(records.map(function (r) {
          return unsealRecord(r).catch(function () { return null; });
        }));
      }).then(function (decoded) {
        state.entries = decoded.filter(Boolean).sort(function (a, b) {
          return (b.updatedAt || 0) - (a.updatedAt || 0);
        });
        renderControls();
        renderList();
        if (!window.matchMedia("(max-width: 900px)").matches) markSeen();
        else updateUnreadDots();
      });
    }
  };
})();
