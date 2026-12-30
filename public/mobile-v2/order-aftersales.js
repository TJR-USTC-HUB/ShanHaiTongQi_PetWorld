/* Owner order cancellation and after-sales UI for the mobile-v2 surface.
 * Loads after the owner script; reads shared state through window.owner.* data
 * helpers and talks to the real order/complaint endpoints. No fake success paths.
 */
(function () {
  "use strict";

  var bridge = window.PetWorldOrderUI;
  if (!bridge) return;
  var HUB = { toast: function (text) { if (typeof window.showToast === "function") window.showToast(text); } };
  var owner = window.petWorldOwner;
  var rootEl = document.getElementById("app-frame") || document.body;
  function activeOrder() { return bridge.getOrder(); }
  function orderActions() { return bridge.getActions(); }

  function escapeHtml(value) {
    if (value === null || value === undefined) return "";
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function makeKey() {
    try { if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID(); } catch (e) { /* ignore */ }
    return "oa-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  }

  /** Unwrap Hub responses to json.data and surface real errors inline. */
  function pickError(payload) {
    if (!payload) return "请求失败，请稍后重试";
    if (payload.error && typeof payload.error === "object" && payload.error.message) return String(payload.error.message);
    if (typeof payload.error === "string") return payload.error;
    if (payload.message) return String(payload.message);
    return "请求失败，请稍后重试";
  }

  async function post(url, body, extraHeaders) {
    return api("POST", url, body, extraHeaders);
  }
  async function api(method, url, body, extraHeaders) {
    try {
      var data = body ? Object.assign({}, body) : undefined;
      if (/\/api\/orders\/[^/]+\/actions$/.test(url) && data) delete data.idempotencyKey;
      var response = await fetch(url, { method: method, credentials: "same-origin", cache: "no-store", headers: Object.assign({ "Content-Type": "application/json" }, extraHeaders || {}), ...(data ? { body: JSON.stringify(data) } : {}) });
      var payload = await response.json();
      return response.ok ? { ok: true, data: payload.data } : { ok: false, error: pickError(payload), status: response.status };
    } catch (error) { return { ok: false, error: error.message || "网络连接失败，请重试" }; }
  }
  async function act(method, url, body, headers) {
    var result = await api(method, url, body, headers);
    if (result.ok) await reload();
    return result;
  }
  async function reload() { return bridge.reload(); }

  /* ---------------------------------------------------------------- dialog helpers */

  function mountDialog(hostId, dialogEl, onCloseRestore) {
    var host = document.getElementById(hostId);
    var created = false;
    if (!host) {
      host = document.createElement("div");
      host.id = hostId;
      rootEl.appendChild(host);
      created = true;
    }
    host.innerHTML = "";
    host.appendChild(dialogEl);
    if (typeof dialogEl.showModal === "function") dialogEl.showModal();
    else dialogEl.setAttribute("open", "open");
    var closer = function () { closeDialog(dialogEl); if (onCloseRestore) onCloseRestore(); };
    dialogEl._pwoasClose = closer;
    return { host: host, created: created, closer: closer };
  }

  function closeDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === "function") { try { dialog.close(); } catch (e) { /* ignore */ } }
    else dialog.removeAttribute("open");
  }

  function showError(node, message) { if (node) { node.textContent = message; node.hidden = false; } }
  function hideNode(node) { if (node) { node.hidden = true; node.textContent = ""; } }

  function fmtTime(value) {
    if (!value) return "";
    try { var d = new Date(value); if (isNaN(d.getTime())) return String(value); return d.toLocaleString("zh-CN", { hour12: false }); }
    catch (e) { return String(value); }
  }

  function fmtShort(value) {
    if (!value) return "";
    try {
      var d = new Date(value);
      if (isNaN(d.getTime())) return String(value);
      var mm = String(d.getMonth() + 1).padStart(2, "0");
      var dd = String(d.getDate()).padStart(2, "0");
      var hh = String(d.getHours()).padStart(2, "0");
      var mi = String(d.getMinutes()).padStart(2, "0");
      return mm + "." + dd + " " + hh + ":" + mi;
    } catch (e) { return String(value); }
  }

  var SERVICE_NAMES = {
    PET_HOME_VISIT: "上门喂养",
    CAT_HOME_VISIT: "上门喂养",
    PET_GROOMING: "洗护美容",
    DOG_WALKING: "遛宠物",
    PET_CARE_NURSING: "日常护理",
    VET_ESCORT: "就医陪诊",
  };
  var ORDER_STATUS_LABELS = {
    DRAFT: "草稿", NEEDS_INFO: "待补充", PLAN_REVIEW: "方案待确认", PROVIDER_PENDING: "待接单",
    CONFIRMED: "已接单", IN_PROGRESS: "进行中", SUBMITTED: "待提交",
    ACCEPTANCE_PENDING: "待验收", COMPLETED: "已完成", ARCHIVED: "已归档", CANCELLED: "已取消",
  };
  var IMMEDIATE_CANCEL_STATUSES = ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"];

  function iconSvg(name) {
    var icons = {
      folder: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="6" y="14" width="36" height="26" rx="6" fill="#E9C39A" stroke="#C56625" stroke-width="2"/><path d="M8 18h14l3-4h15a4 4 0 0 1 4 4v4" fill="#F6E2C8" stroke="#C56625" stroke-width="2"/><circle cx="24" cy="30" r="6" fill="#FFF8EF" stroke="#C56625" stroke-width="2"/><path d="M21.5 30.5c.7-1.4 2.3-1.4 3 0 .4.8 1.4 1.1 2.2.6" fill="none" stroke="#E8742A" stroke-width="1.6" stroke-linecap="round"/><circle cx="36" cy="12" r="7" fill="#FFF8EF" stroke="#C56625" stroke-width="2"/><path d="M33 12h6M36 9v6" stroke="#E8742A" stroke-width="2" stroke-linecap="round"/></svg>',
      paw: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="7" cy="8" r="2.1"/><circle cx="12" cy="6.2" r="2.1"/><circle cx="17" cy="8" r="2.1"/><circle cx="8.8" cy="12.4" r="1.7"/><path d="M12 10.2c-2.6 0-4.4 2-4.4 4.2 0 1.7 1.4 2.8 3.1 2.8.7 0 1.3-.2 1.9-.6.6.4 1.2.6 1.9.6 1.7 0 3.1-1.1 3.1-2.8 0-2.2-1.8-4.2-4.4-4.2z"/></svg>',
      list: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="5" y="4" width="14" height="16" rx="3"/><path d="M8 9h8M8 12h8M8 15h5"/></svg>',
      gear: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 4.5v2.2M12 17.3v2.2M4.5 12h2.2M17.3 12h2.2M6.4 6.4l1.6 1.6M16 16l1.6 1.6M17.6 6.4 16 8M8 16l-1.6 1.6"/></svg>',
      photo: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="6" width="16" height="13" rx="3"/><circle cx="9" cy="11" r="1.6"/><path d="m8 16 3-3 2.2 2.2L16 12l3 4"/></svg>',
      bell: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 4a5 5 0 0 1 5 5v2.2c0 1.4.5 2.7 1.4 3.7l.6.7H5l.6-.7A5.8 5.8 0 0 0 7 11.2V9a5 5 0 0 1 5-5z"/><path d="M10 18.5a2 2 0 0 0 4 0"/></svg>',
      wallet: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="7" y="14" width="34" height="24" rx="6" fill="#C8844A" stroke="#8A4E1E" stroke-width="2"/><path d="M7 20h34" stroke="#8A4E1E" stroke-width="2"/><rect x="26" y="24" width="12" height="8" rx="3" fill="#F6E2C8" stroke="#8A4E1E" stroke-width="1.6"/><circle cx="32" cy="28" r="1.6" fill="#8A4E1E"/></svg>',
      check: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4.5 4.5L19 7"/></svg>',
      plus: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
      cat: '<svg viewBox="0 0 48 48" aria-hidden="true"><ellipse cx="24" cy="28" rx="14" ry="12" fill="#F4E6D4" stroke="#8A5A3A" stroke-width="2"/><path d="M12 18l4 8M36 18l-4 8" stroke="#8A5A3A" stroke-width="2" stroke-linecap="round"/><circle cx="18.5" cy="27" r="1.6" fill="#4B3629"/><circle cx="29.5" cy="27" r="1.6" fill="#4B3629"/><path d="M22 31c1.2 1.2 2.8 1.2 4 0" fill="none" stroke="#4B3629" stroke-width="1.6" stroke-linecap="round"/></svg>',
    };
    return icons[name] || "";
  }

  function asMediaIds(value) {
    if (Array.isArray(value)) return value.filter(Boolean).map(String);
    if (typeof value === "string") {
      try {
        var parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.filter(Boolean).map(String) : [];
      } catch (e) { return value ? [value] : []; }
    }
    return [];
  }

  function orderPet(order) {
    if (!order) return null;
    var ownerState = window.petWorldOwner;
    if (ownerState && Array.isArray(ownerState.pets)) {
      var found = ownerState.pets.find(function (p) { return p && (p.id === order.petId || (order.pet && p.id === order.pet.id)); });
      if (found) return found;
    }
    return order.pet || null;
  }

  function orderTitle(order) {
    var pet = orderPet(order);
    var petLabel = (pet && pet.name) || "毛孩子";
    var service = SERVICE_NAMES[order && order.serviceType] || (order && (order.serviceName || order.title)) || "照护服务";
    return petLabel + " · " + service;
  }

  function orderShortId(order) {
    var id = order && order.id ? String(order.id) : "";
    return id ? id.slice(-8) : "—";
  }

  function orderStatusMeta(status) {
    var label = ORDER_STATUS_LABELS[status] || status || "";
    if (["COMPLETED", "ARCHIVED", "CANCELLED"].indexOf(status) >= 0) return { label: label, tone: status === "CANCELLED" ? "bad" : "ok" };
    if (["CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"].indexOf(status) >= 0) return { label: label || "已接单", tone: "warn" };
    return { label: label || "处理中", tone: "warn" };
  }

  function isImmediateCancel(status) {
    return IMMEDIATE_CANCEL_STATUSES.indexOf(status) >= 0;
  }

  function complaintStatusTone(status) {
    if (status === "CLOSED" || status === "WITHDRAWN") return "ok";
    if (status === "ANSWERED") return "ok";
    if (status === "SUBMITTED") return "warn";
    return "warn";
  }

  function renderTicket(order, badgeOverride) {
    var pet = orderPet(order);
    var avatarUrl = pet && (pet.avatarMediaId ? "/api/media/" + encodeURIComponent(pet.avatarMediaId) : pet.avatarUrl);
    var avatar = avatarUrl
      ? '<img src="' + escapeHtml(avatarUrl) + '" alt="' + escapeHtml((pet && pet.name) || "宠物") + '" />'
      : iconSvg("cat");
    var meta = badgeOverride || orderStatusMeta(order && order.status);
    return '<article class="pwoas-ticket" aria-label="订单摘要">' +
      '<div class="pwoas-ticket-avatar">' + avatar + '</div>' +
      '<div class="pwoas-ticket-copy"><strong>' + escapeHtml(orderTitle(order)) + '</strong>' +
        '<span>订单 ' + escapeHtml(orderShortId(order)) + '</span></div>' +
      '<span class="pwoas-status" data-tone="' + escapeHtml(meta.tone || "warn") + '">' + iconSvg("paw") + escapeHtml(meta.label) + '</span>' +
    '</article>';
  }

  function renderHero(title, eyebrow) {
    return '<div class="pwoas-head-main">' +
      '<div class="pwoas-hero-mark" aria-hidden="true">' + iconSvg("folder") + '</div>' +
      '<div><p class="pwoas-eyebrow">' + escapeHtml(eyebrow || "") + '</p><h2 id="pwoas-dialog-title">' + escapeHtml(title) + '</h2></div>' +
    '</div>';
  }

  function fieldLabel(forId, text, iconName, required) {
    return '<label class="' + (required ? "pwoas-required" : "") + '" for="' + forId + '">' +
      '<span class="pwoas-field-ico" aria-hidden="true">' + iconSvg(iconName) + '</span>' + escapeHtml(text) +
    '</label>';
  }

  /* ---------------------------------------------------- real photo attachments */
  // Mirrors src/server/media.ts storeImage limits (types + bytes) so we fail
  // client-side with the same rules the API enforces: no fake success.
  var ATTACH_MAX_COUNT = 6;
  var ATTACH_MAX_BYTES = 8 * 1024 * 1024;
  var ATTACH_TYPES = ["image/jpeg", "image/png", "image/webp"];

  function petIdForOrder(order) {
    if (!order) return "";
    var pet = order.pet;
    if (pet && pet.id) return String(pet.id);
    if (order.petId) return String(order.petId);
    return "";
  }
  function viewerIdFor(order) {
    var actions = orderActions();
    if (actions && actions.viewer && actions.viewer.id) return actions.viewer.id;
    return order ? order.ownerId || null : null;
  }
  function validateFile(file) {
    if (!file) return "请选择图片";
    var type = String(file.type || "");
    if (ATTACH_TYPES.indexOf(type) < 0) return "仅支持 JPG、PNG、WebP 图片";
    if (file.size <= 0) return "图片内容为空，请重新选择";
    if (file.size > ATTACH_MAX_BYTES) return "单张图片不能超过 " + (ATTACH_MAX_BYTES / (1024 * 1024)) + "MB";
    return "";
  }

  /**
   * Upload manager: each picked file gets a stable entry {id,file,status,error}.
   * Upload happens lazily on demand, per file, and is guarded so a retry never
   * re-uploads a file that already has a server mediaId. Files are uploaded in
   * order; the first failure stops the loop, keeps every other selection, and
   * leaves already-finished ids intact for the next attempt.
   */
  function createAttachmentManager(opts) {
    var listEl = opts.list;
    var addBtn = opts.addButton;
    var inputEl = opts.input;
    var errorNode = opts.errorNode;
    var countEl = opts.countNode;
    var getPetId = opts.getPetId;
    var getSourceOrderId = opts.getSourceOrderId;
    var items = [];
    var seq = 0;
    var uploading = false;

    function notify(msg) { if (msg) showError(errorNode, msg); else hideNode(errorNode); }
    function refreshCount() {
      if (!countEl) return;
      countEl.textContent = items.length + " / " + ATTACH_MAX_COUNT;
    }

    function renderItem(entry) {
      var row = document.createElement("li");
      row.className = "pwoas-thumb";
      row.setAttribute("data-status", entry.status);
      row.setAttribute("data-entry", entry.id);
      var img = document.createElement("div");
      img.className = "pwoas-thumb-frame";
      var thumbUrl = entry.mediaId
        ? "/api/media/" + encodeURIComponent(entry.mediaId)
        : URL.createObjectURL(entry.file);
      var pic = document.createElement("img");
      pic.alt = "已选择图片 " + (entry.name || "");
      pic.loading = "lazy";
      pic.src = thumbUrl;
      if (!entry.mediaId) pic.addEventListener("load", function () { try { URL.revokeObjectURL(thumbUrl); } catch (e) { /* ignore */ } });
      img.appendChild(pic);
      var status = document.createElement("span");
      status.className = "pwoas-thumb-status";
      status.textContent = entry.status === "done" ? "已上传" : entry.status === "failed" ? "上传失败" : entry.status === "uploading" ? "上传中…" : "待上传";
      img.appendChild(status);
      var remove = document.createElement("button");
      remove.type = "button";
      remove.className = "pwoas-thumb-remove";
      remove.setAttribute("aria-label", "移除这张图片");
      remove.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      remove.addEventListener("click", function () {
        if (uploading) return;
        items = items.filter(function (it) { return it.id !== entry.id; });
        render();
      });
      img.appendChild(remove);
      row.appendChild(img);
      if (entry.status === "failed" && entry.error) {
        var note = document.createElement("p");
        note.className = "pwoas-thumb-error";
        note.textContent = entry.error;
        row.appendChild(note);
      }
      return row;
    }

    function render() {
      if (!listEl) return;
      listEl.innerHTML = "";
      items.forEach(function (entry) { listEl.appendChild(renderItem(entry)); });
      if (items.length < ATTACH_MAX_COUNT) {
        var addSlot = document.createElement("li");
        addSlot.className = "pwoas-thumb";
        var slotBtn = document.createElement("button");
        slotBtn.type = "button";
        slotBtn.className = "pwoas-thumb-add";
        slotBtn.setAttribute("aria-label", "添加照片");
        slotBtn.disabled = uploading;
        slotBtn.innerHTML = iconSvg("plus");
        slotBtn.addEventListener("click", function () { if (!uploading && inputEl) inputEl.click(); });
        addSlot.appendChild(slotBtn);
        listEl.appendChild(addSlot);
      }
      listEl.hidden = false;
      if (addBtn) {
        addBtn.disabled = uploading || items.length >= ATTACH_MAX_COUNT;
        addBtn.hidden = items.length > 0;
      }
      refreshCount();
    }

    function addFiles(fileList) {
      notify("");
      var incoming = Array.prototype.slice.call(fileList || []);
      for (var i = 0; i < incoming.length; i++) {
        if (items.length >= ATTACH_MAX_COUNT) { notify("最多添加 " + ATTACH_MAX_COUNT + " 张图片"); break; }
        var file = incoming[i];
        var problem = validateFile(file);
        if (problem) { notify(problem); continue; }
        seq += 1;
        items.push({ id: "a" + seq, file: file, name: file.name || "", status: "pending", mediaId: null, error: "" });
      }
      render();
    }

    async function uploadOne(entry, petId, sourceOrderId) {
      if (entry.mediaId) return { ok: true, mediaId: entry.mediaId };
      entry.status = "uploading";
      entry.error = "";
      render();
      try {
        var form = new FormData();
        form.append("file", entry.file, entry.name || "photo");
        form.append("petId", petId);
        var response = await fetch("/api/media", { method: "POST", credentials: "same-origin", cache: "no-store", body: form });
        var payload = await response.json().catch(function () { return null; });
        if (!response.ok) {
          var msg = pickError(payload);
          entry.status = "failed";
          entry.error = msg;
          render();
          return { ok: false, error: msg };
        }
        var media = payload && payload.data && payload.data.media;
        var id = media && media.id ? String(media.id) : "";
        if (!id) {
          entry.status = "failed";
          entry.error = "上传返回缺少图片编号";
          render();
          return { ok: false, error: entry.error };
        }
        // Guard against an order switch mid-upload: do not attach to another order.
        if (getSourceOrderId && getSourceOrderId() !== sourceOrderId) {
          entry.status = "failed";
          entry.error = "订单已切换，请重新提交";
          render();
          return { ok: false, error: entry.error };
        }
        entry.mediaId = id;
        entry.status = "done";
        render();
        return { ok: true, mediaId: id };
      } catch (error) {
        entry.status = "failed";
        entry.error = error && error.message ? String(error.message) : "上传失败，请重试";
        render();
        return { ok: false, error: entry.error };
      }
    }

    /** Uploads pending/failed files in order; finished ids are never re-sent. */
    async function uploadAll() {
      var order = activeOrder();
      var petId = getPetId(order);
      if (!petId) return { ok: false, error: "缺少宠物信息，暂时无法上传图片" };
      var sourceOrderId = order ? order.id : null;
      var pending = items.filter(function (it) { return !it.mediaId; });
      if (pending.length === 0) return { ok: true, mediaIds: collectIds() };
      uploading = true;
      if (addBtn) addBtn.disabled = true;
      var failure = null;
      for (var i = 0; i < pending.length; i++) {
        var res = await uploadOne(pending[i], petId, sourceOrderId);
        if (!res.ok) { failure = res.error; break; }
      }
      uploading = false;
      render();
      if (failure) { notify(failure); return { ok: false, error: failure }; }
      notify("");
      return { ok: true, mediaIds: collectIds() };
    }

    /** Only successfully uploaded media ids; uncompleted selections are excluded. */
    function collectIds() {
      var ids = [];
      var seen = {};
      items.forEach(function (it) {
        if (it.status === "done" && it.mediaId && !seen[it.mediaId]) { seen[it.mediaId] = true; ids.push(it.mediaId); }
      });
      return ids;
    }

    function hasUnfinished() {
      return items.some(function (it) { return !it.mediaId; });
    }
    function count() { return items.length; }
    function isBusy() { return uploading; }

    if (addBtn && inputEl) {
      addBtn.addEventListener("click", function () { if (!uploading) inputEl.click(); });
      inputEl.addEventListener("change", function () {
        if (inputEl.files && inputEl.files.length) addFiles(inputEl.files);
        try { inputEl.value = ""; } catch (e) { /* ignore */ }
      });
    }
    render();
    return { uploadAll: uploadAll, collectIds: collectIds, hasUnfinished: hasUnfinished, count: count, isBusy: isBusy, render: render };
  }

  function attachmentFieldHtml(prefix) {
    return '<div class="pwoas-field pwoas-attach" data-attach>' +
      '<span class="pwoas-field-label" id="' + prefix + '-attach-label"><span class="pwoas-field-ico" aria-hidden="true">' + iconSvg("photo") + '</span>相关照片（选填）</span>' +
      '<p class="pwoas-hint">原图仅当事人与客服可见。支持 JPG、PNG、WebP，单张不超过 8MB，最多 6 张。</p>' +
      '<ul class="pwoas-thumbs" data-attach-list aria-labelledby="' + prefix + '-attach-label"></ul>' +
      '<div class="pwoas-attach-bar">' +
        '<button type="button" class="pwoas-btn" data-attach-add aria-label="添加照片">' + iconSvg("plus") + ' 添加照片</button>' +
        '<span class="pwoas-muted" data-attach-count>0 / ' + ATTACH_MAX_COUNT + '</span>' +
      '</div>' +
      '<input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden data-attach-input aria-label="选择照片文件" />' +
    '</div>';
  }

  function mountAttachments(scope, prefix) {
    var field = scope.querySelector("[data-attach]");
    if (!field) return null;
    return createAttachmentManager({
      list: field.querySelector("[data-attach-list]"),
      addButton: field.querySelector("[data-attach-add]"),
      input: field.querySelector("[data-attach-input]"),
      countNode: field.querySelector("[data-attach-count]"),
      errorNode: scope.querySelector("[data-error]"),
      getPetId: petIdForOrder,
      getSourceOrderId: function () { var o = activeOrder(); return o ? o.id : null; },
    });
  }

  function renderMediaGallery(mediaIds, label) {
    var ids = asMediaIds(mediaIds);
    if (ids.length === 0) return "";
    var thumbs = ids.map(function (id) {
      var safe = escapeHtml(id);
      return '<a class="pwoas-photo" href="/api/media/' + encodeURIComponent(id) + '" target="_blank" rel="noopener" aria-label="查看' + escapeHtml(label) + '照片">' +
        '<img src="/api/media/' + encodeURIComponent(id) + '" alt="' + escapeHtml(label) + '照片" loading="lazy" />' +
        '<span class="pwoas-photo-id" aria-hidden="true">' + safe.slice(0, 6) + '</span></a>';
    }).join("");
    return '<div class="pwoas-gallery" role="group" aria-label="' + escapeHtml(label) + '照片">' + thumbs + '</div>';
  }

  var CATEGORY_LABELS = {
    SERVICE_INCOMPLETE: "服务未完成",
    EVIDENCE_MISMATCH: "凭证不符",
    LATE_OR_ABSENT: "迟到或未到岗",
    PET_ABNORMAL: "宠物状态异常",
    FEE_DISPUTE: "费用争议",
    COMMUNICATION: "沟通问题",
    OTHER: "其他",
  };
  var STATUS_LABELS = {
    SUBMITTED: "已提交，等待客服受理",
    IN_PROGRESS: "处理中",
    WAITING_RESPONDENT: "等待对方补充说明",
    WAITING_COMPLAINANT: "等待你补充说明",
    ANSWERED: "客服已回复，待你确认",
    CLOSED: "已关闭结案",
    WITHDRAWN: "已撤回",
  };
  var STAGE_BADGES = {
    ANSWERED: { label: "客服已回复，待你确认", tone: "warn" },
    CLOSED: { label: "已关闭结案", tone: "ok" },
    WITHDRAWN: { label: "已撤回", tone: "ok" },
  };
  var VERDICT_LABELS = { UPHELD: "投诉成立", PARTLY_UPHELD: "部分成立", NOT_UPHELD: "投诉不成立" };
  var RESOLUTION_LABELS = { REFUND_FULL: "全额退款", REFUND_PARTIAL: "部分退款", REDO: "重新服务", EXPLAIN_ONLY: "解释说明" };

  function categoryLabel(k) { return CATEGORY_LABELS[k] || k || "售后事项"; }
  function statusLabel(s) { return STATUS_LABELS[s] || s || ""; }
  function isMessageAllowed(status) {
    return ["SUBMITTED", "IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT"].indexOf(status) >= 0;
  }

  /* --------------------------------------------------------------- cancellation dialog */

  async function ownerCancelOrder(orderId) {
    var order = activeOrder();
    var actions = orderActions();
    if (!orderId) orderId = order && order.id;
    if (!order || order.id !== orderId) { HUB.toast("请先打开这条订单", "error"); return; }
    var perms = actions && actions.permissions ? actions.permissions : {};
    var denials = actions && actions.denials ? actions.denials : {};
    if (!perms.CANCEL_REQUEST) { HUB.toast(denials.CANCEL_REQUEST || "当前状态不能申请取消", "error"); return; }

    var immediate = isImmediateCancel(order.status);
    var notice = immediate
      ? '<div class="pwoas-notice" data-tone="ok" role="status">' + iconSvg("bell") + '<span>接单前可直接取消，提交后订单立即结束。</span></div>'
      : '<div class="pwoas-notice" role="status">' + iconSvg("bell") + '<span>已接单，需对方确认后取消。未收到同意前不会显示为已取消。</span></div>';
    var dialog = document.createElement("dialog");
    dialog.className = "pwoas-dialog";
    dialog.setAttribute("aria-labelledby", "pwoas-dialog-title");
    dialog.innerHTML =
      '<form class="pwoas-shell" method="dialog">' +
        '<div class="pwoas-head">' +
          renderHero("申请取消订单", "订单 " + orderShortId(order)) +
          '<button type="button" class="pwoas-close" data-close aria-label="关闭">×</button>' +
        '</div>' +
        '<div class="pwoas-body">' +
          renderTicket(order) +
          '<div class="pwoas-field">' + fieldLabel("pwoas-cancel-reason", "取消理由", "list", true) +
            '<textarea id="pwoas-cancel-reason" maxlength="500" placeholder="行程有变，今天不用上门了。"></textarea></div>' +
          notice +
          '<div class="pwoas-error" data-error hidden></div>' +
        '</div>' +
        '<div class="pwoas-foot">' +
          '<button type="button" class="pwoas-btn" data-close>暂不取消</button>' +
          '<button type="button" class="pwoas-btn" data-primary data-submit>' + iconSvg("paw") + (immediate ? "确认取消" : "提交取消申请") + '</button>' +
        '</div>' +
      '</form>';

    var restoreFocus = document.activeElement;
    var ctx = mountDialog("pwoas-cancel-host", dialog, function () {
      try { if (restoreFocus && restoreFocus.focus) restoreFocus.focus(); } catch (e) { /* ignore */ }
    });

    var reasonEl = dialog.querySelector("#pwoas-cancel-reason");
    var errNode = dialog.querySelector("[data-error]");
    var submitBtn = dialog.querySelector("[data-submit]");
    var busy = false;
    var idemKey = makeKey();
    var closeBtns = dialog.querySelectorAll("[data-close]");
    Array.prototype.forEach.call(closeBtns, function (btn) { btn.addEventListener("click", ctx.closer); });
    dialog.addEventListener("cancel", function (ev) { ev.preventDefault(); ctx.closer(); });
    if (reasonEl) setTimeout(function () { reasonEl.focus(); }, 30);

    submitBtn.addEventListener("click", async function () {
      if (busy) return;
      var reason = (reasonEl.value || "").trim();
      hideNode(errNode);
      if (!reason) { showError(errNode, "请填写取消理由"); return; }
      busy = true;
      submitBtn.disabled = true;
      var submitLabel = immediate ? "确认取消" : "提交取消申请";
      submitBtn.textContent = "提交中…";
      // Reuse the same idempotency key across retries so a network blip can't double-submit.
      var result = await post("/api/orders/" + encodeURIComponent(orderId) + "/actions",
        { action: "CANCEL_REQUEST", reason: reason, idempotencyKey: idemKey },
        { "Idempotency-Key": idemKey });
      busy = false;
      submitBtn.disabled = false;
      submitBtn.innerHTML = iconSvg("paw") + submitLabel;
      if (!result.ok) { showError(errNode, result.error || "提交失败，请重试"); return; }
      var data = result.data || {};
      if (data.kind === "CANCELLATION" && data.mode === "IMMEDIATE" && data.orderStatus === "CANCELLED") {
        ctx.closer();
        HUB.toast("订单已取消", "success");
        await reload(true);
        return;
      }
      ctx.closer();
      HUB.toast("已提交取消申请，等待对方确认", "success");
      await reload(true);
    });
  }

  async function ownerDecideCancellation(orderId, requestId, decision) {
    var order = activeOrder();
    var actions = orderActions();
    if (!order || order.id !== orderId) { HUB.toast("请先打开这条订单", "error"); return; }
    var perms = actions && actions.permissions ? actions.permissions : {};
    var denials = actions && actions.denials ? actions.denials : {};
    var action = decision === "DECLINE" ? "CANCEL_DECLINE" : "CANCEL_APPROVE";
    if (!perms[action]) { HUB.toast(denials[action] || "当前无权处理这条取消申请", "error"); return; }

    var dialog = document.createElement("dialog");
    dialog.className = "pwoas-dialog";
    dialog.setAttribute("aria-labelledby", "pwoas-dialog-title");
    var isDecline = decision === "DECLINE";
    dialog.innerHTML =
      '<form class="pwoas-shell" method="dialog">' +
        '<div class="pwoas-head">' +
          renderHero(isDecline ? "拒绝取消申请" : "同意取消申请", "订单 " + orderShortId(order)) +
          '<button type="button" class="pwoas-close" data-close aria-label="关闭">×</button>' +
        '</div>' +
        '<div class="pwoas-body">' +
          renderTicket(order) +
          '<div class="pwoas-field">' + fieldLabel("pwoas-decide-reason", isDecline ? "拒绝理由" : "同意理由", "list", true) +
            '<textarea id="pwoas-decide-reason" maxlength="500" placeholder="向对方说明你的处理原因"></textarea>' +
            (isDecline ? "" : '<p class="pwoas-hint">服务尚未开始才能同意取消；已开始的订单请联系客服。</p>') + '</div>' +
          '<div class="pwoas-error" data-error hidden></div>' +
        '</div>' +
        '<div class="pwoas-foot">' +
          '<button type="button" class="pwoas-btn" data-close>返回</button>' +
          '<button type="button" class="pwoas-btn" data-' + (isDecline ? "danger" : "primary") + ' data-submit>' + (isDecline ? "确认拒绝" : "确认同意取消") + '</button>' +
        '</div>' +
      '</form>';

    var restoreFocus = document.activeElement;
    var ctx = mountDialog("pwoas-decide-host", dialog, function () {
      try { if (restoreFocus && restoreFocus.focus) restoreFocus.focus(); } catch (e) { /* ignore */ }
    });
    var reasonEl = dialog.querySelector("#pwoas-decide-reason");
    var errNode = dialog.querySelector("[data-error]");
    var submitBtn = dialog.querySelector("[data-submit]");
    var busy = false;
    var idemKey = makeKey();
    var closeBtns = dialog.querySelectorAll("[data-close]");
    Array.prototype.forEach.call(closeBtns, function (btn) { btn.addEventListener("click", ctx.closer); });
    dialog.addEventListener("cancel", function (ev) { ev.preventDefault(); ctx.closer(); });
    if (reasonEl) setTimeout(function () { reasonEl.focus(); }, 30);

    submitBtn.addEventListener("click", async function () {
      if (busy) return;
      var reason = (reasonEl.value || "").trim();
      hideNode(errNode);
      if (!reason) { showError(errNode, "请填写处理理由"); return; }
      busy = true;
      submitBtn.disabled = true;
      var result = await post("/api/orders/" + encodeURIComponent(orderId) + "/actions",
        { action: action, requestId: requestId, reason: reason, idempotencyKey: idemKey },
        { "Idempotency-Key": idemKey });
      busy = false;
      submitBtn.disabled = false;
      if (!result.ok) { showError(errNode, result.error || "操作失败，请重试"); return; }
      ctx.closer();
      HUB.toast(isDecline ? "已拒绝取消申请" : "已同意取消申请", "success");
      await reload(true);
    });
  }

  /* --------------------------------------------------------------- shared aftersales rendering */

  function renderMessages(complaint, viewerId) {
    var messages = Array.isArray(complaint.messages) ? complaint.messages : [];
    if (messages.length === 0) return '<p class="pwoas-muted">暂无对话</p>';
    var items = messages.map(function (m) {
      var self = m.senderId && m.senderId === viewerId;
      var who = m.senderType === "ADMIN" ? "客服" : m.senderType === "RESPONDENT" ? "服务方" : "我";
      var media = renderMediaGallery(m.mediaIds, "补充说明");
      return '<li class="pwoas-msg" data-self="' + (self ? "1" : "0") + '">' +
        '<div class="pwoas-msg-head"><span>' + escapeHtml(who) + '</span><span>' + escapeHtml(fmtTime(m.createdAt)) + '</span></div>' +
        '<p class="pwoas-msg-body">' + escapeHtml(m.body) + '</p>' + media + '</li>';
    });
    return '<ul class="pwoas-messages">' + items.join("") + '</ul>';
  }

  function renderRefundCard(complaint) {
    if (!complaint.refundCents || complaint.refundCents <= 0) return "";
    var state =
      complaint.refundState === "DONE" ? "已退回演示余额" :
      complaint.refundState === "PENDING" ? "待执行（模拟返还）" :
      complaint.refundState === "PROCESSING" ? "入账处理中" :
      "未执行";
    var tone = complaint.refundState === "DONE" ? "ok" : "warn";
    return '<aside class="pwoas-refund" data-tone="' + tone + '" aria-label="模拟返还">' +
      '<div class="pwoas-refund-mark" aria-hidden="true">' + iconSvg("wallet") + '</div>' +
      '<div class="pwoas-refund-copy">' +
        '<span>模拟返还</span>' +
        '<strong>¥ ' + (complaint.refundCents / 100).toFixed(2) + '</strong>' +
        '<span>' + escapeHtml(state) + '</span>' +
      '</div></aside>';
  }

  function renderVerdict(complaint) {
    if (!complaint.verdict && !complaint.resolutionType && !(complaint.refundCents > 0)) return "";
    var parts = [];
    if (complaint.verdict) parts.push('<p><strong>结论：</strong>' + escapeHtml(VERDICT_LABELS[complaint.verdict] || complaint.verdict || "") + '</p>');
    if (complaint.resolutionType) parts.push('<p><strong>处理方式：</strong>' + escapeHtml(RESOLUTION_LABELS[complaint.resolutionType] || complaint.resolutionType) + '</p>');
    return (parts.length ? '<div class="pwoas-verdict">' + parts.join("") + '</div>' : "") + renderRefundCard(complaint);
  }

  function renderTimeline(complaint) {
    var steps = [];
    steps.push({
      title: "提交问题",
      at: complaint.createdAt,
      text: complaint.description || "已提交售后申请",
      mediaIds: complaint.mediaIds,
      done: true,
    });
    var messages = Array.isArray(complaint.messages) ? complaint.messages : [];
    messages.forEach(function (m) {
      var who = m.senderType === "ADMIN" ? "平台复核" : m.senderType === "RESPONDENT" ? "服务方说明" : "补充说明";
      steps.push({
        title: who,
        at: m.createdAt,
        text: m.body || "",
        mediaIds: m.mediaIds,
        done: true,
      });
    });
    if (complaint.status === "ANSWERED") {
      steps.push({
        title: "客服已回复，待你确认",
        at: complaint.answeredAt || complaint.updatedAt,
        text: [VERDICT_LABELS[complaint.verdict], complaint.resolutionType ? (RESOLUTION_LABELS[complaint.resolutionType] || complaint.resolutionType) : ""].filter(Boolean).join(" · ") || "请查看结论并确认关闭，或申请重新处理。",
        mediaIds: [],
        done: true,
      });
    } else if (complaint.status === "CLOSED") {
      steps.push({
        title: "已关闭结案",
        at: complaint.closedAt || complaint.answeredAt || complaint.updatedAt,
        text: [VERDICT_LABELS[complaint.verdict], complaint.resolutionType ? (RESOLUTION_LABELS[complaint.resolutionType] || complaint.resolutionType) : ""].filter(Boolean).join(" · ") || "售后已结案。",
        mediaIds: [],
        done: true,
      });
    } else if (complaint.status !== "WITHDRAWN") {
      steps.push({
        title: statusLabel(complaint.status) || "处理中",
        at: complaint.updatedAt || null,
        text: "客服仍在跟进，可按状态补充材料或撤回。",
        mediaIds: [],
        done: false,
      });
    } else {
      steps.push({
        title: "已撤回",
        at: complaint.closedAt || complaint.updatedAt,
        text: "你已撤回本次售后申请。",
        mediaIds: [],
        done: true,
      });
    }
    var items = steps.map(function (step) {
      return '<li class="pwoas-tl-item" data-done="' + (step.done ? "1" : "0") + '">' +
        '<div class="pwoas-tl-rail"><span class="pwoas-tl-dot" aria-hidden="true"></span></div>' +
        '<div class="pwoas-tl-body">' +
          '<p class="pwoas-tl-title">' + escapeHtml(step.title) +
            (step.at ? '<time datetime="' + escapeHtml(String(step.at)) + '">' + escapeHtml(fmtShort(step.at)) + '</time>' : "") +
          '</p>' +
          (step.text ? '<p class="pwoas-tl-text">' + escapeHtml(step.text) + '</p>' : "") +
          renderMediaGallery(step.mediaIds, step.title) +
        '</div></li>';
    }).join("");
    return '<ol class="pwoas-timeline" aria-label="售后处理记录">' + items + '</ol>';
  }

  async function openAftersalesDialog(complaintId) {
    var order = activeOrder();
    if (!order) { HUB.toast("请先打开订单", "error"); return; }
    var viewerId = viewerIdFor(order);

    // Fetch (or create) the underlying complaint record.
    var loadResult;
    if (complaintId) {
      loadResult = await api("GET", "/api/complaints/" + encodeURIComponent(complaintId));
    } else {
      // Reuse an open complaint for this order if one exists.
      var listResult = await api("GET", "/api/complaints?orderId=" + encodeURIComponent(order.id));
      if (!listResult.ok) { HUB.toast(listResult.error || "加载售后失败", "error"); return; }
      var list = (listResult.data && listResult.data.complaints) || [];
      if (list.length > 0) {
        loadResult = await api("GET", "/api/complaints/" + encodeURIComponent(list[0].id));
      } else {
        loadResult = { ok: true, status: 200, data: { complaint: null }, error: null, createMode: true };
      }
    }
    if (!loadResult.ok) { HUB.toast(loadResult.error || "加载售后失败", "error"); return; }

    var complaint = loadResult.data && loadResult.data.complaint ? loadResult.data.complaint : null;
    var isCreateMode = !complaintId && loadResult.createMode;

    var dialog = document.createElement("dialog");
    dialog.className = "pwoas-dialog";
    dialog.setAttribute("aria-labelledby", "pwoas-dialog-title");

    var bodyHtml = isCreateMode ? renderCreateForm(order) : renderDetail(complaint, viewerId, order);
    var title = isCreateMode ? "申请售后" : "售后处理记录";
    dialog.innerHTML =
      '<div class="pwoas-shell">' +
        '<div class="pwoas-head">' +
          renderHero(title, "订单 " + orderShortId(order)) +
          '<button type="button" class="pwoas-close" data-close aria-label="关闭">×</button>' +
        '</div>' +
        '<div class="pwoas-body" data-body>' + bodyHtml + '</div>' +
        '<div class="pwoas-foot" data-foot></div>' +
      '</div>';

    var restoreFocus = document.activeElement;
    var ctx = mountDialog("pwoas-aftersales-host", dialog, function () {
      try { if (restoreFocus && restoreFocus.focus) restoreFocus.focus(); } catch (e) { /* ignore */ }
    });
    dialog.addEventListener("cancel", function (ev) { ev.preventDefault(); ctx.closer(); });
    dialog.querySelector("[data-close]").addEventListener("click", ctx.closer);

    if (isCreateMode) bindCreateForm(dialog, order, ctx);
    else bindDetail(dialog, complaint, viewerId, ctx, order);
  }

  function renderCreateForm(order) {
    var options = Object.keys(CATEGORY_LABELS).map(function (k) {
      var selected = k === "EVIDENCE_MISMATCH" ? " selected" : "";
      return '<option value="' + k + '"' + selected + '>' + escapeHtml(CATEGORY_LABELS[k]) + '</option>';
    }).join("");
    return renderTicket(order) +
      '<div class="pwoas-field">' + fieldLabel("pwoas-cat", "问题分类", "paw", true) +
        '<select id="pwoas-cat">' + options + '</select></div>' +
      '<div class="pwoas-field">' + fieldLabel("pwoas-desc", "问题描述", "list", true) +
        '<textarea id="pwoas-desc" maxlength="4000" placeholder="想核对这次上门的换水照片。"></textarea></div>' +
      '<div class="pwoas-field">' + fieldLabel("pwoas-res", "期望处理方式", "gear", true) +
        '<textarea id="pwoas-res" maxlength="500" placeholder="请协助核实原图。"></textarea></div>' +
      attachmentFieldHtml("pwoas-create") +
      '<div class="pwoas-error" data-error hidden></div>';
  }

  function renderDetail(complaint, viewerId, order) {
    var status = complaint.status;
    var canMessage = isMessageAllowed(status);
    var isComplainant = complaint.complainantUserId === viewerId;
    var canConfirm = isComplainant && status === "ANSWERED";
    var canWithdraw = isComplainant && status === "SUBMITTED";
    var canReopen = isComplainant && status === "ANSWERED" && ((complaint.reopenCount || 0) < 1) && complaint.refundState !== "DONE";
    var closed = status === "CLOSED";
    var badge = STAGE_BADGES[status] || {
      label: status === "WITHDRAWN" ? "已撤回" : "处理中",
      tone: status === "WITHDRAWN" ? "ok" : "warn",
    };
    var ticketOrder = order || activeOrder() || { id: complaint.orderId, status: closed ? "COMPLETED" : "IN_PROGRESS" };
    return renderTicket(ticketOrder, badge) +
      '<p class="pwoas-muted">' + escapeHtml(complaint.complaintNo || complaint.id) + ' · ' + escapeHtml(categoryLabel(complaint.category)) +
        ' · <span class="pwoas-badge" data-tone="' + badge.tone + '">' + escapeHtml(statusLabel(status)) + '</span></p>' +
      '<h3 class="pwoas-section-title">处理进度</h3>' +
      renderTimeline(complaint) +
      renderVerdict(complaint) +
      '<div class="pwoas-error" data-error hidden></div>' +
      (canMessage ? '<div class="pwoas-field">' + fieldLabel("pwoas-msg", "补充说明", "list", false) +
        '<textarea id="pwoas-msg" maxlength="4000" placeholder="补充你的说明"></textarea></div>' +
        attachmentFieldHtml("pwoas-msg") +
        '<button type="button" class="pwoas-btn" data-send-msg>发送说明</button>' : '') +
      '<div class="pwoas-actions" data-actions>' +
        (canConfirm ? '<button type="button" class="pwoas-btn" data-primary data-confirm>确认结论并关闭</button>' : '') +
        (canWithdraw ? '<button type="button" class="pwoas-btn" data-danger data-withdraw>撤回申请</button>' : '') +
        (canReopen ? '<button type="button" class="pwoas-btn" data-reopen>申请重新处理</button>' : '') +
      '</div>';
  }

  function bindCreateForm(dialog, order, ctx) {
    var catEl = dialog.querySelector("#pwoas-cat");
    var descEl = dialog.querySelector("#pwoas-desc");
    var resEl = dialog.querySelector("#pwoas-res");
    var errNode = dialog.querySelector("[data-error]");
    var foot = dialog.querySelector("[data-foot]");
    foot.innerHTML = '<button type="button" class="pwoas-btn" data-cancel>取消</button>' +
      '<button type="button" class="pwoas-btn" data-primary data-submit>' + iconSvg("paw") + ' 提交售后</button>';
    foot.querySelector("[data-cancel]").addEventListener("click", ctx.closer);
    var submitBtn = foot.querySelector("[data-submit]");
    var busy = false;
    // Stable per-payload key: reused across retries so the same submission is
    // never duplicated, yet regenerated when the payload itself changes.
    var idemKey = "";
    var lastSignature = "";
    var attachments = mountAttachments(dialog, "pwoas-create");
    if (descEl) descEl.focus({ preventScroll: true });

    function signature(category, description, requestedResolution) {
      return [order.id, category, description, requestedResolution].join("\u0001");
    }

    submitBtn.addEventListener("click", async function () {
      if (busy) return;
      hideNode(errNode);
      var category = catEl ? catEl.value : "OTHER";
      var description = (descEl ? descEl.value : "").trim();
      var requestedResolution = (resEl ? resEl.value : "").trim();
      if (!description) { showError(errNode, "请填写问题描述"); return; }
      if (!requestedResolution) { showError(errNode, "请填写期望处理方式"); return; }
      busy = true;
      submitBtn.disabled = true;
      var mediaIds = [];
      if (attachments && attachments.count() > 0) {
        submitBtn.textContent = "上传照片中…";
        var upload = await attachments.uploadAll();
        if (!upload.ok) {
          busy = false;
          submitBtn.disabled = false;
          submitBtn.innerHTML = iconSvg("paw") + " 提交售后";
          showError(errNode, upload.error || "图片上传失败，请重试");
          return;
        }
        mediaIds = upload.mediaIds || [];
      }
      submitBtn.textContent = "提交中…";
      var sig = signature(category, description, requestedResolution) + "\u0001" + mediaIds.join(",");
      if (sig !== lastSignature) { idemKey = makeKey(); lastSignature = sig; }
      var result = await post("/api/complaints", {
        orderId: order.id, category: category, description: description,
        mediaIds: mediaIds, requestedResolution: requestedResolution, idempotencyKey: idemKey,
      }, { "Idempotency-Key": idemKey });
      busy = false;
      submitBtn.disabled = false;
      submitBtn.innerHTML = iconSvg("paw") + " 提交售后";
      if (!result.ok) { showError(errNode, result.error || "提交失败，请重试"); return; }
      ctx.closer();
      HUB.toast("售后申请已提交", "success");
      await reload(true);
    });
  }

  function bindDetail(dialog, complaint, viewerId, ctx, order) {
    var errNode = dialog.querySelector("[data-error]");
    var body = dialog.querySelector("[data-body]");
    var foot = dialog.querySelector("[data-foot]");
    var answeredOrClosed = ["ANSWERED", "CLOSED"].indexOf(complaint.status) >= 0;
    foot.innerHTML = answeredOrClosed
      ? '<button type="button" class="pwoas-btn" data-primary data-cancel>' + iconSvg("paw") + ' 返回订单详情</button>'
      : '<button type="button" class="pwoas-btn" data-cancel>关闭</button>';
    foot.querySelector("[data-cancel]").addEventListener("click", ctx.closer);

    async function refresh() {
      var r = await api("GET", "/api/complaints/" + encodeURIComponent(complaint.id));
      if (!r.ok) { showError(errNode, r.error || "刷新失败"); return; }
      var fresh = r.data && r.data.complaint;
      if (fresh) {
        body.innerHTML = renderDetail(fresh, viewerId, order);
        bindDetail(dialog, fresh, viewerId, ctx, order);
      }
    }

    // One stable idempotency key per complaint action, reused across retries so
    // repeated taps (after a network error) never create a second record.
    var actionKeys = {};
    function actionKey(name) { if (!actionKeys[name]) actionKeys[name] = makeKey(); return actionKeys[name]; }

    var msgEl = body.querySelector("#pwoas-msg");
    var sendBtn = body.querySelector("[data-send-msg]");
    if (sendBtn && msgEl) {
      var busyMsg = false;
      var msgKey = "";
      var lastMsgSig = "";
      var msgAttachments = mountAttachments(body, "pwoas-msg");
      sendBtn.addEventListener("click", async function () {
        if (busyMsg) return;
        hideNode(errNode);
        var text = (msgEl.value || "").trim();
        if (!text) { showError(errNode, "请填写说明内容"); return; }
        busyMsg = true;
        sendBtn.disabled = true;
        var mediaIds = [];
        if (msgAttachments && msgAttachments.count() > 0) {
          sendBtn.textContent = "上传照片中…";
          var upload = await msgAttachments.uploadAll();
          if (!upload.ok) {
            busyMsg = false;
            sendBtn.disabled = false;
            sendBtn.textContent = "发送说明";
            showError(errNode, upload.error || "图片上传失败，请重试");
            return;
          }
          mediaIds = upload.mediaIds || [];
        }
        sendBtn.textContent = "发送中…";
        var sig = text + "\u0001" + mediaIds.join(",");
        if (sig !== lastMsgSig) { msgKey = makeKey(); lastMsgSig = sig; }
        var result = await post("/api/complaints/" + encodeURIComponent(complaint.id) + "/messages",
          { body: text, mediaIds: mediaIds, idempotencyKey: msgKey },
          { "Idempotency-Key": msgKey });
        busyMsg = false;
        sendBtn.disabled = false;
        sendBtn.textContent = "发送说明";
        if (!result.ok) { showError(errNode, result.error || "发送失败"); return; }
        HUB.toast("已发送", "success");
        await refresh();
      });
    }

    var confirmBtn = body.querySelector("[data-confirm]");
    if (confirmBtn) confirmBtn.addEventListener("click", async function () {
      hideNode(errNode);
      confirmBtn.disabled = true;
      var key = actionKey("confirm");
      var result = await post("/api/complaints/" + encodeURIComponent(complaint.id) + "/confirm", { idempotencyKey: key }, { "Idempotency-Key": key });
      confirmBtn.disabled = false;
      if (!result.ok) { showError(errNode, result.error || "确认失败"); return; }
      ctx.closer();
      HUB.toast("已确认售后结论", "success");
      await reload(true);
    });

    var withdrawBtn = body.querySelector("[data-withdraw]");
    if (withdrawBtn) withdrawBtn.addEventListener("click", async function () {
      hideNode(errNode);
      withdrawBtn.disabled = true;
      var key = actionKey("withdraw");
      var result = await post("/api/complaints/" + encodeURIComponent(complaint.id) + "/withdraw", { idempotencyKey: key }, { "Idempotency-Key": key });
      withdrawBtn.disabled = false;
      if (!result.ok) { showError(errNode, result.error || "撤回失败"); return; }
      ctx.closer();
      HUB.toast("已撤回售后申请", "success");
      await reload(true);
    });

    var reopenBtn = body.querySelector("[data-reopen]");
    if (reopenBtn) reopenBtn.addEventListener("click", async function () {
      hideNode(errNode);
      reopenBtn.disabled = true;
      var key = actionKey("reopen");
      var result = await post("/api/complaints/" + encodeURIComponent(complaint.id) + "/reopen", { idempotencyKey: key }, { "Idempotency-Key": key });
      reopenBtn.disabled = false;
      if (!result.ok) { showError(errNode, result.error || "重新处理申请失败"); return; }
      HUB.toast("已申请重新处理", "success");
      await refresh();
    });
  }

  /* --------------------------------------------------------------- HIDE / RESTORE */

  async function ownerPerformOrderAction(orderId, action) {
    var order = activeOrder();
    var actions = orderActions();
    if (!order || order.id !== orderId) { HUB.toast("请先打开这条订单", "error"); return; }
    if (action !== "HIDE" && action !== "RESTORE") { HUB.toast("不支持的操作", "error"); return; }
    var perms = actions && actions.permissions ? actions.permissions : {};
    var denials = actions && actions.denials ? actions.denials : {};
    if (!perms[action]) { HUB.toast(denials[action] || "当前不能执行该操作", "error"); return; }

    var dialog = document.createElement("dialog");
    dialog.className = "pwoas-dialog";
    dialog.setAttribute("aria-labelledby", "pwoas-vis-title");
    var isHide = action === "HIDE";
    dialog.innerHTML =
      '<div class="pwoas-shell">' +
        '<div class="pwoas-head">' +
          '<div><p class="pwoas-eyebrow">订单</p><h2 id="pwoas-vis-title">' + (isHide ? "隐藏这条订单" : "恢复这条订单") + '</h2></div>' +
          '<button type="button" class="pwoas-close" data-close aria-label="关闭">×</button>' +
        '</div>' +
        '<div class="pwoas-body">' +
          '<div class="pwoas-note">' + (isHide ? "隐藏后这条订单将不再出现在列表里，可在已隐藏中恢复。" : "恢复后这条订单会重新出现在你的订单列表。") + '</div>' +
          '<div class="pwoas-error" data-error hidden></div>' +
        '</div>' +
        '<div class="pwoas-foot">' +
          '<button type="button" class="pwoas-btn" data-close>返回</button>' +
          '<button type="button" class="pwoas-btn" data-' + (isHide ? "danger" : "primary") + ' data-submit>' + (isHide ? "确认隐藏" : "确认恢复") + '</button>' +
        '</div>' +
      '</div>';

    var restoreFocus = document.activeElement;
    var ctx = mountDialog("pwoas-vis-host", dialog, function () {
      try { if (restoreFocus && restoreFocus.focus) restoreFocus.focus(); } catch (e) { /* ignore */ }
    });
    dialog.addEventListener("cancel", function (ev) { ev.preventDefault(); ctx.closer(); });
    dialog.querySelectorAll("[data-close]").forEach(function (b) { b.addEventListener("click", ctx.closer); });
    var errNode = dialog.querySelector("[data-error]");
    var submitBtn = dialog.querySelector("[data-submit]");
    var busy = false;
    var idemKey = makeKey();

    submitBtn.addEventListener("click", async function () {
      if (busy) return;
      busy = true;
      submitBtn.disabled = true;
      hideNode(errNode);
      var result = await post("/api/orders/" + encodeURIComponent(orderId) + "/actions",
        { action: action, idempotencyKey: idemKey }, { "Idempotency-Key": idemKey });
      busy = false;
      submitBtn.disabled = false;
      if (!result.ok) { showError(errNode, result.error || "操作失败，请重试"); return; }
      ctx.closer();
      HUB.toast(isHide ? "订单已隐藏" : "订单已恢复", "success");
      if (isHide) {
        owner.selectedOrderId = ""; owner.order = null;
        await reload(true);
        window.ownerBackToOrders();
      } else {
        await reload(true);
      }
    });
  }

  /* --------------------------------------------------------------- exports */

  window.ownerComplaintStatus = function (status) { return statusLabel(status); };
  window.ownerOpenAftersales = function (complaintId) { return openAftersalesDialog(complaintId); };
  window.ownerCancelOrder = function (id) { return ownerCancelOrder(id); };
  window.ownerDecideCancellation = function (orderId, requestId, decision) { return ownerDecideCancellation(orderId, requestId, decision); };
  window.ownerPerformOrderAction = function (id, action) { return ownerPerformOrderAction(id, action); };

  // Re-expose via the shared hub so navigation helpers can stay in one place.
  if (HUB && typeof HUB === "object") {
    HUB.ownerComplaintStatus = window.ownerComplaintStatus;
    HUB.ownerOpenAftersales = window.ownerOpenAftersales;
    HUB.ownerCancelOrder = window.ownerCancelOrder;
    HUB.ownerDecideCancellation = window.ownerDecideCancellation;
    HUB.ownerPerformOrderAction = window.ownerPerformOrderAction;
  }
})();
