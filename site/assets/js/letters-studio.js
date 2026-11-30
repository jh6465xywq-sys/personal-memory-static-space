/* 手札创建、双源管理与静态分片导出模块：零外部依赖、无密钥隔离。 */
(function () {
  "use strict";

  var DB_NAME = "for_her_letters_db_v1";
  var STORE_NAME = "letters";
  var STATIC_ITER = 210000;

  var state = {
    key: null,
    phrase: "",
    onChange: null,
    mounted: false,
    editingId: "",
    activeLetter: null,
    activeHtml: "",
    menuOpen: false
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function pad2(n) { return String(n).padStart(2, "0"); }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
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
      if (!state.key) return Promise.resolve([]);
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
          req.onsuccess = function () { resolve(req.result || []); };
          req.onerror = function () { reject(req.error); };
        });
      }).catch(function () { return []; });
    },
    put: function (rec) {
      if (!state.key) return Promise.reject(new Error("NO_KEY"));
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
      if (!state.key) return Promise.reject(new Error("NO_KEY"));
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
  function makeSummary(body) {
    var txt = String(body || "").replace(/\s+/g, " ").trim();
    return txt.length > 54 ? txt.slice(0, 54) + "…" : txt;
  }

  function sealLetter(letter) {
    if (!state.key) return Promise.reject(new Error("NO_KEY"));
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var plain = JSON.stringify({
      title: letter.title || "无题手札",
      date: letter.date || todayStr(),
      city: letter.city || "",
      format: letter.format === "fold" ? "fold" : "plain",
      body: letter.body || "",
      audio: Boolean(letter.audio),
      createdAt: letter.createdAt || new Date().toISOString()
    });
    return crypto.subtle
      .encrypt({ name: "AES-GCM", iv: iv }, state.key, new TextEncoder().encode(plain))
      .then(function (buf) {
        return {
          id: letter.id,
          updatedAt: letter.updatedAt || Date.now(),
          iv: b64From(iv),
          ct: b64From(new Uint8Array(buf))
        };
      });
  }

  function unsealLetter(rec) {
    if (!state.key || !rec || !rec.iv || !rec.ct) return Promise.resolve(null);
    return crypto.subtle
      .decrypt({ name: "AES-GCM", iv: b64To(rec.iv) }, state.key, b64To(rec.ct))
      .then(function (buf) {
        var obj = JSON.parse(new TextDecoder().decode(buf));
        return {
          id: rec.id,
          type: "letter",
          origin: "local",
          updatedAt: rec.updatedAt || 0,
          title: obj.title || "无题手札",
          date: obj.date || "",
          city: obj.city || "",
          format: obj.format === "fold" ? "fold" : "plain",
          body: obj.body || "",
          audio: Boolean(obj.audio),
          summary: makeSummary(obj.body),
          createdAt: obj.createdAt || ""
        };
      })
      .catch(function () { return null; });
  }

  function loadLocalLetters() {
    if (!state.key) return Promise.resolve([]);
    return Store.getAll().then(function (recs) {
      return Promise.all(recs.map(unsealLetter)).then(function (list) {
        return list.filter(Boolean);
      });
    });
  }

  function sealStaticShard(plainText) {
    if (!state.phrase) return Promise.reject(new Error("NO_KEY"));
    var enc = new TextEncoder();
    var salt = crypto.getRandomValues(new Uint8Array(16));
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return crypto.subtle
      .importKey("raw", enc.encode(state.phrase), { name: "PBKDF2" }, false, ["deriveKey"])
      .then(function (base) {
        return crypto.subtle.deriveKey(
          { name: "PBKDF2", salt: salt, iterations: STATIC_ITER, hash: "SHA-256" },
          base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]
        );
      })
      .then(function (k) {
        return crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, k, enc.encode(plainText));
      })
      .then(function (buf) {
        return { v: 1, salt: b64From(salt), iv: b64From(iv), ct: b64From(new Uint8Array(buf)) };
      });
  }
  function buildLetterHtml(letter) {
    var title = esc(letter.title || "无题手札");
    var date = esc(letter.date || "");
    var city = esc(letter.city || "");
    var colophon = [date, city].filter(Boolean).join(" · ");
    var paras = String(letter.body || "")
      .replace(/\r\n/g, "\n")
      .split(/\n{2,}/)
      .map(function (p) { return p.trim(); })
      .filter(Boolean)
      .map(function (p) { return "<p>" + esc(p).replace(/\n/g, "<br>") + "</p>"; })
      .join("");
    if (!paras) paras = "<p class=\"empty\">（空白纸页）</p>";
    var isFold = letter.format === "fold";
    var hasAudio = Boolean(letter.audio);

    var css =
      "*{box-sizing:border-box}" +
      "html,body{margin:0;min-height:100vh;background:#f6f2ea;color:#2b2623;" +
      "font-family:'Songti SC','Noto Serif SC','STZhongsong',Georgia,serif;-webkit-font-smoothing:antialiased}" +
      "body{padding:76px 20px 64px;display:flex;justify-content:center;align-items:flex-start}" +
      ".sheet{position:relative;width:100%;max-width:700px;background:#fbf8f2;border:1px solid rgba(184,125,86,.24);" +
      "border-radius:16px;padding:48px 44px 52px;box-shadow:0 24px 60px -28px rgba(43,38,35,.28)}" +
      ".sheet::before{content:'';position:absolute;inset:12px;border:1px solid rgba(184,125,86,.15);border-radius:10px;pointer-events:none}" +
      ".meta{font-size:13px;letter-spacing:.18em;color:#8c7d70;margin:0 0 14px}" +
      "h1{margin:0 0 26px;font-size:clamp(22px,4vw,30px);font-weight:500;line-height:1.45;letter-spacing:.08em}" +
      ".body p{margin:0 0 18px;font-size:16.5px;line-height:2.05;letter-spacing:.05em;color:#38302b}" +
      ".sign{margin-top:30px;text-align:right;font-size:14px;letter-spacing:.18em;color:#8c7d70}" +
      ".tone-btn{position:fixed;right:18px;bottom:18px;z-index:20;padding:8px 14px;border-radius:999px;" +
      "border:1px solid rgba(184,125,86,.4);background:rgba(251,248,242,.92);color:#2b2623;" +
      "font:inherit;font-size:13px;letter-spacing:.12em;cursor:pointer}" +
      ".tone-btn.is-on{background:#b87d56;color:#fbf8f2;border-color:#b87d56}" +
      ".fold-cover{text-align:center;padding:64px 20px;cursor:pointer}" +
      ".wax{width:68px;height:68px;margin:0 auto 20px;border-radius:50%;background:#b87d56;color:#fbf8f2;" +
      "display:flex;align-items:center;justify-content:center;font-size:22px;box-shadow:0 10px 24px -10px rgba(43,38,35,.4)}" +
      ".fold-hint{font-size:14px;letter-spacing:.2em;color:#8c7d70;margin-top:12px}" +
      ".fold-inner{display:none}.sheet.is-open .fold-cover{display:none}.sheet.is-open .fold-inner{display:block}" +
      "@media(max-width:600px){body{padding:68px 14px 56px}.sheet{padding:34px 22px 40px}}";

    var audioScript = hasAudio
      ? "var actx=null,osc1=null,osc2=null,gain=null,on=false;" +
        "var tb=document.getElementById('toneBtn');" +
        "if(tb){tb.onclick=function(){" +
        "if(!on){var C=window.AudioContext||window.webkitAudioContext;if(!C)return;" +
        "actx=actx||new C();if(actx.state==='suspended')actx.resume();" +
        "gain=actx.createGain();gain.gain.setValueAtTime(0.0001,actx.currentTime);" +
        "gain.gain.exponentialRampToValueAtTime(0.032,actx.currentTime+1.2);gain.connect(actx.destination);" +
        "osc1=actx.createOscillator();osc2=actx.createOscillator();" +
        "osc1.type='sine';osc2.type='sine';osc1.frequency.value=261.63;osc2.frequency.value=329.63;" +
        "osc1.connect(gain);osc2.connect(gain);osc1.start();osc2.start();" +
        "on=true;tb.classList.add('is-on');tb.textContent='音律 · 开';" +
        "}else{try{gain.gain.exponentialRampToValueAtTime(0.0001,actx.currentTime+0.5);" +
        "setTimeout(function(){try{osc1.stop();osc2.stop();}catch(e){}},550);}catch(e){}" +
        "on=false;tb.classList.remove('is-on');tb.textContent='音律 · 关';}};}"
      : "";

    var foldScript = isFold
      ? "var fc=document.getElementById('foldCover'),sh=document.getElementById('sheet');" +
        "if(fc&&sh){fc.onclick=function(){sh.classList.add('is-open');};}"
      : "";

    var inner =
      '<p class="meta">' + (isFold ? "沙盒折页信笺" : "普通素笺") + (colophon ? " · " + colophon : "") + "</p>" +
      "<h1>" + title + "</h1>" +
      '<div class="body">' + paras + "</div>" +
      (colophon ? '<p class="sign">' + colophon + "</p>" : "");

    var content = isFold
      ? '<div class="fold-cover" id="foldCover"><div class="wax">笺</div><h1>' + title + '</h1>' +
        '<p class="fold-hint">轻触火漆 · 展开折页信笺</p></div><div class="fold-inner">' + inner + "</div>"
      : inner;

    return (
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<title>" + title + "</title><style>" + css + "</style></head><body>" +
      '<article class="sheet' + (isFold ? "" : " is-open") + '" id="sheet">' + content + "</article>" +
      (hasAudio ? '<button type="button" class="tone-btn" id="toneBtn">音律 · 关</button>' : "") +
      (foldScript || audioScript ? "<script>(function(){" + foldScript + audioScript + "})();</scr" + "ipt>" : "") +
      "</body></html>"
    );
  }
  function autoGrow(ta) {
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.max(180, ta.scrollHeight) + "px";
  }

  function mountDom() {
    if (state.mounted) return;
    state.mounted = true;

    var ed = document.createElement("div");
    ed.className = "ls-overlay";
    ed.id = "lsEditorOverlay";
    ed.hidden = true;
    ed.setAttribute("aria-hidden", "true");
    ed.innerHTML =
      '<div class="ls-card ls-editor-card" role="dialog" aria-modal="true" aria-labelledby="lsEditorTitle">' +
        '<div class="ls-head"><h2 id="lsEditorTitle">执笔 · 新建手札</h2>' +
          '<button type="button" class="ls-close" id="lsEditorClose" aria-label="关闭">×</button></div>' +
        '<form id="lsEditorForm" class="ls-form" autocomplete="off">' +
          '<label class="ls-field"><span>标题</span><input id="lsTitle" type="text" maxlength="80" placeholder="给这封手札起个名字" required></label>' +
          '<div class="ls-row">' +
            '<label class="ls-field"><span>落款日期</span><input id="lsDate" type="date" required></label>' +
            '<label class="ls-field"><span>城市</span><input id="lsCity" type="text" maxlength="32" placeholder="可选，如 杭州"></label>' +
          "</div>" +
          '<fieldset class="ls-format"><legend>信笺形制</legend>' +
            '<label class="ls-radio"><input type="radio" name="lsFormat" value="plain" checked><span>普通素笺</span></label>' +
            '<label class="ls-radio"><input type="radio" name="lsFormat" value="fold"><span>沙盒折页信笺</span></label>' +
          "</fieldset>" +
          '<label class="ls-field"><span>正文（空行分段）</span><textarea id="lsBody" rows="7" placeholder="写下想留存的话…"></textarea></label>' +
          '<label class="ls-switch"><input id="lsAudio" type="checkbox"><span>挂载极简音律（Web Audio 纯正弦背景音）</span></label>' +
          '<p class="ls-msg" id="lsEditorMsg" role="status" aria-live="polite"></p>' +
          '<div class="ls-actions">' +
            '<button type="button" class="btn btn--ghost" id="lsEditorCancel">取消</button>' +
            '<button type="submit" class="btn btn--primary" id="lsEditorSubmit">封缄保存</button>' +
          "</div>" +
        "</form>" +
      "</div>";
    document.body.appendChild(ed);

    var cf = document.createElement("div");
    cf.className = "ls-overlay";
    cf.id = "lsConfirmOverlay";
    cf.hidden = true;
    cf.setAttribute("aria-hidden", "true");
    cf.innerHTML =
      '<div class="ls-card ls-confirm-card" role="dialog" aria-modal="true" aria-labelledby="lsConfirmTitle">' +
        '<h3 id="lsConfirmTitle">确认删除这封本地手札？</h3>' +
        '<p class="ls-confirm-desc" id="lsConfirmDesc">删除后将从本机加密库移除，无法恢复。</p>' +
        '<div class="ls-actions">' +
          '<button type="button" class="btn btn--ghost" id="lsConfirmCancel">保留</button>' +
          '<button type="button" class="btn btn--danger" id="lsConfirmOk">确认删除</button>' +
        "</div>" +
      "</div>";
    document.body.appendChild(cf);

    var ex = document.createElement("div");
    ex.className = "ls-overlay";
    ex.id = "lsExportOverlay";
    ex.hidden = true;
    ex.setAttribute("aria-hidden", "true");
    ex.innerHTML =
      '<div class="ls-card ls-export-card" role="dialog" aria-modal="true" aria-labelledby="lsExportTitle">' +
        '<div class="ls-head"><h3 id="lsExportTitle">已导出静态密文分片</h3>' +
          '<button type="button" class="ls-close" id="lsExportClose" aria-label="关闭">×</button></div>' +
        '<p class="ls-export-desc" id="lsExportDesc"></p>' +
        '<textarea class="ls-export-json" id="lsExportJson" readonly rows="8"></textarea>' +
        '<div class="ls-actions">' +
          '<button type="button" class="btn btn--ghost" id="lsExportDone">关闭</button>' +
          '<button type="button" class="btn btn--primary" id="lsExportCopy">复制清单片段</button>' +
        "</div>" +
      "</div>";
    document.body.appendChild(ex);

    var stage = $("readerStage");
    if (stage && !$("lsReaderActions")) {
      var act = document.createElement("div");
      act.className = "ls-reader-actions";
      act.id = "lsReaderActions";
      act.hidden = true;
      act.innerHTML =
        '<button type="button" class="ls-menu-btn" id="lsMenuBtn" aria-label="手札操作" aria-expanded="false">···</button>' +
        '<div class="ls-menu" id="lsMenu" hidden>' +
          '<button type="button" id="lsActEdit" hidden>编辑手札</button>' +
          '<button type="button" id="lsActExport">导出静态分片</button>' +
          '<button type="button" id="lsActDelete" class="is-danger" hidden>删除手札</button>' +
        "</div>";
      stage.appendChild(act);
    }
    bindEvents();
  }
  function setMenuOpen(on) {
    state.menuOpen = Boolean(on);
    var m = $("lsMenu"), b = $("lsMenuBtn");
    if (m) m.hidden = !state.menuOpen;
    if (b) b.setAttribute("aria-expanded", String(state.menuOpen));
  }

  function openEditor(letter) {
    if (!state.key || !state.mounted) return;
    setMenuOpen(false);
    var isEdit = Boolean(letter && letter.origin === "local");
    state.editingId = isEdit ? letter.id : "";
    $("lsEditorTitle").textContent = isEdit ? "修润 · 编辑手札" : "执笔 · 新建手札";
    $("lsTitle").value = isEdit ? (letter.title || "") : "";
    $("lsDate").value = isEdit && letter.date ? letter.date : todayStr();
    $("lsCity").value = isEdit ? (letter.city || "") : "";
    $("lsBody").value = isEdit ? (letter.body || "") : "";
    $("lsAudio").checked = isEdit ? Boolean(letter.audio) : false;
    var fmt = isEdit && letter.format === "fold" ? "fold" : "plain";
    var radios = document.querySelectorAll('input[name="lsFormat"]');
    for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === fmt;
    $("lsEditorMsg").textContent = "";
    var ov = $("lsEditorOverlay");
    ov.hidden = false;
    ov.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
    autoGrow($("lsBody"));
    setTimeout(function () { if ($("lsTitle")) $("lsTitle").focus(); }, 30);
  }

  function closeEditor() {
    var ov = $("lsEditorOverlay");
    if (!ov || ov.hidden) return;
    ov.hidden = true;
    ov.setAttribute("aria-hidden", "true");
    state.editingId = "";
    var rs = $("readerStage");
    if (!rs || rs.hidden) document.body.style.overflow = "";
  }

  function openConfirm(letter) {
    if (!letter || letter.origin !== "local") return;
    setMenuOpen(false);
    $("lsConfirmDesc").textContent = "确定要删除《" + (letter.title || "无题手札") + "》吗？删除后将从本机加密库移除，无法恢复。";
    var ov = $("lsConfirmOverlay");
    ov.dataset.targetId = letter.id;
    ov.hidden = false;
    ov.setAttribute("aria-hidden", "false");
  }

  function closeConfirm() {
    var ov = $("lsConfirmOverlay");
    if (!ov || ov.hidden) return;
    ov.hidden = true;
    ov.setAttribute("aria-hidden", "true");
    ov.dataset.targetId = "";
  }

  function openExportModal(fileName, snippetJson) {
    $("lsExportDesc").textContent = "已触发下载 " + fileName + "。将其放入站点的 items/ 目录，并把下方脱敏清单片段加入 manifest.enc 的 items 数组即可发布：";
    $("lsExportJson").value = snippetJson;
    $("lsExportCopy").textContent = "复制清单片段";
    var ov = $("lsExportOverlay");
    ov.hidden = false;
    ov.setAttribute("aria-hidden", "false");
  }

  function closeExportModal() {
    var ov = $("lsExportOverlay");
    if (!ov || ov.hidden) return;
    ov.hidden = true;
    ov.setAttribute("aria-hidden", "true");
  }

  function resetTransientState() {
    setMenuOpen(false);
    closeEditor();
    closeConfirm();
    closeExportModal();
  }
  function sanitizeId(raw) {
    return String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "") || ("letter-" + Date.now());
  }

  function triggerExport() {
    var item = state.activeLetter;
    var plain = state.activeHtml;
    if (!item || !plain || !state.phrase) return;
    setMenuOpen(false);
    var safeId = sanitizeId(item.id);
    var fileName = safeId + ".enc";
    sealStaticShard(plain).then(function (envelope) {
      var blob = new Blob([JSON.stringify(envelope)], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      var snippet = JSON.stringify({
        id: safeId,
        type: "letter",
        title: item.title || "无题手札",
        date: item.date || todayStr(),
        summary: item.summary || makeSummary(item.body || ""),
        file: fileName
      }, null, 2);
      openExportModal(fileName, snippet);
    });
  }

  function bindEvents() {
    $("lsEditorClose").onclick = closeEditor;
    $("lsEditorCancel").onclick = closeEditor;
    $("lsEditorOverlay").addEventListener("click", function (e) { if (e.target === $("lsEditorOverlay")) closeEditor(); });
    $("lsBody").addEventListener("input", function () { autoGrow($("lsBody")); });

    $("lsEditorForm").addEventListener("submit", function (e) {
      e.preventDefault();
      if (!state.key) return;
      var title = $("lsTitle").value.trim();
      var body = $("lsBody").value.trim();
      if (!title) { $("lsEditorMsg").textContent = "请先填写标题"; $("lsTitle").focus(); return; }
      if (!body) { $("lsEditorMsg").textContent = "正文不能为空"; $("lsBody").focus(); return; }
      var fmtEl = document.querySelector('input[name="lsFormat"]:checked');
      var dateVal = $("lsDate").value || todayStr();
      var id = state.editingId || (dateVal.replace(/-/g, "") + "-" + Math.random().toString(36).slice(2, 7));
      var letter = {
        id: id, updatedAt: Date.now(), title: title, date: dateVal,
        city: $("lsCity").value.trim(), format: fmtEl ? fmtEl.value : "plain",
        body: body, audio: Boolean($("lsAudio").checked)
      };
      $("lsEditorSubmit").disabled = true;
      $("lsEditorMsg").textContent = "正在加密封缄…";
      sealLetter(letter).then(function (rec) { return Store.put(rec); }).then(function () {
        $("lsEditorSubmit").disabled = false;
        closeEditor();
        if (typeof state.onChange === "function") state.onChange("saved", id);
      }).catch(function () {
        $("lsEditorSubmit").disabled = false;
        $("lsEditorMsg").textContent = "封缄失败，请重试";
      });
    });

    $("lsConfirmCancel").onclick = closeConfirm;
    $("lsConfirmOverlay").addEventListener("click", function (e) { if (e.target === $("lsConfirmOverlay")) closeConfirm(); });
    $("lsConfirmOk").onclick = function () {
      var id = $("lsConfirmOverlay").dataset.targetId;
      if (!id) return;
      Store.del(id).then(function () {
        closeConfirm();
        if (typeof state.onChange === "function") state.onChange("deleted", id);
      });
    };

    $("lsExportClose").onclick = closeExportModal;
    $("lsExportDone").onclick = closeExportModal;
    $("lsExportOverlay").addEventListener("click", function (e) { if (e.target === $("lsExportOverlay")) closeExportModal(); });
    $("lsExportCopy").onclick = function () {
      var ta = $("lsExportJson");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(ta.value).then(function () { $("lsExportCopy").textContent = "已复制"; });
      } else { ta.select(); document.execCommand("copy"); $("lsExportCopy").textContent = "已复制"; }
    };

    var mb = $("lsMenuBtn");
    if (mb) mb.onclick = function (e) { e.stopPropagation(); setMenuOpen(!state.menuOpen); };
    if ($("lsActEdit")) $("lsActEdit").onclick = function () { openEditor(state.activeLetter); };
    if ($("lsActExport")) $("lsActExport").onclick = triggerExport;
    if ($("lsActDelete")) $("lsActDelete").onclick = function () { openConfirm(state.activeLetter); };
    document.addEventListener("click", function (e) {
      if (state.menuOpen && !e.target.closest("#lsReaderActions")) setMenuOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") resetTransientState();
    });
    window.addEventListener("pageshow", function (e) {
      if (e.persisted) resetTransientState();
    });
  }

  function setReaderContext(item, html) {
    state.activeLetter = item || null;
    state.activeHtml = html || "";
    setMenuOpen(false);
    var act = $("lsReaderActions");
    if (!act) return;
    if (!item || !state.key) { act.hidden = true; return; }
    act.hidden = false;
    var isLocal = item.origin === "local";
    if ($("lsActEdit")) $("lsActEdit").hidden = !isLocal;
    if ($("lsActDelete")) $("lsActDelete").hidden = !isLocal;
  }

  window.LetterStudio = {
    mount: function (opts) {
      if (!opts || !opts.key || !opts.phrase) return;
      state.key = opts.key;
      state.phrase = opts.phrase;
      state.onChange = opts.onChange || null;
      mountDom();
    },
    loadLocalLetters: loadLocalLetters,
    buildLetterHtml: buildLetterHtml,
    openEditor: openEditor,
    openConfirm: openConfirm,
    setReaderContext: setReaderContext,
    resetTransientState: resetTransientState
  };
})();
