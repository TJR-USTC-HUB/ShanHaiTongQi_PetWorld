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
      listEl.hidden = items.length === 0;
      if (addBtn) addBtn.disabled = uploading || items.length >= ATTACH_MAX_COUNT;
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
      '<span class="pwoas-field-label" id="' + prefix + '-attach-label">照片（选填）</span>' +
      '<p class="pwoas-hint">原图仅当事人与客服可见。支持 JPG、PNG、WebP，单张不超过 8MB，最多 6 张。</p>' +
      '<ul class="pwoas-thumbs" data-attach-list aria-labelledby="' + prefix + '-attach-label" hidden></ul>' +
      '<div class="pwoas-attach-bar">' +
        '<button type="button" class="pwoas-btn" data-attach-add aria-label="添加照片">' +
          '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>' +
          ' 添加照片' +
        '</button>' +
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
    var ids = Array.isArray(mediaIds) ? mediaIds.filter(Boolean) : [];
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
    ANSWERED: "客服已回复",
    CLOSED: "已关闭",
    WITHDRAWN: "已撤回",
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

    var dialog = document.createElement("dialog");
    dialog.className = "pwoas-dialog";
    dialog.setAttribute("aria-labelledby", "pwoas-cancel-title");
    dialog.innerHTML =
      '<form class="pwoas-shell" method="dialog">' +
        '<div class="pwoas-head">' +
          '<div><p class="pwoas-eyebrow">订单取消</p><h2 id="pwoas-cancel-title">申请取消订单</h2></div>' +
          '<button type="button" class="pwoas-close" data-close aria-label="关闭">×</button>' +
        '</div>' +
        '<div class="pwoas-body">' +
          '<div class="pwoas-order"><strong>' + escapeHtml(order.title || order.serviceName || ("订单 " + orderId)) + '</strong>' +
            '<span>状态：' + escapeHtml(order.status || "") + '</span></div>' +
          '<div class="pwoas-field"><label class="pwoas-required" for="pwoas-cancel-reason">取消理由</label>' +
            '<textarea id="pwoas-cancel-reason" maxlength="500" placeholder="请说明取消原因，例如计划有变、宠物身体不适"></textarea>' +
            '<p class="pwoas-hint">接单前可直接取消；服务中或已确认的订单会通知对方确认。</p></div>' +
          '<div class="pwoas-error" data-error hidden></div>' +
        '</div>' +
        '<div class="pwoas-foot">' +
          '<button type="button" class="pwoas-btn" data-close>暂不取消</button>' +
          '<button type="button" class="pwoas-btn" data-primary data-submit>提交取消申请</button>' +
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
      submitBtn.textContent = "提交中…";
      // Reuse the same idempotency key across retries so a network blip can't double-submit.
      var result = await post("/api/orders/" + encodeURIComponent(orderId) + "/actions",
        { action: "CANCEL_REQUEST", reason: reason, idempotencyKey: idemKey },
        { "Idempotency-Key": idemKey });
      busy = false;
      submitBtn.disabled = false;
      submitBtn.textContent = "提交取消申请";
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
    dialog.setAttribute("aria-labelledby", "pwoas-decide-title");
    var isDecline = decision === "DECLINE";
    dialog.innerHTML =
      '<form class="pwoas-shell" method="dialog">' +
        '<div class="pwoas-head">' +
          '<div><p class="pwoas-eyebrow">取消申请</p><h2 id="pwoas-decide-title">' + (isDecline ? "拒绝取消申请" : "同意取消申请") + '</h2></div>' +
          '<button type="button" class="pwoas-close" data-close aria-label="关闭">×</button>' +
        '</div>' +
        '<div class="pwoas-body">' +
          '<div class="pwoas-order"><strong>' + escapeHtml(order.title || order.serviceName || ("订单 " + orderId)) + '</strong></div>' +
          '<div class="pwoas-field"><label class="pwoas-required" for="pwoas-decide-reason">' + (isDecline ? "拒绝理由" : "同意理由") + '</label>' +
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
      var mediaIds = Array.isArray(m.mediaIds) ? m.mediaIds : [];
      var media = renderMediaGallery(mediaIds, "补充说明");
      return '<li class="pwoas-msg" data-self="' + (self ? "1" : "0") + '">' +
        '<div class="pwoas-msg-head"><span>' + escapeHtml(who) + '</span><span>' + escapeHtml(fmtTime(m.createdAt)) + '</span></div>' +
        '<p class="pwoas-msg-body">' + escapeHtml(m.body) + '</p>' + media + '</li>';
    });
    return '<ul class="pwoas-messages">' + items.join("") + '</ul>';
  }

  function renderVerdict(complaint) {
    if (!complaint.verdict && !complaint.resolutionType) return "";
    var parts = [];
    parts.push('<p><strong>结论：</strong>' + escapeHtml(VERDICT_LABELS[complaint.verdict] || complaint.verdict || "") + '</p>');
    if (complaint.resolutionType) parts.push('<p><strong>处理方式：</strong>' + escapeHtml(RESOLUTION_LABELS[complaint.resolutionType] || complaint.resolutionType) + '</p>');
    if (complaint.refundCents && complaint.refundCents > 0) {
      var state = complaint.refundState === "DONE" ? "已完成" : complaint.refundState === "PENDING" ? "待处理（模拟退款）" : complaint.refundState || "";
      parts.push('<p><strong>模拟退款：</strong>¥' + (complaint.refundCents / 100).toFixed(2) + '（' + escapeHtml(state) + '）</p>');
    }
    return '<div class="pwoas-verdict">' + parts.join("") + '</div>';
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
    dialog.setAttribute("aria-labelledby", "pwoas-aftersales-title");

    var bodyHtml = isCreateMode ? renderCreateForm(order) : renderDetail(complaint, viewerId);
    var title = isCreateMode ? "申请售后" : "售后详情";
    dialog.innerHTML =
      '<div class="pwoas-shell">' +
        '<div class="pwoas-head">' +
          '<div><p class="pwoas-eyebrow">订单 ' + escapeHtml(order.id.slice(0, 8)) + '</p><h2 id="pwoas-aftersales-title">' + title + '</h2></div>' +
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
    else bindDetail(dialog, complaint, viewerId, ctx);
  }

  function renderCreateForm(order) {
    var options = Object.keys(CATEGORY_LABELS).map(function (k) {
      return '<option value="' + k + '">' + escapeHtml(CATEGORY_LABELS[k]) + '</option>';
    }).join("");
    return '<div class="pwoas-order"><strong>' + escapeHtml(order.title || order.serviceName || ("订单 " + order.id)) + '</strong></div>' +
      '<div class="pwoas-field"><label class="pwoas-required" for="pwoas-cat">问题分类</label>' +
        '<select id="pwoas-cat">' + options + '</select></div>' +
      '<div class="pwoas-field"><label class="pwoas-required" for="pwoas-desc">问题描述</label>' +
        '<textarea id="pwoas-desc" maxlength="4000" placeholder="请描述发生了什么，方便客服核实"></textarea></div>' +
      '<div class="pwoas-field"><label class="pwoas-required" for="pwoas-res">期望处理方式</label>' +
        '<textarea id="pwoas-res" maxlength="500" placeholder="例如：希望部分退款、重新服务一次"></textarea></div>' +
      attachmentFieldHtml("pwoas-create") +
      '<div class="pwoas-error" data-error hidden></div>';
  }

  function renderDetail(complaint, viewerId) {
    var status = complaint.status;
    var canMessage = isMessageAllowed(status);
    var isComplainant = complaint.complainantUserId === viewerId;
    var canConfirm = isComplainant && status === "ANSWERED";
    var canWithdraw = isComplainant && status === "SUBMITTED";
    var canReopen = isComplainant && status === "ANSWERED" && ((complaint.reopenCount || 0) < 1) && complaint.refundState !== "DONE";
    return '<div class="pwoas-order">' +
        '<strong>' + escapeHtml(complaint.complaintNo || complaint.id) + '</strong>' +
        '<span>' + escapeHtml(categoryLabel(complaint.category)) + ' · <span class="pwoas-badge">' + escapeHtml(statusLabel(status)) + '</span></span></div>' +
      renderVerdict(complaint) +
      (Array.isArray(complaint.mediaIds) && complaint.mediaIds.length
        ? '<div class="pwoas-field"><span class="pwoas-field-label">申请时提交的照片</span>' + renderMediaGallery(complaint.mediaIds, "申请") + '</div>'
        : '') +
      '<h3 class="pwoas-section-title">沟通记录</h3>' + renderMessages(complaint, viewerId) +
      '<div class="pwoas-error" data-error hidden></div>' +
      (canMessage ? '<div class="pwoas-field"><label for="pwoas-msg">补充说明</label>' +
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
      '<button type="button" class="pwoas-btn" data-primary data-submit>提交售后</button>';
    foot.querySelector("[data-cancel]").addEventListener("click", ctx.closer);
    var submitBtn = foot.querySelector("[data-submit]");
    var busy = false;
    // Stable per-payload key: reused across retries so the same submission is
    // never duplicated, yet regenerated when the payload itself changes.
    var idemKey = "";
    var lastSignature = "";
    var attachments = mountAttachments(dialog, "pwoas-create");
    if (descEl) setTimeout(function () { descEl.focus(); }, 30);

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
          submitBtn.textContent = "提交售后";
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
      submitBtn.textContent = "提交售后";
      if (!result.ok) { showError(errNode, result.error || "提交失败，请重试"); return; }
      ctx.closer();
      HUB.toast("售后申请已提交", "success");
      await reload(true);
    });
  }

  function bindDetail(dialog, complaint, viewerId, ctx) {
    var errNode = dialog.querySelector("[data-error]");
    var body = dialog.querySelector("[data-body]");
    var foot = dialog.querySelector("[data-foot]");
    foot.innerHTML = '<button type="button" class="pwoas-btn" data-cancel>关闭</button>';
    foot.querySelector("[data-cancel]").addEventListener("click", ctx.closer);

    async function refresh() {
      var r = await api("GET", "/api/complaints/" + encodeURIComponent(complaint.id));
      if (!r.ok) { showError(errNode, r.error || "刷新失败"); return; }
      var fresh = r.data && r.data.complaint;
      if (fresh) {
        body.innerHTML = renderDetail(fresh, viewerId);
        bindDetail(dialog, fresh, viewerId, ctx);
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

  window.ownerOpenAftersales = function (complaintId) { return openAftersalesDialog(complaintId); };
  window.ownerCancelOrder = function (id) { return ownerCancelOrder(id); };
  window.ownerDecideCancellation = function (orderId, requestId, decision) { return ownerDecideCancellation(orderId, requestId, decision); };
  window.ownerPerformOrderAction = function (id, action) { return ownerPerformOrderAction(id, action); };

  // Re-expose via the shared hub so navigation helpers can stay in one place.
  if (HUB && typeof HUB === "object") {
    HUB.ownerOpenAftersales = window.ownerOpenAftersales;
    HUB.ownerCancelOrder = window.ownerCancelOrder;
    HUB.ownerDecideCancellation = window.ownerDecideCancellation;
    HUB.ownerPerformOrderAction = window.ownerPerformOrderAction;
  }
})();
