/* 共同回忆相册：本地 IndexedDB 封存 + 多维分类 + 纯净看图光箱 + 心情批注，零外部依赖。 */
(function () {
  "use strict";

  var SYNC_CONFIG = { mode: "local", endpoint: "", token: "" };
  var DB_NAME = "for_her_album_db_v1";
  var STORE_NAME = "photos";
  var AUTHOR_KEY = "gb_author";

  var state = {
    key: null,
    authors: [],
    groupBy: "time", // "time" | "place" | "noted"
    records: [],
    photos: [],
    flatOrder: [],
    activeId: "",
    drawerOpen: false,
    pending: []
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function pad2(n) { return String(n).padStart(2, "0"); }
  function nowStamp(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
      " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function b64From(bytes) {
    var bin = "", chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  function b64To(b64) {
    var bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function currentAuthor() {
    var saved = "";
    try { saved = localStorage.getItem(AUTHOR_KEY) || ""; } catch (e) {}
    return state.authors.indexOf(saved) >= 0 ? saved : (state.authors[0] || "A");
  }
  function setAuthor(name) { try { localStorage.setItem(AUTHOR_KEY, name); } catch (e) {} }
  function badgeClass(author) {
    return author === state.authors[0] ? "gb-badge gb-badge--a" : "gb-badge gb-badge--b";
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) {
          req.result.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  var Store = {
    getAll: function () {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
          req.onsuccess = function () { resolve(req.result || []); };
          req.onerror = function () { reject(req.error); };
        });
      }).catch(function () { return []; });
    },
    put: function (rec) {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).put(rec);
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error); };
        });
      });
    },
    del: function (id) {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).delete(id);
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error); };
        });
      });
    }
  };

  function sealPhoto(photo) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var plain = JSON.stringify({
      date: photo.date || "",
      place: photo.place || "",
      thumb: photo.thumb || photo.dataUrl,
      dataUrl: photo.dataUrl,
      notes: photo.notes || [],
      createdAt: photo.createdAt || ""
    });
    return crypto.subtle
      .encrypt({ name: "AES-GCM", iv: iv }, state.key, new TextEncoder().encode(plain))
      .then(function (buf) {
        return { id: photo.id, updatedAt: photo.updatedAt, iv: b64From(iv), ct: b64From(new Uint8Array(buf)) };
      });
  }

  function unsealPhoto(rec) {
    return crypto.subtle
      .decrypt({ name: "AES-GCM", iv: b64To(rec.iv) }, state.key, b64To(rec.ct))
      .then(function (buf) {
        var obj = JSON.parse(new TextDecoder().decode(buf));
        obj.id = rec.id;
        obj.updatedAt = rec.updatedAt || 0;
        obj.notes = Array.isArray(obj.notes) ? obj.notes : [];
        return obj;
      });
  }

  function buildGroups() {
    var list = state.photos.slice().sort(function (a, b) {
      var d = String(b.date || "").localeCompare(String(a.date || ""));
      return d !== 0 ? d : (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    if (state.groupBy === "noted") {
      list = list.filter(function (p) { return p.notes && p.notes.length > 0; });
    }
    var map = {}, order = [];
    list.forEach(function (p) {
      var key = "未署日期";
      if (state.groupBy === "place") {
        key = (p.place && p.place.trim()) ? p.place.trim() : "未署地";
      } else {
        var m = String(p.date || "").match(/^(\d{4})-(\d{2})/);
        key = m ? (m[1] + " 年 " + Number(m[2]) + " 月") : "未署日期";
      }
      if (!map[key]) { map[key] = []; order.push(key); }
      map[key].push(p);
    });
    state.flatOrder = [];
    return order.map(function (title) {
      map[title].forEach(function (p) { state.flatOrder.push(p.id); });
      return { title: title, items: map[title] };
    });
  }

  function formatSub(p) {
    var parts = [];
    if (p.date) parts.push(p.date);
    if (p.place) parts.push(p.place);
    return parts.join(" · ") || "回忆一隅";
  }

  function renderAlbum() {
    var pane = $("albumPane"), countEl = $("albumTabCount");
    if (countEl) countEl.textContent = state.photos.length ? "· " + state.photos.length : "";
    if (!pane) return;

    var groups = buildGroups();
    var modes = [
      ["time", "按时间"],
      ["place", "按地点"],
      ["noted", "有批注"]
    ];
    var barHtml =
      '<div class="album-bar">' +
        '<div class="album-modes">' +
          modes.map(function (m) {
            return '<button type="button" class="gb-pill' + (state.groupBy === m[0] ? " is-on" : "") +
              '" data-amode="' + m[0] + '">' + m[1] + "</button>";
          }).join("") +
        "</div>" +
        '<div class="album-actions">' +
          (state.photos.length ? '<button type="button" class="gb-export" id="albumExportBtn">导出影集备份</button>' : "") +
          '<button type="button" class="btn btn--primary album-add" id="albumUploadBtn">＋ 添入照片</button>' +
        "</div>" +
      "</div>";

    var bodyHtml = !groups.length
      ? '<div class="album-empty"><p>' +
          (state.groupBy === "noted" ? "还没有写下心情批注的照片，点开任意一张照片即可写下当时心情。" : "影集还是空的，挑几张一起拍下的照片放进来吧。") +
        '</p><button type="button" class="btn btn--ghost" id="albumEmptyAdd">选择照片</button></div>'
      : groups.map(function (g) {
          return (
            '<div class="album-group">' +
              '<div class="album-group__head"><h3 class="album-group__title">' + esc(g.title) +
                '</h3><span class="album-group__num">' + g.items.length + " 张</span></div>" +
              '<div class="album-grid">' +
                g.items.map(function (p) {
                  var hasNote = p.notes && p.notes.length > 0;
                  return (
                    '<article class="photo-tile" role="button" tabindex="0" data-pid="' + esc(p.id) + '">' +
                      '<div class="photo-tile__frame"><img src="' + (p.thumb || p.dataUrl) + '" alt="' + esc(formatSub(p)) + '" loading="lazy"></div>' +
                      '<div class="photo-tile__foot"><span class="photo-tile__sub">' + esc(formatSub(p)) + "</span>" +
                        (hasNote ? '<i class="photo-tile__mark" title="有心情批注"></i>' : "") +
                      "</div>" +
                    "</article>"
                  );
                }).join("") +
              "</div>" +
            "</div>"
          );
        }).join("");

    pane.innerHTML = barHtml + bodyHtml;
  }

  /* ---------- 上传照片纸感弹窗 ---------- */

  function openUploadModal() {
    var ov = $("uploadOverlay"), card = $("uploadCard");
    if (!ov || !card) return;
    state.pending = [];
    renderUploadCard();
    ov.hidden = false;
    ov.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
  }

  function closeUploadModal() {
    var ov = $("uploadOverlay");
    if (!ov || ov.hidden) return;
    ov.hidden = true;
    ov.setAttribute("aria-hidden", "true");
    state.pending = [];
    document.body.style.overflow = "";
  }

  function notifyChanged() {
    try { window.dispatchEvent(new CustomEvent("forher:album-changed")); } catch (e) {}
  }

  function cityDatalistHtml() {
    var cities = (window.ExifLite && window.ExifLite.cities) || [];
    return '<datalist id="citySuggestList">' +
      cities.map(function (c) { return '<option value="' + esc(c) + '">'; }).join("") +
      "</datalist>";
  }

  function renderUploadCard(statusMsg) {
    var card = $("uploadCard");
    if (!card) return;
    card.innerHTML =
      '<button class="moment__close" type="button" data-uclose aria-label="关闭">×</button>' +
      '<h2 id="uploadTitle">添入照片</h2>' +
      '<p class="upload-sub">会自动读取照片自带的拍摄日期与地点；缺失信息时可手动补充城市、日期与批注。</p>' +
      cityDatalistHtml() +
      '<label class="upload-drop">点此选择一张或多张照片<input type="file" id="albumFileInput" accept="image/*" multiple></label>' +
      '<div class="upload-list" id="uploadList">' +
        state.pending.map(function (it, idx) {
          return (
            '<div class="upload-row" data-uidx="' + idx + '">' +
              '<img src="' + it.thumb + '" alt="">' +
              '<div class="upload-fields">' +
                '<div class="upload-fields__top">' +
                  '<input type="date" data-uk="date" value="' + esc(it.date) + '">' +
                  '<input type="text" data-uk="place" list="citySuggestList" placeholder="城市或地点（如 杭州）" value="' + esc(it.place) + '">' +
                  '<button type="button" class="gb-fold" data-urm="' + idx + '">删</button>' +
                "</div>" +
                '<input type="text" data-uk="mood" placeholder="一句话批注（选填）" value="' + esc(it.mood) + '">' +
              "</div>" +
            "</div>"
          );
        }).join("") +
      "</div>" +
      '<div class="upload-foot">' +
        '<span class="gb-compose__hint" id="uploadHint">' + esc(statusMsg || (state.pending.length ? "已就绪 " + state.pending.length + " 张" : "")) + "</span>" +
        '<button type="button" class="btn btn--primary" id="confirmUploadBtn"' + (state.pending.length ? "" : " disabled") + '>收入相册</button>' +
      "</div>";

    var fileInp = $("albumFileInput");
    if (fileInp) {
      fileInp.onchange = function (e) {
        var files = Array.from(e.target.files || []);
        if (!files.length) return;
        renderUploadCard("正在读取照片信息并整理画质…");
        Promise.all(files.map(function (f) { return window.ExifLite.processPhoto(f); }))
          .then(function (list) {
            list.forEach(function (item) {
              state.pending.push({ date: item.date, place: item.place, mood: "", dataUrl: item.dataUrl, thumb: item.thumb });
            });
            renderUploadCard();
          })
          .catch(function () { renderUploadCard("有照片未能读取，请重试。"); });
      };
    }
  }

  function commitUploads() {
    var btn = $("confirmUploadBtn"), hint = $("uploadHint");
    if (!state.pending.length) return;
    if (btn) btn.disabled = true;
    if (hint) hint.textContent = "正在收入相册…";
    var author = currentAuthor(), now = new Date();
    var tasks = state.pending.map(function (it, idx) {
      var ts = now.getTime() + idx;
      var notes = it.mood.trim()
        ? [{ id: "mn_1", author: author, content: it.mood.trim(), createdAt: nowStamp(now) }]
        : [];
      var photo = {
        id: "ph_" + ts + "_" + Math.random().toString(16).slice(2, 6),
        updatedAt: ts,
        date: it.date.trim(),
        place: it.place.trim(),
        thumb: it.thumb,
        dataUrl: it.dataUrl,
        notes: notes,
        createdAt: nowStamp(now)
      };
      return sealPhoto(photo).then(function (rec) {
        return Store.put(rec).then(function () {
          state.records.push(rec);
          state.photos.push(photo);
        });
      });
    });
    Promise.all(tasks).then(function () {
      closeUploadModal();
      renderAlbum();
      notifyChanged();
    });
  }

  function exportAlbum() {
    var d = new Date();
    var name = "album-backup-" + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + ".enc";
    var blob = new Blob([JSON.stringify({ v: 1, exportedAt: nowStamp(d), records: state.records })], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = name; a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  /* ---------- 纯净看图光箱 + 滑出式心情批注签页 ---------- */

  function findPhoto(id) { return state.photos.find(function (p) { return p.id === id; }); }

  function openLightbox(id) {
    var p = findPhoto(id), lb = $("lightbox");
    if (!p || !lb) return;
    state.activeId = id;
    state.drawerOpen = false;
    lb.classList.remove("is-pure");
    lb.hidden = false;
    lb.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
    renderLightbox();
  }

  function closeLightbox() {
    var lb = $("lightbox"), dr = $("lbDrawer");
    if (!lb || lb.hidden) return;
    state.drawerOpen = false;
    if (dr) dr.classList.remove("is-open");
    lb.hidden = true;
    lb.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
  }

  function stepPhoto(delta) {
    var idx = state.flatOrder.indexOf(state.activeId);
    if (idx < 0 || state.flatOrder.length < 2) return;
    var nextId = state.flatOrder[(idx + delta + state.flatOrder.length) % state.flatOrder.length];
    state.activeId = nextId;
    renderLightbox();
  }

  function renderLightbox() {
    var p = findPhoto(state.activeId);
    if (!p) return;
    $("lbImg").src = p.dataUrl;
    $("lbImg").alt = formatSub(p);
    $("lbMeta").textContent = formatSub(p);
    var cnt = p.notes ? p.notes.length : 0;
    $("lbNotesBtn").textContent = cnt ? "心情批注 · " + cnt : "心情批注";
    var multi = state.flatOrder.length > 1;
    $("lbPrevBtn").hidden = !multi;
    $("lbNextBtn").hidden = !multi;
    var dr = $("lbDrawer");
    dr.classList.toggle("is-open", state.drawerOpen);
    if (state.drawerOpen) renderNotesDrawer(p);
  }

  function renderNotesDrawer(p) {
    var dr = $("lbDrawer"), curA = currentAuthor();
    dr.innerHTML =
      '<div class="lb-drawer__head">' +
        "<h3>心情批注</h3>" +
        '<button type="button" class="gb-fold" data-dclose>× 收起</button>' +
      "</div>" +
      '<div class="lb-drawer__meta">' +
        "<span>拍摄日期与地点</span>" +
        '<div class="lb-drawer__edit">' +
          '<input type="text" id="lbDateInp" placeholder="YYYY-MM-DD" value="' + esc(p.date) + '">' +
          '<input type="text" id="lbPlaceInp" placeholder="拍摄地点" value="' + esc(p.place) + '">' +
        "</div>" +
      "</div>" +
      '<div class="lb-drawer__list">' +
        (p.notes.length
          ? p.notes.map(function (n) {
              return (
                '<div class="lb-note-item">' +
                  '<div class="gb-reply__head"><span class="' + badgeClass(n.author) + '">' + esc(n.author) + "</span><span>" + esc(n.createdAt) + "</span></div>" +
                  "<p>" + esc(n.content) + "</p>" +
                "</div>"
              );
            }).join("")
          : '<p class="gb-empty">还没有写下心情，记一句此刻的感受吧。</p>') +
      "</div>" +
      '<form class="lb-drawer__form" id="lbNoteForm">' +
        '<div class="gb-compose__bar">' +
          '<div class="gb-switch" id="lbAuthorSw">' +
            state.authors.map(function (a) {
              return '<button type="button" class="' + (curA === a ? "is-on" : "") + '" data-la="' + esc(a) + '">' + esc(a) + "</button>";
            }).join("") +
          "</div>" +
          '<button type="button" class="lb-del" id="lbDelBtn">移出相册</button>' +
        "</div>" +
        '<textarea id="lbNoteTa" rows="2" placeholder="写下看到这张照片时的心情…"></textarea>' +
        '<div class="lb-drawer__foot">' +
          '<span class="gb-compose__hint" id="lbSaveHint"></span>' +
          '<button type="submit" class="btn btn--primary gb-send">写下心情</button>' +
        "</div>" +
      "</form>";
  }

  function persistPhoto(p) {
    p.updatedAt = Date.now();
    return sealPhoto(p).then(function (rec) {
      var i = state.records.findIndex(function (r) { return r.id === p.id; });
      if (i >= 0) state.records[i] = rec; else state.records.push(rec);
      return Store.put(rec);
    });
  }

  function bindGlobalEvents() {
    var pane = $("albumPane"), upOv = $("uploadOverlay"), upCard = $("uploadCard");
    var lb = $("lightbox"), dr = $("lbDrawer");

    pane.addEventListener("click", function (e) {
      var mb = e.target.closest("[data-amode]");
      if (mb) { state.groupBy = mb.dataset.amode; renderAlbum(); return; }
      if (e.target.closest("#albumUploadBtn") || e.target.closest("#albumEmptyAdd")) { openUploadModal(); return; }
      if (e.target.closest("#albumExportBtn")) { exportAlbum(); return; }
      var tile = e.target.closest("[data-pid]");
      if (tile) openLightbox(tile.dataset.pid);
    });
    pane.addEventListener("keydown", function (e) {
      var tile = e.target.closest("[data-pid]");
      if (tile && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openLightbox(tile.dataset.pid); }
    });

    upOv.addEventListener("click", function (e) { if (e.target === upOv) closeUploadModal(); });
    upCard.addEventListener("click", function (e) {
      if (e.target.closest("[data-uclose]")) { closeUploadModal(); return; }
      var rm = e.target.closest("[data-urm]");
      if (rm) { state.pending.splice(Number(rm.dataset.urm), 1); renderUploadCard(); return; }
      if (e.target.closest("#confirmUploadBtn")) commitUploads();
    });
    upCard.addEventListener("input", function (e) {
      var row = e.target.closest("[data-uidx]");
      if (row && e.target.dataset.uk) state.pending[Number(row.dataset.uidx)][e.target.dataset.uk] = e.target.value;
    });

    $("lbCloseBtn").onclick = closeLightbox;
    $("lbPrevBtn").onclick = function () { stepPhoto(-1); };
    $("lbNextBtn").onclick = function () { stepPhoto(1); };
    $("lbImg").onclick = function () {
      if (state.drawerOpen) { state.drawerOpen = false; renderLightbox(); }
      else lb.classList.toggle("is-pure");
    };
    $("lbNotesBtn").onclick = function () {
      state.drawerOpen = !state.drawerOpen;
      lb.classList.remove("is-pure");
      renderLightbox();
    };
    dr.addEventListener("click", function (e) {
      if (e.target.closest("[data-dclose]")) { state.drawerOpen = false; renderLightbox(); return; }
      var ab = e.target.closest("[data-la]");
      if (ab) { setAuthor(ab.dataset.la); renderNotesDrawer(findPhoto(state.activeId)); return; }
      if (e.target.closest("#lbDelBtn")) {
        var id = state.activeId;
        Store.del(id).then(function () {
          state.photos = state.photos.filter(function (x) { return x.id !== id; });
          state.records = state.records.filter(function (x) { return x.id !== id; });
          closeLightbox();
          renderAlbum();
        });
      }
    });
    dr.addEventListener("change", function (e) {
      if (e.target.id !== "lbDateInp" && e.target.id !== "lbPlaceInp") return;
      var p = findPhoto(state.activeId); if (!p) return;
      p.date = $("lbDateInp").value.trim();
      p.place = $("lbPlaceInp").value.trim();
      persistPhoto(p).then(function () { $("lbMeta").textContent = formatSub(p); renderAlbum(); });
    });
    dr.addEventListener("submit", function (e) {
      if (e.target.id !== "lbNoteForm") return;
      e.preventDefault();
      var p = findPhoto(state.activeId), ta = $("lbNoteTa");
      var txt = ta ? ta.value.trim() : "";
      if (!p || !txt) return;
      p.notes.push({ id: "mn_" + Date.now(), author: currentAuthor(), content: txt, createdAt: nowStamp(new Date()) });
      persistPhoto(p).then(function () { renderLightbox(); renderAlbum(); });
    });
    document.addEventListener("keydown", function (e) {
      if (!$("uploadOverlay").hidden && e.key === "Escape") { closeUploadModal(); return; }
      if ($("lightbox").hidden) return;
      if (e.key === "Escape") { if (state.drawerOpen) { state.drawerOpen = false; renderLightbox(); } else closeLightbox(); }
      else if (e.key === "ArrowLeft") stepPhoto(-1);
      else if (e.key === "ArrowRight") stepPhoto(1);
    });
  }

  function updatePhotoMeta(id, patch) {
    if (!state.key) return Promise.reject(new Error("NO_KEY"));
    var p = findPhoto(id);
    if (!p) return Promise.reject(new Error("NOT_FOUND"));
    if (patch.date !== undefined) p.date = String(patch.date || "").trim();
    if (patch.place !== undefined) p.place = String(patch.place || "").trim();
    if (patch.caption !== undefined) {
      var cap = String(patch.caption || "").trim();
      p.notes = Array.isArray(p.notes) ? p.notes : [];
      if (cap) {
        if (p.notes.length) p.notes[0].content = cap;
        else p.notes.push({ id: "mn_" + Date.now(), author: currentAuthor(), content: cap, createdAt: nowStamp(new Date()) });
      } else if (p.notes.length === 1) {
        p.notes = [];
      }
    }
    return persistPhoto(p).then(function () {
      renderAlbum();
      notifyChanged();
      return p;
    });
  }

  var bound = false;
  window.Album = {
    SYNC_CONFIG: SYNC_CONFIG,
    isOpen: function () { return !$("lightbox").hidden || !$("uploadOverlay").hidden; },
    getPhotos: function () { return state.key ? state.photos.slice() : []; },
    openUpload: function () { if (state.key) openUploadModal(); },
    openLightbox: function (id) { if (state.key) openLightbox(id); },
    updatePhotoMeta: updatePhotoMeta,
    mount: function (opts) {
      state.key = opts.key;
      state.authors = Array.isArray(opts.authors) && opts.authors.length ? opts.authors : ["A", "B"];
      if (!bound) { bound = true; bindGlobalEvents(); }
      return Store.getAll().then(function (records) {
        state.records = records;
        return Promise.all(records.map(function (r) { return unsealPhoto(r).catch(function () { return null; }); }));
      }).then(function (decoded) {
        state.photos = decoded.filter(Boolean);
        renderAlbum();
        notifyChanged();
      });
    }
  };
})();
