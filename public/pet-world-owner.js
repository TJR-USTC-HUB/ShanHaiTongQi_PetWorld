/* Mobile owner adapter for the hand-drawn wireframe. All business facts come from APIs. */
(() => {
  const owner = { progress: [], track: null,
    loading: true, busy: false, error: "", user: null, pets: [], addresses: [],
    conversation: null, messages: [], cards: [], order: null, orders: [],
    candidates: [], reportDetails: null, selectedPetId: "", selectedOrderId: "",
    pendingMessage: null, score: 0, quoteAccepted: false, termsAccepted: false, consentProposalKey: "",
    editingPetId: "", petEditMode: "", petAiDraft: null, showAllOrders: false,
    sitterFilter: "recommend",
    wallet: null, viewMessages: [], viewSessionId: "", pinnedConversationId: "",
    orderFilter: "ALL", orderSearch: "", visibleCount: 10, showHiddenOrders: false,
  };
  window.petWorldOwner = owner;
  window.ownerHasPendingService = () => !owner.loading && owner.orders.some((order) =>
    ["NEEDS_INFO", "PLAN_REVIEW", "ACCEPTANCE_PENDING"].includes(order.status));
  appState.pets = [];
  appState.sitters = [];
  appState.chatMessages = [];
  appState.agreementItems = [];
  appState.draftNote = { time: "", address: "", carePoints: "", remark: "" };
  appState.ownerStamped = false;
  appState.reportAccepted = false;

  const h = (value) => escapeHtml(value ?? "");
  const pathId = (value) => encodeURIComponent(String(value ?? ""));
  const money = (cents) => typeof cents === "number" ? `¥${(cents / 100).toFixed(2)}` : "待确定";
  const date = (value) => value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short" }) : "待确定";
  const SERVICE_NAMES = {
    PET_HOME_VISIT: "上门喂养照护",
    CAT_HOME_VISIT: "上门喂养照护",
    PET_GROOMING: "洗护美容",
    DOG_WALKING: "遛宠物",
    PET_CARE_NURSING: "日常护理与观察",
    VET_ESCORT: "就医陪诊接送",
  };
  const record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const orderStatus = {
    DRAFT: "草稿", NEEDS_INFO: "待补充", PLAN_REVIEW: "方案待确认", PROVIDER_PENDING: "等待服务方接单",
    CONFIRMED: "双方已确认", IN_PROGRESS: "照护进行中", SUBMITTED: "报告待提交",
    ACCEPTANCE_PENDING: "等待主人验收", COMPLETED: "已完成", ARCHIVED: "已归档", CANCELLED: "已取消",
  };
  const ORDER_FILTER_ACTIVE = ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS"];
  const ORDER_FILTER_VERIFY = ["SUBMITTED", "ACCEPTANCE_PENDING"];
  /** Simulated payment already recorded (payment flag or wallet ORDER_PAYMENT). */
  function orderIsPaid(o) {
    return Boolean(o?.payment?.paid || o?.walletEntries?.some((e) => e?.kind === "ORDER_PAYMENT"));
  }
  function hasReport(order) {
    return Boolean(order.reportsV13?.length || (owner.order?.id === order.id && owner.reportDetails?.report));
  }
  function ownerStatusLabel(order) {
    if (order.status === "COMPLETED" && !orderIsPaid(order)) return "待付款";
    if (ORDER_FILTER_VERIFY.includes(order.status)) return hasReport(order) ? "待验收" : "待出报告";
    return orderStatus[order.status] || order.status;
  }
  /** Mutual-exclusive status groups for me badges and orders list filters. PAY vs DONE never overlap. */
  function orderMatchesFilter(o, filter) {
    if (filter === "ALL") return true;
    if (filter === "ACTIVE") return ORDER_FILTER_ACTIVE.includes(o?.status) || (ORDER_FILTER_VERIFY.includes(o?.status) && !hasReport(o));
    if (filter === "VERIFY") return ORDER_FILTER_VERIFY.includes(o?.status) && hasReport(o);
    if (filter === "PAY") return o?.status === "COMPLETED" && !orderIsPaid(o);
    if (filter === "DONE") return o?.status === "ARCHIVED" || (o?.status === "COMPLETED" && orderIsPaid(o));
    if (filter === "CANCELLED") return o?.status === "CANCELLED";
    if (filter === "HIDDEN") return true; // when showHiddenOrders list is loaded separately
    return true;
  }
  function countOrdersByFilter(orders, filter) {
    return (orders || []).filter((o) => orderMatchesFilter(o, filter)).length;
  }
  function countOrderBadges(orders) {
    return {
      ACTIVE: countOrdersByFilter(orders, "ACTIVE"),
      VERIFY: countOrdersByFilter(orders, "VERIFY"),
      PAY: countOrdersByFilter(orders, "PAY"),
      DONE: countOrdersByFilter(orders, "DONE"),
    };
  }
  function orderMatchesSearch(order, query) {
    const needle = String(query || "").trim().toLowerCase();
    if (!needle) return true;
    const id = String(order?.id || "");
    const hay = [
      id,
      id.slice(-8),
      petName(order),
      SERVICE_NAMES[order?.serviceType] || order?.serviceType || "",
      order?.provider?.businessName || order?.provider?.displayName || "",
    ].join(" ").toLowerCase();
    return hay.includes(needle);
  }
  function orderPayOverdue(order) {
    if (!orderMatchesFilter(order, "PAY")) return false;
    const stamp = order.completedAt || order.createdAt;
    if (!stamp) return false;
    const at = new Date(stamp).getTime();
    return Number.isFinite(at) && Date.now() - at > 24 * 60 * 60 * 1000;
  }
  function orderRecentEventLine(order) {
    const track = progressTrackForOrder(order);
    if (!track || !Array.isArray(track.nodes) || !track.nodes.length) return "";
    let latest = null;
    const visit = (nodes) => {
      for (const node of nodes || []) {
        if (node?.summary && node.at && (!latest || String(node.at) > String(latest.at))) latest = node;
        if (node?.children?.length) visit(node.children);
      }
    };
    visit(track.nodes);
    if (latest?.summary) return String(latest.summary);
    const fallback = [...track.nodes].reverse().find((node) => node?.summary);
    return fallback?.summary ? String(fallback.summary) : "";
  }
  const missingLabels = {
    serviceType: "服务类型", petId: "服务宠物", preferredStart: "开始时间",
    preferredEnd: "结束时间", district: "服务区域", serviceAddressRef: "服务地址",
    foodLocationRef: "猫粮存放位置", durationMinutes: "服务时长", budgetCents: "预算",
    feedingAmountG: "每次喂食量", specialRequirements: "特殊要求",
  };
  const errorCard = () => owner.error ? `<div role="alert" class="scrap-card p-3 text-base text-[#B5442E]">${h(owner.error)} <button onclick="ownerReload()" class="pw-btn pw-btn-primary pw-btn-sm ml-2">重新加载</button></div>` : "";
  const loadingCard = (label = "正在加载手账") => `<div class="scrap-card p-5 text-center text-base text-[#6B4F3A]">${h(label)}…</div>`;
  const emptyCard = (label, action, target) => `<div class="scrap-card p-5 text-center"><p class="text-base text-[#5A4638]">${h(label)}</p>${action ? `<button onclick="navigateTo('${target}')" class="coral-sticker-btn mt-3 px-4 py-2 rounded-xl text-base">${h(action)}</button>` : ""}</div>`;
  const activePet = () => owner.pets.find((p) => p.id === owner.selectedPetId) || owner.pets[0] || null;
  const activeOrder = () => owner.orders.find((o) => o.id === owner.selectedOrderId) || owner.order;
  const petName = (order) => order?.pet?.name || activePet()?.name || "毛孩子";
  const icon = (pet, size = 24) => {
    const species = String(pet?.species || "");
    if (/狗|犬|dog/i.test(species)) return window.petWorldIcon("owner", "owner-pet-dog", size);
    if (!species || /猫|cat/i.test(species)) return window.petWorldIcon("owner", "owner-pet-cat", size);
    return /鸟|雀|鹦鹉/.test(species) ? "🐦" : /鱼/.test(species) ? "🐟" : /兔/.test(species) ? "🐰" : /仓鼠|鼠|豚/.test(species) ? "🐹" : /龟/.test(species) ? "🐢" : window.petWorldIcon("owner", "owner-pet-cat", size);
  };
  let avatarPetId = "";
  window.ownerPickPetAvatar = (id) => {
    if (owner.busy) return;
    avatarPetId = id;
    document.getElementById("pet-avatar-file")?.click();
  };
  window.ownerPreviewPetAvatar = (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024) {
      owner.error = "请选择不超过 8MB 的 JPG、PNG 或 WebP 照片";
      renderCurrentPage();
      return;
    }
    const archivePet = appState.currentPage === "archive" ? window.ownerArchivePetById?.(avatarPetId) : null;
    const pet = archivePet || owner.pets.find((item) => item.id === avatarPetId);
    if (!pet) return;
    const previewUrl = URL.createObjectURL(file);
    const dialog = document.createElement("div");
    dialog.className = "fixed inset-0 z-[100] flex items-center justify-center bg-[#3B2B21]/60 p-5";
    dialog.setAttribute("data-owner-avatar-preview", "");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", `确认更换${pet.name}的照片`);
    dialog.innerHTML = `<section class="w-full max-w-sm rounded-3xl border-2 border-[#C7AC92] bg-[#FFFDF9] p-5 shadow-xl"><h2 class="font-hand text-xl">更换${h(pet.name)}的照片</h2><p class="mt-1 text-base text-[#9A8578]">先预览，再由你确认保存。</p><img class="mx-auto mt-4 h-52 w-52 rounded-2xl object-cover" alt="新照片预览"><p data-avatar-status aria-live="polite" class="mt-3 min-h-5 text-base text-[#5A4638]"></p><div class="mt-3 flex gap-3"><button type="button" data-avatar-cancel class="flex-1 rounded-xl border border-[#C7AC92] py-2">取消</button><button type="button" data-avatar-confirm class="coral-sticker-btn flex-1 rounded-xl py-2">确认更换</button></div></section>`;
    dialog.querySelector("img").src = previewUrl;
    const status = dialog.querySelector("[data-avatar-status]");
    const cancel = dialog.querySelector("[data-avatar-cancel]");
    const confirm = dialog.querySelector("[data-avatar-confirm]");
    const close = () => { dialog.remove(); URL.revokeObjectURL(previewUrl); };
    cancel.addEventListener("click", () => { if (!owner.busy) close(); });
    dialog.addEventListener("click", (click) => { if (click.target === dialog && !owner.busy) close(); });
    dialog.addEventListener("keydown", (key) => { if (key.key === "Escape" && !owner.busy) { key.preventDefault(); close(); } });
    confirm.addEventListener("click", async () => {
      if (owner.busy) return;
      owner.busy = true; confirm.disabled = true; cancel.disabled = true;
      status.textContent = "正在保存照片…";
      try {
        const form = new FormData();
        form.append("file", file); form.append("petId", pet.id);
        const upload = await api("/api/media", { method: "POST", body: form });
        if (!upload.media?.id) throw new Error("照片上传没有完成，请重试");
        const updated = await api(`/api/pets/${pathId(pet.id)}/avatar`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ mediaId: upload.media.id }) });
        close();
        if (appState.currentPage === "archive") window.ownerUpdateArchivePet?.(updated.pet);
        await reload();
      } catch (cause) {
        status.textContent = cause instanceof Error ? cause.message : "照片没有保存，请重试";
        confirm.disabled = false; cancel.disabled = false;
      } finally { owner.busy = false; }
    });
    document.body.append(dialog);
    confirm.focus();
  };

  async function api(path, options) {
    const response = await fetch(path, { cache: "no-store", credentials: "same-origin", ...options });
    if (response.status === 401) { location.assign(`/login?next=${encodeURIComponent(window.PetWorldEntry || "/mobile")}`); throw new Error("请先登录"); }
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(body?.error?.message || `请求失败 (${response.status})`);
      error.status = response.status;
      if (error.httpStatus === undefined) error.httpStatus = response.status;
      throw error;
    }
    return body?.data || {};
  }
  const post = (path, data) => api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  function cardsFromConversation(conversation, messages) {
    const modes = new Map();
    let latestProvidersCard = null;
    for (const message of messages) {
      for (const card of Array.isArray(message.card) ? message.card : []) {
        if (card?.data?.draftId && (card.mode === "real" || card.mode === "fake")) modes.set(`${card.kind}:${card.data.draftId}`, card.mode);
        if (card?.kind === "PROVIDER_SUGGESTIONS" && Array.isArray(card?.data?.providers) && card.data.providers.length) {
          latestProvidersCard = card;
        }
      }
    }
    const cards = (conversation?.petDrafts || []).filter((draft) => !draft.confirmedPetId).map((draft) => ({
      id: draft.draftId, kind: "PET_PROFILE_CONFIRM", data: draft, mode: modes.get(`PET_PROFILE_CONFIRM:${draft.draftId}`),
    }));
    if (conversation?.requestDraft && !conversation.orderId) {
      const draft = conversation.requestDraft;
      cards.push({ id: draft.draftId, kind: "REQUEST_CONFIRM", data: draft, mode: modes.get(`REQUEST_CONFIRM:${draft.draftId}`) });
    }
    if (latestProvidersCard && !conversation?.orderId) {
      cards.push(latestProvidersCard);
    }
    return cards;
  }
  async function listAllOrders(hidden = owner.showHiddenOrders) {
    const orders = [];
    let page = 1;
    let pageCount = 1;
    do {
      const result = await api(`/api/orders?page=${page}&pageSize=50${hidden ? "&hidden=true" : ""}`);
      orders.push(...(result.orders || []));
      pageCount = Number.isInteger(result.pagination?.pageCount) ? result.pagination.pageCount : 1;
      page += 1;
    } while (page <= pageCount);
    return { orders };
  }
  function proposalKey(order) {
    const review = order?.contractReview;
    return JSON.stringify([review?.current?.contractId || null, review?.current?.contractHash || null, review?.quoteCents ?? null, review?.cancellationProposal || null]);
  }
  function syncConsent(order) {
    const key = proposalKey(order);
    if (owner.consentProposalKey === key) return;
    owner.consentProposalKey = key;
    owner.quoteAccepted = false;
    owner.termsAccepted = false;
  }
  let orderLoadSeq = 0;
  function isMissingOrderError(reason) {
    const status = reason && typeof reason === "object" ? (reason.httpStatus ?? reason.status) : undefined;
    return status === 404 || status === 403;
  }
  window.ownerIsMissingOrderError = isMissingOrderError;
  function dropOrderEverywhere(orderId, order) {
    const id = orderId || order?.id;
    if (id) owner.orders = (owner.orders || []).filter((item) => item.id !== id);
    if (owner.selectedOrderId === id) owner.selectedOrderId = "";
    if (owner.order && owner.order.id === id) owner.order = null;
    owner.candidates = [];
    owner.reportDetails = null;
    owner.track = null;
    owner.orderActions = null;
    progressNodeIndex.orderId = "";
    progressNodeIndex.nodes = new Map();
    if (progressModalState.open && progressModalState.orderId === id) releaseProgressModal();
    if (appState.currentPage === "progress" || appState.currentPage === "report" || appState.currentPage === "agreement" || appState.currentPage === "plan") {
      const url = new URL(location.href);
      if (url.searchParams.get("orderId") === id) { url.searchParams.delete("orderId"); history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`); }
    }
    return id;
  }
  function leaveMissingOrder(id) {
    const url = new URL(location.href);
    if (appState.role !== "owner" || url.searchParams.get("orderId") !== id) return false;
    dropOrderEverywhere(id);
    owner.order = null;
    owner.selectedOrderId = "";
    owner.error = "这笔订单已不可用，请从列表重新选择。";
    syncConsent(null);
    if (window.__MOBILE_ROUTE_CONFIG__) url.pathname = "/mobile/service";
    url.search = "?view=orders";
    if (owner.orderFilter !== "ALL") url.searchParams.set("filter", owner.orderFilter);
    history.replaceState({}, "", url);
    navigateTo("orders");
    return true;
  }
  async function loadOrder(orderId) {
    const seq = ++orderLoadSeq;
    if (!orderId) { owner.order = null; owner.candidates = []; owner.reportDetails = null; owner.track = null; owner.orderActions = null; syncConsent(null); return; }
    let data;
    try { data = await api(`/api/orders/${pathId(orderId)}`); }
    catch (reason) {
      if (seq !== orderLoadSeq) return;
      if (isMissingOrderError(reason)) {
        if (leaveMissingOrder(orderId)) return;
        dropOrderEverywhere(orderId);
        const next = (owner.orders || []).map((item) => item).sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || ""))).find((item) => item.id);
        if (next) { await loadOrder(next.id); return; }
        syncConsent(null);
        if (!owner.loading) renderCurrentPage();
        return;
      }
      throw reason;
    }
    if (seq !== orderLoadSeq) return; // 已经有更新的选择，丢弃这次较早发出的结果
    if (activeOrder()?.id !== orderId) { progressNodeIndex.orderId = ""; progressNodeIndex.nodes = new Map(); }
    if (owner.order?.id !== orderId) owner.score = 0;
    owner.order = data.order;
    syncConsent(owner.order);
    owner.selectedOrderId = orderId;
    const index = owner.orders.findIndex((order) => order.id === orderId);
    if (index >= 0) owner.orders[index] = data.order;
    const optional = await Promise.allSettled([
      api(`/api/orders/${pathId(orderId)}/candidates`),
      api(`/api/orders/${pathId(orderId)}/reports/details`),
      api(`/api/orders/${pathId(orderId)}/progress`),
      api(`/api/orders/${pathId(orderId)}/actions`),
    ]);
    if (seq !== orderLoadSeq) return;
    owner.candidates = optional[0].status === "fulfilled" ? optional[0].value.candidates || [] : [];
    owner.reportDetails = optional[1].status === "fulfilled" ? optional[1].value.details : null;
    owner.track = optional[2].status === "fulfilled" ? optional[2].value.progress : null;
    progressNodeIndex.orderId = "";
    progressNodeIndex.nodes = new Map();
    if (progressModalState.open && progressModalState.orderId && progressModalState.orderId !== owner.selectedOrderId) releaseProgressModal();
    owner.orderActions = optional[3].status === "fulfilled" ? optional[3].value : null;
  }
  /** silent：已经读过一次数据后的刷新（点按钮之后）不再换成“加载中”页面，数据到了原地更新，滚动位置和已填内容保留。 */
  async function reload(silent = false) {
    const quiet = silent && Boolean(owner.user);
    const requestedPet = !owner.user ? new URL(location.href).searchParams.get("petId") : null;
    if (!quiet) { owner.loading = true; owner.error = ""; renderCurrentPage(); } else owner.error = "";
    try {
      await window.PetWorldDistricts.ready;
      const me = await api("/api/auth/me"); owner.user = me.user;
      const [pets, conversation, addresses, orders, wallet] = await Promise.allSettled([
        api("/api/pets"), owner.pinnedConversationId ? api(`/api/conversations/${pathId(owner.pinnedConversationId)}`) : api("/api/conversations"), api("/api/addresses"), listAllOrders(), api("/api/wallet"),
      ]);
      owner.wallet = wallet.status === "fulfilled" ? wallet.value.wallet || null : null;
      if (pets.status === "rejected") throw pets.reason;
      if (conversation.status === "rejected") { owner.pinnedConversationId = ""; throw conversation.reason; }
      owner.pets = pets.value.pets || [];
      if (requestedPet && owner.pets.some((pet) => pet.id === requestedPet)) owner.selectedPetId = requestedPet;
      if (!owner.pets.some((pet) => pet.id === owner.selectedPetId)) owner.selectedPetId = owner.pets[0]?.id || "";
      if (!owner.busy && !owner.pendingMessage) {
        owner.conversation = conversation.value.conversation;
        owner.messages = conversation.value.messages || [];
        owner.quickReplies = conversation.value.quickReplies || null; owner.quickOther = false;
        // 看较早的草稿会话只是临时的：一旦它建了订单或已归档，就回到“最近一次进行中的会话”
        if (owner.pinnedConversationId && (owner.conversation?.orderId || owner.conversation?.phase === "ARCHIVED")) owner.pinnedConversationId = "";
        owner.cards = cardsFromConversation(owner.conversation, owner.messages);
      }
      owner.addresses = addresses.status === "fulfilled" ? addresses.value.addresses || [] : [];
      if (addresses.status === "rejected") owner.error = `常用地址暂时无法加载：${addresses.reason instanceof Error ? addresses.reason.message : "请求失败"}`;
      owner.orders = orders.status === "fulfilled" ? orders.value.orders || [] : [];
      if (orders.status === "rejected" && !/\(405\)/.test(String(orders.reason))) owner.error = `订单列表暂时无法加载：${orders.reason instanceof Error ? orders.reason.message : "请求失败"}`;
      const orderFromUrl = new URL(location.href).searchParams.get("orderId");
      const onPublish = appState.currentPage === "publish";
      const selectedExists = Boolean(owner.selectedOrderId && owner.orders.some((item) => item.id === owner.selectedOrderId));
      if (!selectedExists) owner.selectedOrderId = "";
      const orderId = orderFromUrl || (onPublish ? (owner.conversation?.orderId || null) : (owner.selectedOrderId || owner.orders[0]?.id));
      // 显式 URL 指向不存在的订单时，交给 loadOrder 的 404/403 分支清理
      if (orderId) await loadOrder(orderId);
      else { owner.order = null; owner.candidates = []; owner.reportDetails = null; owner.track = null; owner.orderActions = null; syncConsent(null); }
      if (orderFromUrl && appState.role === "owner" && new URL(location.href).searchParams.get("orderId") === orderFromUrl) {
        const requested = new URL(location.href).searchParams.get("view");
        appState.currentPage = ["report", "agreement"].includes(requested) ? requested : "progress";
      }
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "手账暂时打不开"; }
    finally { owner.loading = false; applyRoleChrome(); updateTabHighlight(); renderCurrentPage(); }
  }
  window.ownerReload = () => { void reload(); };
  function orderFingerprint(order) {
    if (!order) return "";
    const tasks = extractOrderTasks(order).map((t) => `${t.id}:${t.status}:${t.fulfillmentState}:${(t.evidences || []).length}:${(t.issues || []).length}`).join(",");
    const reports = Array.isArray(order.reportsV13) ? order.reportsV13.map((r) => `${r.id}:${r.status}`).join(",") : "";
    return `${order.id}|${order.status}|${order.updatedAt || ""}|${order.billing?.status || ""}|${tasks}|${reports}`;
  }
  function isUserEditingLocally() {
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")) return true;
    const modalRoot = document.getElementById("v3-modal-root");
    if (modalRoot && modalRoot.innerHTML.trim()) return true;
    return false;
  }
  // Read-only background refresh for companion feedback; never cause 17s flicker when data is unchanged.
  window.ownerRefreshCompanion = async () => {
    const id = owner.selectedOrderId;
    if (!id || owner.busy || owner.loading || appState.role !== "owner") return false;
    const prevFp = orderFingerprint(owner.order);
    const seq = ++orderLoadSeq;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let data, reportDetails = owner.reportDetails;
    try {
      data = await api(`/api/orders/${pathId(id)}`, { signal: controller.signal });
      if (data.order?.reportsV13?.[0]?.id && data.order.reportsV13[0].id !== owner.order?.reportsV13?.[0]?.id) {
        reportDetails = (await api(`/api/orders/${pathId(id)}/reports/details`, { signal: controller.signal })).details || null;
      }
    } catch (reason) {
      // 仅 403/404（订单真的不存在/无权）才清理；其它网络错误原样保留旧订单。
      if (isMissingOrderError(reason) && seq === orderLoadSeq && !owner.busy && !owner.loading && owner.selectedOrderId === id) {
        if (leaveMissingOrder(id)) return false;
        const dropped = dropOrderEverywhere(id);
        let nextOrders = owner.orders || [];
        try {
          const listed = await listAllOrders();
          nextOrders = listed.orders || [];
        } catch { /* 读列表失败：保留现有内存列表，只做清空当前订单 */ }
        owner.orders = nextOrders;
        const next = nextOrders
          .filter((item) => item.id !== dropped)
          .sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")))[0] || null;
        owner.selectedOrderId = next ? next.id : "";
        owner.order = next || null;
        owner.candidates = [];
        owner.reportDetails = null;
        owner.track = null;
        owner.orderActions = null;
        syncConsent(next || null);
        if (!isUserEditingLocally()) renderCurrentPage();
      }
      return false;
    } finally { clearTimeout(timeout); }
    if (seq !== orderLoadSeq || owner.busy || owner.loading || appState.role !== "owner" || owner.selectedOrderId !== id) return false;
    const nextFp = orderFingerprint(data.order);
    const changed = nextFp !== prevFp || reportDetails !== owner.reportDetails;
    owner.order = data.order;
    owner.reportDetails = reportDetails;
    const index = owner.orders.findIndex(order => order.id === id);
    if (index >= 0) owner.orders[index] = data.order;
    if (changed) {
      syncConsent(owner.order);
      if (!isUserEditingLocally() && (appState.currentPage === "progress" || appState.currentPage === "report" || appState.currentPage === "plan" || appState.currentPage === "orders")) {
        renderCurrentPage();
      }
      window.PetWorldCompanion?.sync?.();
    }
    return changed;
  };
  // 只读 companion 刷新守卫：focus/visibility 恢复时最多 10s 一次，且只读不写。
  let companionFocusRefreshAt = 0;
  let companionFocusRefreshInFlight = false;
  window.ownerFocusRefreshCompanion = async () => {
    if (document.visibilityState !== "visible") return false;
    if (appState.role !== "owner" || owner.busy || owner.loading || !owner.selectedOrderId) return false;
    if (companionFocusRefreshInFlight) return false;
    const now = Date.now();
    if (now - companionFocusRefreshAt < 10000) return false;
    companionFocusRefreshAt = now;
    companionFocusRefreshInFlight = true;
    try {
      try { return await window.ownerRefreshCompanion(); }
      catch { return false; }
    } finally { companionFocusRefreshInFlight = false; }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("focus", () => { void window.ownerFocusRefreshCompanion(); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void window.ownerFocusRefreshCompanion(); });
  }
  window.ownerStartNewChat = async () => {
    if (owner.busy) return false;
    owner.busy = true;
    owner.error = "";
    try {
      const created = await api("/api/conversations", { method: "POST", body: JSON.stringify({ fresh: true }) });
      const cid = created?.conversation?.conversationId || created?.conversation?.id || created?.id || "";
      if (!cid) throw new Error("新会话尚未创建，请重试");
      const detail = await api(`/api/conversations/${pathId(cid)}`);
      owner.pinnedConversationId = cid;
      owner.viewSessionId = "";
      owner.viewMessages = [];
      owner.selectedOrderId = "";
      owner.order = null;
      owner.conversation = detail.conversation || created.conversation;
      owner.messages = [];
      owner.cards = [];
      owner.quickReplies = detail.quickReplies || null;
      owner.pendingMessage = null;
      owner.progress = [];
      owner.quoteAccepted = false;
      owner.termsAccepted = false;
      owner.draftModalId = "";
      owner.addressModalOpen = false;
      owner.pendingLocation = null;
      if (typeof window.setV3Modal === "function") window.setV3Modal("");
      history.replaceState({}, "", `/mobile/publish?conversationId=${encodeURIComponent(cid)}`);
      appState.currentPage = "publish";
      owner.busy = false;
      applyRoleChrome();
      updateTabHighlight();
      renderCurrentPage();
      setTimeout(() => {
        const input = document.getElementById("chat-input");
        if (input) { input.value = ""; input.focus(); }
      }, 40);
      say("已开启全新纯净对话，直接告诉小栖需求吧");
      return true;
    } catch (cause) {
      owner.error = cause instanceof Error ? cause.message : "新会话创建失败，请重试";
      owner.busy = false;
      renderCurrentPage();
      say(owner.error);
      return false;
    }
  };
  /** 点按钮后的统一反馈：成功弹提示（说清做了什么），失败也弹提示（错误卡在页面顶部，滚在下面看不到）。 */
  const say = (text) => { if (typeof showToast === "function" && text) showToast(text); };
  async function act(task, successText) {
    if (owner.busy) return;
    owner.busy = true; owner.error = ""; renderCurrentPage();
    // 先释放 busy 再重载：reload 会重绘页面，若仍是 busy，按钮会一直保持禁用（连续确认两张宠物卡会卡住）。
    try { await task(); owner.busy = false; await reload(true); say(successText); }
    catch (cause) { owner.error = cause instanceof Error ? cause.message : "操作没有完成"; owner.busy = false; renderCurrentPage(); say(owner.error); }
    finally { owner.busy = false; }
  }

  // 首页「日常口袋陪伴」入口：使用“当前选中的宠物”（activePet），而不是旧订单里的宠物；没有宠物列表时给建档入口。
  const pocketHref = (suffix = "") => {
    const pet = activePet();
    return pet ? `/mobile/pocket${suffix}?petId=${pathId(pet.id)}` : "/mobile/archive";
  };
  function homeIllustration(className, viewBox) {
    const [, , width, height] = viewBox.split(" ");
    return `<svg class="${className}" viewBox="${viewBox}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false"><image href="/mobile-v2/me-art/art.png" width="941" height="1672"/></svg>`;
  }

  // The seed ships a portrait separately from user uploads.
  window.ownerPetPhoto = (pet) => {
    if (pet?.avatarMediaId) return `/api/media/${pathId(pet.avatarMediaId)}`;
    return /^nainiu-[a-f0-9]{8}$/.test(pet?.slug || "") && pet?.profile?.breed === "银渐层"
      ? "/mobile-v2/assets/demo-nainiu/nainiu-real-desk.jpg" : "";
  };

  function companionHomeEntry(currentPet) {
    const photo = window.ownerPetPhoto(currentPet);
    const pet = currentPet || {};
    const profile = record(pet.profile);
    const breed = profile.breed || pet.species || "毛孩子";
    const age = profile.age || (pet.birthApprox ? String(pet.birthApprox).replace(/^(\d{4})$/, "$1年生") : "");
    const sex = profile.sex || profile.gender || "";
    const weightRaw = profile.weightKg || profile.weight || "";
    const weightLabel = weightRaw
      ? (/kg/i.test(String(weightRaw)) ? String(weightRaw) : `${weightRaw} kg`)
      : "";
    const speciesIcon = /猫|cat/i.test(pet.species) ? "owner-pet-cat" : /狗|犬|dog/i.test(pet.species) ? "owner-pet-dog" : "owner-home-paw";
    const avatarFallback = window.petWorldIcon("owner", speciesIcon, 27);
    const chips = [age, weightLabel, sex].filter(Boolean)
      .map((item) => `<span class="home-b-idcard-chip">${h(String(item))}</span>`)
      .join("");
    return `<section class="home-b-hero" data-testid="companion-home" ${currentPet ? `data-companion-pet="${h(pet.id)}"` : 'data-home-preview'}>
      <button type="button" onclick="navigateTo('archive')" class="home-b-idcard" aria-label="${currentPet ? h(pet.name) + '的档案卡' : '进入宠物档案'}">
        <div class="home-b-idcard-avatar">
          ${photo ? `<img src="${h(photo)}" alt="" onerror="this.hidden=true;this.nextElementSibling.hidden=false">` : ""}
          <span ${photo ? "hidden" : ""} class="home-b-avatar-fallback" aria-hidden="true">${avatarFallback}</span>
        </div>
        <div class="home-b-idcard-copy">
          <strong>${h(currentPet?.name || "毛孩子档案")}</strong>
          <small>${h(currentPet ? breed : "添加你的第一位家庭成员")}</small>
          ${chips ? `<div class="home-b-idcard-chips">${chips}</div>` : ""}
        </div>
        <span class="home-receipt-arrow" aria-hidden="true">›</span>
      </button>
    </section>`;
  }

  const homeCare = {
    schedule: { title: "照护日程", icon: "schedule" },
    diet: { title: "饮食管理", icon: "kibble", field: "diet", label: "饮食安排", types: ["diet", "FEED", "WATER"] },
    health: { title: "健康记录", icon: "heart", field: "healthNotes", fallback: "healthSummary", label: "健康备注", types: ["WEIGHT", "EXCRETION", "BEHAVIOR", "GROOM", "OTHER"] },
    medical: { title: "就医与用药", icon: "medical", field: "careNotes", fallback: "careReminders", label: "照护提醒", types: ["VET", "MED"] },
  };
  // Keep in sync with src/lib/contracts/acceptance-gates.ts (server accept is authoritative).
  const ACCEPTANCE_BLOCKING_ISSUE_TYPES = new Set(["OWNER_REJECTED", "PET_SAFETY_CONCERN", "EVIDENCE_CAPTURE_UNAVAILABLE", "MISSING_EVIDENCE"]);
  function isAcceptanceBlockingIssue(issue) {
    return Boolean(issue) && issue.status !== "RESOLVED" && ACCEPTANCE_BLOCKING_ISSUE_TYPES.has(issue.type);
  }
  function reportAcceptanceGate(details) {
    if (details?.acceptance && typeof details.acceptance.blocked === "boolean") {
      return {
        blocked: Boolean(details.acceptance.blocked),
        blockers: Array.isArray(details.acceptance.blockers) ? details.acceptance.blockers : [],
      };
    }
    const blockers = [];
    for (const issue of details?.orderIssues || []) {
      if (!isAcceptanceBlockingIssue(issue)) continue;
      blockers.push({ issueId: issue.id, type: issue.type, reason: issue.reason || "存在未解决的订单级工单", scope: "order" });
    }
    for (const task of details?.tasks || []) {
      for (const issue of task.issues || []) {
        if (!isAcceptanceBlockingIssue(issue)) continue;
        blockers.push({
          issueId: issue.id, type: issue.type, reason: issue.reason || "存在未解决工单",
          scope: "task", taskId: task.id, taskTitle: task.title,
        });
      }
    }
    return { blocked: blockers.length > 0, blockers };
  }
  function acceptanceBlockLabel(type) {
    return ({
      OWNER_REJECTED: "主人未通过",
      PET_SAFETY_CONCERN: "安全关注",
      EVIDENCE_CAPTURE_UNAVAILABLE: "采集不可用",
      MISSING_EVIDENCE: "缺少证据",
    })[type] || "待处理工单";
  }
  function sanitizeLocalReturn(raw) {
    const text = String(raw || "").trim();
    if (!text.startsWith("/") || text.startsWith("//") || text.includes("://") || text.includes("\\")) return "";
    try {
      const url = new URL(text, location.origin);
      if (url.origin !== location.origin) return "";
      if (!url.pathname.startsWith("/mobile/pocket")) return "";
      return `${url.pathname}${url.search}${url.hash}`;
    } catch { return ""; }
  }
  function postcardReturnFromQuery() {
    const url = new URL(location.href);
    if (url.searchParams.get("from") !== "postcard") return "";
    const petId = String(url.searchParams.get("petId") || "").trim();
    const cardId = String(url.searchParams.get("cardId") || "").trim();
    if (!petId || !cardId) return "";
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(petId) || !/^[A-Za-z0-9_-]{8,80}$/.test(cardId)) return "";
    const order = activeOrder();
    if (order) {
      const orderPet = order.pet?.id || order.petId;
      if (orderPet && orderPet !== petId) return "";
    }
    return `/mobile/pocket/postcards/${encodeURIComponent(cardId)}?petId=${encodeURIComponent(petId)}`;
  }
  window.ownerReportBack = () => {
    const target = sanitizeLocalReturn(new URL(location.href).searchParams.get("returnTo")) || postcardReturnFromQuery();
    if (target) { location.assign(target); return; }
    navigateTo("progress");
  };
  window.ownerOpenHomeCare = async (kind) => {
    const pet = activePet();
    const section = homeCare[kind];
    if (!pet) {
      navigateTo("archive");
      window.ownerOpenCreatePet();
      return;
    }
    const schedule = kind === "schedule";
    const profile = record(pet.profile);
    const summary = schedule ? "" : profile[section.field] || profile[section.fallback];
    const dialog = document.createElement("dialog");
    dialog.className = "ledger-dialog";
    dialog.setAttribute("aria-label", section.title);
    dialog.dataset.careKind = kind;
    dialog.dataset.carePetId = pet.id;
    dialog.innerHTML = `<form method="dialog">
      <header><img src="/mobile-v2/assets/journal/${section.icon}.webp" alt=""><h2>${h(pet.name)} · ${section.title}</h2><button value="close" aria-label="关闭">×</button></header>
      ${summary ? `<p>${h(section.label)} · ${h(summary)}</p>` : ""}
      <div role="status">正在读取${schedule ? "日程" : "记录"}…</div>
      <button class="ledger-main-action" value="open">${schedule ? "查看照护订单" : "修改" + section.label}</button>
    </form>`;
    document.body.appendChild(dialog);
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (dialog.returnValue !== "open") return;
      if (schedule) return window.ownerOpenOrders();
      navigateTo("archive");
      window.ownerSwitchPet(pet.id);
      owner.careEditReturn = { kind, petId: pet.id, field: section.field };
      window.ownerStartPetEdit("manual", { fromHomeCare: true });
      requestAnimationFrame(() => {
        const input = document.querySelector(`.archive-journal-sheet [name="${section.field}"]`);
        input?.scrollIntoView({ block: "center" });
        input?.focus({ preventScroll: true });
      });
    }, { once: true });
    dialog.showModal();
    const content = dialog.querySelector('[role="status"]');
    try {
      const route = schedule ? "reminders" : "care-entries?status=CONFIRMED&limit=100";
      const rows = await api(`/api/pets/${pathId(pet.id)}/${route}`);
      if (!dialog.open) return;
      const states = { done: "已完成", pending: "待办", paused: "暂停", skipped: "已跳过" };
      const records = schedule ? rows : rows.filter(item => section.types.includes(item.type));
      content.innerHTML = records.length ? records.map(item => {
        const text = schedule ? item.title : [item.value && item.value + (item.unit || ""), item.note].filter(Boolean).join(" · ");
        return `<article><small>${h(date(item.dueAt || item.occurredAt))} ${schedule ? h(states[item.status] || "") : ""}</small>${h(text || section.title)}</article>`;
      }).join("") : schedule ? "还没有照护提醒" : "近期还没有已确认的记录";
    } catch {
      content.textContent = "读取失败，请稍后重新打开。";
    }
  };
  window.ownerResumeHomeCareReturn = () => {
    const ret = owner.careEditReturn;
    owner.careEditReturn = null;
    owner.petEditDraft = null;
    if (!ret?.kind || !ret.petId || !homeCare[ret.kind] || ret.kind === "schedule") return;
    if (owner.selectedPetId !== ret.petId) owner.selectedPetId = ret.petId;
    navigateTo("home");
    requestAnimationFrame(() => { void window.ownerOpenHomeCare(ret.kind); });
  };

  renderHomePage = function () {
    if (owner.loading) {
      return `<div class="home-lift space-y-4 pt-1"><div class="home-lift-loading scrap-card p-5 text-center text-base text-[#6B4F3A]">正在加载手账…</div></div>`;
    }
    const order = activeOrder();
    const pet = activePet();
    const ownerName = String(owner.user?.displayName || "山海铲屎官");
    const paw = '<svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor"><ellipse cx="5" cy="13" rx="3.1" ry="4.5"/><ellipse cx="12" cy="7" rx="3" ry="4.6"/><ellipse cx="21" cy="7" rx="3" ry="4.6"/><ellipse cx="28" cy="13" rx="3" ry="4.5"/><path d="M6 25Q5 22 12 16Q16 12 21 16Q29 23 26 27C23 32 19 26 16 27S7 31 6 25"/></svg>';
    const serviceLabel = order
      ? `${h(SERVICE_NAMES[order.serviceType] || order.serviceType || "照护服务")} · <span class="home-service-status">${h(ownerStatusLabel(order))}</span>`
      : "还没有服务订单";
    const current = `<button type="button" class="home-service-ticket" onclick="navigateTo('${order ? "progress" : "publish"}')">
      <span class="home-service-mark">${window.petWorldIcon("owner", "owner-order-receipt", 24, true)}</span>
      <span class="home-service-copy">
        <strong>照护服务</strong>
        <small>${serviceLabel}</small>
      </span>
      <span class="home-service-action">${order ? "查看订单" : "发个需求"} <span aria-hidden="true">›</span></span>
    </button>`;
    const pocket = pet ? pocketHref() : "/mobile/archive";
    const scrapbook = pet ? pocketHref("/scrapbook") : "/mobile/archive";
    const moments = `<aside class="home-b-moments" aria-label="今日小瞬间">
      <div class="home-b-moments-body">
        <div class="home-b-moments-head"><h2>${paw}今日小瞬间</h2><span>轻滑查看 ›</span></div>
        <div class="home-b-moments-rail">
          <a class="home-b-polaroid" href="${pocket}"><div class="home-b-polaroid-art"><img src="/assets/home-b/petting.jpg" alt=""></div><b>摸摸头</b></a>
          <a class="home-b-polaroid" href="${pet ? "/mobile/service" : "/mobile/archive"}"><div class="home-b-polaroid-art"><img src="/assets/home-b/seaside.jpg" alt=""></div><b>明信片</b></a>
          <a class="home-b-polaroid" href="${scrapbook}"><div class="home-b-polaroid-art"><img src="/assets/home-b/cute.jpg" alt=""></div><b>表情包</b></a>
          <a class="home-b-polaroid home-b-polaroid-extra" href="/mobile/archive" aria-label="小档案"><div class="home-b-polaroid-art"><img src="/assets/home-b/cat-face.jpg" alt=""></div><b>小档案</b></a>
        </div>
      </div>
    </aside>`;
    return `<div class="home-lift space-y-4 pt-1" data-home-lift="b-concept">
      <header class="home-b-top home-ledger">
        ${homeIllustration("ledger-scene", "0 0 941 440")}
        <h1 aria-label="山海同栖"><span>山海同栖</span>${paw}</h1>
        <button type="button" class="ledger-profile" onclick="navigateTo('profile')" aria-label="我的手账屋，${h(ownerName)}">
          <b>${h(ownerName)}</b><span>${paw}主人</span>
        </button>
        <button class="home-b-bell" type="button" aria-label="照护伙伴提醒" aria-expanded="false" onclick="const open=this.getAttribute('aria-expanded')!=='true';this.setAttribute('aria-expanded',String(open));if(open){window.showCompanionDock?.();window.openPetBubble?.()}"><svg viewBox="0 0 24 24"><path d="M5 10a7 7 0 0 1 14 0c0 5 3 6 2 8H3c-1-2 2-3 2-8ZM10 21q2 3 4 0M11 3V2h2v1"/></svg></button>
      </header>
      ${errorCard()}
      <nav class="ledger-tools" aria-label="日常照护">
        <button type="button" data-home-archive-card ${pet ? "" : "data-home-empty"} onclick="if(!this.hasAttribute('data-seed-sample'))navigateTo('archive')"><i></i>毛孩子档案</button>
        ${Object.entries(homeCare).map(([key, section]) => `<button type="button" onclick="ownerOpenHomeCare('${key}')"><i></i>${section.title}</button>`).join("")}
        <button type="button" data-home-guide><i></i>学习指南</button>
      </nav>
      <div class="ledger-pet">
        ${companionHomeEntry(pet)}
        ${pet ? `<div class="ledger-stats"><span data-home-archive-sub></span><a href="${pocket}" data-home-archive-badge class="hidden"></a></div>` : '<button type="button" class="home-seed-sample" data-seed-sample>导入示例猫咪「奶牛」</button>'}
      </div>
      <button type="button" class="ledger-night" onclick="ownerOpenMemorialPicker()" data-testid="me-keepsake-entry">
        ${homeIllustration("ledger-scene", "0 1131 941 264")}
        <strong>星海时光馆</strong><span>选择宠物 ›</span>
      </button>
      ${moments}
      <div class="home-b-sheet-links"><a href="${pocket}">${homeIllustration("home-shortcut-art", "500 1018 132 112")}口袋陪伴</a><a href="${scrapbook}">${homeIllustration("home-shortcut-art", "59 696 152 126")}收藏手账</a></div>
      <section class="home-lift-layer home-service-rail" aria-label="照护服务">${current}</section>
      ${order?.contractReview?.current ? `<button type="button" onclick="navigateTo('agreement')" class="home-contract-entry"><span>照护方案 v${h(order.contractReview.current.version)}</span><small>${order.contractReview.providerConfirmed ? "双方已确认" : order.contractReview.ownerConfirmed ? "等待服务方确认" : "待你确认"} ›</small></button>` : ""}
    </div>`;
  };

  const LONGCAT_TAIL = `<svg class="longcat-tail" viewBox="0 0 28 38" fill="none" aria-hidden="true"><path d="M26 28 C14 30, 5 22, 7 10 C8 4, 14 4, 15 9" stroke="#8c6548" stroke-width="5.5" stroke-linecap="round"/><path d="M26 28 C14 30, 5 22, 7 10 C8 4, 14 4, 15 9" stroke="#fff4e0" stroke-width="2.6" stroke-linecap="round"/></svg>`;
  const CHUBBY_PAWS = `<path d="M4 1 v8 a7 7 0 0 0 14 0 v-8" fill="#fff4e0" stroke="#8c6548" stroke-width="2" stroke-linecap="round"/><ellipse cx="11" cy="11.5" rx="3" ry="2" fill="#f3b0a2"/><circle cx="8" cy="8.5" r="1.1" fill="#f3b0a2"/><circle cx="11" cy="7.8" r="1.1" fill="#f3b0a2"/><circle cx="14" cy="8.5" r="1.1" fill="#f3b0a2"/><path d="M24 1 v8 a7 7 0 0 0 14 0 v-8" fill="#fff4e0" stroke="#8c6548" stroke-width="2" stroke-linecap="round"/><ellipse cx="31" cy="11.5" rx="3" ry="2" fill="#f3b0a2"/><circle cx="28" cy="8.5" r="1.1" fill="#f3b0a2"/><circle cx="31" cy="7.8" r="1.1" fill="#f3b0a2"/><circle cx="34" cy="8.5" r="1.1" fill="#f3b0a2"/>`;
  const LONGCAT_DECOR = `<svg class="longcat-stripes" viewBox="0 0 36 8" fill="none" aria-hidden="true"><path d="M4 1v5M12 1v6M20 1v5" stroke="#e2a872" stroke-width="2.2" stroke-linecap="round"/></svg><svg class="longcat-head" viewBox="0 0 54 40" fill="none" aria-hidden="true"><path d="M12 16 L10 3 L23 11 Z" fill="#fff4e0" stroke="#8c6548" stroke-width="2.1" stroke-linejoin="round"/><path d="M36 14 L42 3 L44 17 Z" fill="#fff4e0" stroke="#8c6548" stroke-width="2.1" stroke-linejoin="round"/><path d="M8 34 C8 16, 15 11, 28 11 C40 11, 47 17, 46 26 C45 33, 39 36, 30 36" fill="#fff4e0" stroke="#8c6548" stroke-width="2.1" stroke-linecap="round"/><circle cx="24" cy="22" r="2" fill="#4a3a2e"/><circle cx="36" cy="22" r="2" fill="#4a3a2e"/><path d="M28 25.5 Q30 27.8 32 25.5" stroke="#8c6548" stroke-width="1.6" stroke-linecap="round"/><path d="M43 22 L51 21 M43 26 L51 27" stroke="#8c6548" stroke-width="1.3" stroke-linecap="round"/></svg><svg class="longcat-paws-l" viewBox="0 0 48 20" fill="none" aria-hidden="true">${CHUBBY_PAWS}</svg><svg class="longcat-paws-r" viewBox="0 0 48 20" fill="none" aria-hidden="true">${CHUBBY_PAWS}</svg>`;
  const PAW_SVG = `<svg class="paw-step-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="7.5" cy="9" r="2"/><circle cx="12" cy="7" r="2.1"/><circle cx="16.5" cy="9" r="2"/><path d="M7.5 15c0-2.2 2-3.8 4.5-3.8s4.5 1.6 4.5 3.8c0 1.7-1.2 2.7-2.6 2.7-1 0-1.9-.5-1.9-.5s-.9.5-1.9.5c-1.4 0-2.6-1-2.6-2.7z"/></svg>`;

  function ownerChatArt(viewBox, className) {
    return `<svg class="${className}" viewBox="${viewBox}" width="44" height="44" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false"><image href="/mobile-v2/me-art/art.png" width="941" height="1672"/></svg>`;
  }

  function renderUserBubbleHtml(text) {
    return `<div class="chat-msg owner-chat-out"><div class="v3-user-bubble">${h(text)}</div><span class="owner-chat-user" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="8" r="3.5"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></svg></span></div>`;
  }
  /** Lightweight markdown for assistant bubbles: lists, bold, simple tables. Escapes first. */
  function formatAssistantHtml(text) {
    const raw = String(text ?? "").replace(/\r\n/g, "\n").trim();
    if (!raw) return "";
    const lines = raw.split("\n");
    const blocks = [];
    let i = 0;
    const inline = (s) => h(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    while (i < lines.length) {
      const line = lines[i];
      if (/^\|.+\|$/.test(line.trim()) && i + 1 < lines.length && /^\|[\s:-|]+\|$/.test(lines[i + 1].trim())) {
        const rows = [];
        while (i < lines.length && /^\|.+\|$/.test(lines[i].trim())) {
          const cells = lines[i].trim().slice(1, -1).split("|").map((c) => c.trim());
          if (!/^[\s:-]+$/.test(cells.join(""))) rows.push(cells);
          i += 1;
        }
        if (rows.length) {
          const head = rows[0];
          const body = rows.slice(1);
          blocks.push(`<div class="pw-md-table-wrap"><table class="pw-md-table"><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
        }
        continue;
      }
      if (/^\s*[-*•]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
        const items = [];
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/.test(lines[i]) : /^\s*[-*•]\s+/.test(lines[i]))) {
          items.push(lines[i].replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ""));
          i += 1;
        }
        const tag = ordered ? "ol" : "ul";
        blocks.push(`<${tag} class="pw-md-list">${items.map((item) => `<li>${inline(item)}</li>`).join("")}</${tag}>`);
        continue;
      }
      if (!line.trim()) { i += 1; continue; }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^\s*[-*•]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i]) && !/^\|.+\|$/.test(lines[i].trim())) {
        para.push(lines[i]);
        i += 1;
      }
      blocks.push(`<p class="pw-md-p">${inline(para.join(" "))}</p>`);
    }
    return blocks.join("") || `<p class="pw-md-p">${inline(raw)}</p>`;
  }
  function renderLongCatBubbleHtml(text, mode) {
    const modeTag = mode === "real" ? "模型回复" : mode === "fake" ? "规则回复" : "";
    return `<div class="chat-msg longcat-row">${ownerChatArt("382 898 106 108", "owner-chat-cat")}${LONGCAT_TAIL}<div class="longcat-body">${LONGCAT_DECOR}<div class="text-[13px] leading-relaxed relative z-[2] pw-md-body">${formatAssistantHtml(text)}</div>${modeTag ? `<span class="block text-[10px] text-[#9A8578] mt-1 relative z-[2]" data-testid="reply-mode">${h(modeTag)}</span>` : ""}</div></div>`;
  }
  function renderLongCatLoadingHtml() {
    return `<div class="v3-standalone-paws" data-longcat-loading="true" role="status" aria-label="小栖回复中">${PAW_SVG.repeat(6)}</div>`;
  }

  const ownerChatStarters = [
    { title: "安排上门喂养", prompt: "我想安排一次上门喂养，照护对象是", icon: "owner-feed-bowl" },
    { title: "安排日常看护", prompt: "我需要日常护理与观察，想重点留意", icon: "owner-care-agreement" },
    { title: "聊聊宠物档案", prompt: "我想给宠物建档，它的名字是", icon: "owner-pet-cat" },
  ];

  window.ownerPrepareChat = (index) => {
    const input = document.getElementById("chat-input"), starter = ownerChatStarters[index];
    if (!input || !starter || owner.busy) return;
    if (!input.value.trim() || input.value === input.dataset.starterPrompt) {
      input.value = starter.prompt;
      input.dataset.starterPrompt = starter.prompt;
      input.setSelectionRange(input.value.length, input.value.length);
    }
    input.focus({ preventScroll: true });
  };

  renderChatMessages = function () {
    const messages = owner.messages.filter((message) => message.role === "user" || message.role === "assistant");
    if (!messages.length) return `<section class="owner-chat-intake" data-chat-welcome="true" aria-labelledby="owner-chat-intake-title">
      <div class="owner-chat-intro">
        ${ownerChatArt("382 898 106 108", "owner-chat-cat")}
        <div>
          <h2 id="owner-chat-intake-title" class="owner-chat-greeting font-hand">今天想怎么照顾它？</h2>
          <p>告诉我它的名字、服务时间和想做的事。</p>
        </div>
      </div>
      <div class="owner-chat-starters">
        <h3>这样开个头</h3>
        ${ownerChatStarters.map((item, index) => `<button type="button" onclick="ownerPrepareChat(${index})">
          <span class="owner-chat-starter-icon" aria-hidden="true">${window.petWorldIcon("owner", item.icon, 20, true)}</span>
          <span>${item.title}</span><span class="owner-chat-starter-arrow" aria-hidden="true">›</span>
        </button>`).join("")}
      </div>
    </section>`;
    return chatMessagesHtml(messages);
  };
  function chatMessagesHtml(messages) {
    return messages.filter((message) => message.role === "user" || message.role === "assistant").map((message) =>
      message.role === "user" ? renderUserBubbleHtml(message.text) : renderLongCatBubbleHtml(message.text, message.replyMode || message.mode)
    ).join("");
  }

  async function ensureConversation() {
    if (owner.conversation?.conversationId) return owner.conversation.conversationId;
    owner.pinnedConversationId = "";
    const data = await post("/api/conversations", {});
    owner.conversation = data.conversation;
    return data.conversation.conversationId;
  }
  async function recoverChatResult(messageText) {
    try {
      const conversationId = owner.conversation?.conversationId; if (!conversationId) return false;
      const data = await api(`/api/conversations/${pathId(conversationId)}`);
      const messages = data.messages || [];
      const at = messages.map((item) => item.role === "user" && item.text === messageText).lastIndexOf(true);
      if (at < 0 || !messages.slice(at + 1).some((item) => item.role === "assistant")) return false;
      owner.messages = messages; owner.conversation = data.conversation; owner.quickReplies = data.quickReplies || null;
      owner.cards = cardsFromConversation(owner.conversation, messages);
      return true;
    } catch { return false; }
  }
  /** 追问的快捷选项：点选即可回答；“其他”给输入框。 */
  function quickReplyBlock() {
    const quick = owner.quickReplies;
    if (!quick || owner.busy || owner.pendingMessage) return "";
    const chip = (label, onclick, extra = "") => `<button onclick="${onclick}" class="quick-chip shrink-0 px-3 py-1.5 rounded-full border border-[#E8674A]/45 bg-[#FFFDF9]/92 text-xs text-[#5A4638] ${extra}">${h(label)}</button>`;
    let chips = "";
    if (quick.kind === "address") {
      chips = owner.addresses.map((address) => chip(`${address.label || "地址"} · ${address.city || ""}${address.district || ""}`, `ownerPickAddress('${h(address.id)}')`)).join("")
        + chip("使用当前位置", "ownerUseCurrentLocation()") + chip("+ 新增地址", "ownerOpenAddressModal()");
    } else {
      chips = (quick.items || []).map((item, index) => chip(item.label, `ownerQuickReply(${index})`)).join("");
      if (quick.other) chips += chip(quick.other.label, "ownerQuickOther()");
    }
    const input = quick.other && owner.quickOther ? otherInput(quick.other) : "";
    const caption = quick.subject ? `<p class="text-xs text-[#7F6C5D] mb-1" data-testid="quick-subject">给「${h(quick.subject)}」选一个：</p>` : "";
    return `<div class="px-1 pt-1" data-testid="quick-replies">${caption}<div class="flex flex-wrap gap-1.5">${chips}</div>${input}</div>`;
  }
  function otherInput(other) {
    const type = other.input === "datetime" ? "datetime-local" : other.input === "number" ? "number" : "text";
    return `<div class="flex gap-2 mt-2 items-center"><input id="quick-other" type="${type}" ${other.input === "number" ? 'min="1" inputmode="numeric"' : ""} placeholder="${h(other.placeholder || "")}" class="flex-1 rounded-lg border p-2 text-sm bg-[#FFFDF9]"><button onclick="ownerQuickOtherSend()" class="coral-sticker-btn px-3 py-2 rounded-xl text-sm">确定</button></div>`;
  }
  window.ownerQuickReply = (index) => {
    const item = owner.quickReplies?.items?.[index];
    if (!item) return;
    if (item.value === "__OPEN_REQUEST_COLLECT__") { owner.requestCollectOpen = true; renderCurrentPage(); return; }
    void submitChat(item.value);
  };
  window.ownerQuickOther = () => { owner.quickOther = true; renderCurrentPage(); setTimeout(() => document.getElementById("quick-other")?.focus(), 30); };
  window.ownerQuickOtherSend = () => {
    const other = owner.quickReplies?.other, input = document.getElementById("quick-other");
    const raw = input?.value?.trim();
    if (!other || !raw) return;
    let text = raw;
    if (other.input === "datetime") {
      const at = new Date(raw);
      if (Number.isNaN(at.getTime())) return;
      text = `${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}开始`;
    } else if (other.input === "number") text = `${other.prefix || ""}${raw}${other.suffix || ""}`;
    owner.quickOther = false;
    void submitChat(text);
  };
  async function applyServiceAddress(conversationId, addressId) {
    const { conversation } = await post(`/api/conversations/${pathId(conversationId)}/location`, { addressId });
    if (owner.conversation?.conversationId !== conversationId || !conversation) return;
    owner.conversation = conversation;
    owner.cards = cardsFromConversation(conversation, owner.messages);
    renderCurrentPage();
  }
  window.ownerPickAddress = (addressId) => {
    const conversationId = owner.conversation?.conversationId;
    if (!conversationId) return;
    owner.addressModalOpen = false;
    void act(() => applyServiceAddress(conversationId, addressId));
  };
  window.ownerFocusAddressForm = () => { owner.addressModalOpen = true; renderCurrentPage(); };
  window.ownerOpenAddressModal = () => { owner.addressModalOpen = true; renderCurrentPage(); };
  window.ownerCloseAddressModal = () => { owner.addressModalOpen = false; renderCurrentPage(); };
  window.ownerOpenDraftModal = (draftId) => { owner.draftModalId = draftId || "__active__"; renderCurrentPage(); };
  window.ownerCloseDraftModal = () => { owner.draftModalId = ""; renderCurrentPage(); };

  function progressCard() {
    return renderLongCatLoadingHtml();
  }

  function syncFloatingAddressPill(addressDone) {
    const slot = document.getElementById("chat-floating-addr-slot");
    if (!slot) return;
    slot.innerHTML = addressDone ? "" : addressSelector();
  }

  function chatOrder() {
    const cidOrderId = owner.conversation?.orderId;
    if (!cidOrderId) return null;
    if (owner.order?.id === cidOrderId) return owner.order;
    return owner.orders.find((item) => item.id === cidOrderId) || null;
  }
  window.ownerOpenChatOrder = (id, page) => {
    if (!id) { navigateTo(page); return; }
    window.ownerOpenOrder(id, page);
  };
  function providerSuggestionsCard(card) {
    const list = card?.data?.providers || [];
    if (!list.length) return "";
    return `<section class="v5-provider-suggest-card" data-testid="provider-suggestions-card">
      <div class="flex items-center justify-between mb-1.5">
        <strong class="text-[13px] text-[#3B2B21]">附近匹配的宠托师（${list.length} 位）</strong>
        <span class="text-[11px] text-[#9A8578]">已审核上架</span>
      </div>
      <div>${list.map((p) => `<div class="v5-provider-row">
        <div class="min-w-0 flex-1">
          <div class="text-[13px] font-bold text-[#3B2B21] truncate">${h(p.name)}${p.district ? ` · ${h(p.district)}` : ""}</div>
          <div class="text-[11px] text-[#8B7668] truncate">${h([...(p.species || []).slice(0, 3), ...(p.services || []).slice(0, 2)].join(" / ") || "支持上门照护")}</div>
        </div>
        <button type="button" onclick="submitChat('我想选择「${h(p.name)}」为我服务')" class="shrink-0 rounded-full border border-[#E8674A]/60 bg-[#FFF0E8] px-3 py-1 text-[11.5px] font-bold text-[#C94F35]">选 TA</button>
      </div>`).join("")}</div>
    </section>`;
  }
  function renderChatCard(card) {
    if (card.kind === "PET_PROFILE_CONFIRM") return petDraftCard(card);
    if (card.kind === "REQUEST_CONFIRM") return requestDraftCard(card);
    if (card.kind === "PROVIDER_SUGGESTIONS") return providerSuggestionsCard(card);
    return "";
  }
  function syncPublishSectionsAsync() {
    const thread = document.getElementById("chat-thread");
    const aux = document.getElementById("chat-aux-region");
    if (!thread || !aux) { renderCurrentPage(); scrollChatToBottom(); return; }
    thread.innerHTML = renderChatMessages() + (owner.busy ? renderLongCatLoadingHtml() : "");
    const cards = owner.cards.map(renderChatCard).join("");
    const order = chatOrder();
    const addressDone = Boolean(order || owner.conversation?.context?.serviceAddressRef);
    aux.innerHTML = `${quickReplyBlock()}${cards}${orderChatCards(order)}`;
    syncFloatingAddressPill(addressDone);
    if (typeof window.setV3Modal === "function") window.setV3Modal(draftDetailModal() || requestCollectModal() || addressDetailModal());
    const errEl = document.getElementById("chat-error-slot");
    if (errEl) errEl.innerHTML = `${errorCard()}${owner.pendingMessage ? `<div role="alert" class="scrap-card p-3 text-sm">上一条消息尚未送达。<button onclick="ownerRetryMessage()" class="pw-btn pw-btn-primary pw-btn-sm" ${owner.busy ? "disabled" : ""}>重试</button></div>` : ""}`;
    scrollChatToBottom();
  }

  submitChat = async function (rawText) {
    const message = String(rawText || "").trim();
    if (!message || owner.busy) return;
    const messageId = owner.pendingMessage?.message === message ? owner.pendingMessage.id : crypto.randomUUID();
    owner.pendingMessage = { id: messageId, message };
    owner.busy = true; owner.error = ""; owner.progress = []; owner.quickOther = false;
    const isNewMsg = !owner.messages.some((item) => item.id === messageId);
    if (isNewMsg) owner.messages.push({ id: messageId, role: "user", text: message });

    // 异步局部增量插入气泡与向右猫爪进度条，杜绝整页重建闪屏
    const thread = document.getElementById("chat-thread");
    if (thread) {
      thread.querySelector("[data-chat-welcome]")?.remove();
      if (isNewMsg) thread.insertAdjacentHTML("beforeend", renderUserBubbleHtml(message));
      if (!thread.querySelector("[data-longcat-loading]")) {
        thread.insertAdjacentHTML("beforeend", renderLongCatLoadingHtml());
      }
      const qr = document.querySelector('[data-testid="quick-replies"]');
      if (qr) qr.remove();
      scrollChatToBottom();
    } else {
      renderCurrentPage(); scrollChatToBottom();
    }

    try {
      const conversationId = await ensureConversation();
      const controller = new AbortController(); let stall = setTimeout(() => controller.abort(), 25000);
      const touch = () => { clearTimeout(stall); stall = setTimeout(() => controller.abort(), 25000); };
      const response = await fetch(`/api/conversations/${pathId(conversationId)}/messages/stream`, { method: "POST", signal: controller.signal, headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify({ messageId, message }) });
      if (!response.ok) { clearTimeout(stall); const data = await response.json().catch(() => null); throw new Error(data?.error?.message || "消息没有送达"); }
      if (!response.body) throw new Error("浏览器无法读取实时回复");
      let buffer = "", done = null;
      const reader = response.body.getReader(), decoder = new TextDecoder();
      const consume = (chunk) => {
        buffer += chunk;
        const parts = buffer.split("\n\n"); buffer = parts.pop() || "";
        for (const part of parts) {
          const line = part.split("\n").find((value) => value.startsWith("data: "));
          if (!line) continue;
          const event = JSON.parse(line.slice(6));
          if (event.type === "error") throw new Error("对话处理没有完成，请重试");
          if (event.type === "status" && event.message && !owner.progress.includes(event.message)) {
            // 仅记录状态，不触发整页重绘，保持猫爪进度条丝滑无闪屏
            owner.progress.push(event.message);
          }
          if (event.type === "done") done = event.response;
        }
      };
      try {
        while (true) { const chunk = await reader.read(); if (chunk.done) break; touch(); consume(decoder.decode(chunk.value, { stream: true })); }
        consume(decoder.decode() + "\n\n");
      } finally { clearTimeout(stall); }
      if (!done) throw new Error("对话没有返回最终结果，请重试");
      owner.messages.push({ id: `assistant:${messageId}`, role: "assistant", text: done.text, replyMode: done.replyMode, card: done.cards });
      owner.cards = [...owner.cards.filter((card) => !done.cards.some((next) => next.kind === card.kind)), ...done.cards];
      owner.pendingMessage = null;
      const data = await api(`/api/conversations/${pathId(conversationId)}`);
      owner.conversation = data.conversation;
      if (Array.isArray(data.messages) && data.messages.length) owner.messages = data.messages;
      owner.cards = cardsFromConversation(owner.conversation, owner.messages);
      owner.quickReplies = done.quickReplies || data.quickReplies || null; owner.quickOther = false;
    } catch (cause) {
      const recovered = await recoverChatResult(message);
      if (recovered) owner.pendingMessage = null;
      else owner.error = cause instanceof Error && cause.name !== "AbortError" ? cause.message : "网络较慢，这条消息的结果没有收到，请点“重试”（不会重复处理）";
    }
    finally {
      owner.busy = false; owner.progress = [];
      syncPublishSectionsAsync();
    }
  };
  sendChatMessage = function () { const input = document.getElementById("chat-input"); if (!input) return; const text = input.value; if (!text.trim()) return; input.value = ""; void submitChat(text); };
  sendQuickPhrase = function (text) { void submitChat(text); };
  window.ownerRetryMessage = () => { if (owner.pendingMessage) void submitChat(owner.pendingMessage.message); };

  renderSitterRecommend = function () {
    const order = activeOrder();
    if (!order || !["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status)) return "";
    const start = order.visitsV13?.[0]?.plannedStart || order.requestParsed?.known?.preferredStart;
    // 资料还没补齐（DRAFT/NEEDS_INFO）时只预览匹配到的服务方，不能选；补齐保存后才能点“选择”
    const previewOnly = ["DRAFT", "NEEDS_INFO"].includes(order.status);
    // 默认“推荐”：服务端已按“专科优先、全能兜底、同类按距离”排好；也可以改按距离或报价
    const candidates = owner.sitterFilter === "recommend" ? [...owner.candidates] : [...owner.candidates].sort((a, b) => owner.sitterFilter === "price" ? a.quoteCents - b.quoteCents : a.distanceM - b.distanceM);
    const cards = candidates.map((candidate) => {
      const selected = order.providerId === candidate.providerId;
      const distance = typeof candidate.distanceM === "number" && Number.isFinite(candidate.distanceM) ? `${(candidate.distanceM / 1000).toFixed(1)} km` : "";
      return `<article class="owner-match-card sitter-card scrap-card ${selected ? "is-selected" : ""}">
        <div class="owner-match-avatar" data-provider="${h(candidate.providerType || '')}" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="7.5" r="3.5"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>
        </div>
        <div class="owner-match-info">
          <h4 class="font-hand">${h(candidate.providerName || "服务方")}</h4>
          <div class="owner-match-tags">
            <span>${h(({ individual: "个人", business: "商家" })[candidate.providerType] || "宠托师")}</span>
            ${candidate.specialty ? `<span data-testid="sitter-badge">${candidate.specialty === "ALL" ? "全能" : "专科"}</span>` : ""}
            ${owner.sitterFilter === "recommend" && candidates[0] === candidate ? '<span data-testid="sitter-recommended">为你推荐</span>' : ""}
          </div>
          <p class="owner-match-quote">${distance ? `<span>${window.petWorldIcon("owner", "owner-address-pin", 15)} ${h(distance)}</span>` : ""}<strong>${h(money(candidate.quoteCents))}</strong></p>
          ${candidate.priceText ? `<p class="owner-match-note">${h(candidate.priceText)}</p>` : ""}
          <details class="owner-match-detail"><summary data-testid="sitter-detail">查看详情</summary><p>${h(candidate.providerName)} · ${h(distance || "暂无距离信息")} · ${h(money(candidate.quoteCents))}</p>${candidate.reason ? `<p class="owner-match-note" data-testid="sitter-reason">${h(candidate.reason)}</p>` : ""}</details>
        </div>
        <button type="button" onclick="selectSitter('${h(candidate.providerId)}')" ${owner.busy || previewOnly || selected ? "disabled" : ""} class="pw-btn pw-btn-primary owner-match-select" data-testid="sitter-select">${selected ? "已选" : previewOnly ? "先补资料" : "选择"}</button>
      </article>`;
    }).join("");
    const filters = [["recommend", "推荐"], ["distance", "距离"], ["price", "报价"]].map(([value, label]) =>
      `<button type="button" aria-pressed="${owner.sitterFilter === value}" onclick="setSitterFilter('${value}')">${label}</button>`
    ).join("");
    return `<section class="owner-match-list" id="owner-sitters">
      <header><h3 class="font-hand">可接单服务方</h3><span>${candidates.length} 位</span></header>
      <div class="owner-match-ticket">${progressArt("blank-ticket")}<strong>${h(petName(order))} · ${h(SERVICE_NAMES[order.serviceType] || "宠物照护")}</strong><span>${h(order.district || "服务区域待确认")}${start ? ` · ${h(date(start))}` : ""}</span></div>
      <p class="owner-match-location">${window.petWorldIcon("owner", "owner-address-pin", 16)} ${order.district ? "按服务区域匹配" : "保存上门地址后匹配"}</p>
      ${previewOnly ? '<p class="owner-match-note" data-testid="sitter-preview-hint">保存照护资料后即可选择。</p>' : ""}
      <div class="owner-match-sort" role="group" aria-label="服务方排序">${filters}</div>
      <div class="owner-match-cards">${cards || emptyCard(previewOnly ? "还没有服务地址，选好地址并保存资料后，会在这里显示可接单的服务方。" : "当前没有符合范围的服务方。请先核对地址和服务区域。")}</div>
    </section>`;
  };
  setSitterFilter = (key) => { owner.sitterFilter = key; renderCurrentPage(); };
  selectSitter = (id) => { const order = activeOrder(); if (!order) return; void act(async () => { await post(`/api/orders/${pathId(order.id)}/select-provider`, { providerId: id }); await loadOrder(order.id); }, "已选择服务方，报价已更新"); };

  const PET_FIELD_LABELS = { name: "名字", species: "种类", color: "毛色", birthApprox: "年龄", personality: "性格", diet: "饮食", taboos: "禁忌", healthNotes: "健康备注", careNotes: "照护提醒" };
  function petDraftCard(card) {
    const fields = record(card.data?.fields);
    const missingPet = (Array.isArray(card.data?.missingFields) ? card.data.missingFields : []).map((key) => PET_FIELD_LABELS[key] || key);
    const label = fields.name || fields.species || "新宠物";
    return `<div class="pt-0.5"><button type="button" onclick="ownerOpenDraftModal('${h(card.data.draftId)}')" class="v2-draft-trigger" data-testid="pet-draft-trigger"><span class="v2-draft-dot"></span><span>宠物档案草稿 · ${h(label)}${missingPet.length ? `（待补 ${missingPet.length} 项）` : "（已就绪）"}</span><span style="color:#C94F35;font-weight:700">详情编辑 ›</span></button></div>`;
  }
  function draftDetailModal() {
    if (!owner.draftModalId) return "";
    const card = owner.cards.find((c) => c.kind === "PET_PROFILE_CONFIRM" && (owner.draftModalId === "__active__" || c.data?.draftId === owner.draftModalId));
    if (!card) return "";
    const fields = record(card.data?.fields);
    const missingPet = (Array.isArray(card.data?.missingFields) ? card.data.missingFields : []).map((key) => PET_FIELD_LABELS[key] || key);
    const blocked = !fields.species;
    const details = Object.entries(fields).map(([key, value]) => `<p class="text-sm text-[#5A4638]"><strong>${h(PET_FIELD_LABELS[key] || key)}：</strong>${h(value)}</p>`).join("");
    return `<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseDraftModal()">
      <div class="v3-modal-card owner-chat-modal" role="dialog" aria-modal="true" aria-label="宠物档案草稿详情">
        <div class="v2-modal-head">
          <h3 class="v2-modal-title">宠物档案草稿</h3>
          <button type="button" class="v2-modal-close" onclick="ownerCloseDraftModal()">关闭</button>
        </div>
        <div class="space-y-1.5 bg-[#FCF8F2] border border-[#EADFCE] rounded-xl p-3">${details || '<p class="text-sm text-[#9A8578]">暂无字段</p>'}</div>
        ${missingPet.length ? `<p class="text-xs text-[#B5442E] mt-2" data-testid="pet-card-missing">还缺：${h(missingPet.join("、"))}（可直接在下方补充，或关闭后继续跟小栖说）</p>` : ""}
        <form id="owner-draft-supplement-form" onsubmit="ownerQuickSupplementDraft(event)" class="pw-draft-sup mt-3" data-testid="draft-supplement-form">
          <div class="pw-draft-sup-head"><span>说明</span><span>内容</span></div>
          <div id="owner-draft-sup-rows" class="pw-draft-sup-rows">${draftSupplementRowsHtml()}</div>
          <div class="pw-draft-sup-actions">
            <button type="button" class="pw-text-action" onclick="ownerAddDraftSupplementRow()">＋ 新增一行</button>
            <button type="submit" class="v2-btn-outline px-3 text-xs">给小栖补充</button>
          </div>
        </form>
        <p class="text-xs text-[#9A8578] mt-2">说明可写性格、禁忌、健康备注，或自定义如「常用医院」。请核对原话；点击确认后才会保存档案。${fields.name ? "" : "名字可以不填，会先按毛色和种类称呼它。"}</p>
        <button type="button" onclick="ownerConfirmPet('${h(card.data.draftId)}', ${Number(card.data.revision)})" ${owner.busy || blocked ? "disabled" : ""} class="v2-btn-solid w-full mt-3" ${blocked ? 'data-testid="pet-confirm-blocked" style="opacity:.55"' : ""}>${blocked ? "先告诉小栖它是什么动物" : "确认并保存这只宠物"}</button>
      </div>
    </div>`;
  }
  const DRAFT_LABEL_TO_FIELD = {
    名字: "name", 名称: "name", 种类: "species", 物种: "species", 毛色: "color", 颜色: "color",
    年龄: "birthApprox", 出生: "birthApprox", 性格: "personality", 饮食: "diet",
    禁忌: "taboos", 饮食禁忌: "taboos", 健康备注: "healthNotes", 健康: "healthNotes",
    照护提醒: "careNotes", 注意事项: "careNotes", 提醒: "careNotes",
  };
  function ensureDraftSupplementRows() {
    if (!Array.isArray(owner.draftSupplementRows) || !owner.draftSupplementRows.length) {
      owner.draftSupplementRows = [{ label: "", value: "" }];
    }
  }
  function draftSupplementRowsHtml() {
    ensureDraftSupplementRows();
    return owner.draftSupplementRows.map((row, index) => `
      <div class="pw-draft-sup-row" data-row="${index}">
        <input name="label" value="${h(row.label || "")}" placeholder="如：性格 / 常用医院" autocomplete="off" oninput="ownerDraftSupplementEdit(${index},'label',this.value)">
        <input name="value" value="${h(row.value || "")}" placeholder="对应内容" autocomplete="off" oninput="ownerDraftSupplementEdit(${index},'value',this.value)">
        ${owner.draftSupplementRows.length > 1 ? `<button type="button" class="pw-text-action" aria-label="删除这一行" onclick="ownerRemoveDraftSupplementRow(${index})">删</button>` : `<span></span>`}
      </div>`).join("");
  }
  window.ownerDraftSupplementEdit = (index, key, value) => {
    ensureDraftSupplementRows();
    if (!owner.draftSupplementRows[index]) return;
    owner.draftSupplementRows[index][key] = String(value ?? "");
  };
  window.ownerAddDraftSupplementRow = () => {
    ensureDraftSupplementRows();
    owner.draftSupplementRows.push({ label: "", value: "" });
    const box = document.getElementById("owner-draft-sup-rows");
    if (box) box.innerHTML = draftSupplementRowsHtml();
    else renderCurrentPage();
  };
  window.ownerRemoveDraftSupplementRow = (index) => {
    ensureDraftSupplementRows();
    if (owner.draftSupplementRows.length <= 1) return;
    owner.draftSupplementRows.splice(index, 1);
    const box = document.getElementById("owner-draft-sup-rows");
    if (box) box.innerHTML = draftSupplementRowsHtml();
    else renderCurrentPage();
  };
  window.ownerQuickSupplementDraft = (event) => {
    event.preventDefault();
    ensureDraftSupplementRows();
    const rows = owner.draftSupplementRows
      .map((row) => ({ label: String(row.label || "").trim(), value: String(row.value || "").trim() }))
      .filter((row) => row.label && row.value);
    if (!rows.length) return;
    const parts = rows.map((row) => {
      const field = DRAFT_LABEL_TO_FIELD[row.label];
      if (field) return `${row.label}是${row.value}`;
      return `自定义说明「${row.label}」：${row.value}`;
    });
    const text = `请补充到档案草稿：${parts.join("；")}`;
    owner.draftModalId = "";
    owner.draftSupplementRows = [{ label: "", value: "" }];
    void submitChat(text);
  };
  function requestCollectFields() {
    const missing = owner.conversation?.requestDraft?.missingRequired || [];
    return missing.filter((field) => field !== "serviceAddressRef" && field !== "foodLocationRef");
  }
  function requestCollectModal() {
    if (!owner.requestCollectOpen) return "";
    const fields = requestCollectFields();
    const known = record(owner.conversation?.requestDraft?.known);
    const pets = owner.pets || [];
    const fieldHtml = (fields.length ? fields : ["preferredStart", "durationMinutes", "budgetCents"]).map((field) => {
      if (field === "preferredStart") {
        return `<label class="pw-form-field"><span>开始时间</span><input type="datetime-local" name="preferredStart" value="" class="pw-form-control"></label>
          <div class="pw-chip-row">${[["明天上午9点", "明天上午9点开始"], ["明天下午2点", "明天下午2点开始"], ["明天晚上7点", "明天晚上7点开始"]].map(([label, value]) => `<button type="button" class="pw-chip" onclick="ownerFillCollectChip('preferredStartText','${h(value)}')">${h(label)}</button>`).join("")}<input type="hidden" name="preferredStartText" value=""></div>`;
      }
      if (field === "durationMinutes") {
        return `<label class="pw-form-field"><span>服务时长（分钟）</span><input type="number" min="15" name="durationMinutes" value="${known.durationMinutes || ""}" inputmode="numeric" class="pw-form-control" placeholder="如 60"></label>
          <div class="pw-chip-row">${[30, 60, 120].map((m) => `<button type="button" class="pw-chip" onclick="ownerFillCollectChip('durationMinutes','${m}')">${m >= 60 ? `${m / 60}小时` : `${m}分钟`}</button>`).join("")}</div>`;
      }
      if (field === "budgetCents") {
        return `<label class="pw-form-field"><span>预算（元）</span><input type="number" min="1" name="budgetYuan" value="${typeof known.budgetCents === "number" ? known.budgetCents / 100 : ""}" inputmode="numeric" class="pw-form-control" placeholder="如 80"></label>
          <div class="pw-chip-row">${[50, 80, 100, 150].map((y) => `<button type="button" class="pw-chip" onclick="ownerFillCollectChip('budgetYuan','${y}')">${y}元</button>`).join("")}</div>`;
      }
      if (field === "petId") {
        return `<label class="pw-form-field"><span>照护宠物</span><select name="petId" class="pw-form-control"><option value="">请选择</option>${pets.map((pet) => `<option value="${h(pet.id)}">${h(pet.name)}</option>`).join("")}</select></label>`;
      }
      if (field === "serviceType") {
        return `<label class="pw-form-field"><span>服务类型</span><select name="serviceType" class="pw-form-control"><option value="">请选择</option>
          <option value="上门喂养照护">上门喂养照护</option><option value="洗护美容">洗护美容</option>
          <option value="日常护理与观察">日常护理与观察</option><option value="遛宠物">遛宠物</option>
          <option value="就医陪诊接送">就医陪诊接送</option></select></label>`;
      }
      return `<label class="pw-form-field"><span>${h(missingLabels[field] || field)}</span><input name="${h(field)}" class="pw-form-control" placeholder="请填写"></label>`;
    }).join("");
    return `<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseRequestCollect()">
      <div class="v3-modal-card owner-chat-modal" role="dialog" aria-modal="true" aria-label="一次补齐需求信息">
        <div class="v2-modal-head">
          <h3 class="v2-modal-title">一次补齐需求信息</h3>
          <button type="button" class="v2-modal-close" onclick="ownerCloseRequestCollect()">关闭</button>
        </div>
        <p class="text-xs text-[#9A8578] mb-2">把还缺的项填在这里，一次发给小栖；地址请用下方地址入口单独选择。</p>
        <form id="owner-request-collect-form" onsubmit="ownerSubmitRequestCollect(event)" class="pw-form-stack">${fieldHtml}
          <button type="submit" class="v2-btn-solid w-full mt-2" ${owner.busy ? "disabled" : ""}>提交给小栖</button>
        </form>
        ${owner.conversation?.requestDraft?.missingRequired?.includes("serviceAddressRef") ? `<button type="button" class="pw-text-action mt-2" onclick="ownerCloseRequestCollect();ownerOpenAddressModal()">去设置服务地址 ›</button>` : ""}
      </div>
    </div>`;
  }
  window.ownerOpenRequestCollect = () => { owner.requestCollectOpen = true; renderCurrentPage(); };
  window.ownerCloseRequestCollect = () => { owner.requestCollectOpen = false; renderCurrentPage(); };
  window.ownerFillCollectChip = (name, value) => {
    const form = document.getElementById("owner-request-collect-form");
    if (!form) return;
    const el = form.querySelector(`[name="${name}"]`);
    if (el) el.value = value;
  };
  window.ownerSubmitRequestCollect = (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parts = [];
    const startText = String(form.get("preferredStartText") || "").trim();
    const startLocal = String(form.get("preferredStart") || "").trim();
    if (startText) parts.push(startText);
    else if (startLocal) {
      const at = new Date(startLocal);
      if (!Number.isNaN(at.getTime())) parts.push(`${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}开始`);
    }
    const duration = String(form.get("durationMinutes") || "").trim();
    if (duration) parts.push(`服务${duration}分钟`);
    const budgetYuan = String(form.get("budgetYuan") || "").trim();
    if (budgetYuan) parts.push(`预算${budgetYuan}元`);
    const petId = String(form.get("petId") || "").trim();
    if (petId) {
      const pet = owner.pets.find((item) => item.id === petId);
      if (pet) parts.push(`给${pet.name}`);
    }
    const serviceType = String(form.get("serviceType") || "").trim();
    if (serviceType) parts.push(`我想要${serviceType}`);
    for (const [key, value] of form.entries()) {
      if (["preferredStart", "preferredStartText", "durationMinutes", "budgetYuan", "petId", "serviceType"].includes(key)) continue;
      const text = String(value || "").trim();
      if (text) parts.push(`${missingLabels[key] || key}${text}`);
    }
    if (!parts.length) return;
    owner.requestCollectOpen = false;
    void submitChat(parts.join("，"));
  };
  function requestDraftCard(card) {
    const known = record(card.data?.known);
    const lines = [
      ["服务类型", SERVICE_NAMES[known.serviceType] || known.serviceType, "owner-care-agreement"],
      ["照护对象", Array.isArray(known.petIds) && known.petIds.length ? `${known.petIds.map((id) => owner.pets.find((pet) => pet.id === id)?.name || "宠物").join("、")}（共 ${known.petIds.length} 只）` : "", "owner-pet-cat"],
      ["开始时间", known.preferredStart ? date(known.preferredStart) : "", "owner-order-receipt"],
      ["结束时间", known.preferredEnd ? date(known.preferredEnd) : "", "owner-order-receipt"],
      ["服务区域", known.district, "owner-address-pin"],
      ["预算", typeof known.budgetCents === "number" ? money(known.budgetCents) : "", "owner-quote-tag"],
    ].filter(([, value]) => value).map(([label, value, icon]) =>
      `<div><dt>${window.petWorldIcon("owner", icon, 19)}${h(label)}</dt><dd>${h(value)}</dd></div>`
    ).join("");
    const missing = card.data?.missingRequired || [];
    const coreMissing = missing.filter((field) => field !== "serviceAddressRef" && field !== "foodLocationRef");
    return `<section class="scrap-card owner-demand-ticket">
      <div class="owner-demand-clip" aria-hidden="true">${window.petWorldIcon("owner", "owner-pet-cat", 24)}</div>
      <h3 class="font-hand">照护方案 · 需求草稿</h3>
      ${lines ? `<dl class="owner-demand-facts">${lines}</dl>` : '<p class="text-sm">请先描述这次照护。</p>'}
      ${owner.conversation?.context?.serviceAddressRef ? addressSelector(true) : ""}
      ${missing.length ? `<p class="owner-demand-missing">待补充：${h(missing.map((field) => missingLabels[field] || "其他待确认信息").join("、"))}</p>` : ""}
      <p class="owner-demand-note">价格与协议由双方另行确认</p>
      <div class="owner-demand-actions">
        ${coreMissing.length ? `<button type="button" onclick="ownerOpenRequestCollect()" class="v2-btn-outline px-3 text-sm" data-testid="open-request-collect">一次补齐 ›</button>` : ""}
        <button onclick="submitDemandToAgreement()" ${owner.busy || coreMissing.length ? "disabled" : ""} class="v2-btn-solid px-4 text-sm disabled:opacity-50" data-testid="create-order">确认需求并建单</button>
      </div>
    </section>`;
  }
  function addressSelector(inDraft = false) {
    const selected = owner.conversation?.context?.serviceAddressRef;
    const picked = owner.addresses.find((a) => selected === `address:${a.id}`);
    const labelText = picked ? `${picked.label || "已选"} · ${picked.district || picked.city}` : "服务地址 · 未设置";
    if (inDraft) {
      const label = picked ? labelText : selected?.startsWith("preset:") ? selected.slice(7) : "请重新选择地址";
      return `<button type="button" class="owner-draft-address" onclick="ownerOpenAddressModal()" data-testid="draft-address" ${owner.busy ? "disabled" : ""}>${window.petWorldIcon("owner", "owner-address-pin", 18)}<span>${h(label)}</span><strong>更换 ›</strong></button>`;
    }
    return `<button type="button" onclick="ownerOpenAddressModal()" class="v2-mini-addr-pill" data-testid="mini-address-pill"><svg class="v2-ico v2-ico-sm" style="color:#E8674A" viewBox="0 0 24 24"><path d="M12 21s-6-5.2-6-10a6 6 0 1112 0c0 4.8-6 10-6 10z"/><circle cx="12" cy="11" r="2"/></svg><span>${h(labelText)}</span><span style="color:#C94F35;font-weight:700">${picked ? "更换 ›" : "设置 ›"}</span></button>`;
  }
  function addressDetailModal() {
    if (!owner.addressModalOpen && !owner.pendingLocation) return "";
    const selected = owner.conversation?.context?.serviceAddressRef;
    const options = owner.addresses.map((address) => `<option value="${h(address.id)}" ${selected === `address:${address.id}` ? "selected" : ""}>${h(address.label)} · ${address.country && address.country !== "中国" ? h(address.country) : ""}${h(address.city)}${address.district && address.district !== address.city ? h(address.district) : ""}${h(address.detail)}</option>`).join("");
    return `<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseAddressModal()">
      <div class="v3-modal-card owner-chat-modal" role="dialog" aria-modal="true" aria-label="本次服务地址">
        <div class="v2-modal-head">
          <h3 class="v2-modal-title">本次服务地址</h3>
          <button type="button" class="v2-modal-close" onclick="ownerCloseAddressModal()">关闭</button>
        </div>
        ${owner.error ? `<div role="alert" class="rounded-xl border border-[#E8674A]/40 bg-[#FFF4EC] p-2.5 mb-2 text-xs text-[#B5442E]">${h(owner.error)}</div>` : ""}
        <p class="text-xs text-[#9A8578] mb-2">地址单独保存，不进入模型对话。</p>
        ${owner.addresses.length ? `<div class="owner-chat-address-pick"><select id="owner-address" aria-label="选择服务地址"><option value="">请选择已保存地址</option>${options}</select><button type="button" onclick="ownerChooseAddress()" class="v2-btn-solid px-4">使用</button></div>` : `<p class="text-sm text-[#7F6C5D] mb-2">还没有保存服务地址。</p>`}
        <details class="mt-2 text-sm" ${owner.pendingLocation || !owner.addresses.length ? "open" : ""}><summary class="text-[#E8674A] cursor-pointer font-semibold">新增常用地址</summary><form id="owner-address-form" onsubmit="ownerCreateAddress(event)" class="v2-field-stack mt-2">${owner.pendingLocation ? `<input type="hidden" name="latitude" value="${h(owner.pendingLocation.latitude)}"><input type="hidden" name="longitude" value="${h(owner.pendingLocation.longitude)}"><p class="text-xs text-[#4F7F4A]">已取得定位坐标，请确认下面的国家、城市后保存。</p>` : ""}<select name="label" aria-label="地址标签"><option>家</option><option>公司</option><option>其他</option></select><div id="owner-region-fields" class="space-y-2">${regionFields(owner.addressForm)}</div><textarea name="detail" aria-label="详细地址" minlength="5" required rows="2" placeholder="街道、楼栋、门牌号"></textarea><button type="submit" class="v2-btn-solid w-full">保存地址</button></form></details>
        <div class="flex gap-2 mt-3"><button type="button" onclick="ownerUseCurrentLocation()" class="v2-btn-outline flex-1 text-xs">使用当前位置</button><a href="/addresses?conversationId=${pathId(owner.conversation?.conversationId)}" class="v2-btn-outline flex-1 text-xs text-center">管理常用地址 ›</a></div>
      </div>
    </div>`;
  }

  /** 会话里最终只留四样：对话、AI 的照护规划、进度卡片（点开看进度详情）、结果摘要。草稿卡、地址卡确认后都不再出现。 */
  function planPets(order) {
    const plan = order.contractReview?.current?.plan || record(order.contracts?.[0]?.content);
    if (Array.isArray(plan.pets) && plan.pets.length) return plan.pets;
    const profile = record(order.pet?.profile);
    const labels = [["color", "毛色"], ["personality", "性格"], ["diet", "饮食"], ["taboos", "禁忌"], ["healthNotes", "健康"], ["careNotes", "照护提醒"]];
    return [{ petId: order.pet?.id, name: order.pet?.name || "毛孩子", species: order.pet?.species, details: labels.filter(([key]) => typeof profile[key] === "string" && profile[key]).map(([key, label]) => `${label}：${profile[key]}`) }];
  }
  function orderChatCards(order) {
    if (!order) return "";
    const review = order.contractReview || {}, plan = review.current?.plan || record(order.contracts?.[0]?.content);
    const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
    const pets = planPets(order);
    const titles = tasks.filter((task) => task.code !== "CHECKIN" && task.code !== "CHECKOUT").map((task) => task.title);
    const renderOrderLink = (page, icon, title, summary, note, testId) => `<section class="owner-chat-order-card" data-testid="${testId}">
      <span class="owner-chat-order-mark" aria-hidden="true">${window.petWorldIcon("owner", icon, 23, true)}</span>
      <div>
        <h3 class="font-hand"><button type="button" onclick="ownerOpenChatOrder('${h(order.id)}','${page}')">${title}</button></h3>
        <p>${summary}</p>${note ? `<p class="owner-chat-order-note">${note}</p>` : ""}
      </div>
      <span class="owner-chat-order-arrow" aria-hidden="true">›</span>
    </section>`;
    const petNames = h(pets.map((pet) => pet.name).join("、"));
    const planCard = renderOrderLink("agreement", "owner-care-agreement",
      `照护规划${review.current?.version ? ` v${h(review.current.version)}` : ""}`,
      `${petNames} · ${titles.length} 项任务${titles.length ? `：${h(titles.slice(0, 4).join("、"))}${titles.length > 4 ? "…" : ""}` : "（生成中）"}`,
      `${review.providerConfirmed ? "双方已确认" : "双方确认前仅是草案"} · 宠物档案与服务地址已并入规划`, "chat-plan-card");
    const started = !["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(order.status);
    const status = h(ownerStatusLabel(order));
    const progressCard = started ? renderOrderLink("progress", "owner-order-receipt", `进度 · ${status}`, "查看任务线与每项任务的进展", "", "chat-progress-card") : "";
    const done = ["ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"].includes(order.status);
    const visitTasks = (Array.isArray(order.visitsV13) ? order.visitsV13 : []).flatMap((visit) => visit.tasks || []);
    const submitted = visitTasks.filter((task) => task.submittedAt).length;
    const resultCard = done ? renderOrderLink("report", "owner-report-doc", "结果摘要",
      `${petNames} · 已提交 ${submitted}/${visitTasks.length} 项任务${typeof order.priceCents === "number" ? ` · 服务费 ${h(money(order.priceCents))}` : ""} · ${status}`, "查看本单存档报告", "chat-result-card") : "";
    return planCard + progressCard + resultCard;
  }
  renderPublishPage = function () {
    if (owner.loading) return loadingCard("正在打开对话");
    const cards = owner.cards.map(renderChatCard).join("");
    const order = chatOrder();
    const addressDone = Boolean(order || owner.conversation?.context?.serviceAddressRef);
    setTimeout(() => {
      syncFloatingAddressPill(addressDone);
      if (typeof window.setV3Modal === "function") window.setV3Modal(draftDetailModal() || requestCollectModal() || addressDetailModal());
    }, 0);
    return `<div class="v2-publish-wrap owner-chat-page">
      <header class="owner-chat-cover">
        ${ownerChatArt("0 0 402 214", "owner-chat-branches")}
        <span class="owner-chat-illustration" aria-hidden="true"></span>
        <div class="owner-chat-heading">
          <p>小栖 · 照护管家</p>
          <h1 class="font-hand">跟小栖说一声</h1>
        </div>
        <div class="owner-chat-cover-actions">
          <button type="button" aria-label="查看历史会话" onclick="openHistory()">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8a9 9 0 1 1-.5 7M4 4v4h4m4-1v5l3 2"/></svg>历史
          </button>
          <button type="button" class="owner-chat-new" aria-label="新建照护对话" onclick="ownerStartNewChat()" ${owner.busy ? "disabled" : ""}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19h8M16 4l4 4-11 11-5 1 1-5zM14 6l4 4"/></svg>新建
          </button>
        </div>
      </header>
      <div id="chat-error-slot">${errorCard()}${owner.pendingMessage ? `<div role="alert" class="scrap-card p-3 text-sm">上一条消息尚未送达。<button onclick="ownerRetryMessage()" class="pw-btn pw-btn-primary pw-btn-sm" ${owner.busy ? "disabled" : ""}>重试</button></div>` : ""}</div>
      <div id="chat-thread" class="space-y-3 pt-1 flex flex-col">${renderChatMessages()}${owner.busy ? renderLongCatLoadingHtml() : ""}</div>
      <div id="chat-aux-region" class="space-y-2.5">${quickReplyBlock()}${cards}${orderChatCards(order)}</div>
    </div>`;
  };
  window.ownerConfirmPet = (draftId, revision) => { const conversationId = owner.conversation?.conversationId; if (!conversationId) return; owner.draftModalId = ""; void act(async () => { await post(`/api/conversations/${pathId(conversationId)}/confirm-pet`, { draftId, draftRevision: revision }); }, "宠物档案已保存"); };
  window.ownerChooseAddress = () => {
    const conversationId = owner.conversation?.conversationId, addressId = document.getElementById("owner-address")?.value;
    if (!conversationId || !addressId) { owner.error = "请先选择已保存地址"; renderCurrentPage(); return; }
    window.ownerPickAddress(addressId);
  };
  // 浏览器定位用来找到最近的已收录地点（区/城市/国家）；坐标只保存在你自己的这条地址里，用于匹配附近的宠托师，不发给对话模型。手机需要 HTTPS，电脑用 localhost 打开。
  const CURRENT_LOCATION_DETAIL = "当前位置（浏览器定位）";
  window.ownerUseCurrentLocation = () => {
    const conversationId = owner.conversation?.conversationId;
    if (!conversationId) { owner.error = "请先与小栖对话，形成需求草稿"; renderCurrentPage(); return; }
    // http://局域网IP 不是安全上下文：浏览器直接拒绝定位，授权框也不会弹，要说清楚原因
    if (!window.isSecureContext) { owner.error = "当前是 http 局域网地址，浏览器不允许定位（不是权限没开，授权框也不会弹）。请用手机 Chrome 打开 chrome://flags，把本页地址加入“Insecure origins treated as secure”并重启，或改用 HTTPS；也可以先手动新增地址。"; renderCurrentPage(); return; }
    if (!navigator.geolocation) { owner.error = "当前浏览器不支持定位，请手动新增地址"; renderCurrentPage(); return; }
    navigator.geolocation.getCurrentPosition((position) => {
      const latitude = Number(position.coords.latitude.toFixed(5)), longitude = Number(position.coords.longitude.toFixed(5));
      const place = window.PetWorldDistricts.nearest(latitude, longitude);
      if (!place) { owner.error = "没有取得有效的定位，请手动选择地区"; renderCurrentPage(); return; }
      if (place.precision === "COUNTRY") {
        // 附近没有已收录的城市：保留坐标，让用户确认国家和城市后保存
        owner.pendingLocation = { latitude, longitude };
        owner.addressForm = { country: place.country, province: "", city: "", district: "" };
        owner.error = "定位在「" + place.country + "」附近，但没有收录具体城市。已取得坐标，请在下方确认国家并填写城市后保存。";
        renderCurrentPage(); return;
      }
      owner.addressModalOpen = false;
      void act(async () => {
        const district = place.district || place.city;
        let saved = owner.addresses.find((item) => item.detail === CURRENT_LOCATION_DETAIL && item.city === place.city && item.district === district && item.locationSource === "DEVICE");
        if (!saved) saved = (await post("/api/addresses", { label: "其他", country: place.country, province: place.province, city: place.city, district, detail: CURRENT_LOCATION_DETAIL, isDefault: false, latitude, longitude, locationSource: "DEVICE" })).address;
        if (!owner.addresses.some(item => item.id === saved.id)) owner.addresses.push(saved);
        await applyServiceAddress(conversationId, saved.id);
      });
    }, (failure) => {
      owner.error = failure.code === failure.PERMISSION_DENIED ? "没有获得定位权限，请在浏览器里允许定位，或手动新增地址" : "没有取得定位（手机需 HTTPS，电脑请用 localhost 打开），请手动新增地址";
      renderCurrentPage();
    }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 });
  };
  // 地址地区：国家 → 省 → 市 → 区。中国用下拉（北京有区列表），其他国家填写州/城市/区。数据见 /regions.json
  owner.addressForm = { country: "中国", province: "北京市", city: "北京市", district: "海淀区" };
  const OTHER_CITY = "其他城市（手动填写）";
  const field = "w-full rounded-lg border p-2";
  function regionFields(v) {
    const D = window.PetWorldDistricts;
    const countrySelect = `<select name="country" aria-label="国家或地区" onchange="ownerRegionChange()" class="${field}">${D.countryOptions(v.country)}</select>`;
    if (v.country && v.country !== "中国") {
      return `${countrySelect}<input name="province" aria-label="州或省（可选）" placeholder="州/省（可选）" value="${h(v.province || "")}" class="${field}"><input name="city" aria-label="城市" required placeholder="城市" value="${h(v.city || "")}" class="${field}"><input name="district" aria-label="区或街区（可选）" placeholder="区/街区（可选，不填则按城市）" value="${h(v.district || "")}" class="${field}">`;
    }
    const customCity = v.city === OTHER_CITY;
    const districtField = !customCity && D.hasDistrictList(v.province, v.city)
      ? `<select name="district" aria-label="服务区域" class="${field}">${D.districtOptions(v.province, v.city, v.district)}</select>`
      : `<input name="district" aria-label="区或县（可选）" placeholder="区/县（可选，不填则按城市）" value="${h(v.district || "")}" class="${field}">`;
    return `${countrySelect}<select name="province" aria-label="省份" onchange="ownerRegionChange()" class="${field}">${D.provinceOptions(v.province)}</select><select name="city" aria-label="城市" onchange="ownerRegionChange()" class="${field}">${D.cityOptions(v.province, v.city)}</select>${customCity ? `<input name="cityText" aria-label="城市名称" required placeholder="城市名称" value="${h(v.cityText || "")}" class="${field}">` : ""}${districtField}`;
  }
  window.ownerRegionChange = () => {
    const form = document.getElementById("owner-address-form"), box = document.getElementById("owner-region-fields");
    if (!form || !box) return;
    const D = window.PetWorldDistricts, data = new FormData(form);
    const next = { country: String(data.get("country") || "中国"), province: String(data.get("province") || ""), city: String(data.get("city") || ""), district: String(data.get("district") || "") };
    if (next.country === "中国") {
      if (!next.province) next.province = "北京市";
      const cities = (D.cityOptions(next.province, "").match(/value="([^"]*)"/g) || []).map((item) => item.slice(7, -1));
      if (!cities.includes(next.city)) { next.city = cities[0] || ""; next.district = next.city === "北京市" ? "海淀区" : ""; }
    }
    owner.addressForm = next;
    box.innerHTML = regionFields(next);
  };
  window.ownerCreateAddress = (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const country = String(form.get("country") || "中国");
    const cityRaw = String(form.get("city") || "").trim(), cityText = String(form.get("cityText") || "").trim();
    const city = cityRaw === OTHER_CITY ? cityText : cityRaw;
    const detail = String(form.get("detail") || "").trim();
    const district = String(form.get("district") || "").trim();
    const province = String(form.get("province") || "").trim();
    if (country === "中国" && !province) { owner.error = "【空】请选择省份。"; renderCurrentPage(); return; }
    if (!city) { owner.error = cityRaw === OTHER_CITY ? "【空】请填写城市名称。" : "【空】请选择或填写城市。"; renderCurrentPage(); return; }
    if (!detail) { owner.error = "【空】请填写详细地址（街道、楼栋、门牌）。"; renderCurrentPage(); return; }
    if (detail.length < 5) { owner.error = "【格式】详细地址至少 5 个字。"; renderCurrentPage(); return; }
    const input = { label: String(form.get("label") || "家"), country, city, district: district || city, detail, isDefault: owner.addresses.length === 0 };
    if (province) input.province = province;
    if (form.get("latitude") && form.get("longitude")) { input.latitude = Number(form.get("latitude")); input.longitude = Number(form.get("longitude")); input.locationSource = "DEVICE"; }
    owner.pendingLocation = null;
    void act(async () => { await post("/api/addresses", input); });
  };
  fillDraftRemark = () => { owner.error = "特殊照护要求请直接在对话中说明；门锁密码请勿发送给模型。"; renderCurrentPage(); };
  submitDemandToAgreement = function () {
    const conversationId = owner.conversation?.conversationId;
    if (!conversationId) { owner.error = "请先与小栖对话，形成需求草稿"; renderCurrentPage(); return; }
    void act(async () => {
      const known = record(owner.conversation?.requestDraft?.known);
      owner.progress = [];
      // 建单 + AI 规划要几秒到十几秒：实时显示进行到哪一步
      const response = await fetch("/api/orders/from-conversation/stream", { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify({ conversationId, ...(typeof known.petId === "string" ? { petId: known.petId } : {}) }) });
      if (!response.ok || !response.body) { const data = await response.json().catch(() => null); throw new Error(data?.error?.message || "需求还不能建单"); }
      let buffer = "", result = null;
      const reader = response.body.getReader(), decoder = new TextDecoder();
      const consume = (chunk) => {
        buffer += chunk; const parts = buffer.split("\n\n"); buffer = parts.pop() || "";
        for (const part of parts) {
          const line = part.split("\n").find((value) => value.startsWith("data: ")); if (!line) continue;
          const event = JSON.parse(line.slice(6));
          if (event.type === "error") throw new Error(event.message || "需求还不能建单");
          if (event.type === "status" && event.message && !owner.progress.includes(event.message)) { owner.progress.push(event.message); renderCurrentPage(); }
          if (event.type === "done") result = event.data;
        }
      };
      while (true) { const chunk = await reader.read(); if (chunk.done) break; consume(decoder.decode(chunk.value, { stream: true })); }
      consume(decoder.decode() + "\n\n");
      if (!result) throw new Error("需求还不能建单");
      owner.selectedOrderId = result.order.id;
      if (result.order.status === "PLAN_REVIEW") { owner.progress.push("正在整理照护协议和任务清单"); renderCurrentPage(); await post(`/api/orders/${pathId(result.order.id)}/contract`, { action: "draft" }); }
      owner.progress = [];
      navigateTo("agreement");
    }, "已建单，请在协议页补充资料并选服务方");
  };

  const SOURCE_KIND = { pet_profile: "宠物档案", request: "本次需求", owner_message: "主人原话", provider_offer: "服务方报价", service_history: "服务历史", general_guidance: "通用指引" };
  const SOURCE_FIELD = { personality: "性格", diet: "饮食", taboos: "禁忌", careNotes: "照护提醒", feedingAmountG: "喂食量", foodBrand: "食物品牌", specialRequirements: "特殊要求", healthNotes: "健康备注" };
  /** 把一条来源翻成“来源：宠物档案·性格「怕生」”。通用指引不算个性化来源，不展示。 */
  const sourceLines = (sources) => (Array.isArray(sources) ? sources : []).filter((item) => item && item.kind !== "general_guidance")
    .map((item) => `${SOURCE_KIND[item.kind] || item.kind}${item.field ? `·${SOURCE_FIELD[item.field] || item.field}` : ""}${item.text ? `「${String(item.text).slice(0, 24)}」` : ""}`);
  const sourceNote = (sources) => { const lines = sourceLines(sources); return lines.length ? `<p class="text-sm text-[#4F7F4A]" data-source>来源：${h(lines.join("；"))}</p>` : ""; };
  /** 时间、时长、预算、服务区域：聊天里没问到或还想改时，在这里直接填。 */
  const chipRow = (name, values, labelOf = (value) => value) => `<div class="pw-chip-row" data-testid="chips-${name}">${values.map((value) => `<button type="button" onclick="ownerFill('${name}', '${h(String(value).replace(/'/g, "\\'"))}')" class="pw-chip">${h(labelOf(value))}</button>`).join("")}</div>`;
  /** 点选常用值填进表单项（可再手改）。时间类的值是 datetime-local 格式，时长是分钟数。 */
  window.ownerFill = (name, value) => {
    const field = document.querySelector(`#owner-details-form [name="${name}"]`);
    if (!field) return;
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true })); field.dispatchEvent(new Event("change", { bubbles: true }));
    field.classList.add("ring-2", "ring-[#E8674A]/40"); setTimeout(() => field.classList.remove("ring-2", "ring-[#E8674A]/40"), 900);
  };
  const dayAt = (offsetDays, hour) => { const at = new Date(); at.setDate(at.getDate() + offsetDays); at.setHours(hour, 0, 0, 0); return toLocalInput(at.toISOString()); };
  function scheduleFields(order, details) {
    const known = record(order.requestParsed?.known);
    const startIso = details.preferredStart || known.preferredStart;
    const endIso = details.preferredEnd || known.preferredEnd;
    const minutes = startIso && endIso ? Math.round((new Date(endIso) - new Date(startIso)) / 60000) : Number(details.durationMinutes || known.durationMinutes || 60);
    const budget = details.budgetCents ?? known.budgetCents;
    const durations = [30, 45, 60, 90, 120, 180];
    const options = [...new Set([...durations, minutes > 0 ? minutes : 60])].sort((a, b) => a - b);
    const walking = order.serviceType === "DOG_WALKING";
    const times = [[1, walking ? 8 : 9], [1, walking ? 17 : 14], [1, 19]].map(([day, hour]) => dayAt(day, hour));
    const timeLabel = (value) => { const [, clock] = value.split("T"); const hour = Number(clock.slice(0, 2)); return `明天${hour < 9 ? "早上" : hour < 12 ? "上午" : hour < 18 ? "下午" : "晚上"}${hour > 12 ? hour - 12 : hour}点`; };
    const districts = [...new Set([order.district, details.district, ...owner.addresses.map((address) => address.district)].filter(Boolean))].slice(0, 4);
    return `<label class="pw-form-field"><span>开始时间</span><input type="datetime-local" name="startLocal" value="${h(toLocalInput(startIso))}" class="pw-form-control"></label>${chipRow("startLocal", times, timeLabel)}`
      + `<label class="pw-form-field"><span>服务时长</span><select name="durationMin" class="pw-form-control">${options.map((value) => `<option value="${value}" ${value === (minutes > 0 ? minutes : 60) ? "selected" : ""}>${value >= 60 && value % 60 === 0 ? `${value / 60} 小时` : `${value} 分钟`}</option>`).join("")}</select></label>${chipRow("durationMin", [30, 60, 120], (value) => (value >= 60 ? `${value / 60}小时` : `${value}分钟`))}`
      + `<label class="pw-form-field"><span>预算（元）</span><input type="number" name="budgetYuan" min="1" inputmode="numeric" value="${typeof budget === "number" ? h(budget / 100) : ""}" class="pw-form-control"></label>${chipRow("budgetYuan", [50, 80, 100, 150], (value) => `${value}元`)}`
      + `<label class="pw-form-field"><span>服务区域（区）</span><input name="district" value="${h(details.district || order.district || known.district || "")}" placeholder="如：海淀区" class="pw-form-control"></label>${districts.length ? chipRow("district", districts) : chipRow("district", ["海淀区", "朝阳区"])}`;
  }
  function detailForm(order) {
    const details = record(order.contractReview?.details);
    const options = {
      vaccinationStatus: ["已接种，日期待核对", "未接种", "不确定，需双方确认"],
      waterType: ["常温饮用水", "凉白开", "过滤水", "其他，需补充"],
      cancellationTerms: [
        "服务开始前24小时可免费取消；不足24小时取消须双方确认退款安排。",
        "服务开始前12小时可免费取消；不足12小时取消须双方确认退款安排。",
      ],
    };
    const select = (key, label, hint = "") => {
      const choices = [...options[key]];
      if (details[key] && !choices.includes(details[key])) choices.push(details[key]);
      return `<label class="pw-form-field"><span><span>${label}${hint ? `<small>${hint}</small>` : ""}</span></span><select name="${key}" class="pw-form-control"><option value="">请选择</option>${choices.map((value) => `<option value="${h(value)}" ${details[key] === value ? "selected" : ""}>${h(value)}</option>`).join("")}</select></label>`;
    };
    return `<section class="scrap-card p-3.5 pw-details-card" id="owner-details-card"><h3 class="font-hand text-lg">补充本次照护资料</h3><p class="text-sm text-[#9A8578] mb-2">保存后将重新生成草案；未填项目仍需双方确认。</p><form id="owner-details-form" onsubmit="ownerSaveDetails(event)" class="pw-form-stack">${scheduleFields(order, details)}${select("vaccinationStatus", "疫苗情况", "选填，留空显示未知")}${order.serviceType === "PET_GROOMING" || order.serviceType === "DOG_WALKING" ? "" : `${select("waterType", "饮水类型", "选填，留空显示未知")}<label class="pw-form-field"><span>食物品牌（已知喂食量时需要）</span><input name="foodBrand" value="${h(details.foodBrand || "")}" placeholder="如：家里现有的主粮" class="pw-form-control"></label>${chipRow("foodBrand", ["家里现有的主粮", "家里现有的湿粮罐头", "家里现有的猫粮", "家里现有的狗粮"])}<label class="pw-form-field"><span>用品位置</span><textarea name="suppliesLocation" class="pw-form-control" rows="2">${h(details.suppliesLocation || "")}</textarea></label>${chipRow("suppliesLocation", ["客厅收纳柜", "玄关鞋柜上层", "厨房台面"])}`}<label class="pw-form-field"><span>应急方案</span><textarea name="emergencyPlan" class="pw-form-control" rows="2">${h(details.emergencyPlan || "")}</textarea></label>${chipRow("emergencyPlan", ["异常联系主人；失联时联系平台人工", "异常先联系主人，必要时联系平台人工并按已确认授权处理"])}${select("cancellationTerms", "取消条款建议提案（选择后仍须双方确认）")}<button ${owner.busy ? "disabled" : ""} class="coral-sticker-btn mt-2 w-full py-2.5 rounded-xl text-base">保存资料并生成新方案</button>${owner.detailsNote ? `<p class="mt-2 text-base ${owner.detailsNote.ok ? "text-[#3F6B37]" : "text-[#B5442E]"}" data-testid="details-note" role="status">${h(owner.detailsNote.text)}</p>` : ""}</form></section>`;
  }
  /** 协议页顶部的四步进度：现在在哪一步、下一步做什么、按钮在哪（点“去这一步”会滚到对应位置）。 */
  window.ownerGoto = (id) => { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); };
  function stepsBanner(order, review) {
    const needInfo = ["DRAFT", "NEEDS_INFO"].includes(order.status) || (review.blockingReasons || []).some((reason) => /预算|时间|区域|资料|疫苗|应急|取消条款|用品/.test(String(reason)));
    let step = 1;
    if (!needInfo) step = !order.providerId ? 2 : !review.ownerConfirmed ? 3 : !review.providerConfirmed ? 4 : 5;
    const names = ["补资料", "选服务方", "确认协议（你）", "等宠托师接单"];
    const hint = [
      ["补齐上门时间、照护要求和取消条款，保存后生成新方案。", "owner-details-form", "去填资料"],
      ["资料齐了。请在“可接单服务方”里点一位的“选择”。", "owner-sitters", "去选服务方"],
      ["核对照护清单、服务方报价和取消条款，勾选同意后确认。", "owner-confirm", "去确认"],
      ["你已确认方案，正在等待服务方接单。", "", ""],
      ["双方都已确认，按这份方案执行。", "", ""],
    ][step - 1];
    const dots = names.map((name, index) => `<li data-state="${index + 1 < step ? "done" : index + 1 === step ? "current" : "pending"}" ${index + 1 === step ? 'aria-current="step"' : ""}><span>${index + 1 < step ? "✓" : index + 1}</span>${h(name)}</li>`).join("");
    return `<section class="scrap-card owner-agreement-steps" data-testid="steps-banner" data-step="${step}">
      <ol aria-label="约定确认进度">${dots}</ol>
      <div class="owner-agreement-next"><p>${h(hint[0])}</p>${hint[1] ? `<button type="button" onclick="ownerGoto('${hint[1]}')" class="pw-btn pw-btn-primary">${h(hint[2])}</button>` : ""}</div>
    </section>`;
  }
  /** “为什么不能确认”：把后端的待办整理成不重复的清单，并说清楚下一步做什么。 */
  function blockersCard(order, review) {
    const reasons = [...new Set((review.blockingReasons || []).map((reason) => String(reason).replace(/^(?:待双方确认：)+/g, "").replace(/^待补充：/, "").trim()).filter(Boolean))];
    if (!reasons.length) return "";
    const needInfo = ["DRAFT", "NEEDS_INFO"].includes(order.status);
    const hint = needInfo ? "先把上面“补充本次照护资料”里的时间、预算、服务区域等填好并保存；补齐后这里会出现可选的服务方，选好服务方就能确认。"
      : !order.providerId ? "请在上面的“可接单服务方”里选一位，选好后再确认。" : "点每一项后面的“去填”跳到上面“补充本次照护资料”对应的位置，填好后点“保存资料并生成新方案”。";
    // 每条待办对应表单里的哪一项：点“去填”直接滚过去并高亮
    const fieldOf = (reason) => (BLOCKER_FIELDS.find(([pattern]) => pattern.test(reason)) || [])[1];
    const items = reasons.map((reason) => { const field = fieldOf(reason); return `<li>${h(reason)}${field ? ` <button type="button" onclick="ownerFocusField('${field}')" class="pw-btn pw-btn-blue pw-btn-sm ml-1" data-testid="goto-${field}">去填</button>` : ""}</li>`; }).join("");
    const canQuickFill = !needInfo && reasons.some((reason) => /取消条款|应急/.test(reason));
    return `<div class="scrap-card p-3 text-base" data-testid="blockers"><p class="font-bold text-[#B5442E]">还不能确认：还差 ${reasons.length} 项</p><ol class="list-decimal pl-4 mt-1 space-y-1">${items}</ol><p class="text-sm text-[#9A8578] mt-1.5">${h(hint)}</p>${canQuickFill ? `<button type="button" onclick="ownerFillRecommended()" ${owner.busy ? "disabled" : ""} class="pw-btn pw-btn-primary mt-2" data-testid="fill-recommended">一键填入推荐值并保存</button><p class="text-sm text-[#9A8578] mt-1">会填取消条款和应急方案（只填还没选的，保存后仍可改）。疫苗、饮水不用填，不填就如实告诉宠托师“未知”。</p>` : ""}</div>`;
  }
  const BLOCKER_FIELDS = [[/取消条款/, "cancellationTerms"], [/疫苗/, "vaccinationStatus"], [/饮水/, "waterType"], [/应急/, "emergencyPlan"], [/用品/, "suppliesLocation"], [/食物品牌|品牌/, "foodBrand"], [/预算/, "budgetYuan"], [/开始时间|服务时间|时间/, "startLocal"], [/区域/, "district"]];
  /** 跳到资料表单里的某一项并高亮（待办清单里的“去填”）。 */
  window.ownerFocusField = (name) => {
    const field = document.querySelector(`#owner-details-form [name="${name}"]`);
    if (!field) { ownerGoto("owner-details-form"); return; }
    field.scrollIntoView({ behavior: "smooth", block: "center" });
    field.classList.add("ring-2", "ring-[#E8674A]"); setTimeout(() => field.classList.remove("ring-2", "ring-[#E8674A]"), 1800);
    setTimeout(() => field.focus({ preventScroll: true }), 350);
  };
  /** 一键填入“平台提案类”的两项（取消条款、应急方案）并保存；疫苗、饮水等实际情况仍由主人自己选。 */
  window.ownerFillRecommended = () => {
    const form = document.getElementById("owner-details-form"); if (!form) return;
    const cancel = form.querySelector('select[name="cancellationTerms"]');
    if (cancel && !cancel.value && cancel.options.length > 1) cancel.selectedIndex = 1;
    const emergency = form.querySelector('[name="emergencyPlan"]');
    if (emergency && !emergency.value.trim()) emergency.value = "异常联系主人；失联时联系平台人工";
    form.requestSubmit();
  };
  const pad2 = (value) => String(value).padStart(2, "0");
  const toLocalInput = (iso) => { const at = iso ? new Date(iso) : null; return at && !Number.isNaN(at.getTime()) ? `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}T${pad2(at.getHours())}:${pad2(at.getMinutes())}` : ""; };
  window.ownerSaveDetails = (event) => {
    event.preventDefault(); const order = activeOrder(); if (!order) return;
    const form = new FormData(event.currentTarget); const details = {};
    for (const [key, value] of form) if (String(value).trim()) details[key] = String(value).trim();
    // 开始时间 + 服务时长 → preferredStart / preferredEnd（东八区）；预算（元）→ 分
    const { startLocal, durationMin, budgetYuan } = details;
    delete details.startLocal; delete details.durationMin; delete details.budgetYuan;
    if (startLocal) {
      const start = new Date(`${startLocal}:00+08:00`);
      if (Number.isNaN(start.getTime())) { owner.error = "开始时间格式不对"; renderCurrentPage(); return; }
      const toIso = (date) => { const local = new Date(date.getTime() + 8 * 3600000); return `${local.getUTCFullYear()}-${pad2(local.getUTCMonth() + 1)}-${pad2(local.getUTCDate())}T${pad2(local.getUTCHours())}:${pad2(local.getUTCMinutes())}:00+08:00`; };
      details.preferredStart = toIso(start);
      details.preferredEnd = toIso(new Date(start.getTime() + Number(durationMin || 60) * 60000));
    }
    if (budgetYuan) { const yuan = Number(budgetYuan); if (!(yuan > 0)) { owner.error = "预算要大于 0"; renderCurrentPage(); return; } details.budgetCents = Math.round(yuan * 100); }
    owner.detailsNote = null;
    void act(async () => {
      await post(`/api/orders/${pathId(order.id)}/contract`, { action: "update_details", details });
      owner.detailsNote = { ok: true, text: "已保存。看上面的待办，还差的项点“去填”。" };
    }, "资料已保存，方案已重新生成");
  };
  /** 确认过的宠物档案和服务地址并入规划：会话里不再保留这两张卡 */
  function basicsBlock(order) {
    const pets = planPets(order);
    const address = order.serviceAddress;
    const addressLine = address ? `${address.label ? `${address.label} · ` : ""}${address.city && address.city !== address.district ? address.city : ""}${address.district || ""}${address.detail || ""}` : (order.district || "");
    return `<div class="mb-3 rounded-xl border border-dashed border-[#9A8578]/40 bg-[#FFFDF9] p-3" data-testid="agreement-basics"><p class="text-[15px] font-bold">基础信息</p>${pets.map((pet) => `<div class="mt-1.5" data-testid="basics-pet"><p class="text-base font-bold text-[#E8674A]">${h(pet.name)}${pet.species ? `（${h(pet.species)}）` : ""}</p>${(pet.details || []).map((line) => `<p class="text-[15px] text-[#5A4638]">${h(line)}</p>`).join("") || '<p class="text-sm text-[#9A8578]">档案暂无更多信息</p>'}</div>`).join("")}<p class="text-[15px] text-[#5A4638] mt-2" data-testid="basics-address">服务地址：${addressLine ? h(addressLine) : "待确认"}</p></div>`;
  }
  renderAgreementPage = function () {
    const order = activeOrder();
    if (owner.loading || (owner.busy && owner.selectedOrderId && order?.id !== owner.selectedOrderId)) return loadingCard("正在读取方案");
    if (!order) return `<div class="owner-agreement-page"><header class="owner-agreement-head"><h1 class="font-hand">一页小小的约定</h1></header>${errorCard()}${emptyCard("还没有可确认的订单。先在对话中确认需求。", "去对话", "publish")}</div>`;
    syncConsent(order);
    const review = order.contractReview || {}, current = review.current, plan = current?.plan || record(order.contracts?.[0]?.content);
    const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
    const start = order.visitsV13?.[0]?.plannedStart || order.requestParsed?.known?.preferredStart;
    const showMatching = !order.providerId && order.status === "PLAN_REVIEW";
    // 多只宠物：按宠物分组展示（第 1 只 · 斑点、第 2 只 · 黑色），每组下是这只宠物自己的任务和个性化要点
    const grouping = { last: "", index: 0 };
    const groupHeading = (task) => {
      const subject = task.subject?.petId || "";
      if (subject === grouping.last) return "";
      grouping.last = subject;
      if (!subject) return "";
      grouping.index += 1;
      const pet = (plan.pets || []).find((item) => item.petId === subject);
      return `<div class="pt-2" data-testid="pet-group"><p class="text-base font-bold text-[#E8674A]">第 ${grouping.index} 只 · ${h(task.subject.name)}${pet?.species ? `（${h(pet.species)}）` : ""}</p>${(pet?.highlights || []).map((line) => `<p class="text-sm text-[#B5442E]">⚑ ${h(line)}</p>`).join("")}</div>`;
    };
    const tasksHtml = tasks.map((task) => groupHeading(task) + `<div class="owner-agreement-task" data-code="${h(task.code)}">
      <span aria-hidden="true">${window.petWorldIcon("owner", "owner-order-receipt", 17)}</span>
      <div><p class="text-base font-bold">${h(task.title)}</p><p class="text-[15px] text-[#5A4638]">${h(task.instruction || "")}</p></div>
    </div>`).join("");
    const special = [...(plan.specialRequirements || plan.specialInstructions || []).map((item) => ({ text: `注意：${item.text}`, sources: item.sources })), ...(plan.prohibitions || []).map((item) => ({ text: `禁止：${item.text}`, sources: item.sources }))];
    const conflicts = review.conflicts || [];
    return `<div class="owner-agreement-page"><header class="owner-agreement-head"><div><h1 class="font-hand text-xl">一页小小的约定</h1><p class="text-base text-[#9A8578]">${review.providerConfirmed ? "双方已确认，按此方案执行" : "双方确认前仅是草案"}</p></div>${ownerChatArt("52 693 177 141", "owner-agreement-art")}<div class="postmark-stamp owner-agreement-version">v${h(current?.version || "—")}</div></header>${errorCard()}${stepsBanner(order, review)}${["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status) && !review.providerConfirmed ? detailForm(order) : ""}${showMatching ? renderSitterRecommend() : ""}<div class="scrap-card owner-agreement-paper">
      <header class="owner-agreement-parties">
        <h2 class="font-hand">${h(petName(order))} · ${h(SERVICE_NAMES[order.serviceType] || order.serviceType || "照护服务")}</h2>
        <dl>
          <div><dt>上门</dt><dd>${start ? h(date(start)) : "时间待确认"}</dd></div>
          <div><dt>宠主</dt><dd>${h(owner.user?.displayName || "当前用户")}</dd></div>
          <div><dt>服务方</dt><dd>${order.providerId ? h(owner.candidates.find((candidate) => candidate.providerId === order.providerId)?.providerName || "已选择") : "待选择"}</dd></div>
        </dl>
      </header>
      <details class="owner-profile-notes"><summary>档案与上门地址</summary>${basicsBlock(order)}</details><div class="owner-agreement-heading"><h3 class="font-hand">照护清单</h3><span>${tasks.length} 项</span></div><div class="owner-agreement-tasks">${tasksHtml || '<p class="text-base text-[#9A8578]">方案尚未生成</p>'}</div>${special.map((line) => `<div class="mt-1"><p class="text-[15px] text-[#5A4638]">${h(line.text)}</p></div>`).join("")}${conflicts.map((item) => `<p class="text-[15px] text-[#B5442E] mt-1">${item.resolved ? "已确认" : "待双方确认"}：${h(item.question)}</p>`).join("")}<dl class="owner-agreement-price">
        <div><dt>主人预算</dt><dd>${h(money(review.budgetCents))}</dd></div>
        <div><dt>服务方报价</dt><dd>${h(money(review.quoteCents))}</dd></div>
      </dl>
      <p class="owner-agreement-terms"><strong>取消条款</strong> ${h(review.cancellationProposal || "待补充")}</p>
      <div class="owner-agreement-stamps"><div class="border border-dashed rounded-xl p-2.5 text-center text-sm">宠主确认处<br>${review.ownerConfirmed ? `${window.petWorldIcon("owner", "owner-home-paw", 16)} 已确认` : "待确认"}</div><div class="border border-dashed rounded-xl p-2.5 text-center text-sm">服务方确认处<br>${review.providerConfirmed ? `${window.petWorldIcon("sitter", "sitter-accept-order", 16)} 已接单` : "待确认"}</div></div></div>${showMatching ? "" : renderSitterRecommend()}${blockersCard(order, review)}${current && !review.ownerConfirmed ? `<section class="scrap-card p-3.5" id="owner-confirm"><label class="block text-base"><input type="checkbox" onchange="ownerConsent('quote', this.checked)" ${owner.quoteAccepted ? "checked" : ""}> 我确认上述服务方报价</label><label class="block text-base mt-2"><input type="checkbox" onchange="ownerConsent('terms', this.checked)" ${owner.termsAccepted ? "checked" : ""}> 我同意上述取消条款</label><button onclick="handleOwnerStamp()" ${!review.canOwnerConfirm || !owner.quoteAccepted || !owner.termsAccepted || owner.busy ? "disabled" : ""} class="coral-sticker-btn mt-3 w-full py-2 rounded-xl text-base disabled:opacity-50">确认报价与照护方案</button>${!review.canOwnerConfirm || !owner.quoteAccepted || !owner.termsAccepted ? `<p class="mt-2 text-base text-[#B5442E]" data-testid="confirm-why">现在还不能点：${[!review.canOwnerConfirm ? "上面“还不能确认”的待办还没清完" : "", !owner.quoteAccepted || !owner.termsAccepted ? "请先勾选上面两个同意项" : ""].filter(Boolean).join("；")}。</p>` : ""}</section>` : ""}${review.ownerConfirmed ? `<button onclick="navigateTo('progress')" class="coral-sticker-btn w-full py-2.5 rounded-2xl font-hand text-lg">${review.providerConfirmed ? "查看服务进度" : "等待服务方确认 · 查看订单"} →</button>` : ""}</div>`;
  };
  window.ownerConsent = (which, checked) => { if (which === "quote") owner.quoteAccepted = checked; else owner.termsAccepted = checked; renderCurrentPage(); };
  handleOwnerStamp = () => {
    const order = activeOrder(), review = order?.contractReview, current = review?.current;
    if (!order || !current || !review.canOwnerConfirm || !owner.quoteAccepted || !owner.termsAccepted || review.quoteCents === null || owner.consentProposalKey !== proposalKey(order)) return;
    void act(async () => { await post(`/api/orders/${pathId(order.id)}/contract`, { action: "approve", contractId: current.contractId, contractHash: current.contractHash, quoteCents: review.quoteCents, acceptQuote: true, acceptCancellationTerms: true }); owner.quoteAccepted = false; owner.termsAccepted = false; navigateTo("progress"); }, "已确认，等宠托师接单");
  };
  toggleAgreementItem = () => { owner.error = "照护清单不能在确认页直接改动；请补充资料并重新生成方案。"; renderCurrentPage(); };

  function selectOrderButtons() {
    if (owner.orders.length < 2) return "";
    return `<div class="flex gap-2 overflow-x-auto pb-1">${owner.orders.map((order) => `<button onclick="ownerSelectOrder('${h(order.id)}')" class="shrink-0 px-3 py-1.5 rounded-full border text-base ${order.id === owner.selectedOrderId ? "bg-[#E8674A] text-white" : "bg-[#FFFDF9]"}">${h(petName(order))} · ${h(ownerStatusLabel(order))}</button>`).join("")}</div>`;
  }
  function orderUrl(id) {
    const url = new URL(location.href);
    if (id) url.searchParams.set("orderId", id);
    else url.searchParams.delete("orderId");
    return `${url.pathname}${url.search}`;
  }
  // Keep the requested order and view together, including links opened outside the service tab.
  async function showOrder(id, view) {
    owner.error = "";
    owner.loading = true;
    appState.currentPage = view;
    applyRoleChrome();
    updateTabHighlight();
    renderCurrentPage();
    try { await loadOrder(id); }
    catch (cause) {
      owner.error = cause instanceof Error ? cause.message : "订单暂时无法打开";
      if (appState.currentPage === view) navigateTo("orders");
    } finally {
      owner.loading = false;
      renderCurrentPage();
    }
  }
  window.ownerOpenOrder = (id, panel = "details", section = "overview") => {
    if (owner.busy || owner.loading || !id) return;
    const orderListReturn = appState.currentPage === "orders"
      ? { filter: owner.orderFilter || "ALL", scroll: document.getElementById("main-content")?.scrollTop || 0, windowScroll: scrollY }
      : history.state?.orderListReturn ?? null;
    const page = ["report", "agreement"].includes(panel) ? panel : "progress";
    const url = new URL(page === "agreement" ? "/mobile/publish" : "/mobile/service", location.origin);
    url.searchParams.set("orderId", id);
    if (page !== "progress") url.searchParams.set("view", page);
    if (panel === "details") {
      url.searchParams.set("panel", panel);
      url.searchParams.set("section", section);
    }
    history.pushState({ orderId: id, orderListReturn }, "", `${url.pathname}${url.search}`);
    owner.orderPanel = panel === "details" ? "details" : "progress";
    owner.detailTab = section;
    void showOrder(id, page);
  };
  window.ownerBackToOrders = () => {
    const origin = history.state?.orderListReturn;
    owner.orderFilter = origin?.filter || owner.orderFilter || "ALL";
    const hidden = owner.orderFilter === "HIDDEN";
    if (hidden !== owner.showHiddenOrders) {
      owner.showHiddenOrders = hidden;
      owner.orders = [];
      void reload();
    }
    navigateTo("orders");
    requestAnimationFrame(() => {
      const main = document.getElementById("main-content");
      if (main) main.scrollTop = origin?.scroll || 0;
      scrollTo({ top: origin?.windowScroll || 0, behavior: "instant" });
    });
  };
  window.ownerOrderPanel = (panel, tab = "overview") => {
    owner.orderPanel = panel;
    owner.detailTab = tab;
    const url = new URL(location.href);
    url.searchParams.set("panel", panel);
    url.searchParams.set("section", tab);
    history.replaceState(history.state, "", `${url.pathname}${url.search}`);
    renderCurrentPage();
  };
  window.ownerSelectOrder = (id) => {
    if (owner.busy || owner.loading || !id || id === owner.selectedOrderId) return;
    history.replaceState({ ...history.state, orderId: id }, "", orderUrl(id));
    void showOrder(id, appState.currentPage);
  };
  const eventLabels = {
    REQUEST_CONFIRMED: "主人确认需求", CONTRACT_DRAFTED: "方案草案已生成", PROVIDER_SELECTED: "主人选择服务方",
    CONTRACT_OWNER_CONFIRMED: "主人确认报价与方案", CONTRACT_PROVIDER_CONFIRMED: "服务方确认接单", PROVIDER_DEPARTED: "服务方已出发",
    TASK_VERIFIED: "任务核验已记录", REPORT_DRAFTED: "服务报告草案已生成", REPORT_ACCEPTED: "主人已验收",
  };
  const ACTIVE_ORDER_STATUSES = ["PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"];
  /** 订单进度下方的主人操作：验收、付款（模拟余额）。主人没有任何“提交信息”的按钮。 */
  function ownerOrderActions(order, ledger = false) {
    const buttonClass = ledger ? "ledger-action-btn" : "coral-sticker-btn";
    const buttonArt = ledger ? progressArt("action") : "";
    const payment = order.payment || { paid: false };
    const balance = typeof owner.wallet?.balanceCents === "number" ? owner.wallet.balanceCents : null;
    const quote = order.contractReview?.quoteCents ?? order.priceCents ?? 0;
    const purseArt = `<div class="pw-pay-art" aria-hidden="true"></div>`;
    if (payment.paid) {
      return `<section class="scrap-card pw-care-receipt pw-pay-panel" data-pay-state="paid" data-testid="owner-pay-panel">${purseArt}<h3 class="font-hand text-lg">模拟付款已完成</h3><p class="pw-pay-amount">${money(payment.amountCents)}</p><dl><div><dt>已从演示余额扣除</dt> <dd>${money(payment.amountCents)}</dd></div><div><dt>付款后演示余额</dt> <dd>${money(payment.balanceAfterCents)}</dd></div></dl><p>模拟余额只在站内记账，不涉及真实支付。本次照护对话已存入历史。</p><button type="button" onclick="navigateTo('publish')" class="${buttonClass}">${buttonArt}发下一个需求</button></section>`;
    }
    if (order.status === "COMPLETED") {
      const enough = balance === null || balance >= quote;
      const after = balance === null ? null : balance - quote;
      return `<section class="scrap-card pw-care-receipt pw-pay-panel" data-pay-state="due" data-testid="owner-pay-panel">${purseArt}<h3 class="font-hand text-lg">服务完成，去付款</h3><p class="pw-pay-amount">${money(quote)}</p><dl><div><dt>演示余额</dt> <dd>${balance === null ? "读取中" : money(balance)}</dd></div><div><dt>付款后余额</dt> <dd>${after === null ? "—" : money(after)}</dd></div></dl>${enough ? '<p>模拟余额只在站内记账，不涉及真实支付</p>' : '<p class="pw-care-balance-error">演示余额不足，无法付款。</p>'}<button type="button" onclick="ownerPay()" ${owner.busy || !enough ? "disabled" : ""} class="${buttonClass}" data-testid="owner-pay-btn">${buttonArt}模拟付款（扣除演示余额）</button></section>`;
    }
    if (ORDER_FILTER_VERIFY.includes(order.status) && hasReport(order)) {
      const gate = reportAcceptanceGate(owner.order?.id === order.id ? owner.reportDetails : null);
      const blocked = gate.blocked;
      return `<section class="scrap-card pw-care-receipt pw-pay-panel" data-pay-state="review" data-testid="owner-pay-panel" data-acceptance-blocked="${blocked ? "1" : "0"}"><h3 class="font-hand text-lg">${blocked ? "整单验收暂不可用" : "服务已提交，等你验收"}</h3><p>${blocked ? "先处理阻断工单，再确认整单验收。单项任务仍可在报告里核对。" : "查看服务报告与现场材料，确认后可模拟付款。"}</p><button type="button" onclick="navigateTo('report')" class="${buttonClass}">${buttonArt}${blocked ? "查看报告 · 工单处理后可验收" : "查看报告并验收"}</button></section>`;
    }
    return "";
  }
  /** 主人已确认、宠托师还没接单：告诉主人现在在等谁、宠托师那边怎么做。 */
  function waitingHint(order) {
    const review = order?.contractReview;
    if (!review?.ownerConfirmed || review.providerConfirmed || ["COMPLETED", "ARCHIVED", "CANCELLED"].includes(order.status)) return "";
    return `<section class="scrap-card p-3.5 text-base" data-testid="waiting-provider"><p class="font-bold">你已确认，等宠托师接单</p><p class="mt-1 text-[#5A4638]">订单状态“待确认/等待服务方接单”是正常的：现在轮到宠托师确认。请宠托师登录自己的账号（演示用 13800000003）→ 点“切换身份” → “任务”页点进这张订单 → 勾选报价和取消条款 → “勾选后接受任务”。接单后这里会变成“双方已确认”。</p></section>`;
  }
  /** 遛狗：主人在进度页实时看到宠托师的位置轨迹、累计时长和距离（每 8 秒刷新一次）。 */
  const walkWatch = { orderId: "", timer: null };
  async function loadTrack(orderId) {
    try { const data = await api(`/api/orders/${pathId(orderId)}/track`); owner.track = data.track || null; } catch { /* 读不到就不显示 */ }
    if (appState.currentPage === "progress") renderCurrentPage();
  }
  function walkCard(order) {
    if (!order || order.serviceType !== "DOG_WALKING") { if (walkWatch.timer) { clearInterval(walkWatch.timer); walkWatch.timer = null; walkWatch.orderId = ""; } return ""; }
    if (walkWatch.orderId !== order.id) {
      walkWatch.orderId = order.id; owner.track = null; void loadTrack(order.id);
      if (walkWatch.timer) clearInterval(walkWatch.timer);
      walkWatch.timer = setInterval(() => { if (appState.currentPage === "progress" && walkWatch.orderId) void loadTrack(walkWatch.orderId); }, 8000);
    }
    const track = owner.track;
    if (!track) return `<section class="scrap-card p-3.5" data-testid="walk-card"><h3 class="font-hand text-lg">遛狗轨迹</h3><p class="text-base text-[#9A8578] mt-1">宠托师开始遛狗后，这里会实时显示位置和距离。</p></section>`;
    const pts = track.points || [];
    let svg = "";
    if (pts.length >= 2) {
      const lats = pts.map((p) => p.latitude), lons = pts.map((p) => p.longitude);
      const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLon = Math.min(...lons), maxLon = Math.max(...lons);
      const span = Math.max(maxLat - minLat, maxLon - minLon, 1e-5);
      const xy = (p) => [8 + ((p.longitude - minLon) / span) * 84, 92 - ((p.latitude - minLat) / span) * 84];
      const path = pts.map((p, i) => `${i ? "L" : "M"}${xy(p).map((v) => v.toFixed(1)).join(" ")}`).join(" ");
      const [lx, ly] = xy(pts[pts.length - 1]);
      svg = `<svg viewBox="0 0 100 100" class="w-full h-32 mt-2 rounded-xl bg-[#F4EFE6]" data-testid="walk-map"><path d="${path}" fill="none" stroke="#E8674A" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="2.6" fill="#5C87A8"/></svg>`;
    }
    const s = track.summary || {};
    const ok = track.verdict?.state === "EVIDENCE_SUPPORTED";
    return `<section class="scrap-card p-3.5" data-testid="walk-card"><h3 class="font-hand text-lg">遛狗轨迹${track.demo ? "（演示路线）" : ""}</h3><p class="text-base text-[#5A4638] mt-1" data-testid="walk-owner-summary">已遛 ${h(s.durationMinutes || 0)} 分钟 · 累计 ${h(s.distanceM || 0)} 米${track.last ? ` · 最近定位 ${h(track.last.ageSeconds)} 秒前` : ""}</p><p class="text-sm text-[#9A8578]">约定：至少 ${h(track.expect?.minMinutes)} 分钟、${h(track.expect?.minMeters)} 米</p>${svg}<p class="text-[15px] mt-1 ${ok ? "text-[#3F6B37]" : "text-[#B5442E]"}">${h(track.verdict?.reason || "")}</p></section>`;
  }
  function extractOrderTasks(order) {
    if (!order) return [];
    if (Array.isArray(order.visitsV13) && order.visitsV13.length) {
      const visitTasks = order.visitsV13.flatMap((v) => Array.isArray(v.tasks) ? v.tasks : []);
      if (visitTasks.length) return visitTasks;
    }
    if (Array.isArray(order.tasksV13) && order.tasksV13.length) return order.tasksV13;
    const planTasks = order.contractReview?.current?.plan?.tasks;
    if (Array.isArray(planTasks) && planTasks.length) {
      return planTasks.map((item) => ({
        id: `plan-${item.code || item.title}`,
        title: item.title,
        status: "PENDING",
        fulfillmentState: "SELF_REPORTED",
        evidences: [],
        verifications: [],
        issues: [],
      }));
    }
    return [];
  }

  function orderStepperCard(order) {
    const stageMap = {
      DRAFT: 0, NEEDS_INFO: 0, PLAN_REVIEW: 0,
      PROVIDER_PENDING: 1,
      CONFIRMED: 2, IN_PROGRESS: 2,
      SUBMITTED: 3, ACCEPTANCE_PENDING: 3,
      COMPLETED: 4, ARCHIVED: 5, CANCELLED: -1,
    };
    const stage = stageMap[order.status] ?? 0;
    const steps = ["确认方案", "已接单", "上门中", "待验收", "结算评价"];
    const tasks = extractOrderTasks(order);
    const doneCount = tasks.filter((t) => t.status === "SUBMITTED" || t.fulfillmentState === "HUMAN_CONFIRMED").length;
    const visit = Array.isArray(order.visitsV13) ? order.visitsV13[0] : null;
    const checkin = visit?.checkinLocation || order.checkinLocation || order.checkinNote;
    const checkout = visit?.checkoutLocation || order.checkoutLocation || order.checkoutNote;
    const locLine = (checkin || checkout)
      ? `<div class="mt-2.5 rounded-xl bg-[#F0F6FA] px-2.5 py-1.5 text-[11.5px] text-[#537086]">${checkin ? "签到：定位在约定区域附近" : ""}${checkin && checkout ? " · " : ""}${checkout ? "签退：定位在约定区域附近" : ""}</div>`
      : "";
    if (stage === -1) {
      return `<section class="v4-stepper-card"><div class="flex items-center justify-between"><span class="font-bold text-[15px] text-[#B5442E]">订单已取消</span><span class="text-[12px] text-[#8B7668]">${money(order.priceCents)}</span></div></section>`;
    }
    return `<section class="v4-stepper-card" data-testid="order-stepper">
      <div class="flex items-center justify-between gap-2">
        <span class="font-bold text-[15px] text-[#3B2B21]">${h(ownerStatusLabel(order))}</span>
        <span class="text-[12px] font-bold text-[#C94F35]">任务完成 ${doneCount}/${tasks.length || 0} · ${money(order.priceCents)}</span>
      </div>
      <div class="v4-steps">
        ${steps.map((label, i) => {
          const cls = stage > i ? "done" : stage === i ? "cur" : "";
          return `<div class="v4-step ${cls}"><div class="v4-step-dot">${stage > i ? "✓" : i + 1}</div><span>${label}</span></div>`;
        }).join("")}
      </div>
      ${locLine}
    </section>`;
  }

  function renderCollapsibleTaskLine(order) {
    const allTasks = extractOrderTasks(order);
    const tasks = allTasks.filter((t) => t.code !== "CHECKIN" && t.code !== "CHECKOUT");
    const displayTasks = tasks.length ? tasks : allTasks;
    if (!displayTasks.length) {
      return window.PetWorldSitter?.renderReadonlyLine ? window.PetWorldSitter.renderReadonlyLine(order) : "";
    }
    const report = owner.reportDetails?.report || order.reportsV13?.[0] || null;
    if (!owner.expandedTasks) owner.expandedTasks = {};
    const subjectNames = [...new Set(displayTasks.map((t) => t.subjectName).filter(Boolean))];
    const multiPet = subjectNames.length > 1;
    let lastSubject = "";
    return `<section class="space-y-2.5" data-testid="v4-task-cards">
      ${multiPet ? "" : `<div class="px-1 text-[12px] font-bold text-[#8B7668]">第 1 只 · ${h(petName(order))}（轻触卡片查看现场照片并验收）</div>`}
      ${displayTasks.map((task) => {
        const subjectHeader = multiPet && task.subjectName && task.subjectName !== lastSubject
          ? (() => { lastSubject = task.subjectName; const idx = subjectNames.indexOf(task.subjectName) + 1; return `<div class="px-1 pt-1 text-[12px] font-bold text-[#8B7668]" data-testid="task-group">第 ${idx} 只 · ${h(task.subjectName)}（轻触卡片查看现场照片并验收）</div>`; })()
          : "";
        const open = Boolean(owner.expandedTasks[task.id]);
        const evs = Array.isArray(task.evidences) ? task.evidences : [];
        const firstEv = evs[0];
        const thumbSrc = firstEv ? `/api/evidences/${pathId(firstEv.id)}/preview` : "";
        const rejected = task.issues?.find((issue) => issue.type === "OWNER_REJECTED" && issue.status !== "RESOLVED");
        const taskBlocked = (task.issues || []).some((issue) => isAcceptanceBlockingIssue(issue));
        const passed = task.fulfillmentState === "HUMAN_CONFIRMED";
        const needsConfirm = !passed && !rejected && report?.status !== "ACCEPTED" && (task.status === "SUBMITTED" || evs.length > 0);
        const badgeHtml = passed
          ? `<span class="v4-task-badge ok">已通过 ✓</span>`
          : rejected || taskBlocked
            ? `<span class="v4-task-badge err">${rejected ? "已标记不通过" : "工单阻断"}</span>`
            : needsConfirm
              ? `<span class="v4-task-badge wait">待你确认</span>`
              : `<span class="v4-task-badge">${h(aiStateName(task, task.fulfillmentState))}</span>`;
        const summaryLine = passed
          ? "你已确认完成"
          : rejected
            ? `不通过：${rejected.reason}`
            : `${aiStateName(task, task.fulfillmentState)}${evs.length ? ` · 站内相机 ${evs.length} 张` : ""}`;
        const photoGallery = evs.length
          ? `<div class="grid ${evs.length === 1 ? "grid-cols-1" : "grid-cols-2"} gap-2 mt-2">${evs.map((ev) => {
              const src = `/api/evidences/${pathId(ev.id)}/preview`;
              return `<button type="button" data-photo-preview data-photo-src="${h(src)}" data-photo-title="${h(task.title)}" data-photo-time="${h(date(ev.receivedAt))}" class="v4-ev-photo-btn">
                <img src="${h(src)}" alt="${h(task.title)}现场照片" class="w-full h-44 object-cover rounded-xl">
                <span class="v4-ev-photo-pill">站内相机 · ${h(date(ev.receivedAt))} · 点开大图</span>
              </button>`;
            }).join("")}</div>`
          : `<p class="text-[12.5px] text-[#9A8578] mt-2">服务方暂未上传照片证据</p>`;
        return `${subjectHeader}<article class="v4-task-card${needsConfirm || taskBlocked ? " highlight" : ""}" data-testid="task-card-${h(task.id)}">
          <button type="button" onclick="ownerToggleTaskCard('${h(task.id)}')" class="w-full text-left flex items-center justify-between gap-3">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-bold text-[15px] text-[#3B2B21]">${h(task.title)}</span>
                ${badgeHtml}
              </div>
              <div class="mt-1 text-[12px] text-[#7E6A5D] truncate">${h(summaryLine)}</div>
              <div class="mt-1 text-[11.5px] font-bold text-[#C94F35]">${open ? "收起详情 ▴" : "点击展开照片与验收 ▾"}</div>
            </div>
            ${thumbSrc
              ? `<img src="${h(thumbSrc)}" alt="${h(task.title)}" class="w-12 h-12 rounded-xl object-cover shrink-0 border border-[#E7D8C8]">`
              : `<span class="text-[12px] text-[#9A8578] shrink-0">${open ? "收起" : "详情 ›"}</span>`}
          </button>
          ${open ? `<div class="mt-3 pt-3 border-t border-dashed border-[#EFE3D5]">${photoGallery}${ownerOverrideBlock(task, report)}</div>` : ""}
        </article>`;
      }).join("")}
    </section>`;
  }
  window.ownerToggleTaskCard = (taskId) => {
    if (!owner.expandedTasks) owner.expandedTasks = {};
    owner.expandedTasks[taskId] = !owner.expandedTasks[taskId];
    renderCurrentPage();
  };

  const progressStates = { done: "已完成", active: "处理中", pending: "待进行", attention: "待处理", cancelled: "已取消" };
  function progressReference(ref) {
    return `<button type="button" onclick="ownerProgressReference('${h(ref.kind)}','${h(ref.id)}')">${h(ref.label)}</button>`;
  }
  function progressScope() {
    return `${owner.user?.id || "anonymous"}:${appState.role}:${activeOrder()?.id || "none"}`;
  }
  function progressDisclosureAttrs(node, defaultOpen) {
    const expanded = window.PetWorldProgressDisclosure?.isOpen(progressScope(), node.id, defaultOpen) ?? defaultOpen;
    return `data-progress-nodeid="${h(node.id)}" ${expanded ? "open" : ""}`;
  }
  function progressChildren(nodes) {
    return nodes?.length ? `<ol class="pw-progress-children">${nodes.map(node => `<li class="pw-progress-child" data-state="${h(node.state)}">
      <button type="button" class="pw-progress-child-btn" onclick="ownerOpenProgressNode('${h(node.id)}')">
      <span class="pw-progress-child-heading"><span class="pw-progress-title"><strong>${h(node.title)}</strong><span class="pw-progress-label">${h(progressStates[node.state] || "待确认")}</span></span>
      <span class="pw-progress-meta"><span>${h(node.actorLabel)}</span>${node.at ? `<time>${h(date(node.at))}</time>` : ""}</span></span>
      <span class="pw-progress-text pw-progress-clamp">${h(node.summary)}</span>
      ${node.nextAction ? `<span class="pw-progress-next">${h(node.nextAction)}</span>` : ""}
      ${node.references?.length ? `<span class="pw-progress-links-inline">${node.references.map((ref) => `<span class="pw-progress-ref-chip">${h(ref.label)}</span>`).join("")}</span>` : ""}
      </button></li>`).join("")}</ol>` : "";
  }

  /* ---------- 进度节点全量详情弹窗（自管生命周期：焦点捕获/恢复、Escape、遮罩关闭、body 锁） ---------- */
  // 索引按订单隔离；订单切换时整表作废，避免跨订单残留旧节点。
  const progressNodeIndex = { orderId: "", nodes: new Map() };
  const progressModalState = { open: false, keyHandler: null, restore: null, orderId: "" };
  function indexProgressNodes(nodes, map) {
    for (const node of nodes || []) { map.set(node.id, node); indexProgressNodes(node.children, map); }
    return map;
  }
  function progressTrackForOrder(order) {
    if (!order) return null;
    const track = owner.track;
    if (!track || !Array.isArray(track.nodes)) return null;
    // 只认属于当前订单的进度投影，跨订单的旧进度一律丢弃。
    if (track.orderId && track.orderId !== order.id) return null;
    return track;
  }
  function progressNodeFor(id) {
    const order = activeOrder();
    if (!order) return null;
    const track = progressTrackForOrder(order);
    if (!track) return null;
    if (progressNodeIndex.orderId !== order.id) { progressNodeIndex.orderId = order.id; progressNodeIndex.nodes = indexProgressNodes(track.nodes, new Map()); }
    return progressNodeIndex.nodes.get(id) || null;
  }
  /** 一个节点上可见的全部证据（含子节点），去重，按证据 id 排序稳定。 */
  function progressEvidenceThumbs(node) {
    const seen = new Set();
    const uniq = [];
    const visitNode = (n) => {
      for (const ref of n.references || []) {
        if (ref.kind !== "evidence" || !ref.id || seen.has(ref.id)) continue;
        seen.add(ref.id); uniq.push({ id: ref.id, label: ref.label || "服务材料" });
      }
      for (const child of n.children || []) visitNode(child);
    };
    visitNode(node);
    return uniq;
  }
  /** 核验记录是真实字段，绝不能当成证据 id 去打 /api/evidences/:id/preview。 */
  function progressReferenceFacts(node) {
    const verifications = [];
    const visitNode = (n) => {
      for (const ref of n.references || []) if (ref.kind === "verification" && ref.id) verifications.push(ref);
      for (const child of n.children || []) visitNode(child);
    };
    visitNode(node);
    return verifications;
  }
  /** 找节点的兄弟 task 引用（progress.ts 保证 issue/verification 节点带真实 task ref）。 */
  function progressTaskRefOf(node) {
    if (node?.phase === "task" && node.id?.startsWith("task:")) return { kind: "task", id: node.id.slice(5), label: node.title || "照护任务" };
    for (const ref of node?.references || []) if (ref.kind === "task" && ref.id) return ref;
    return null;
  }
  function progressDetailsModalHtml(node, order) {
    if (!node) return "";
    const stateLabel = progressStates[node.state] || "待确认";
    const thumbs = progressEvidenceThumbs(node);
    // 全量弹窗不设 3 张上限；任何一张都可点开大图。
    const evidenceButtons = (items, source) => items.map((ev) => {
      const src = `/api/evidences/${pathId(ev.id)}/preview`;
      return `<button type="button" class="pw-node-ev-thumb" data-node-photo data-photo-src="${h(src)}" data-photo-title="${h(source.title)}" data-photo-time="${source.at ? h(date(source.at)) : ""}"><img src="${h(src)}" alt="${h(source.title)} 材料" loading="lazy"><span class="pw-node-ev-view">查看原图 ›</span></button>`;
    }).join("");
    const children = Array.isArray(node.children) ? node.children : [];
    const showCorrect = children.length > 0 || node.state === "attention";
    const correctItems = (showCorrect ? (children.length ? children : [node]) : []).map((child) => {
      const childThumbs = progressEvidenceThumbs(child);
      const badgeState = child.state === "attention" ? "attention" : child.state === "done" ? "done" : child.state || "pending";
      const badgeText = child.state === "attention" ? "需补正" : (progressStates[child.state] || stateLabel);
      return `<li class="pw-node-correct-item" data-state="${h(child.state || "")}">
        <span class="pw-node-correct-time" title="${child.at ? h(date(child.at)) : ""}">${child.at ? h(date(child.at).replace(/^\d{4}年/, "")) : "—"}</span>
        <div class="min-w-0">
          <p class="pw-node-correct-label">${h(child.title || node.title)}</p>
          <p class="pw-progress-text">${h(child.summary || node.summary || "")}</p>
          ${evidenceButtons(childThumbs, child)}
        </div>
        <span class="pw-node-correct-badge" data-state="${h(badgeState)}">${h(badgeText)}</span>
      </li>`;
    }).join("");
    const aiTip = node.state === "attention" && (node.nextAction || node.summary)
      ? `<aside class="pw-node-ai-tip" data-testid="node-ai-tip"><strong>AI 核验提醒</strong><p>${h(node.nextAction || node.summary)}</p></aside>`
      : "";
    const refButtons = (node.references || []).map((ref) => { const kind = String(ref.kind || ""); const id = String(ref.id || "");
      // verification 不是证据 id：带 task 锚定时回到对应任务，否则仅关闭弹窗并定位到任务面板。
      if (kind === "verification") return `<button type="button" class="pw-node-ref-btn" onclick="ownerProgressReference('verification','${h(id)}','${h(progressTaskRefOf(node)?.id || "")}')">${h(ref.label || "核验记录")}</button>`;
      return `<button type="button" class="pw-node-ref-btn" onclick="ownerProgressReference('${h(kind)}','${h(id)}')">${h(ref.label || "材料")}</button>`;
    }).join("");
    return `<div class="v3-modal-backdrop pw-node-backdrop" data-pw-node-modal onclick="if(event.target===this)ownerCloseProgressNode()">
      <div class="v3-modal-card pw-node-modal" role="dialog" aria-modal="true" aria-labelledby="pw-node-title" data-pw-node-dialog tabindex="-1">
        <div class="pw-node-head"><div class="min-w-0"><h3 id="pw-node-title" class="pw-node-title">${h(node.title)}</h3><p class="pw-node-sub"><span class="pw-node-state" data-state="${h(node.state)}">${h(stateLabel)}</span><span>${h(node.actorLabel)}</span>${node.at ? `<time>${h(date(node.at))}</time>` : ""}</p></div><button type="button" class="pw-node-close" aria-label="关闭" onclick="ownerCloseProgressNode()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
        <div class="pw-node-body">
          <p class="pw-node-summary">${h(node.summary)}</p>
          ${node.nextAction ? `<p class="pw-node-next">下一步：${h(node.nextAction)}</p>` : ""}
          ${aiTip}
          ${correctItems ? `<div class="pw-node-children"><p class="pw-node-sec">任务与核验记录</p><ol class="pw-node-correct-list">${correctItems}</ol></div>` : ""}
          ${!correctItems && thumbs.length ? `<div class="pw-node-evs"><p class="pw-node-sec">现场材料 ${thumbs.length} 张</p><div class="pw-node-ev-grid">${evidenceButtons(thumbs, node)}</div></div>` : ""}
          ${refButtons ? `<div class="pw-node-refs"><p class="pw-node-sec">关联材料</p><div class="pw-node-ref-row">${refButtons}</div></div>` : ""}
          <button type="button" class="pw-node-back" onclick="ownerCloseProgressNode()">返回任务进度</button>
        </div>
      </div></div>`;
  }
  function progressModalFocusables() {
    const dialog = document.querySelector("[data-pw-node-dialog]");
    if (!dialog) return [];
    return Array.from(dialog.querySelectorAll('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter((el) => el instanceof HTMLElement && el.offsetParent !== null);
  }
  function releaseProgressModal() {
    if (!progressModalState.open) return;
    progressModalState.open = false;
    closeNodeProofOverlay();
    if (progressModalState.keyHandler) { document.removeEventListener("keydown", progressModalState.keyHandler, true); progressModalState.keyHandler = null; }
    if (typeof window.setV3Modal === "function") window.setV3Modal("");
    document.getElementById("main-content")?.classList.remove("pw-body-lock");
    const restore = progressModalState.restore;
    progressModalState.restore = null; progressModalState.orderId = "";
    owner.progressNodeOpen = null;
    if (restore && restore.isConnected) requestAnimationFrame(() => restore.focus?.({ preventScroll: true }));
  }
  window.ownerOpenProgressNode = (id) => {
    const node = progressNodeFor(id);
    const order = activeOrder();
    if (!node || !order) return;
    closeNodeProofOverlay();
    const wasOpen = progressModalState.open;
    const restore = wasOpen ? progressModalState.restore : document.activeElement;
    if (!wasOpen) { releaseProgressModal(); }
    owner.progressNodeOpen = { id, orderId: order.id };
    progressModalState.open = true;
    progressModalState.orderId = order.id;
    progressModalState.restore = restore instanceof HTMLElement ? restore : null;
    if (typeof window.setV3Modal === "function") window.setV3Modal(progressDetailsModalHtml(node, order));
    document.getElementById("main-content")?.classList.add("pw-body-lock");
    // setV3Modal 把节点挂在 main-content 之外，main-content 上的照片 click 委托永远收不到事件；
    // 因此在真实 dialog 上就地附加委托，命中 data-node-photo 时打开大图 overlay。
    document.querySelector("[data-pw-node-dialog]")?.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const nodePhoto = target?.closest("[data-node-photo]");
      if (!nodePhoto) return;
      event.preventDefault();
      event.stopPropagation();
      openNodeProofOverlay(nodePhoto.dataset.photoSrc || "", nodePhoto.dataset.photoTitle || "", nodePhoto.dataset.photoTime || "");
    });
    if (!progressModalState.keyHandler) {
      progressModalState.keyHandler = (event) => {
        if (!progressModalState.open) return;
        if (event.key === "Escape") {
          event.preventDefault(); event.stopPropagation();
          // 大图 open 时先只关大图，避免把父节点弹窗一起关掉。
          if (nodeProof.open) { closeNodeProofOverlay(); return; }
          window.ownerCloseProgressNode(); return;
        }
        if (event.key !== "Tab") return;
        const focusables = progressModalFocusables();
        if (!focusables.length) return;
        const first = focusables[0], last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || !document.querySelector("[data-pw-node-dialog]")?.contains(active))) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (active === last || !document.querySelector("[data-pw-node-dialog]")?.contains(active))) { event.preventDefault(); first.focus(); }
      };
      document.addEventListener("keydown", progressModalState.keyHandler, true);
    }
    requestAnimationFrame(() => { document.querySelector("[data-pw-node-dialog]")?.scrollIntoView({ block: "center" }); document.querySelector(".pw-node-close")?.focus({ preventScroll: true }); });
  };

  window.ownerProgressReference = (kind, id, taskId) => {
    // 证据：只对 evidence 打 preview；核验记录不是证据 id。
    if (kind === "evidence") { if (id) openPhotoModal(`/api/evidences/${pathId(id)}/preview`, "本单原始材料", ""); return; }
    // 核验：不请求证据接口，回到对应任务卡片并展开（taskId 优先，其次取当前节点上的 task 引用）。
    if (kind === "verification") {
      const node = owner.progressNodeOpen ? progressNodeFor(owner.progressNodeOpen.id) : null;
      const target = taskId || progressTaskRefOf(node)?.id || "";
      releaseProgressModal();
      if (target) { owner.expandedTasks = { ...owner.expandedTasks, [target]: true }; }
      owner.orderPanel = "details";
      owner.detailTab = "tasks";
      renderCurrentPage();
      if (target) requestAnimationFrame(() => document.querySelector(`[data-testid="task-card-${target}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
      return;
    }
    releaseProgressModal();
    if (kind === "report") { navigateTo("report"); return; }
    if (kind === "contract") { navigateTo("agreement"); return; }
    if (kind === "complaint") { window.ownerOpenAftersales?.(id); return; }
    if (kind === "payment") { ownerOrderPanel("details", "cost"); return; }
    if (kind === "task") { owner.expandedTasks = { ...owner.expandedTasks, [id]: true }; ownerOrderPanel("details", "tasks"); return; }
    ownerOrderPanel("details", "tasks");
  };
  window.ownerCloseProgressNode = (silentRestore) => {
    const order = activeOrder();
    releaseProgressModal();
    if (!silentRestore && order) renderCurrentPage();
  };
  const nodeProof = { open: false, keyHandler: null, restore: null };
  function closeNodeProofOverlay() {
    if (!nodeProof.open) return;
    nodeProof.open = false;
    if (nodeProof.keyHandler) { document.removeEventListener("keydown", nodeProof.keyHandler, true); nodeProof.keyHandler = null; }
    document.querySelector("[data-pw-node-proof]")?.remove();
    const restore = nodeProof.restore; nodeProof.restore = null;
    if (restore && restore.isConnected) requestAnimationFrame(() => restore.focus?.({ preventScroll: true }));
  }
  window.ownerCloseNodeProof = closeNodeProofOverlay;
  function openNodeProofOverlay(src, title, time) {
    if (!src) return;
    closeNodeProofOverlay();
    const dialog = document.querySelector("[data-pw-node-dialog]");
    if (!dialog) return;
    nodeProof.restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const layer = document.createElement("div");
    layer.className = "pw-node-proof";
    layer.setAttribute("data-pw-node-proof", "");
    layer.setAttribute("role", "dialog");
    layer.setAttribute("aria-modal", "true");
    layer.setAttribute("aria-label", `${title || "材料"} 大图`);
    layer.innerHTML = `<div class="pw-node-proof-bar"><span class="pw-node-proof-title">${h(title || "材料")}</span><button type="button" class="pw-node-close" aria-label="关闭大图" data-pw-proof-close><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="pw-node-proof-stage"><img alt="${h(title || "材料")}" src="${h(src)}"></div>${time ? `<p class="pw-node-proof-time">${h(time)}</p>` : ""}`;
    layer.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-pw-proof-close]")) { event.preventDefault(); closeNodeProofOverlay(); return; }
      if (event.target === layer || target?.classList.contains("pw-node-proof-stage")) { event.preventDefault(); closeNodeProofOverlay(); }
    });
    nodeProof.keyHandler = (event) => {
      if (!nodeProof.open) return;
      // 父 dialog handler 已按 nodeProof.open 优先关闭大图；此处仅在 keyHandler 顺序变化时兜底，
      // 保证 Escape 不会同时触发父弹窗关闭（stopPropagation 在捕获阶段即截断）。
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeNodeProofOverlay(); }
    };
    document.addEventListener("keydown", nodeProof.keyHandler, true);
    dialog.append(layer);
    nodeProof.open = true;
    requestAnimationFrame(() => layer.querySelector("[data-pw-proof-close]")?.focus({ preventScroll: true }));
  }
  function ownerOrderPicker(order) {
    return `<select class="pw-order-picker" aria-label="切换订单" onchange="ownerSelectOrder(this.value)">${owner.orders.map(item => `<option value="${h(item.id)}" ${item.id === order.id ? "selected" : ""}>${h(petName(item))} · ${h(ownerStatusLabel(item))} · ${h(date(item.createdAt))}</option>`).join("")}</select>`;
  }
  function orderSwitcher(order) {
    if (owner.orders.length < 2) return "";
    return `<div class="pw-care-switch-order"><span aria-hidden="true">切换订单</span>${ownerOrderPicker(order)}</div>`;
  }
  function ownerDetailFields(items) {
    return `<dl class="pw-order-fields">${items.map(([label, value]) => `<div class="pw-order-field-row"><dt>${h(label)}</dt><dd>${h(value ?? "待补充")}</dd></div>`).join("")}</dl>`;
  }
  function formatRequestNeed(order) {
    const raw = order.requestRaw;
    if (!raw) return "暂无文字补充";
    if (typeof raw === "object") {
      try { return JSON.stringify(raw); } catch { return "暂无文字补充"; }
    }
    const text = String(raw).trim();
    if (!text) return "暂无文字补充";
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        const parsed = JSON.parse(text);
        const known = parsed?.known || parsed;
        if (known && typeof known === "object" && !Array.isArray(known)) {
          const lines = [
            ["服务类型", SERVICE_NAMES[known.serviceType] || known.serviceType],
            ["开始时间", known.preferredStart ? date(known.preferredStart) : ""],
            ["结束时间", known.preferredEnd ? date(known.preferredEnd) : ""],
            ["时长(分)", known.durationMinutes],
            ["预算", typeof known.budgetCents === "number" ? money(known.budgetCents) : ""],
            ["区域", known.district],
            ["特殊要求", Array.isArray(known.specialRequirements) ? known.specialRequirements.join("；") : known.specialRequirements],
          ].filter(([, value]) => value !== undefined && value !== null && String(value).trim());
          if (lines.length) return lines.map(([label, value]) => `${label}：${value}`).join("；");
        }
      } catch { /* keep raw text */ }
    }
    return text.length > 180 ? `${text.slice(0, 180)}…` : text;
  }
  function renderOrderDetail(order) {
    const tab = owner.detailTab || new URL(location.href).searchParams.get("section") || "overview";
    const tabs = [["overview", "订单资料"], ["agreement", "照护约定"], ["tasks", "任务与材料"], ["report", "服务报告"], ["cost", "费用与付款"], ["after", "取消与售后"]];
    let content = "";
    if (tab === "overview") {
      const visit = order.visitsV13?.[0];
      const needText = formatRequestNeed(order);
      const requested = record(order.requestParsed?.known);
      const start = visit?.plannedStart || requested.preferredStart;
      const end = visit?.plannedEnd || requested.preferredEnd;
      content = ownerDetailFields([["订单编号", order.id], ["创建时间", date(order.createdAt)], ["当前状态", ownerStatusLabel(order)], ["照护宠物", petName(order)], ["服务项目", SERVICE_NAMES[order.serviceType] || order.serviceType], [visit?.plannedStart ? "预约开始" : "期望开始", start ? date(start) : "待确认"], [visit?.plannedEnd ? "预约结束" : "期望结束", end ? date(end) : "待确认"], ["主人", order.owner?.displayName], ["服务方", order.provider?.businessName || (order.providerId ? "已选择服务方" : "尚未选择")], ["服务区域", order.district], ["上门地址", order.serviceAddress ? `${order.serviceAddress.city} ${order.serviceAddress.district} ${order.serviceAddress.detail}` : "尚未确认或当前无权查看"]]) + `<aside class="pw-care-need-box" data-testid="care-need-box"><strong>照护需求</strong><p>${h(needText)}</p></aside><div class="pw-care-detail-jumps"><button type="button" onclick="ownerOrderPanel('details','cost')">费用与付款 ›</button><button type="button" onclick="ownerOrderPanel('details','after')">取消与售后 ›</button></div>`;
    } else if (tab === "agreement") {
      content = ownerDetailFields([["协议版本", order.contracts?.[0] ? `v${order.contracts[0].version}` : "尚未生成"], ["主人确认", order.ownerConfirmedAt ? date(order.ownerConfirmedAt) : "尚未确认"], ["服务方确认", order.providerConfirmedAt ? date(order.providerConfirmedAt) : "尚未确认"]]) + `<div class="pw-progress-links"><button onclick="navigateTo('agreement')">查看完整协议与报价</button></div>`;
    } else if (tab === "tasks") {
      content = renderCollapsibleTaskLine(order) || `<p>尚未生成照护任务。</p>`;
    } else if (tab === "report") {
      content = `<p>${order.reportsV13?.length ? `已生成 ${h(order.reportsV13[0].version)} 版报告，可回查引用的证据及验收结果。` : "服务报告尚未生成。"}</p>${order.reportsV13?.length ? `<div class="pw-progress-links"><button onclick="navigateTo('report')">查看报告与验收</button></div>` : ""}`;
    } else if (tab === "cost") {
      const refunds = (order.complaints || []).filter((c) => c.refundCents > 0).map((c) => `<p class="pw-progress-text" data-refund-state="${h(c.refundState || "")}">模拟返还 ${money(c.refundCents)} · ${h(c.refundState === "DONE" ? "已入账" : c.refundState === "PENDING" ? "待执行" : "未执行")}<button type="button" class="pw-btn" onclick="ownerOpenAftersales('${h(c.id)}')">查看对应售后</button></p>`).join("");
      content = ownerOrderActions(order, true) + ownerDetailFields([["确认报价", money(order.contractReview?.quoteCents ?? order.priceCents)], ["付款模式", "模拟付款，不涉及真实扣款"], ["付款状态", order.payment?.paid ? "模拟付款成功" : "尚未模拟付款"], ["已付金额", order.payment?.paid ? money(order.payment.amountCents) : "未付款"], ["付款时间", order.payment?.paidAt ? date(order.payment.paidAt) : "尚未发生"], ["当前模拟余额", money(owner.wallet?.balanceCents)]]) + refunds;
    } else {
      const actions = owner.orderActions?.actions || owner.orderActions;
      content = (actions?.cancellations || []).map(c => `<article class="pw-progress-card"><strong>取消申请 · ${h(({ PENDING: "待处理", APPROVED: "已同意", DECLINED: "未同意" })[c.status] || c.status)}</strong><p>${h(c.reason)}</p><p class="pw-progress-meta">${h(date(c.createdAt))}</p>${c.decisionReason ? `<p>${h(c.decisionReason)}</p>` : ""}</article>`).join("") + (order.complaints || []).map(c => `<div class="pw-progress-links"><button onclick="ownerOpenAftersales('${h(c.id)}')">售后 ${h(c.complaintNo || c.id)} · ${h(window.ownerComplaintStatus?.(c.status) || "查看处理记录")}</button></div>`).join("") + renderUserOrderControls(order);
    }
    return `<div class="pw-order-tabs pw-care-detail-tabs" role="tablist" aria-label="本单相关资料">${tabs.map(([id, label]) => `<button type="button" role="tab" id="pw-care-tab-${id}" aria-controls="pw-care-details" aria-selected="${id === tab}" onclick="ownerOrderPanel('details','${id}')">${label}</button>`).join("")}</div><section class="pw-progress-card pw-care-detail-panel" id="pw-care-details" role="tabpanel" aria-labelledby="pw-care-tab-${h(tab)}">${content}</section>`;
  }
  function renderUserOrderControls(order) {
    const data = owner.orderActions?.actions || owner.orderActions || {};
    const permissions = data.permissions || {};
    return `<div class="pw-progress-links">${permissions.CANCEL_REQUEST ? `<button onclick="ownerCancelOrder('${h(order.id)}')">申请取消</button>` : ""}${permissions.HIDE ? `<button onclick="ownerPerformOrderAction('${h(order.id)}','HIDE')">从本人列表移除</button>` : ""}${permissions.RESTORE ? `<button onclick="ownerPerformOrderAction('${h(order.id)}','RESTORE')">恢复到本人列表</button>` : ""}${!["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(order.status) ? `<button onclick="ownerOpenAftersales()">申请售后 / 联系处理</button>` : ""}</div>`;
  }
  function careIllustration() {
    return '<span class="pw-care-illustration" aria-hidden="true"></span>';
  }
  function carePetPortrait(pet) {
    const photo = window.ownerPetPhoto(pet);
    return `<span class="pw-care-portrait" aria-hidden="true">${icon(pet, 26)}${photo ? `<img src="${h(photo)}" alt="" loading="lazy" onerror="this.remove()"/>` : ""}</span>`;
  }
  function careProgressHeader(detail, hasOrder) {
    return `<header class="pw-progress-head${hasOrder ? " pw-care-head-compact" : ""}">
      <button class="pw-care-back" type="button" onclick="ownerBackToOrders()">‹ 我的订单</button>
      <div class="pw-care-heading"><h1>${detail ? "本单详情" : "任务进度"}</h1></div>
      ${hasOrder ? `<button class="pw-care-panel-link" type="button" onclick="ownerOrderPanel('${detail ? "progress" : "details"}')">${detail ? "任务进度" : "订单详情"} ›</button>` : ""}
      ${careIllustration()}
    </header>`;
  }
  // Share the standalone SVG layers across orders without baking live content into the artwork.
  const progressLayers = {
    scene: "0 61 941 404", "header-button": "0 0 220 68", waiting: "0 0 234 88",
    flourish: "0 0 185 35", paw: "0 0 55 50", switch: "0 0 240 64",
    ticket: "0 0 880 170", "blank-ticket": "0 0 880 170", status: "0 0 234 88", step: "0 0 800 84", evidence: "0 0 800 400", action: "0 0 800 106",
    connector: "0 0 10 100", done: "0 0 56 56", pending: "0 0 56 56", flower: "0 0 63 46",
  };
  function progressArt(layer) {
    return `<svg class="ledger-art ledger-${layer}" viewBox="${progressLayers[layer]}" preserveAspectRatio="none" aria-hidden="true"><use href="/mobile-v2/progress-art/progress.svg#${layer}"/></svg>`;
  }
  function progressMasthead(order, label) {
    const name = SERVICE_NAMES[order.serviceType] || "宠物照护";
    const green = ["IN_PROGRESS", "COMPLETED"].includes(order.status);
    const status = order.status === "IN_PROGRESS" ? "上门中" : label;
    return `<header class="ledger-head">
      ${progressArt("scene")}
      <button class="pw-care-back" type="button" onclick="ownerBackToOrders()">${progressArt("header-button")}‹ 我的订单</button>
      <h1>任务进度${progressArt("paw")}${progressArt("flourish")}</h1>
      <button class="pw-care-panel-link" type="button" onclick="ownerOrderPanel('details')">${progressArt("header-button")}订单详情 ›</button>
      ${owner.orders.length > 1 ? `<div class="ledger-picker">${progressArt("switch")}<span aria-hidden="true">切换订单</span>${ownerOrderPicker(order)}</div>` : ""}
    </header>
    <section class="ledger-summary" data-status="${h(order.status)}">
      ${progressArt("ticket")}
      <div><h2>${h(petName(order))} · ${h(name)}</h2><p>订单 ${h(order.id.length > 12 ? order.id.slice(-8) : order.id)}</p></div>
      <span class="ledger-badge">${progressArt(green ? "status" : "waiting")}${h(status)}</span>
    </section>`;
  }
  function progressTimeline(track) {
    if (!track) return `<div class="pw-inline-error">进度暂时未加载，请重试。<button onclick="ownerReload()">重新加载</button></div>`;
    // The check-in has its own timestamp and dialog. Keep task evidence on the visit.
    const events = track.nodes.flatMap((node) => {
      const checkin = node.phase === "visit" && node.children?.find(child => child.id.endsWith(":checkin") && child.at);
      return checkin ? [checkin, node] : [node];
    });
    return `<ol class="ledger-track" aria-label="照护时间线">${events.map(node => {
      const accepted = node.phase === "plan" && node.state === "done" && node.children?.some(c => c.id === "plan:provider-accept" && c.state === "done");
      const title = accepted ? "宠托师已接单" : node.id.endsWith(":checkin") ? "到家签到" : node.title;
      const photos = progressEvidenceThumbs(node).slice(0, 2);
      const tasks = node.children?.filter(c => c.phase === "task" && progressEvidenceThumbs(c).some(ref => photos.some(photo => photo.id === ref.id)));
      const summary = tasks?.length ? tasks.slice(0, 2).map(task => task.title).join("、") : node.summary;
      const label = progressStates[node.state] || "待确认";
      const at = node.at ? new Date(node.at).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
      const meta = [node.actorLabel, node.at && date(node.at), label, node.summary, node.nextAction].filter(Boolean).join(" · ");
      return `<li class="ledger-event" data-state="${h(node.state)}">
        ${progressArt("connector")}${progressArt(node.state === "done" ? "done" : "pending")}
        <button type="button" class="ledger-entry" data-testid="progress-node" data-node-id="${h(node.id)}" title="${h(meta)}" aria-description="${h(meta)}" aria-haspopup="dialog" onclick="ownerOpenProgressNode('${h(node.id)}')">
          ${progressArt(photos.length ? "evidence" : "step")}
          <span class="ledger-event-title">
            ${node.state !== "done" ? `<small>${h(label)}</small>` : ""}
            ${at ? `<time datetime="${h(node.at)}">${h(at)}</time>` : ""}
            <strong>${h(title)}</strong>
          </span>
          ${photos.length ? `<span class="ledger-proof">
            <span>${h(summary)}</span>
            <span class="ledger-thumbs">${photos.map(ref => `<img class="pw-timeline-thumb" src="/api/evidences/${pathId(ref.id)}/preview" alt="${h(ref.label)}" loading="lazy" onerror="this.remove()">`).join("")}</span>
            <span>查看详情 ›</span>
          </span>` : ""}
        </button>
      </li>`;
    }).join("")}</ol>`;
  }
  renderProgressPage = function () {
    if (owner.loading) return loadingCard("正在加载订单");
    const order = activeOrder();
    if (!order) return `<div class="pw-progress">
      ${careProgressHeader(false, false)}${errorCard()}
      <section class="pw-care-empty">
        <header class="pw-first-ticket">
          <h2>还没有服务订单</h2>
          <p>照护记录随服务更新</p>
        </header>
        <h3>一次照护的三个步骤</h3>
        <ol class="pw-care-empty-steps" aria-label="照护流程">
          <li>确认照护方案</li><li>跟进上门服务</li><li>查看报告与验收</li>
        </ol>
        <button type="button" onclick="navigateTo('publish')" class="coral-sticker-btn journal-paw-action">发个需求</button>
      </section>
    </div>`;
    const detail = (owner.orderPanel || new URL(location.href).searchParams.get("panel")) === "details";
    const track = progressTrackForOrder(order);
    // 只在弹窗仍属于本单且节点可解析时重绘；否则关闭残留弹窗，绝不跨订单复用旧节点数据。
    if (progressModalState.open) {
      const open = owner.progressNodeOpen;
      const node = open && open.orderId === order.id ? progressNodeFor(open.id) : null;
      if (node) { if (typeof window.setV3Modal === "function") window.setV3Modal(progressDetailsModalHtml(node, order)); }
      else releaseProgressModal();
    }
    const needDetails = ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status) && !order.contractReview?.providerConfirmed;
    const reenter = needDetails
      ? `<button type="button" class="pw-reenter-details" data-testid="reenter-details" onclick="navigateTo('agreement');setTimeout(()=>ownerGoto('owner-details-form'),80)">继续填写照护资料 ›</button>`
      : "";
    const currentLabel = ownerStatusLabel(order);
    if (!detail) return `<div class="pw-progress pw-ledger-progress" data-testid="owner-order-progress" data-progress-scope="${h(progressScope())}">
      ${progressMasthead(order, currentLabel)}
      ${errorCard()}${progressTimeline(track)}
      ${track?.nextAction && !["COMPLETED", "SUBMITTED", "ACCEPTANCE_PENDING"].includes(order.status) ? `<p class="ledger-next">${h(track.nextAction)}</p>` : ""}
      ${ownerOrderActions(order, true)}${renderUserOrderControls(order)}${reenter}
      <button type="button" onclick="ownerReload()" class="pw-reload-link">${progressArt("flower")}刷新本单记录</button>
    </div>`;
    const pick = owner.orders.find((item) => item.id === order.id);
    const pet = owner.pets.find((item) => item.id === (order.pet?.id || order.petId)) || order.pet || pick?.pet;
    return `<div class="pw-progress care-file" data-testid="owner-order-progress" data-progress-scope="${h(progressScope())}">
      ${careProgressHeader(true, true)}
      ${errorCard()}
      <section class="care-ticket" data-status="${h(order.status)}">
        ${progressArt("ticket")}
        ${carePetPortrait(pet)}
        <div>
          <h2>${h(petName(order))} · ${h(SERVICE_NAMES[order.serviceType] || "宠物照护")}</h2>
          <p>订单 ${h(order.id.slice(-8))}</p>
        </div>
        <span class="ledger-badge">${progressArt(["IN_PROGRESS", "COMPLETED"].includes(order.status) && !orderMatchesFilter(order, "PAY") ? "status" : "waiting")}${h(currentLabel)}</span>
      </section>
      ${renderOrderDetail(order)}${reenter}
      ${orderSwitcher(order)}
      <button type="button" onclick="ownerReload()" class="pw-reload-link">刷新本单记录</button>
    </div>`;
  };
  window.ownerPay = () => {
    const order = activeOrder();
    if (!order || order.status !== "COMPLETED" || order.payment?.paid) return;
    void act(async () => {
      const data = await post(`/api/orders/${pathId(order.id)}/pay`, {});
      if (typeof showToast === "function") showToast(`已付款 ${money(data.payment?.amountCents)}，演示余额 ${money(data.payment?.balanceAfterCents)}`);
    });
  };
  // 历史会话：打开某一次会话。有订单就看它的任务完成进度（附对话记录），没有订单就回到那次对话。
  window.ownerOpenSession = (sessionId, orderId) => {
    void act(async () => {
      const data = await api(`/api/conversations/${pathId(sessionId)}`);
      owner.viewMessages = data.messages || [];
      owner.viewSessionId = sessionId;
      if (orderId) {
        owner.pinnedConversationId = "";
        await loadOrder(orderId);
        navigateTo("progress");
      } else {
        owner.pinnedConversationId = sessionId;
        history.pushState({}, "", `/mobile/publish?conversationId=${pathId(sessionId)}`);
        appState.currentPage = "publish";
      }
    });
  };
  // 订单进行中时，进度页每 10 秒静默比对，仅在状态/证据真正变化且未在输入时才局部重绘，彻底杜绝闪屏
  setInterval(() => {
    if (appState.role !== "owner" || appState.currentPage !== "progress" || owner.busy || owner.loading || document.visibilityState !== "visible") return;
    const order = activeOrder();
    if (!order || !ACTIVE_ORDER_STATUSES.includes(order.status)) return;
    const prevFp = orderFingerprint(order);
    void loadOrder(order.id).then(() => {
      if (appState.currentPage === "progress" && !owner.busy && !isUserEditingLocally() && orderFingerprint(activeOrder()) !== prevFp) {
        renderCurrentPage();
      }
    }).catch(() => undefined);
  }, 10000);
  simulateUploadMissingPhoto = () => { owner.error = "证据只能由服务方现场上传，主人不能模拟补传。"; renderCurrentPage(); };

  /** AI 核验没通过时，主人可以自己判断：确认这项服务没问题（以主人为准），或者让服务方补拍。 */
  /** 主人评判：AI 核验只是参考，每一项有照片或记录的任务都由主人选择“通过”或“不通过”。 */
  /** 已提交但 AI 还没出结论的任务显示“AI 核验中”（照片先发给主人，核验稍后完成）。 */
  const aiStateName = (task, state) => task.status === "SUBMITTED" && state === "SELF_REPORTED" ? "AI 核验中" : ((window.PetWorldVerification.stateText || {})[state] || state);
  function ownerOverrideBlock(task, report) {
    if (task.fulfillmentState === "HUMAN_CONFIRMED") return `<p class="text-[13.5px] font-bold text-[#477842] mt-2" data-testid="owner-confirmed">✓ 你已通过这项</p>`;
    const rejected = task.issues?.find((issue) => issue.type === "OWNER_REJECTED" && issue.status !== "RESOLVED");
    if (rejected) return `<p class="text-[13.5px] font-bold text-[#B5442E] mt-2" data-testid="owner-rejected">✗ 你已标记不通过：${h(rejected.reason)}</p>`;
    if (report?.status === "ACCEPTED" || !(task.status === "SUBMITTED" || (task.evidences || []).length)) return "";
    const failing = ["INSUFFICIENT", "INCONSISTENT", "HUMAN_REVIEW"].includes(task.fulfillmentState) || task.issues?.some((issue) => issue.status !== "RESOLVED");
    const verifying = task.fulfillmentState === "SELF_REPORTED" && !(task.verifications || []).length;
    const advice = verifying ? "AI 核验中（可先看照片直接选择）" : failing ? "AI 提示需重点核对" : "AI 参考：与要求相符";
    return `<div class="v4-ev-panel" data-testid="v4-evidence-review">
      <div class="v4-ev-ai-strip${failing ? " warn" : ""}">
        <span>${advice} · 最终以你为准</span>
      </div>
      <details class="pw-review-note"><summary>填写验收备注（选填）</summary>
      <input id="owner-confirm-reason-${h(task.id)}" maxlength="200" placeholder="验收备注（选填，如：已看过照片，吃得很香）" class="v4-ev-input">
      <div class="flex flex-wrap gap-1.5">${["已确认完成", "沟通清楚", "照片不清晰", "未按要求"].map((text) => `<button type="button" onclick="ownerReasonFill('${h(task.id)}', '${text}')" class="v4-ev-chip">${text}</button>`).join("")}</div>
      </details>
      <div class="grid grid-cols-3 gap-2 pt-1">
        <button type="button" onclick="ownerConfirmTask('${h(task.id)}')" ${owner.busy ? "disabled" : ""} class="v4-ev-btn-pass" data-testid="owner-confirm-task">通过</button>
        <button type="button" onclick="ownerRejectTask('${h(task.id)}')" ${owner.busy ? "disabled" : ""} class="v4-ev-btn-reject" data-testid="owner-reject-task">不通过</button>
        <button type="button" onclick="ownerDelegateTask('${h(task.id)}')" ${owner.busy ? "disabled" : ""} class="v4-ev-btn-ai" data-testid="owner-delegate-task">AI 判定</button>
      </div>
    </div>`;
  }
  window.ownerOverrideBlock = ownerOverrideBlock;
  window.ownerReasonFill = (taskId, text) => { const field = document.getElementById(`owner-confirm-reason-${taskId}`); if (field) { field.value = text; field.focus(); } };
  window.ownerConfirmTask = (taskId) => {
    const note = (document.getElementById(`owner-confirm-reason-${taskId}`)?.value || "").trim();
    void act(async () => { await post(`/api/tasks/${pathId(taskId)}/owner-confirm`, note ? { note } : {}); }, "已通过这项");
  };
  window.ownerDelegateTask = (taskId) => {
    void act(async () => {
      const result = await post(`/api/tasks/${pathId(taskId)}/owner-delegate`, {});
      const text = { AI_PASS: "AI 判定：通过", AI_REJECT: "AI 判定：不通过，已通知宠托师", WAITING_AI: "已交给 AI 判定，核验完成后自动处理", DECIDED: "这项已经处理过了" }[result?.status] || "已交给 AI 判定";
      if (typeof showToast === "function") showToast(text);
    });
  };
  window.ownerRejectTask = (taskId) => {
    const note = (document.getElementById(`owner-confirm-reason-${taskId}`)?.value || "").trim();
    void act(async () => { await post(`/api/tasks/${pathId(taskId)}/owner-reject`, note ? { note } : {}); }, "已标记不通过，宠托师会收到通知");
  };

  renderReportPage = function () {
    if (owner.loading) return loadingCard("正在加载报告");
    const order = activeOrder(), details = owner.reportDetails, report = details?.report;
    const fromPostcard = Boolean(postcardReturnFromQuery() || sanitizeLocalReturn(new URL(location.href).searchParams.get("returnTo")));
    const backLabel = fromPostcard ? "‹ 明信片" : "‹ 时间线";
    const backAction = "ownerReportBack()";
    if (!order) return `<div class="pw-report-page space-y-3"><header class="pw-report-head"><button type="button" class="pw-care-back" onclick="ownerBackToOrders()">‹ 我的订单</button><h1 class="font-hand">本单存档报告</h1></header>${emptyCard("还没有服务订单。")}</div>`;
    if (!report) return `<div class="pw-report-page space-y-3"><header class="pw-report-head"><button type="button" class="pw-care-back" onclick="${backAction}">${backLabel}</button><h1 class="font-hand">本单存档报告</h1></header>${errorCard()}${selectOrderButtons()}${emptyCard("报告尚未生成；签退后由服务方提交任务记录。")}</div>`;
    const tasks = details.tasks || [], items = new Map((report.snapshot?.items || []).map((item) => [item.taskId, item]));
    const gate = reportAcceptanceGate(details);
    const blocked = gate.blocked;
    const accepted = report.status === "ACCEPTED";
    const pet = owner.pets.find((item) => item.id === (order.pet?.id || order.petId)) || order.pet;
    const issueLabels = { OPEN: "待处理", WAITING_RESUBMISSION: "待补证", RECHECKING: "复核中", HUMAN_REVIEW: "人工复核", RESOLVED: "已解决", UNRESOLVED: "未解决" };
    const issueText = (issue) => (issue.reason || "").replace(/\b(BEFORE|AFTER|SINGLE)\b/g, (role) => ({ BEFORE: "服务前照片", AFTER: "服务后照片", SINGLE: "现场照片" })[role]);
    const issueRow = (issue) => {
      const blocking = isAcceptanceBlockingIssue(issue);
      const tag = issue.status === "RESOLVED" ? "已解决" : blocking ? "阻断整单验收" : "可见不阻断";
      return `<p class="pw-report-issue" data-blocking="${blocking ? "1" : "0"}">工单（${h(issueLabels[issue.status] || "处理中")} · ${tag}）${h(issueText(issue))}</p>`;
    };
    const orderIssueHtml = (details.orderIssues || []).length
      ? `<div class="pw-report-block" data-testid="report-order-issues"><h3 class="font-hand">订单级工单</h3>${details.orderIssues.map(issueRow).join("")}</div>`
      : "";
    const blockerBanner = !accepted && blocked
      ? `<aside class="pw-inline-error" data-testid="acceptance-blockers" role="status"><strong>工单处理后可整单验收</strong><ul>${gate.blockers.map((item) => `<li>${h(acceptanceBlockLabel(item.type))}：${h(item.reason)}${item.taskTitle ? `（${h(item.taskTitle)}）` : ""}</li>`).join("")}</ul></aside>`
      : "";
    const taskHtml = tasks.map((task) => {
      const item = items.get(task.id);
      const state = item?.fulfillmentState || task.fulfillmentState;
      const verification = window.PetWorldVerification.latest(task.verifications);
      const done = ["EVIDENCE_SUPPORTED", "HUMAN_CONFIRMED"].includes(state) || task.status === "DONE";
      const timeHint = task.completedAt || task.submittedAt;
      const resolved = (task.issues || []).filter((issue) => issue.status === "RESOLVED");
      const openIssues = (task.issues || []).filter((issue) => issue.status !== "RESOLVED");
      return `<article class="pw-report-task" data-state="${h(state || "")}" data-testid="report-task-${h(task.id)}">
        <div class="pw-report-task-head">
          <span class="pw-report-check" aria-hidden="true">${done ? "✓" : "·"}</span>
          <div class="pw-report-task-copy">
            <p class="pw-report-task-title">${h(task.title)}</p>
            <p class="pw-report-task-meta">${h(aiStateName(task, state))}${timeHint ? ` · ${h(date(timeHint))}` : ""}</p>
          </div>
        </div>
        ${openIssues.map(issueRow).join("")}
        ${verification || resolved.length ? `<details class="pw-verification-detail"><summary>查看核验详情${resolved.length ? ` · 已解决 ${resolved.length} 项` : ""}</summary>${verification ? window.PetWorldVerification.html(verification, h) : ""}${resolved.map(issueRow).join("")}</details>` : ""}
      </article>`;
    }).join("");
    const reviews = tasks.map((task) => {
      const controls = ownerOverrideBlock(task, report);
      return controls ? `<section class="pw-review-task"><h4>${h(task.title)} · 单项确认</h4>${controls}</section>` : "";
    }).join("");
    const evidence = tasks.flatMap((task) => (task.evidences || []).map((item) => ({ ...item, taskTitle: task.title })));
    const evidenceHtml = evidence.map((item) => {
      const src = `/api/evidences/${pathId(item.id)}/preview`;
      return `<button type="button" data-photo-preview data-photo-src="${h(src)}" data-photo-title="${h(item.taskTitle)}" data-photo-time="${h(date(item.receivedAt))}" class="polaroid-frame pw-report-polaroid cursor-pointer"><img src="${h(src)}" alt="${h(item.taskTitle)} ${h(item.evidenceRole)}" loading="lazy"><p class="font-note">${h(({ BEFORE: "服务前", AFTER: "服务后" })[item.evidenceRole] || item.taskTitle)}</p></button>`;
    }).join("");
    return `<div class="pw-report-page" data-testid="owner-report-page" data-order-id="${h(order.id)}" data-acceptance-blocked="${blocked ? "1" : "0"}">
      <div class="care-brand" aria-hidden="true"></div>
      <header class="pw-report-head">
        <button type="button" class="pw-care-back" onclick="${backAction}">${backLabel}</button>
        <div class="pw-care-heading"><h1>本单存档报告</h1></div>
        <span class="pw-report-status-pill" data-state="${h(report.status)}">${h(accepted ? "已验收" : blocked ? "工单阻断" : "待验收")}</span>
      </header>
      ${errorCard()}${blockerBanner}
      <section class="scrap-card-kraft pw-report-dossier">
        <div class="pw-report-dossier-clip" aria-hidden="true"></div>
        <div class="pw-report-dossier-top">
          ${carePetPortrait(pet)}
          <div class="min-w-0">
            <h2 class="font-hand">${h(petName(order))}的照护档案袋</h2>
            <p>报告 v${h(report.version)} · ${h(date(report.createdAt || order.updatedAt || order.createdAt))}</p>
          </div>
        </div>
        ${report.snapshot?.summary ? `<p class="pw-report-summary">${h(report.snapshot.summary)}</p>` : ""}
        ${orderIssueHtml}
        <div class="pw-report-block">
          <h3 class="font-hand">今天做了这些事</h3>
          <div class="pw-report-task-list">${taskHtml || '<p class="text-base">尚无任务记录</p>'}</div>
        </div>
        <div class="pw-report-block">
          <h3 class="font-hand">证据贴纸墙</h3>
          <div class="pw-report-evidence-wall">${evidenceHtml || '<p class="text-base">尚无照片证据</p>'}</div>
        </div>
        ${details.billing?.length ? `<div class="receipt-box pw-report-billing"><strong>费用记录</strong>${details.billing.map((item) => `<p>${h(item.feeType)} · 平台费用 ${money(item.platformFeeCents)} · ${h(item.state === "SIMULATED" ? "模拟计费" : item.state)}</p>`).join("")}</div>` : ""}
      </section>
      <section class="scrap-card pw-report-accept">
        <h3 class="font-hand">整单验收与评分</h3>
        ${reviews}
        ${accepted
          ? `<p class="pw-report-accepted">${window.petWorldIcon("owner", "owner-home-paw", 16)} 已于 ${date(report.acceptedAt)} 验收</p>`
          : `<button type="button" onclick="acceptReport()" ${blocked || owner.busy ? "disabled" : ""} class="coral-sticker-btn pw-report-accept-btn" data-testid="accept-report-btn">${blocked ? "工单处理后可验收" : "确认验收这一单"}</button>`}
        ${order.status === "COMPLETED" ? `<div class="pw-report-stars" role="group" aria-label="服务评分">${[1,2,3,4,5].map((score) => `<button type="button" onclick="setReportScore(${score})" class="score-star ${owner.score >= score ? "on" : ""}" aria-label="${score} 分">★</button>`).join("")}</div><button type="button" onclick="ownerRateService()" ${owner.score < 1 || owner.busy ? "disabled" : ""} class="pw-btn pw-btn-primary mt-2">提交服务评分</button>` : ""}
      </section>
      ${accepted ? ownerOrderActions(order, true) : ""}
      ${orderSwitcher(order)}
    </div>`;
  };
  acceptReport = () => { const report = owner.reportDetails?.report; if (!report || report.status === "ACCEPTED") return; void act(async () => { await api(`/api/reports/${pathId(report.id)}/accept`, { method: "POST" }); }); };
  setReportScore = (score) => { owner.score = score; renderCurrentPage(); };
  window.ownerRateService = () => { const order = activeOrder(); if (!order || !owner.score) return; void act(async () => { await post(`/api/orders/${pathId(order.id)}/rating`, { kind: "service", score: owner.score }); }); };

  renderArchivePage = function () {
    if (owner.loading) return loadingCard("正在加载档案");
    const pet = activePet();
    if (!pet) return `<div class="space-y-3"><h1 class="font-hand text-xl">小鱼干存折</h1>${errorCard()}${emptyCard("还没有宠物档案。在对话里描述它，确认草稿后会保存。", "去对话建档", "publish")}</div>`;
    const profile = record(pet.profile);
    const petOrders = owner.orders.filter((order) => (order.pet?.id === pet.id || order.petId === pet.id) && ["COMPLETED", "ARCHIVED"].includes(order.status));
    const profileLines = [["性格", profile.personality], ["饮食", profile.diet], ["禁忌", profile.taboos], ["照护提醒", profile.careNotes], ["毛色", profile.color]].filter(([, value]) => typeof value === "string" && value.trim());
    return `<div class="space-y-3.5 pt-1"><header class="flex items-center justify-between px-1"><div class="shrink-0"><h1 class="font-hand text-xl">小鱼干存折</h1><p class="text-base text-[#9A8578]">已完成的照护服务记录</p></div><div class="h-scroll-strip flex min-w-0 max-w-[55%] gap-1 overflow-x-auto whitespace-nowrap bg-[#FDEBDA] p-1 rounded-full">${owner.pets.map((item) => `<button onclick="ownerSwitchPet('${h(item.id)}')" class="shrink-0 px-2.5 py-0.5 rounded-full text-base ${item.id === pet.id ? "bg-[#E8674A] text-white" : ""}">${h(item.name)}</button>`).join("")}</div></header>${errorCard()}<div class="scrap-card-apricot p-4 relative"><div class="washi-tape-blue -top-2.5 right-6 rotate-2"></div><div class="flex items-center gap-3.5"><div class="w-16 h-16 rounded-2xl bg-[#FFFDF9] flex items-center justify-center text-3xl">${icon(pet)}</div><div><h2 class="font-hand text-xl">${h(pet.name)}</h2><p class="text-base text-[#5A4638]">${h(pet.species)}${pet.birthApprox ? ` · ${h(pet.birthApprox)}` : ""}</p></div></div><hr class="stitch-divider"><div class="space-y-2 text-base">${profileLines.length ? profileLines.map(([label, value]) => `<p><span class="font-bold">${h(label)}：</span>${h(value)}</p>`).join("") : '<p>档案详情尚未补充。</p>'}</div></div><div class="scrap-card p-3.5"><h3 class="font-hand text-lg">服务历史</h3>${petOrders.length ? petOrders.map((order) => `<button onclick="ownerOpenPetOrder('${h(order.id)}')" class="block w-full text-left border-b border-dashed py-2 text-base">${date(order.createdAt)} · ${h(ownerStatusLabel(order))} →</button>`).join("") : '<p class="text-base text-[#9A8578] mt-2">还没有服务记录。</p>'}</div></div>`;
  };
  window.ownerSwitchPet = (id) => { owner.selectedPetId = id; renderCurrentPage(); };
  switchPetArchive = (index) => { owner.selectedPetId = owner.pets[index]?.id || ""; renderCurrentPage(); };
  window.ownerOpenPetOrder = (id) => window.ownerOpenOrder(id, "report");

  function profileOrderCards() {
    const shown = owner.showAllOrders ? owner.orders : owner.orders.slice(0, 5);
    const cards = shown.map((order) => `
      <button type="button" data-order-card="${h(order.id)}" onclick="ownerOpenOrder('${h(order.id)}')" class="w-full rounded-xl border border-[#E7D8C6] bg-[#FFFDF9] p-3 text-left">
        <span class="flex items-center justify-between gap-2 text-base font-bold">
          <span class="min-w-0 truncate">${icon(order.pet)} ${h(petName(order))} · ${h(ownerStatusLabel(order))}</span>
          <span class="shrink-0 text-[#E8674A]">详情 →</span>
        </span>
        <span class="mt-1 block text-sm text-[#9A8578]">${date(order.createdAt)} · ${money(order.priceCents)}</span>
      </button>`).join("");
    return `<section class="scrap-card p-3.5 space-y-2 text-base"><div class="flex justify-between border-b border-dashed pb-2"><strong>${window.petWorldIcon("owner", "owner-order-receipt", 16)} 我的订单</strong>${owner.orders.length > 5 ? `<button onclick="ownerToggleAllOrders()" class="text-[#E8674A]">${owner.showAllOrders ? "收起" : "查看全部 →"}</button>` : ""}</div>${cards || '<p class="text-[#9A8578]">还没有订单。</p>'}</section>`;
  }
  window.ownerToggleAllOrders = () => { owner.showAllOrders = !owner.showAllOrders; renderCurrentPage(); };

  const profileAccountActions = () => `<section class="scrap-card p-3.5"><button onclick="ownerLogout(this)" class="w-full text-base text-[#B5442E] py-2">退出登录</button></section>`;
  window.ownerLogout = async function (button) {
    button.disabled = true;
    try {
      const response = await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
      if (!response.ok) throw new Error("退出没有完成，请重试");
      location.replace("/login");
    } catch (error) { owner.error = error instanceof Error ? error.message : "退出没有完成，请重试"; button.disabled = false; renderCurrentPage(); }
  };
  window.ownerOpenMeAccountMenu = function () {
    if (typeof window.setV3Modal !== "function") return;
    const displayName = h(owner.user?.displayName || "山海铲屎官");
    const roleText = owner.user?.sitterListed ? "进入宠托师" : "成为宠托师";
    window.setV3Modal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)window.setV3Modal('')">
      <section class="v3-modal-card pw-me-account-sheet" role="dialog" aria-modal="true" aria-label="账户与选项">
        <div class="v2-modal-head">
          <h2 class="v2-modal-title">${displayName}</h2>
          <button type="button" class="v2-modal-close" onclick="window.setV3Modal('')">关闭</button>
        </div>
        <div class="space-y-2 mt-2">
          <button type="button" class="pw-me-acc-btn" onclick="window.setV3Modal('');ownerRefreshData()">
            <span>刷新我的手账数据</span><span>↻</span>
          </button>
          <button type="button" class="pw-me-acc-btn" onclick="window.setV3Modal('');toggleRole()">
            <span>${roleText}</span><span>›</span>
          </button>
          <button type="button" class="pw-me-acc-btn is-danger" onclick="window.setV3Modal('');ownerLogout(this)">
            <span>退出当前登录</span><span>›</span>
          </button>
        </div>
      </section>
    </div>`);
  };
  renderProfilePage = function () {
    if (owner.loading) return loadingCard("正在加载我的手账");
    if (typeof window.setV3Modal === "function") window.setV3Modal("");
    if (owner.showHiddenOrders) {
      owner.showHiddenOrders = false;
      owner.selectedOrderId = "";
      owner.order = null;
      void reload(true);
    }
    const isCat = appState.companionType === "cat";
    const firstPet = activePet();
    const petCount = Number.isInteger(owner.activePetCount) ? owner.activePetCount : owner.pets.length;
    const visibleOrders = owner.showHiddenOrders ? [] : owner.orders;
    const pocketUrl = firstPet ? `/mobile/pocket?petId=${pathId(firstPet.id)}` : "/mobile/archive";
    const walletKnown = owner.wallet && Number.isSafeInteger(owner.wallet.balanceCents);
    const walletText = walletKnown ? money(owner.wallet.balanceCents) : "—";
    const walletLong = walletKnown && owner.wallet.balanceCents >= 100000;
    const rawName = String(owner.user?.displayName || "山海铲屎官");
    const nameLong = rawName.length > 4;
    const badges = countOrderBadges(visibleOrders);
    const badgeHtml = (n) => (n > 0 ? `<sup class="me-badge" aria-label="${n} 笔">${n > 99 ? "99+" : n}</sup>` : "");
    const stages = [
      ["ACTIVE", "进行中"],
      ["VERIFY", "待验收"],
      ["PAY", "待付款"],
      ["DONE", "已完成"],
    ];
    const artHref = "/mobile-v2/me-art/art.png";
    const pawSvg = `<svg class="me-paw" viewBox="0 0 50 45" aria-hidden="true"><g fill="currentColor" stroke="#ffefcf" stroke-width="1.1"><ellipse cx="7" cy="17" rx="6.3" ry="8.3" transform="rotate(-22 7 17)"/><ellipse cx="18.5" cy="9.3" rx="6.3" ry="8.9" transform="rotate(-5 18.5 9.3)"/><ellipse cx="33" cy="9.7" rx="6.2" ry="8.7" transform="rotate(15 33 9.7)"/><ellipse cx="43" cy="20" rx="6" ry="8.4" transform="rotate(22 43 20)"/><path d="M24 19C17 19 15 25 10 30C3 39 11 46 19 43Q24 41 29 43C39 47 46 38 39 31C33 25 32 19 24 19Z"/></g></svg>`;
    const arrowSvg = `<svg class="me-arrow" viewBox="0 0 12 20" aria-hidden="true"><path d="m2 2 8 8-8 8" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5"/></svg>`;
    const shortcutsHtml = stages.map(([id, label], i) => `
      <button type="button" onclick="ownerOpenOrders('${id}')" aria-label="${label}${badges[id] > 0 ? `，${badges[id]} 笔` : ""}">
        <svg aria-hidden="true" class="me-sticker" viewBox="${36 + i * 217.37} 689 217.37 206"><use href="#pw-me-paper-art"/></svg>
        <span>${label}</span>${badgeHtml(badges[id])}
      </button>`).join("");
    const ringBellJs = "if(window.PetWorldCompanion&&typeof window.PetWorldCompanion.open==='function'){window.PetWorldCompanion.open();}else{document.getElementById('pet-avatar-btn')?.click();}";
    return `<div class="pw-me-skeuo" data-testid="owner-profile-skeuo">
      <svg width="0" height="0" aria-hidden="true" style="position:absolute;pointer-events:none">
        <defs><image id="pw-me-paper-art" href="${artHref}" width="941" height="1672"/></defs>
      </svg>
      ${owner.error ? `<div class="me-tip-wrap">${errorCard()}</div>` : ""}
      <section class="me-hero">
        <svg aria-hidden="true" class="me-painting" viewBox="0 0 941 440" preserveAspectRatio="xMidYMax slice"><use href="#pw-me-paper-art"/></svg>
        <h1>我的手账屋${pawSvg}</h1>
        <svg class="me-flourish" viewBox="0 0 240 35" aria-hidden="true"><path d="M4 29C64-2 94 7 156 13S216 10 238 3" stroke-width="3"/><path d="M6 31Q45 11 94 9" stroke-width="5"/></svg>
        <button type="button" class="me-actor" onclick="ownerOpenMeAccountMenu()" aria-haspopup="dialog" aria-label="账户与选项：${h(rawName)}" title="${h(rawName)}">
          <b class="${nameLong ? "is-long" : ""}">${h(rawName)}</b>
        </button>
        <div class="me-role" aria-hidden="true">${pawSvg}主人</div>
        <button type="button" class="me-bell" onclick="${ringBellJs}" aria-label="唤起陪伴伙伴"></button>
        <button type="button" class="me-switch" onclick="toggleRole()" data-testid="become-sitter">${owner.user?.sitterListed ? "进入宠托师" : "成为宠托师"}</button>
      </section>

      <section class="me-ticket" aria-label="账户概览" data-wallet>
        <svg aria-hidden="true" class="me-painting" viewBox="0 440 941 179" preserveAspectRatio="none"><use href="#pw-me-paper-art"/></svg>
        <button type="button" onclick="navigateTo('archive')"><strong>${petCount}</strong><span>毛孩子</span></button>
        <button type="button" onclick="ownerOpenOrders('ALL')"><strong>${visibleOrders.length}</strong><span>照护订单</span></button>
        <button type="button" onclick="ownerToggleBalanceTip()"><strong class="${walletLong ? "is-long" : ""}">${walletText}</strong><span>演示余额</span></button>
      </section>

      <section class="me-orders" aria-labelledby="pw-me-order-title">
        <header>
          <h2 id="pw-me-order-title">${pawSvg}我的照护订单</h2>
          <button type="button" data-testid="me-orders-entry" onclick="ownerOpenOrders('ALL')">查看全部 ${arrowSvg}</button>
        </header>
        <div class="me-order-grid" role="navigation" aria-label="订单状态快捷入口">${shortcutsHtml}</div>
      </section>

      <section class="me-partners me-clay" aria-labelledby="pw-me-comp-title">
        <h2 id="pw-me-comp-title">${pawSvg}陪伴伙伴</h2>
        <button type="button" onclick="switchCompanion('cat')" aria-pressed="${isCat ? "true" : "false"}">
          <svg aria-hidden="true" class="me-sprite" viewBox="384 900 102 102" preserveAspectRatio="xMidYMid meet"><use href="#pw-me-paper-art"/></svg>
          <i class="me-radio"></i>小栖
        </button>
        <button type="button" onclick="switchCompanion('dog')" aria-pressed="${!isCat ? "true" : "false"}">
          <svg aria-hidden="true" class="me-sprite" viewBox="638 900 102 102" preserveAspectRatio="xMidYMid meet"><use href="#pw-me-paper-art"/></svg>
          <i class="me-radio"></i>阿浪
        </button>
      </section>

      <section class="me-links v3-me-group" aria-label="常用入口">
        <a class="me-clay" href="/addresses?next=%2Fmobile%2Fme" data-testid="me-addresses-entry">
          <svg aria-hidden="true" class="me-sprite me-house" viewBox="47 1021 135 108" preserveAspectRatio="xMidYMid meet"><use href="#pw-me-paper-art"/></svg>
          常用上门地址${arrowSvg}
        </a>
        <a class="me-clay" href="${pocketUrl}">
          <svg aria-hidden="true" class="me-sprite me-bag" viewBox="505 1018 128 112" preserveAspectRatio="xMidYMid meet"><use href="#pw-me-paper-art"/></svg>
          口袋陪伴空间${arrowSvg}
        </a>
      </section>

      <button type="button" class="me-night" onclick="ownerOpenMemorialPicker()" data-testid="me-keepsake-entry">
        <svg aria-hidden="true" class="me-painting" viewBox="0 1131 941 264" preserveAspectRatio="none"><use href="#pw-me-paper-art"/></svg>
        <span>星海时光馆</span>
        <span>选择宠物 ${arrowSvg}</span>
        <svg viewBox="0 0 240 22" aria-hidden="true"><path d="M4 14Q40 1 110 10T234 12" fill="none" stroke="currentColor" stroke-width="2"/></svg>
      </button>

      <div class="me-minor">
        <button type="button" onclick="ownerToggleBalanceTip()" data-testid="me-balance-explain">
          <svg aria-hidden="true" class="me-sprite me-info" viewBox="135 1404 44 44" preserveAspectRatio="xMidYMid meet"><use href="#pw-me-paper-art"/></svg>
          模拟余额说明
        </button>
        <button type="button" data-tour-me-card onclick="window.ShanHaiOnboardingTour?.restart?.()">
          <svg aria-hidden="true" class="me-sprite me-book" viewBox="600 1402 62 44" preserveAspectRatio="xMidYMid meet"><use href="#pw-me-paper-art"/></svg>
          新手教程
        </button>
      </div>

      ${owner.showBalanceTip ? `<div class="me-tip-wrap"><section class="me-tip-card" data-testid="balance-tip-card">
        <div class="font-bold text-[13px] text-[#3B2B21] mb-1">什么是站内演示余额？</div>
        <p class="text-[12px] text-[#6B5546] leading-relaxed m-0">当前为演示结算账户，新用户默认获赠 <b>¥500.00</b> 站内演示余额（当前剩余 <b>${walletText}</b>）。仅用于完整体验下单、现场验收结算扣款与取消订单原路退回流程，<b>不绑定、不扣除任何真实银行卡或微信资金</b>。</p>
      </section></div>` : ""}
    </div>`;
  };
  window.ownerToggleBalanceTip = () => { owner.showBalanceTip = !owner.showBalanceTip; renderCurrentPage(); };
  const SERVICE_TYPE_LABEL = (order) => SERVICE_NAMES[order.serviceType] || order.serviceType || "宠物照护";
  const ORDER_PROVIDER_LABEL = (order) => {
    const p = order.provider;
    if (!p) return order.providerId ? "服务方已接单" : "待确定服务方";
    return p.businessName || p.displayName || "服务方";
  };
  const ORDER_TIME_LABEL = (order) => {
    const visit = Array.isArray(order.visitsV13) ? order.visitsV13[0] : null;
    const planned = visit?.plannedStart || order.preferredStart;
    if (planned) return { label: "预约", text: date(planned) };
    return { label: "创建", text: date(order.createdAt) };
  };
  const ORDER_PROGRESS_LABEL = (order) => {
    const tasks = extractOrderTasks(order);
    if (!tasks.length) return hasReport(order) ? "已生成服务报告" : ownerStatusLabel(order);
    const total = tasks.length;
    const done = tasks.filter((t) => t.fulfillmentState === "HUMAN_CONFIRMED" || t.fulfillmentState === "EVIDENCE_SUPPORTED" || t.status === "SUBMITTED").length;
    if (!total) return "待确认";
    return `任务进度 ${done}/${total}`;
  };
  function ownerOrderCardHtml(o) {
    const canCancel = ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(o.status);
    const pet = owner.pets.find((p) => p.id === (o.pet?.id || o.petId)) || o.pet;
    const time = ORDER_TIME_LABEL(o);
    const needsPayment = orderMatchesFilter(o, "PAY");
    const needsReview = orderMatchesFilter(o, "VERIFY");
    const openDetail = `ownerOpenOrder('${h(o.id)}','details')`;
    const next = needsPayment ? `ownerOpenOrder('${h(o.id)}','details','cost')` : needsReview ? `ownerOpenOrder('${h(o.id)}','report')` : openDetail;
    const openProgress = `ownerOpenOrder('${h(o.id)}','progress')`;
    const tail = o.id ? o.id.slice(-8) : "";
    const moneyText = money(o.priceCents);
    const eventLine = orderMatchesFilter(o, "VERIFY") ? "报告已生成，请查看照护记录与现场材料。" : orderRecentEventLine(o);
    const overdue = orderPayOverdue(o);
    const canReport = hasReport(o);
    const canContact = !["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(o.status);
    return `<article class="pw-order-card" role="button" tabindex="0" data-testid="order-list-card" data-order-card="${h(o.id)}" aria-label="${h(petName(o))} ${h(SERVICE_TYPE_LABEL(o))} ${h(ownerStatusLabel(o))}" onclick="${openDetail}" onkeydown="if(event.target===this && (event.key==='Enter'||event.key===' ')){event.preventDefault();${openDetail}}">
      <div class="pw-oc-row pw-oc-top">
        <span class="pw-oc-provider" title="${h(ORDER_PROVIDER_LABEL(o))}">${h(ORDER_PROVIDER_LABEL(o))}</span>
        <span class="pw-oc-status-wrap">
          ${overdue ? `<span class="pw-oc-overdue">待付款已超 24 小时</span>` : ""}
          <span class="pw-oc-status v4-status-badge status-${h(o.status)}">${h(ownerStatusLabel(o))}</span>
        </span>
      </div>
      <div class="pw-oc-care">
        ${carePetPortrait(pet)}
        <div class="pw-oc-care-text">
          <div class="pw-oc-pet"><strong>${h(petName(o))} · ${h(SERVICE_TYPE_LABEL(o))}</strong></div>
          <p class="pw-oc-time"><span class="pw-oc-time-label">${h(time.label)}</span> <span class="pw-oc-time-value">${h(time.text)}</span></p>
          <p class="pw-oc-progress-text">${h(ORDER_PROGRESS_LABEL(o))}</p>
        </div>
        <strong class="pw-oc-money">${h(moneyText)}</strong>
      </div>
      ${eventLine ? `<p class="pw-oc-event">${h(eventLine)}</p>` : ""}
      <div class="pw-oc-row pw-oc-foot">
        <span class="pw-oc-orderId">订单 ${h(tail)} <button type="button" class="pw-oc-copy" onclick="event.stopPropagation();ownerCopyOrderId('${h(o.id)}')" aria-label="复制订单号">复制</button></span>
        <span class="pw-oc-actions pw-oc-actions-main">
          <button type="button" class="pw-oc-btn-primary" onclick="event.stopPropagation();${next}">${needsPayment ? "去模拟付款" : needsReview ? "查看并验收" : "查看订单详情"}</button>
          ${["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(o.status) ? "" : `<button type="button" class="pw-oc-btn-ghost" onclick="event.stopPropagation();${openProgress}">任务进度</button>`}
        </span>
        <span class="pw-oc-actions pw-oc-actions-more">
          ${canCancel ? `<button type="button" class="pw-oc-btn-ghost" onclick="event.stopPropagation();ownerCancelOrder('${h(o.id)}')">取消订单</button>` : ""}
          ${needsPayment || needsReview ? `<button type="button" class="pw-oc-btn-ghost" onclick="event.stopPropagation();${openDetail}">订单详情</button>` : canReport ? `<button type="button" class="pw-oc-btn-ghost" onclick="event.stopPropagation();ownerOpenOrder('${h(o.id)}','report')">查看报告</button>` : ""}
          ${canContact ? `<button type="button" class="pw-oc-btn-ghost" onclick="event.stopPropagation();ownerContactPlatform('${h(o.id)}')">联系平台</button>` : ""}
        </span>
      </div>
    </article>`;
  }
  function ownerFilteredOrders() {
    const filter = owner.orderFilter || "ALL";
    return (owner.orders || []).filter((o) => orderMatchesFilter(o, filter) && orderMatchesSearch(o, owner.orderSearch));
  }
  function ownerOrderListInnerHtml(filtered) {
    const limit = Math.max(10, Number(owner.visibleCount) || 10);
    const visible = filtered.slice(0, limit);
    if (!filtered.length) {
      return `<div class="v4-empty-box"><p class="text-[13.5px] text-[#8B7668] mb-3">${owner.orderSearch?.trim() ? "没有符合搜索的照护订单" : "当前分类下还没有照护订单"}</p><button type="button" onclick="ownerStartNewChat()" class="v4-btn-primary">＋ 去发新需求</button></div>`;
    }
    const cards = visible.map((o) => ownerOrderCardHtml(o)).join("");
    const more = filtered.length > visible.length
      ? `<button type="button" class="pw-order-load-more" id="pw-order-load-more" onclick="ownerLoadMoreOrders()">加载更多（还有 ${filtered.length - visible.length} 笔）</button>`
      : "";
    return `${cards}${more}`;
  }
  function persistOrderFilter() {
    if (appState.currentPage !== "orders") return;
    const url = new URL(location.href);
    if (owner.orderFilter === "ALL") url.searchParams.delete("filter");
    else url.searchParams.set("filter", owner.orderFilter);
    history.replaceState(history.state, "", url);
  }
  function ownerRefreshOrderList() {
    const list = document.getElementById("pw-order-list");
    if (!list) return;
    const filtered = ownerFilteredOrders();
    list.innerHTML = ownerOrderListInnerHtml(filtered);
    const count = document.querySelector(".pw-orders-count");
    if (count) count.textContent = `共 ${filtered.length} 笔`;
  }
  function ownerSyncOrderFilterUi() {
    const filter = owner.orderFilter || "ALL";
    document.querySelectorAll(".pw-order-filters [data-filter]").forEach((btn) => {
      const on = btn.getAttribute("data-filter") === filter;
      btn.setAttribute("aria-selected", on ? "true" : "false");
      btn.classList.toggle("active", on);
    });
  }
  /** 只拉订单列表并原地换列表，不整页重绘（切筛选 / 点刷新时用）。 */
  let listRequest = 0;
  async function refreshOrdersAsync({ keepScroll = true } = {}) {
    const request = ++listRequest;
    const hidden = owner.showHiddenOrders;
    const main = document.getElementById("main-content");
    const scrollTop = keepScroll && main ? main.scrollTop : 0;
    const list = document.getElementById("pw-order-list");
    if (list) list.setAttribute("aria-busy", "true");
    try {
      const result = await listAllOrders(hidden);
      if (request !== listRequest || hidden !== owner.showHiddenOrders) return;
      owner.orders = result.orders || [];
      owner.error = "";
    } catch (cause) {
      if (request !== listRequest || hidden !== owner.showHiddenOrders) return;
      owner.error = cause instanceof Error ? cause.message : "订单列表暂时无法加载";
    } finally {
      if (list && request === listRequest) list.removeAttribute("aria-busy");
    }
    ownerSyncOrderFilterUi();
    ownerRefreshOrderList();
    const errSlot = document.querySelector(".pw-orders-page [role='alert']");
    if (owner.error && !errSlot && appState.currentPage === "orders") {
      // 错误条依赖整页渲染；仅在必要时补一次轻量重绘
      renderCurrentPage();
    } else if (!owner.error && errSlot) {
      errSlot.remove();
    }
    if (keepScroll && main) main.scrollTop = scrollTop;
  }
  window.ownerRefreshData = () => {
    if (appState.currentPage === "orders") {
      void refreshOrdersAsync({ keepScroll: true });
      return;
    }
    void reload(true);
  };
  window.ownerOpenOrders = (filter = "ALL") => {
    const needReload = Boolean(owner.showHiddenOrders);
    owner.showHiddenOrders = false;
    owner.orderFilter = filter || "ALL";
    owner.orderSearch = "";
    owner.visibleCount = 10;
    if (needReload) {
      owner.selectedOrderId = "";
      owner.order = null;
      navigateTo("orders");
      void refreshOrdersAsync({ keepScroll: false });
      return;
    }
    navigateTo("orders");
  };
  window.ownerSearchOrders = (value) => {
    owner.orderSearch = String(value ?? "");
    owner.visibleCount = 10;
    ownerRefreshOrderList();
  };
  window.ownerLoadMoreOrders = () => {
    owner.visibleCount = (Number(owner.visibleCount) || 10) + 10;
    ownerRefreshOrderList();
  };
  window.ownerScrollOrdersTop = () => {
    const main = document.getElementById("main-content");
    if (main) main.scrollTo({ top: 0, behavior: "smooth" });
    else scrollTo({ top: 0, behavior: "smooth" });
  };
  window.ownerCopyOrderId = async (orderId) => {
    const text = String(orderId || "");
    if (!text) return;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch { /* fall through to textarea */ }
    if (!ok) {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.left = "-9999px";
        document.body.appendChild(area);
        area.select();
        ok = document.execCommand("copy");
        area.remove();
      } catch { ok = false; }
    }
    say(ok ? "订单号已复制" : "复制失败，请长按手动复制");
  };
  window.ownerContactPlatform = async (orderId) => {
    if (!orderId || owner.busy) return;
    try {
      owner.busy = true;
      await loadOrder(orderId);
      window.ownerOpenAftersales?.();
    } catch (reason) {
      owner.error = reason instanceof Error ? reason.message : "暂时打不开售后";
      say(owner.error);
      renderCurrentPage();
    } finally {
      owner.busy = false;
    }
  };
  window.ownerOpenOrderAftersales = (orderId) => window.ownerContactPlatform(orderId);
  window.ownerSetOrderFilter = (tab) => {
    const hidden = tab === "HIDDEN";
    const wasHidden = Boolean(owner.showHiddenOrders);
    owner.orderFilter = tab;
    persistOrderFilter();
    owner.visibleCount = 10;
    ownerSyncOrderFilterUi();
    if (wasHidden !== hidden) {
      owner.showHiddenOrders = hidden;
      owner.orders = [];
      ownerRefreshOrderList();
      owner.selectedOrderId = "";
      owner.order = null;
      void refreshOrdersAsync({ keepScroll: true });
      return;
    }
    ownerRefreshOrderList();
  };

  window.renderOrdersPage = function () {
    if (owner.loading) return loadingCard("正在加载照护订单");
    const filter = owner.orderFilter || "ALL";
    if (!Number.isFinite(Number(owner.visibleCount)) || owner.visibleCount < 10) owner.visibleCount = 10;
    const tabs = [
      { id: "ALL", label: "全部" },
      { id: "ACTIVE", label: "进行中" },
      { id: "VERIFY", label: "待验收" },
      { id: "PAY", label: "待付款" },
      { id: "DONE", label: "已完成" },
      { id: "CANCELLED", label: "已取消" },
      { id: "HIDDEN", label: "已移除" },
    ];
    const filtered = ownerFilteredOrders();
    const pills = tabs.map((t) => `<button type="button" role="tab" aria-selected="${filter === t.id}" data-filter="${t.id}" onclick="ownerSetOrderFilter('${t.id}')" class="v4-filter-pill${filter === t.id ? " active" : ""}">${t.label}</button>`).join("");
    const listHtml = ownerOrderListInnerHtml(filtered);
    return `<div class="pw-orders-page" data-testid="orders-page">
      <div class="care-brand" aria-hidden="true"></div>
      <header class="pw-orders-head">
        <button type="button" class="pw-orders-back" onclick="navigateTo('profile')" aria-label="返回我的"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span>我的</span></button>
        <div class="pw-care-heading"><h1 class="pw-orders-title font-hand">我的照护订单</h1></div>
        <button type="button" class="pw-orders-publish" onclick="navigateTo('publish')" aria-label="发需求">发需求</button>
      </header>
      ${errorCard()}
      <div class="care-find">
      <label class="pw-order-search">
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="5.5"/><path d="m14.2 14.2 4.5 4.5"/></svg>
        <input type="search" aria-label="搜索订单" value="${h(owner.orderSearch || "")}" placeholder="搜索订单" autocomplete="off" enterkeyhint="search" oninput="ownerSearchOrders(this.value)">
      </label>
      <button type="button" class="pw-refresh-btn pw-refresh-icon" onclick="ownerRefreshData()" aria-label="刷新订单" title="刷新">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 10-2.34 5.66M20 12V6m0 6h-6"/></svg>
      </button>
      </div>
      <div class="pw-order-filters" role="tablist" aria-label="订单分类">${pills}</div>
      <p class="pw-orders-count" aria-live="polite">共 ${filtered.length} 笔</p>
      <div class="pw-order-list" id="pw-order-list">${listHtml}</div>
      <button type="button" class="pw-orders-top" id="pw-orders-top" hidden onclick="ownerScrollOrdersTop()" aria-label="回到顶部">回到顶部</button>
    </div>`;
  };
  window.ownerToggleMeOrders = () => { ownerOpenOrders("ALL"); };

  const originalNavigate = navigateTo;
  navigateTo = function (page) {
    if (appState.role !== "owner") { originalNavigate(page); return; }
    if (!window.__MOBILE_ROUTE_CONFIG__ && !owner.loading && page !== "progress" && page !== "report" && page !== "agreement" && new URL(location.href).searchParams.has("orderId")) {
      history.replaceState({}, "", orderUrl(null));
    }
    if (appState.role === "owner" && page === "publish" && !owner.conversation?.conversationId && !owner.loading) {
      appState.currentPage = "publish";
      applyRoleChrome(); updateTabHighlight();
      void act(async () => { await ensureConversation(); appState.currentPage = "publish"; });
      return;
    }
    if (page === "progress") {
      if (appState.currentPage === "orders" && owner.showHiddenOrders) {
        owner.showHiddenOrders = false;
        owner.orderFilter = "ALL";
        owner.orders = [];
        owner.order = null;
        owner.selectedOrderId = "";
        void reload();
      }
      if (!owner.loading) {
        owner.orderPanel = "progress";
        owner.detailTab = "overview";
      }
    }
    const leavingHidden = owner.showHiddenOrders && !["orders", "progress", "report", "agreement"].includes(page);
    if (leavingHidden) {
      owner.showHiddenOrders = false;
      owner.orderFilter = "ALL";
      owner.orders = [];
      owner.selectedOrderId = "";
      owner.order = null;
      void reload();
    }
    appState.currentPage = page;
    applyRoleChrome(); updateTabHighlight();
    const messages = {
      home: "来看看今天的照护记录吧。", publish: "说说这次照护需要什么。",
      agreement: "请核对草案、报价和条款。", progress: "订单进度来自服务记录。",
      report: "报告中的证据来自现场提交。", archive: "翻翻已保存的档案。", profile: "常用地址和订单都在这里。",
    };
    updateCompanionUI(page === "progress" ? "flag" : page === "report" ? "medal" : "note", messages[page] || "我会继续整理。");
    renderCurrentPage();
  };
  // Escape 由进度节点弹窗自身的捕获阶段 handler 处理（见 releaseProgressModal / ownerOpenProgressNode），
  // 此处不再重复注册，避免与焦点捕获互相抢事件。
  window.addEventListener("DOMContentLoaded", () => {
    window.addEventListener("popstate", () => {
      if (appState.role !== "owner") return;
      const orderId = new URL(location.href).searchParams.get("orderId");
      if (!orderId) { appState.currentPage = window.PetWorldNavigation?.currentView() || "profile"; renderCurrentPage(); return; }
      appState.currentPage = window.PetWorldNavigation?.currentView() || "progress";
      if (appState.role === "owner") void showOrder(orderId, appState.currentPage);
    });
    document.getElementById("main-content")?.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      // 节点弹窗内的证据大图：不替换弹窗容器，改为在弹窗内叠加一层 proof 层，关闭后仍回到原节点上下文。
      const nodePhoto = target?.closest("[data-node-photo]");
      if (nodePhoto) { openNodeProofOverlay(nodePhoto.dataset.photoSrc || "", nodePhoto.dataset.photoTitle || "", nodePhoto.dataset.photoTime || ""); return; }
      const preview = target?.closest("button[data-photo-preview]");
      if (preview) { openPhotoModal(preview.dataset.photoSrc || "", preview.dataset.photoTitle || "", preview.dataset.photoTime || ""); return; }
      // 订单分类 tab 的拖拽滑动：仅在 pointer 拖动距离>阈值时才当作滑动，否则仍走原生 click
      const filters = target?.closest(".pw-order-filters"); if (filters) bindFilterDrag(filters);
    });
    // 订单列表：回顶按钮 + 接近底部时加载更多（不整页重绘）
    let ordersScrollLoadLock = false;
    document.getElementById("main-content")?.addEventListener("scroll", () => {
      if (appState.currentPage !== "orders") return;
      const main = document.getElementById("main-content");
      const topBtn = document.getElementById("pw-orders-top");
      if (topBtn && main) topBtn.hidden = main.scrollTop < 280;
      if (!main || owner.busy || ordersScrollLoadLock) return;
      const nearBottom = main.scrollTop + main.clientHeight >= main.scrollHeight - 80;
      if (!nearBottom) return;
      const filtered = ownerFilteredOrders();
      const limit = Math.max(10, Number(owner.visibleCount) || 10);
      if (filtered.length <= limit) return;
      ordersScrollLoadLock = true;
      ownerLoadMoreOrders();
      setTimeout(() => { ordersScrollLoadLock = false; }, 400);
    }, { passive: true });
    // 让订单分类 tab 支持鼠标/触摸拖动滑动（普通点击仍然选择 filter）
    const filtersEl = document.querySelector(".pw-order-filters"); if (filtersEl) bindFilterDrag(filtersEl);
    // 若是手机竖屏，给页面 body 注入工作区宽度（用于卡片响应式）
    document.documentElement.style.setProperty("--pw-order-card-h", "220px");
    void reload();
  });
  // 分类 tab 拖动滑动：手指/鼠标按住横向拖动；结束时若位移超过阈值则不触发对应的 filter 选择
  let filterDragBound = new WeakSet();
  const DRAG_THRESHOLD = 6;
  function bindFilterDrag(el) {
    if (!el || filterDragBound.has(el)) return;
    filterDragBound.add(el);
    let pressing = false, dragging = false, startX = 0, startY = 0, startLeft = 0, pointerId = null;
    const onDown = (ev) => {
      if (ev.pointerType === "mouse" && ev.button !== 0) return;
      pressing = true; dragging = false; startX = ev.clientX; startY = ev.clientY; startLeft = el.scrollLeft;
      pointerId = ev.pointerId;
      // 关键：pointerdown 时绝不 setPointerCapture，否则普通点击会被重定向到父级、原生点击/横向平移被吞掉。
    };
    const onMove = (ev) => {
      if (!pressing || pointerId !== ev.pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging) {
        if (Math.abs(dx) <= DRAG_THRESHOLD || Math.abs(dx) <= Math.abs(dy)) return; // 竖向为主：交给原生滚动
        dragging = true;
        el.classList.add("is-dragging");
        // 只有确认是横向拖动之后才捕获指针，普通点击与触摸平移都不受影响。
        try { el.setPointerCapture?.(ev.pointerId); } catch { /* 已释放则忽略 */ }
      }
      el.scrollLeft = startLeft - dx;
      if (ev.cancelable) ev.preventDefault();
    };
    const finish = (ev) => {
      if (!pressing) return;
      const wasDragging = dragging;
      pressing = false; dragging = false;
      el.classList.remove("is-dragging");
      if (pointerId !== null) { try { el.releasePointerCapture?.(pointerId); } catch { /* 已释放则忽略 */ } }
      pointerId = null;
      if (wasDragging) {
        // 拖动结束时仅吞掉紧跟着的那一次 click，普通点击从未被拦截。
        const stop = (ce) => { ce.stopPropagation(); ce.preventDefault(); el.removeEventListener("click", stop, true); };
        el.addEventListener("click", stop, true);
        setTimeout(() => el.removeEventListener("click", stop, true), 60);
      }
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", finish);
    el.addEventListener("pointercancel", finish);
  }
  window.PetWorldOrderUI = { getOrder: activeOrder, getActions: () => owner.orderActions, api, post, act, reload: () => reload(true), escape: h };
  window.petWorldOwnerReady = true;
})();
