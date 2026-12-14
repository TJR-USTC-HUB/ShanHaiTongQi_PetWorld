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
  const SERVICE_NAMES = { PET_HOME_VISIT: "上门喂养照护", CAT_HOME_VISIT: "上门喂养照护", PET_GROOMING: "洗护美容", DOG_WALKING: "遛狗" };
  const record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const orderStatus = {
    DRAFT: "草稿", NEEDS_INFO: "待补充", PLAN_REVIEW: "方案待确认", PROVIDER_PENDING: "等待服务方接单",
    CONFIRMED: "双方已确认", IN_PROGRESS: "照护进行中", SUBMITTED: "报告待提交",
    ACCEPTANCE_PENDING: "等待主人验收", COMPLETED: "已完成", ARCHIVED: "已归档", CANCELLED: "已取消",
  };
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
    const pet = owner.pets.find((item) => item.id === avatarPetId);
    if (!pet) return;
    const previewUrl = URL.createObjectURL(file);
    const dialog = document.createElement("div");
    dialog.className = "fixed inset-0 z-[100] flex items-center justify-center bg-[#3B2B21]/60 p-5";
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
        await api(`/api/pets/${pathId(pet.id)}/avatar`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ mediaId: upload.media.id }) });
        close();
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
    for (const message of messages) {
      for (const card of Array.isArray(message.card) ? message.card : []) {
        if (card?.data?.draftId && (card.mode === "real" || card.mode === "fake")) modes.set(`${card.kind}:${card.data.draftId}`, card.mode);
      }
    }
    const cards = (conversation?.petDrafts || []).filter((draft) => !draft.confirmedPetId).map((draft) => ({
      id: draft.draftId, kind: "PET_PROFILE_CONFIRM", data: draft, mode: modes.get(`PET_PROFILE_CONFIRM:${draft.draftId}`),
    }));
    if (conversation?.requestDraft && !conversation.orderId) {
      const draft = conversation.requestDraft;
      cards.push({ id: draft.draftId, kind: "REQUEST_CONFIRM", data: draft, mode: modes.get(`REQUEST_CONFIRM:${draft.draftId}`) });
    }
    return cards;
  }
  async function listAllOrders() {
    const orders = [];
    let page = 1;
    let pageCount = 1;
    do {
      const result = await api(`/api/orders?page=${page}&pageSize=50${owner.showHiddenOrders ? "&hidden=true" : ""}`);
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
  async function loadOrder(orderId) {
    const seq = ++orderLoadSeq;
    if (!orderId) { owner.order = null; owner.candidates = []; owner.reportDetails = null; owner.track = null; owner.orderActions = null; syncConsent(null); return; }
    let data;
    try { data = await api(`/api/orders/${pathId(orderId)}`); }
    catch (reason) {
      if (isMissingOrderError(reason)) {
        const dropped = dropOrderEverywhere(orderId);
        const next = (owner.orders || []).map((item) => item).sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || ""))).find((item) => item.id);
        if (next) { await loadOrder(next.id); return; }
        void dropped;
        syncConsent(null);
        if (!owner.loading) renderCurrentPage();
        return;
      }
      throw reason;
    }
    if (seq !== orderLoadSeq) return; // 已经有更新的选择，丢弃这次较早发出的结果
    if (activeOrder()?.id !== orderId) { progressNodeIndex.orderId = ""; progressNodeIndex.nodes = new Map(); }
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
      if (orderFromUrl && appState.role === "owner") {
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
    let opened = false;
    await act(async () => {
      const created = await api("/api/conversations", { method: "POST", body: JSON.stringify({ fresh: true }) });
      const cid = created?.conversation?.conversationId || created?.conversation?.id || created?.id || "";
      if (!cid) throw new Error("新会话尚未创建，请重试");
      const detail = await api(`/api/conversations/${pathId(cid)}`);
      owner.pinnedConversationId = cid;
      owner.viewSessionId = "";
      owner.viewMessages = [];
      owner.selectedOrderId = "";
      owner.order = null;
      owner.conversation = detail.conversation;
      owner.messages = detail.messages || [];
      owner.cards = cardsFromConversation(owner.conversation, owner.messages);
      owner.quickReplies = detail.quickReplies || null;
      owner.pendingMessage = null;
      owner.progress = [];
      owner.error = "";
      owner.quoteAccepted = false;
      owner.termsAccepted = false;
      owner.draftModalId = "";
      const input = document.getElementById("chat-input");
      if (input) input.value = "";
      history.replaceState({}, "", `/mobile/publish?conversationId=${encodeURIComponent(cid)}`);
      appState.currentPage = "publish";
      opened = true;
    }, "已开启新对话，直接告诉小栖需求吧");
    return opened;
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
  function homeGreeting() {
    const hour = new Date().getHours();
    if (hour < 11) return "早上好";
    if (hour < 14) return "中午好";
    if (hour < 18) return "下午好";
    return "晚上好";
  }

  const homePreviewPet = { name: "奶糖", species: "猫", birthApprox: "2022" };

  function companionHomeEntry(currentPet) {
    const pet = currentPet || homePreviewPet;
    const greet = homeGreeting();
    const profile = record(pet.profile);
    const breed = profile.breed || pet.species || "毛孩子";
    const age = profile.age || (pet.birthApprox ? String(pet.birthApprox).replace(/^(\d{4})$/, "$1年生") : "");
    const sex = profile.sex || profile.gender || "";
    const meta = [age, breed, sex].filter(Boolean).join(" · ");
    const weight = profile.weightKg || profile.weight || "";
    return `<section class="home-b-hero" data-testid="companion-home" ${currentPet ? `data-companion-pet="${h(pet.id)}"` : 'data-home-preview'}>
      <div class="home-b-back-polaroids" aria-hidden="true"><i></i><i></i></div>
      <div class="home-b-sheet home-b-sheet-with-id">
        <img class="home-b-paper" src="/assets/home-b/sheet-greeting-torn.png" alt="" aria-hidden="true">
        <div class="home-b-sheet-body">
          <p class="home-b-sheet-kicker">${h(greet)}，铲屎官</p>
          <h2 class="home-b-sheet-title" data-length="${Math.min(5, Array.from(pet.name).length)}">今天也要一起<br>好好照顾<em>${h(pet.name)}</em>呀</h2>
          <svg class="home-b-sheet-heart" aria-hidden="true" viewBox="0 0 106 35"><path d="M2 31C33 27 33 -8 20 10C7 -8 -4 10 12 23C30 39 65 -2 101 14"/></svg>
          <p class="home-b-sheet-note">记录点滴，了解它，爱它如初。</p>

        </div>
      </div>
      <button type="button" onclick="navigateTo('archive')" class="home-b-idcard" aria-label="${currentPet ? h(pet.name) + '的档案卡' : '奶糖示例，进入宠物档案'}">
        <div class="home-b-idcard-avatar"><img src="/assets/home-b/cat-face.jpg" alt=""></div>
        <div class="home-b-idcard-copy">
          <strong>${h(pet.name)}${currentPet ? "" : '<small class="home-b-preview-label">示例</small>'} <span aria-hidden="true">›</span></strong>
          <small>${h(meta || pet.species || "毛孩子")}</small>
          ${weight ? `<span class="home-b-idcard-badge">体重 ${h(String(weight))}${/kg/i.test(String(weight)) ? "" : " kg"}</span>` : `<span class="home-b-idcard-badge">查看档案</span>`}
        </div>
      </button>
    </section>`;
  }

  renderHomePage = function () {
    if (owner.loading) {
      return `<div class="home-lift space-y-4 pt-1"><div class="home-lift-loading scrap-card p-5 text-center text-base text-[#6B4F3A]">正在加载手账…</div></div>`;
    }
    const order = activeOrder();
    const pet = activePet();
    const petLabel = pet?.name || homePreviewPet.name;
    const now = new Date();
    const dayPill = now.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).replaceAll("/", ".") + " " + now.toLocaleDateString("zh-CN", { weekday: "short" });
    const paw = '<svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor"><ellipse cx="5" cy="13" rx="3.1" ry="4.5"/><ellipse cx="12" cy="7" rx="3" ry="4.6"/><ellipse cx="21" cy="7" rx="3" ry="4.6"/><ellipse cx="28" cy="13" rx="3" ry="4.5"/><path d="M6 25Q5 22 12 16Q16 12 21 16Q29 23 26 27C23 32 19 26 16 27S7 31 6 25"/></svg>';
    const current = order ? `<section onclick="navigateTo('progress')" class="scrap-card home-lift-sheet p-4 pt-5 mt-2 cursor-pointer transform -rotate-[0.6deg]"><div class="washi-tape-blue -top-2.5 left-1/2 -translate-x-1/2 -rotate-1"></div><div class="flex items-center justify-between mb-3"><span class="text-base font-bold px-2.5 py-1 rounded-full bg-[#8FB8D8]/25">${h(orderStatus[order.status] || order.status)}</span><span class="text-base text-[#9A8578]">查看订单 →</span></div><div class="flex items-center gap-3"><span class="text-3xl">${icon(order.pet || pet)}</span><div><h2 class="font-hand text-lg">${h(petName(order))}的照护</h2><p class="text-base text-[#5A4638]">订单 ${h(order.id)}</p><p class="text-base text-[#9A8578]">${date(order.createdAt)}</p></div></div><hr class="stitch-divider"><p class="text-base text-[#5A4638]">${order.providerId ? "已选择服务方" : "尚未选择服务方"} · ${money(order.priceCents)}</p></section>` : emptyCard("还没有服务订单。先和小栖说说照护需求。", "发个需求", "publish");
    const pocket = pet ? pocketHref() : "/mobile/archive";
    const scrapbook = pet ? pocketHref("/scrapbook") : "/mobile/archive";
    const moments = `<aside class="home-b-moments" aria-label="今日小瞬间">
      <img class="home-b-paper home-b-paper-moments" src="/assets/home-b/sheet-moments-torn.png" alt="" aria-hidden="true">
      <div class="home-b-moments-body">
        <div class="home-b-moments-head"><strong>${paw}今日小瞬间 ···</strong><span>轻滑查看 ›</span></div>
        <div class="home-b-moments-rail">
          <a class="home-b-polaroid" href="${pocket}"><b>摸摸头</b><div class="home-b-polaroid-art"><img src="/assets/home-b/petting.jpg" alt=""><span class="home-b-polaroid-heart" aria-hidden="true"></span></div><small>它最喜欢被顺毛啦</small></a>
          <a class="home-b-polaroid" href="${pet ? "/mobile/service" : "/mobile/archive"}"><b>明信片</b><div class="home-b-polaroid-art"><img src="/assets/home-b/seaside.jpg" alt=""><span class="home-b-polaroid-heart" aria-hidden="true"></span></div><small>一起看过的海边</small></a>
          <a class="home-b-polaroid" href="${scrapbook}"><b>表情包</b><div class="home-b-polaroid-art"><img src="/assets/home-b/cute.jpg" alt=""><span class="home-b-polaroid-heart" aria-hidden="true"></span></div><small>今天也很会卖萌</small></a>
          <a class="home-b-polaroid" href="/mobile/archive"><b>小档案</b><div class="home-b-polaroid-art"><img src="/assets/home-b/cat-face.jpg" alt=""><span class="home-b-polaroid-heart" aria-hidden="true"></span></div><small>翻翻照护记录</small></a>
        </div>
      </div>
    </aside>`;
    return `<div class="home-lift space-y-4 pt-1" data-home-lift="b-concept">
      <header class="home-b-top">
        <div class="home-b-brand">
          <div class="home-b-brand-mark" aria-hidden="true">${window.petWorldIcon("owner", "owner-pet-cat", 20)}</div>
          <div class="home-b-brand-copy">
            <strong>山海同栖${paw}</strong>
            <span>为<em>${h(petLabel)}</em>记下今日照护<svg aria-hidden="true" viewBox="0 0 20 18"><path d="M10 17 2 9C-4 1 6 -3 10 3 14 -3 24 1 18 9Z"/></svg></span>
          </div>
        </div>
        <button class="home-b-bell" type="button" aria-label="照护伙伴提醒" aria-expanded="false" onclick="const open=this.getAttribute('aria-expanded')!=='true';this.setAttribute('aria-expanded',String(open));if(open){window.showCompanionDock?.();window.openPetBubble?.()}"><svg viewBox="0 0 24 24"><path d="M5 10a7 7 0 0 1 14 0c0 5 3 6 2 8H3c-1-2 2-3 2-8ZM10 21q2 3 4 0M11 3V2h2v1"/></svg></button>
        <div class="home-b-date"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v5m10-5v5M3 11h18m-12 5 2 2 4-4"/></svg>${h(dayPill)}</div>
      </header>
      ${errorCard()}
      ${companionHomeEntry(pet)}
      ${moments}
      ${pet ? `<div class="home-b-sheet-links"><a href="${pocket}">口袋陪伴</a><a href="${scrapbook}">收藏手账</a></div>` : ""}
      <section class="home-lift-layer pt-1" style="--lift:2">
        <h2 class="font-hand text-lg home-lift-section-title text-[#3B2B21]">照护服务</h2>
        ${current}
      </section>
      <section class="home-lift-rail grid grid-cols-2 gap-3 pt-1" style="--lift:3">
        <div data-home-archive-card onclick="navigateTo('archive')" class="scrap-card-apricot home-lift-sheet p-3.5 cursor-pointer transform -rotate-[1.2deg] relative">
          <div class="washi-tape-apricot -top-2 right-3 rotate-3"></div>
          <span data-home-archive-badge class="hidden absolute top-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FFE9D2] text-[#B9531A]"></span>
          <span class="text-2xl">${window.petWorldIcon("owner", "owner-archive-fish", 28)}</span>
          <h3 class="font-hand text-lg">毛孩子档案</h3>
          <p data-home-archive-sub class="text-[15px] text-[#5A4638]">${owner.pets.length ? `${owner.pets.length} 份已保存档案` : "还没有档案"}</p>
        </div>
        <div onclick="navigateTo('publish')" class="scrap-card home-lift-sheet p-3.5 cursor-pointer transform rotate-[1.1deg]">
          <div class="washi-tape-blue -top-2 left-3 -rotate-3"></div>
          <span class="text-2xl">${window.petWorldIcon("owner", "owner-service-envelope", 28)}</span>
          <h3 class="font-hand text-lg">发个需求</h3>
          <p class="text-[15px] text-[#5A4638]">跟小栖说一声，整理照护方案</p>
        </div>
      </section>
      ${order?.contractReview?.current ? `<section onclick="navigateTo('agreement')" class="scrap-card home-lift-sheet home-lift-layer px-3.5 py-2.5 flex items-center justify-between cursor-pointer" style="--lift:4"><span class="text-base">照护方案 v${h(order.contractReview.current.version)} · ${order.contractReview.providerConfirmed ? "双方已确认" : order.contractReview.ownerConfirmed ? "等待服务方确认" : "待你确认"}</span><span>→</span></section>` : ""}
      <footer class="home-lift-footer pt-2 pb-4 text-center" style="--lift:5">
        <p class="font-note text-lg text-[#9A8578]">“ 每一次照顾，都贴在本子上。 ”</p>
      </footer>
    </div>`;
  };

  const LONGCAT_TAIL = `<svg class="longcat-tail" viewBox="0 0 28 38" fill="none" aria-hidden="true"><path d="M26 28 C14 30, 5 22, 7 10 C8 4, 14 4, 15 9" stroke="#8c6548" stroke-width="5.5" stroke-linecap="round"/><path d="M26 28 C14 30, 5 22, 7 10 C8 4, 14 4, 15 9" stroke="#fff4e0" stroke-width="2.6" stroke-linecap="round"/></svg>`;
  const CHUBBY_PAWS = `<path d="M4 1 v8 a7 7 0 0 0 14 0 v-8" fill="#fff4e0" stroke="#8c6548" stroke-width="2" stroke-linecap="round"/><ellipse cx="11" cy="11.5" rx="3" ry="2" fill="#f3b0a2"/><circle cx="8" cy="8.5" r="1.1" fill="#f3b0a2"/><circle cx="11" cy="7.8" r="1.1" fill="#f3b0a2"/><circle cx="14" cy="8.5" r="1.1" fill="#f3b0a2"/><path d="M24 1 v8 a7 7 0 0 0 14 0 v-8" fill="#fff4e0" stroke="#8c6548" stroke-width="2" stroke-linecap="round"/><ellipse cx="31" cy="11.5" rx="3" ry="2" fill="#f3b0a2"/><circle cx="28" cy="8.5" r="1.1" fill="#f3b0a2"/><circle cx="31" cy="7.8" r="1.1" fill="#f3b0a2"/><circle cx="34" cy="8.5" r="1.1" fill="#f3b0a2"/>`;
  const LONGCAT_DECOR = `<svg class="longcat-stripes" viewBox="0 0 36 8" fill="none" aria-hidden="true"><path d="M4 1v5M12 1v6M20 1v5" stroke="#e2a872" stroke-width="2.2" stroke-linecap="round"/></svg><svg class="longcat-head" viewBox="0 0 54 40" fill="none" aria-hidden="true"><path d="M12 16 L10 3 L23 11 Z" fill="#fff4e0" stroke="#8c6548" stroke-width="2.1" stroke-linejoin="round"/><path d="M36 14 L42 3 L44 17 Z" fill="#fff4e0" stroke="#8c6548" stroke-width="2.1" stroke-linejoin="round"/><path d="M8 34 C8 16, 15 11, 28 11 C40 11, 47 17, 46 26 C45 33, 39 36, 30 36" fill="#fff4e0" stroke="#8c6548" stroke-width="2.1" stroke-linecap="round"/><circle cx="24" cy="22" r="2" fill="#4a3a2e"/><circle cx="36" cy="22" r="2" fill="#4a3a2e"/><path d="M28 25.5 Q30 27.8 32 25.5" stroke="#8c6548" stroke-width="1.6" stroke-linecap="round"/><path d="M43 22 L51 21 M43 26 L51 27" stroke="#8c6548" stroke-width="1.3" stroke-linecap="round"/></svg><svg class="longcat-paws-l" viewBox="0 0 48 20" fill="none" aria-hidden="true">${CHUBBY_PAWS}</svg><svg class="longcat-paws-r" viewBox="0 0 48 20" fill="none" aria-hidden="true">${CHUBBY_PAWS}</svg>`;
  const PAW_SVG = `<svg class="paw-step-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="7.5" cy="9" r="2"/><circle cx="12" cy="7" r="2.1"/><circle cx="16.5" cy="9" r="2"/><path d="M7.5 15c0-2.2 2-3.8 4.5-3.8s4.5 1.6 4.5 3.8c0 1.7-1.2 2.7-2.6 2.7-1 0-1.9-.5-1.9-.5s-.9.5-1.9.5c-1.4 0-2.6-1-2.6-2.7z"/></svg>`;

  function renderUserBubbleHtml(text) {
    return `<div class="chat-msg flex justify-end"><div class="v3-user-bubble">${h(text)}</div></div>`;
  }
  function renderLongCatBubbleHtml(text, mode) {
    const modeTag = mode === "real" ? "模型回复" : mode === "fake" ? "规则回复" : "";
    return `<div class="chat-msg longcat-row">${LONGCAT_TAIL}<div class="longcat-body">${LONGCAT_DECOR}<p class="text-[13px] leading-relaxed relative z-[2]">${h(text)}</p>${modeTag ? `<span class="block text-[10px] text-[#9A8578] mt-1 relative z-[2]" data-testid="reply-mode">${h(modeTag)}</span>` : ""}</div></div>`;
  }
  function renderLongCatLoadingHtml() {
    return `<div class="v3-standalone-paws" data-longcat-loading="true" role="status" aria-label="小栖回复中">${PAW_SVG.repeat(6)}</div>`;
  }

  renderChatMessages = function () {
    const messages = owner.messages.filter((message) => message.role === "user" || message.role === "assistant");
    if (!messages.length) return `<div class="longcat-row" data-chat-welcome="true">${LONGCAT_TAIL}<div class="longcat-body">${LONGCAT_DECOR}<p class="text-[13px] leading-relaxed relative z-[2]">先说说宠物和这次照护需求，小栖会整理草案并追问缺的信息。</p></div></div>`;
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
  window.ownerQuickReply = (index) => { const item = owner.quickReplies?.items?.[index]; if (item) void submitChat(item.value); };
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
  window.ownerPickAddress = (addressId) => {
    const conversationId = owner.conversation?.conversationId;
    if (!conversationId) return;
    owner.addressModalOpen = false;
    void act(async () => { await post(`/api/conversations/${pathId(conversationId)}/location`, { addressId }); });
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
    owner.selectedOrderId = id;
    appState.currentPage = page;
    if (owner.order?.id === id) { navigateTo(page); return; }
    void act(async () => { await loadOrder(id); appState.currentPage = page; });
  };
  function syncPublishSectionsAsync() {
    const thread = document.getElementById("chat-thread");
    const aux = document.getElementById("chat-aux-region");
    if (!thread || !aux) { renderCurrentPage(); scrollChatToBottom(); return; }
    thread.innerHTML = renderChatMessages() + (owner.busy ? renderLongCatLoadingHtml() : "");
    const cards = owner.cards.map((card) => card.kind === "PET_PROFILE_CONFIRM" ? petDraftCard(card) : card.kind === "REQUEST_CONFIRM" ? requestDraftCard(card) : "").join("");
    const order = chatOrder();
    const addressDone = Boolean(order || owner.conversation?.context?.serviceAddressRef);
    aux.innerHTML = `${quickReplyBlock()}${cards}${orderChatCards(order)}`;
    syncFloatingAddressPill(addressDone);
    if (typeof window.setV3Modal === "function") window.setV3Modal(draftDetailModal() || addressDetailModal());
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
    // 资料还没补齐（DRAFT/NEEDS_INFO）时只预览匹配到的服务方，不能选；补齐保存后才能点“选择”
    const previewOnly = ["DRAFT", "NEEDS_INFO"].includes(order.status);
    // 默认“推荐”：服务端已按“专科优先、全能兜底、同类按距离”排好；也可以改按距离或报价
    const candidates = owner.sitterFilter === "recommend" ? [...owner.candidates] : [...owner.candidates].sort((a, b) => owner.sitterFilter === "price" ? a.quoteCents - b.quoteCents : a.distanceM - b.distanceM);
    const cards = candidates.map((candidate) => `<div class="sitter-card scrap-card p-3 ${order.providerId === candidate.providerId ? "is-selected" : ""}"><div class="flex items-start gap-2.5"><div class="w-10 h-10 rounded-2xl bg-[#FFEBD6] flex items-center justify-center">🧑</div><div class="flex-1"><span class="font-hand text-base">${h(candidate.providerName || "服务方")}</span>${candidate.specialty ? `<span class="ml-1.5 px-1.5 py-0.5 rounded-full text-[15px] ${candidate.specialty === "ALL" ? "bg-[#DCEBF7] text-[#3E6F94]" : "bg-[#FFE3D6] text-[#B5442E]"}" data-testid="sitter-badge">${candidate.specialty === "ALL" ? "全能" : "专科"}</span>` : ""}${owner.sitterFilter === "recommend" && candidates[0] === candidate ? `<span class="ml-1 px-1.5 py-0.5 rounded-full text-[15px] bg-[#E8674A] text-white" data-testid="sitter-recommended">为你推荐</span>` : ""}<p class="text-sm text-[#9A8578]">${h(candidate.providerType || "宠托师")} · ${(candidate.distanceM / 1000).toFixed(1)} km</p><p class="text-sm text-[#5A4638]">${h(candidate.priceText || "")} · 后端报价 ${money(candidate.quoteCents)}</p>${candidate.reason ? `<p class="text-sm text-[#B5442E]" data-testid="sitter-reason">${h(candidate.reason)}</p>` : ""}</div><button onclick="selectSitter('${h(candidate.providerId)}')" ${owner.busy || previewOnly || order.providerId === candidate.providerId ? "disabled" : ""} class="pw-btn pw-btn-primary" data-testid="sitter-select">${order.providerId === candidate.providerId ? "已选" : previewOnly ? "先补资料" : "选择"}</button></div></div>`).join("");
    return `<section class="pt-1" id="owner-sitters"><div class="flex items-center justify-between px-1 mb-2"><h3 class="font-hand text-lg">可接单服务方 ${candidates.length} 位</h3><span class="text-sm text-[#9A8578]">按已保存服务地址匹配</span></div>${previewOnly ? '<p class="px-1 mb-2 text-sm text-[#B5442E]" data-testid="sitter-preview-hint">这些服务方已匹配到你的订单；先把上面的资料填完、点“保存资料并生成新方案”，就能选择。</p>' : ""}<div class="flex gap-1.5 overflow-x-auto pb-2"><button onclick="setSitterFilter('recommend')" class="px-2.5 py-1 rounded-full text-sm border ${owner.sitterFilter === "recommend" ? "bg-[#E8674A] text-white" : ""}">推荐</button><button onclick="setSitterFilter('distance')" class="px-2.5 py-1 rounded-full text-sm border">距离</button><button onclick="setSitterFilter('price')" class="px-2.5 py-1 rounded-full text-sm border">报价</button></div><div class="space-y-2.5">${cards || emptyCard(previewOnly ? "还没有服务地址，选好地址并保存资料后，会在这里显示可接单的服务方。" : "当前没有符合范围的服务方。请先核对地址和服务区域。")}</div></section>`;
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
      <div class="v3-modal-card" role="dialog" aria-modal="true" aria-label="宠物档案草稿详情">
        <div class="v2-modal-head">
          <h3 class="v2-modal-title">宠物档案草稿</h3>
          <button type="button" class="v2-modal-close" onclick="ownerCloseDraftModal()">关闭</button>
        </div>
        <div class="space-y-1.5 bg-[#FCF8F2] border border-[#EADFCE] rounded-xl p-3">${details || '<p class="text-sm text-[#9A8578]">暂无字段</p>'}</div>
        ${missingPet.length ? `<p class="text-xs text-[#B5442E] mt-2" data-testid="pet-card-missing">还缺：${h(missingPet.join("、"))}（可直接在下方补充，或关闭后继续跟小栖说）</p>` : ""}
        <form onsubmit="ownerQuickSupplementDraft(event)" class="flex gap-2 mt-3">
          <input name="extra" placeholder="补充一句话，如：2岁、忌牛奶、很粘人" class="flex-1 rounded-xl border border-[#EADFCE] bg-[#FCF8F2] px-3 py-2 text-xs">
          <button type="submit" class="v2-btn-outline px-3 text-xs">发给小栖补充</button>
        </form>
        <p class="text-xs text-[#9A8578] mt-2">请核对原话；点击确认后才会保存档案。${fields.name ? "" : "名字可以不填，会先按毛色和种类称呼它。"}</p>
        <button type="button" onclick="ownerConfirmPet('${h(card.data.draftId)}', ${Number(card.data.revision)})" ${owner.busy || blocked ? "disabled" : ""} class="v2-btn-solid w-full mt-3" ${blocked ? 'data-testid="pet-confirm-blocked" style="opacity:.55"' : ""}>${blocked ? "先告诉小栖它是什么动物" : "确认并保存这只宠物"}</button>
      </div>
    </div>`;
  }
  window.ownerQuickSupplementDraft = (event) => {
    event.preventDefault();
    const text = String(new FormData(event.currentTarget).get("extra") || "").trim();
    if (!text) return;
    owner.draftModalId = "";
    void submitChat(text);
  };
  function requestDraftCard(card) {
    const known = record(card.data?.known);
    const lines = [
      ["服务类型", SERVICE_NAMES[known.serviceType] || known.serviceType],
      ["照护对象", Array.isArray(known.petIds) ? `${known.petIds.map((id) => owner.pets.find((pet) => pet.id === id)?.name || "宠物").join("、")}（共 ${known.petIds.length} 只，一份规划）` : ""],
      ["开始时间", known.preferredStart ? date(known.preferredStart) : ""],
      ["结束时间", known.preferredEnd ? date(known.preferredEnd) : ""],
      ["服务区域", known.district], ["预算", typeof known.budgetCents === "number" ? money(known.budgetCents) : ""],
    ].filter(([, value]) => value).map(([label, value]) => `<p class="text-sm text-[#5A4638]">${h(label)}：${h(value)}</p>`).join("");
    const missing = card.data?.missingRequired || [];
    const coreMissing = missing.filter((field) => field !== "serviceAddressRef" && field !== "foodLocationRef");
    return `<section class="scrap-card p-3.5 pt-4"><div class="washi-tape-blue -top-2.5 left-6 -rotate-2"></div><h3 class="font-hand text-base">照护方案 · 需求草稿</h3><div class="space-y-1 mt-1.5">${lines || '<p class="text-sm">请先描述这次照护。</p>'}</div>${missing.length ? `<p class="text-xs text-[#B5442E] mt-2">待补充：${h(missing.map((field) => missingLabels[field] || "其他待确认信息").join("、"))}</p>` : ""}<p class="text-xs text-[#9A8578] mt-1.5">仅为草稿；价格与协议由双方另行确认。</p><button onclick="submitDemandToAgreement()" ${owner.busy || coreMissing.length ? "disabled" : ""} class="v2-btn-solid mt-2.5 px-4 text-sm disabled:opacity-50" data-testid="create-order">确认需求并建单</button>${coreMissing.length ? `<p class="text-xs text-[#B5442E] mt-1">还差：${h(coreMissing.map((field) => missingLabels[field] || "其他信息").join("、"))}</p>` : ""}</section>`;
  }
  function addressSelector() {
    const selected = owner.conversation?.context?.serviceAddressRef;
    const picked = owner.addresses.find((a) => selected === `address:${a.id}`);
    const labelText = picked ? `${picked.label || "已选"} · ${picked.district || picked.city}` : "服务地址 · 未设置";
    return `<button type="button" onclick="ownerOpenAddressModal()" class="v2-mini-addr-pill" data-testid="mini-address-pill"><svg class="v2-ico v2-ico-sm" style="color:#E8674A" viewBox="0 0 24 24"><path d="M12 21s-6-5.2-6-10a6 6 0 1112 0c0 4.8-6 10-6 10z"/><circle cx="12" cy="11" r="2"/></svg><span>${h(labelText)}</span><span style="color:#C94F35;font-weight:700">${picked ? "更换 ›" : "设置 ›"}</span></button>`;
  }
  function addressDetailModal() {
    if (!owner.addressModalOpen && !owner.pendingLocation) return "";
    const selected = owner.conversation?.context?.serviceAddressRef;
    const options = owner.addresses.map((address) => `<option value="${h(address.id)}" ${selected === `address:${address.id}` ? "selected" : ""}>${h(address.label)} · ${address.country && address.country !== "中国" ? h(address.country) : ""}${h(address.city)}${address.district && address.district !== address.city ? h(address.district) : ""}${h(address.detail)}</option>`).join("");
    return `<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseAddressModal()">
      <div class="v3-modal-card" role="dialog" aria-modal="true" aria-label="本次服务地址">
        <div class="v2-modal-head">
          <h3 class="v2-modal-title">本次服务地址</h3>
          <button type="button" class="v2-modal-close" onclick="ownerCloseAddressModal()">关闭</button>
        </div>
        ${owner.error ? `<div role="alert" class="rounded-xl border border-[#E8674A]/40 bg-[#FFF4EC] p-2.5 mb-2 text-xs text-[#B5442E]">${h(owner.error)}</div>` : ""}
        <p class="text-xs text-[#9A8578] mb-2">地址单独保存，不进入模型对话。</p>
        ${owner.addresses.length ? `<div class="flex gap-2 mb-3"><select id="owner-address" aria-label="选择服务地址" class="flex-1 rounded-xl border border-[#EADFCE] bg-[#FCF8F2] p-2 text-sm"><option value="">请选择已保存地址</option>${options}</select><button type="button" onclick="ownerChooseAddress()" class="v2-btn-solid px-4">使用</button></div>` : `<p class="text-sm text-[#7F6C5D] mb-2">还没有保存服务地址。</p>`}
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
    const planCard = `<section onclick="ownerOpenChatOrder('${h(order.id)}','agreement')" class="scrap-card p-3.5 cursor-pointer" data-testid="chat-plan-card"><h3 class="font-hand text-lg">照护规划${review.current?.version ? ` v${h(review.current.version)}` : ""}</h3><p class="text-base text-[#5A4638] mt-1">${h(pets.map((pet) => pet.name).join("、"))} · ${titles.length} 项任务${titles.length ? `：${h(titles.slice(0, 4).join("、"))}${titles.length > 4 ? "…" : ""}` : "（生成中）"}</p><p class="text-sm text-[#9A8578] mt-1">${review.providerConfirmed ? "双方已确认" : "双方确认前仅是草案"} · 宠物档案与服务地址已并入规划，点击查看或修改 →</p></section>`;
    const started = !["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(order.status);
    const progressCard = started ? `<section onclick="ownerOpenChatOrder('${h(order.id)}','progress')" class="scrap-card p-3.5 cursor-pointer" data-testid="chat-progress-card"><h3 class="font-hand text-lg">进度 · ${h(orderStatus[order.status] || order.status)}</h3><p class="text-base text-[#5A4638] mt-1">点击查看任务线、时间线和每项任务的进展 →</p></section>` : "";
    const done = ["ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"].includes(order.status);
    const visitTasks = (Array.isArray(order.visitsV13) ? order.visitsV13 : []).flatMap((visit) => visit.tasks || []);
    const submitted = visitTasks.filter((task) => task.submittedAt).length;
    const resultCard = done ? `<section onclick="ownerOpenChatOrder('${h(order.id)}','report')" class="scrap-card p-3.5 cursor-pointer" data-testid="chat-result-card"><h3 class="font-hand text-lg">结果摘要</h3><p class="text-base text-[#5A4638] mt-1">${h(pets.map((pet) => pet.name).join("、"))} · 已提交 ${submitted}/${visitTasks.length} 项任务${typeof order.priceCents === "number" ? ` · 服务费 ${h(money(order.priceCents))}` : ""} · ${h(orderStatus[order.status] || order.status)}</p><p class="text-sm text-[#9A8578] mt-1">点击查看存档报告 →</p></section>` : "";
    return planCard + progressCard + resultCard;
  }
  renderPublishPage = function () {
    if (owner.loading) return loadingCard("正在打开对话");
    const cards = owner.cards.map((card) => card.kind === "PET_PROFILE_CONFIRM" ? petDraftCard(card) : card.kind === "REQUEST_CONFIRM" ? requestDraftCard(card) : "").join("");
    const order = chatOrder();
    const addressDone = Boolean(order || owner.conversation?.context?.serviceAddressRef);
    setTimeout(() => {
      syncFloatingAddressPill(addressDone);
      if (typeof window.setV3Modal === "function") window.setV3Modal(draftDetailModal() || addressDetailModal());
    }, 0);
    return `<div class="v2-publish-wrap space-y-3"><header class="flex items-center justify-between px-1"><div><h1 class="font-hand text-xl text-[#3B2B21]">跟小栖说一声</h1><p class="text-xs text-[#7F6C5D]">对话生成草稿 · 异步刷新无闪屏</p></div><button onclick="navigateTo('home')" class="text-xs bg-[#FFFDF9]/90 border border-[#E6D7C6] text-[#4A3A2E] px-3 py-1 rounded-full">先返回</button></header><div id="chat-error-slot">${errorCard()}${owner.pendingMessage ? `<div role="alert" class="scrap-card p-3 text-sm">上一条消息尚未送达。<button onclick="ownerRetryMessage()" class="pw-btn pw-btn-primary pw-btn-sm" ${owner.busy ? "disabled" : ""}>重试</button></div>` : ""}</div><div id="chat-thread" class="space-y-3 pt-1 flex flex-col">${renderChatMessages()}${owner.busy ? renderLongCatLoadingHtml() : ""}</div><div id="chat-aux-region" class="space-y-2.5">${quickReplyBlock()}${cards}${orderChatCards(order)}</div></div>`;
  };
  window.ownerConfirmPet = (draftId, revision) => { const conversationId = owner.conversation?.conversationId; if (!conversationId) return; owner.draftModalId = ""; void act(async () => { await post(`/api/conversations/${pathId(conversationId)}/confirm-pet`, { draftId, draftRevision: revision }); }, "宠物档案已保存"); };
  window.ownerChooseAddress = () => {
    const conversationId = owner.conversation?.conversationId, addressId = document.getElementById("owner-address")?.value;
    if (!conversationId || !addressId) { owner.error = "请先选择已保存地址"; renderCurrentPage(); return; }
    owner.addressModalOpen = false;
    void act(async () => { await post(`/api/conversations/${pathId(conversationId)}/location`, { addressId }); });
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
        await post(`/api/conversations/${pathId(conversationId)}/location`, { addressId: saved.id });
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
      appState.currentPage = "agreement";
    }, "已建单，请在协议页补充资料并选服务方");
  };

  const SOURCE_KIND = { pet_profile: "宠物档案", request: "本次需求", owner_message: "主人原话", provider_offer: "服务方报价", service_history: "服务历史", general_guidance: "通用指引" };
  const SOURCE_FIELD = { personality: "性格", diet: "饮食", taboos: "禁忌", careNotes: "照护提醒", feedingAmountG: "喂食量", foodBrand: "食物品牌", specialRequirements: "特殊要求", healthNotes: "健康备注" };
  /** 把一条来源翻成“来源：宠物档案·性格「怕生」”。通用指引不算个性化来源，不展示。 */
  const sourceLines = (sources) => (Array.isArray(sources) ? sources : []).filter((item) => item && item.kind !== "general_guidance")
    .map((item) => `${SOURCE_KIND[item.kind] || item.kind}${item.field ? `·${SOURCE_FIELD[item.field] || item.field}` : ""}${item.text ? `「${String(item.text).slice(0, 24)}」` : ""}`);
  const sourceNote = (sources) => { const lines = sourceLines(sources); return lines.length ? `<p class="text-sm text-[#4F7F4A]" data-source>来源：${h(lines.join("；"))}</p>` : ""; };
  /** 时间、时长、预算、服务区域：聊天里没问到或还想改时，在这里直接填。 */
  const chipRow = (name, values, labelOf = (value) => value) => `<div class="flex flex-wrap gap-1.5 mt-1.5" data-testid="chips-${name}">${values.map((value) => `<button type="button" onclick="ownerFill('${name}', '${h(String(value).replace(/'/g, "\\'"))}')" class="px-2.5 py-1 rounded-full border border-[#E8674A]/50 bg-[#FFF4EC] text-[15px] text-[#5A4638]">${h(labelOf(value))}</button>`).join("")}</div>`;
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
    const timeLabel = (value) => { const [date, clock] = value.split("T"); const hour = Number(clock.slice(0, 2)); return `明天${hour < 9 ? "早上" : hour < 12 ? "上午" : hour < 18 ? "下午" : "晚上"}${hour > 12 ? hour - 12 : hour}点`; };
    const districts = [...new Set([order.district, details.district, ...owner.addresses.map((address) => address.district)].filter(Boolean))].slice(0, 4);
    return `<label class="block text-base mt-2">开始时间<input type="datetime-local" name="startLocal" value="${h(toLocalInput(startIso))}" class="w-full rounded-lg border p-2 mt-1"></label>${chipRow("startLocal", times, timeLabel)}`
      + `<label class="block text-base mt-2">服务时长<select name="durationMin" class="w-full rounded-lg border p-2 mt-1">${options.map((value) => `<option value="${value}" ${value === (minutes > 0 ? minutes : 60) ? "selected" : ""}>${value >= 60 && value % 60 === 0 ? `${value / 60} 小时` : `${value} 分钟`}</option>`).join("")}</select></label>${chipRow("durationMin", [30, 60, 120], (value) => (value >= 60 ? `${value / 60}小时` : `${value}分钟`))}`
      + `<label class="block text-base mt-2">预算（元）<input type="number" name="budgetYuan" min="1" inputmode="numeric" value="${typeof budget === "number" ? h(budget / 100) : ""}" class="w-full rounded-lg border p-2 mt-1"></label>${chipRow("budgetYuan", [50, 80, 100, 150], (value) => `${value}元`)}`
      + `<label class="block text-base mt-2">服务区域（区）<input name="district" value="${h(details.district || order.district || known.district || "")}" placeholder="如：海淀区" class="w-full rounded-lg border p-2 mt-1"></label>${districts.length ? chipRow("district", districts) : chipRow("district", ["海淀区", "朝阳区"])}`;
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
    const select = (key, label) => `<label class="block text-base mt-2">${label}<select name="${key}" class="w-full rounded-lg border p-2 mt-1"><option value="">请选择</option>${options[key].map((value) => `<option value="${h(value)}" ${details[key] === value ? "selected" : ""}>${h(value)}</option>`).join("")}</select></label>`;
    return `<section class="scrap-card p-4"><h3 class="font-hand text-lg">补充本次照护资料</h3><p class="text-sm text-[#9A8578]">保存后将重新生成草案；未填项目仍需双方确认。</p><form id="owner-details-form" onsubmit="ownerSaveDetails(event)">${scheduleFields(order, details)}${select("vaccinationStatus", "疫苗情况（选填，不填就告知宠托师“未知”）")}${order.serviceType === "PET_GROOMING" || order.serviceType === "DOG_WALKING" ? "" : `${select("waterType", "饮水类型（选填，不填就告知宠托师“未知”）")}<label class="block text-base mt-2">食物品牌（已知喂食量时需要）<input name="foodBrand" value="${h(details.foodBrand || "")}" placeholder="如：家里现有的主粮" class="w-full rounded-lg border p-2 mt-1"></label>${chipRow("foodBrand", ["家里现有的主粮", "家里现有的湿粮罐头", "家里现有的猫粮", "家里现有的狗粮"])}<label class="block text-base mt-2">用品位置<textarea name="suppliesLocation" class="w-full rounded-lg border p-2 mt-1" rows="2">${h(details.suppliesLocation || "")}</textarea></label>${chipRow("suppliesLocation", ["客厅收纳柜", "玄关鞋柜上层", "厨房台面"])}`}<label class="block text-base mt-2">应急方案<textarea name="emergencyPlan" class="w-full rounded-lg border p-2 mt-1" rows="2">${h(details.emergencyPlan || "")}</textarea></label>${chipRow("emergencyPlan", ["异常联系主人；失联时联系平台人工", "异常先联系主人，必要时联系平台人工并按已确认授权处理"])}${select("cancellationTerms", "取消条款建议提案（选择后仍须双方确认）")}<button ${owner.busy ? "disabled" : ""} class="coral-sticker-btn mt-3 w-full py-2 rounded-xl text-base">保存资料并生成新方案</button>${owner.detailsNote ? `<p class="mt-2 text-base ${owner.detailsNote.ok ? "text-[#3F6B37]" : "text-[#B5442E]"}" data-testid="details-note" role="status">${h(owner.detailsNote.text)}</p>` : ""}</form></section>`;
  }
  /** 协议页顶部的四步进度：现在在哪一步、下一步做什么、按钮在哪（点“去这一步”会滚到对应位置）。 */
  window.ownerGoto = (id) => { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: "smooth", block: "center" }); };
  function stepsBanner(order, review) {
    const needInfo = ["DRAFT", "NEEDS_INFO"].includes(order.status) || (review.blockingReasons || []).some((reason) => /预算|时间|区域|资料|疫苗|应急|取消条款|用品/.test(String(reason)));
    let step = 1;
    if (!needInfo) step = !order.providerId ? 2 : !review.ownerConfirmed ? 3 : !review.providerConfirmed ? 4 : 5;
    const names = ["补资料", "选服务方", "确认协议（你）", "等宠托师接单"];
    const hint = [
      ["先把下面“补充本次照护资料”填完（时间、预算、疫苗、应急方案、取消条款可以点选），点“保存资料并生成新方案”。", "owner-details-form", "去填资料"],
      ["资料齐了。请在“可接单服务方”里点一位的“选择”。", "owner-sitters", "去选服务方"],
      ["你的确认按钮在页面最下面：勾选“我确认上述后端报价”和“我同意上述取消条款”，再点“确认报价与照护方案”。", "owner-confirm", "去确认"],
      ["你已确认。现在等宠托师接单：请宠托师登录自己的账号 → 切换身份 → 任务页点进订单 → “勾选后接受任务”。", "", ""],
      ["双方都已确认，按这份方案执行。", "", ""],
    ][step - 1];
    const dots = names.map((name, index) => `<span class="px-2 py-0.5 rounded-full text-sm ${index + 1 < step ? "bg-[#A8C6A1]/50 text-[#3F6B37]" : index + 1 === step ? "bg-[#E8674A] text-white font-bold" : "bg-[#F1E6D9] text-[#9A8578]"}">${index + 1 < step ? "✓ " : ""}${index + 1}. ${h(name)}</span>`).join("");
    return `<div class="scrap-card p-3 text-base" data-testid="steps-banner" data-step="${step}"><div class="flex flex-wrap gap-1.5">${dots}</div><p class="mt-2 text-[#5A4638]">${h(hint[0])}</p>${hint[1] ? `<button onclick="ownerGoto('${hint[1]}')" class="mt-2 px-3 py-1 rounded-full bg-[#E8674A] text-white text-[15px]">${h(hint[2])}</button>` : ""}</div>`;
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
    if (owner.loading) return loadingCard("正在读取方案");
    const order = activeOrder();
    if (!order) return `<div class="space-y-3 pt-1"><h1 class="font-hand text-xl">一页小小的约定</h1>${errorCard()}${emptyCard("还没有可确认的订单。先在对话中确认需求。", "去对话", "publish")}</div>`;
    syncConsent(order);
    const review = order.contractReview || {}, current = review.current, plan = current?.plan || record(order.contracts?.[0]?.content);
    const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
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
    const tasksHtml = tasks.map((task) => groupHeading(task) + `<div class="flex items-start gap-2.5 p-2 rounded-lg"><span class="w-5 h-5 mt-0.5 rounded-[5px] border-2 border-[#6B4F3A] bg-[#FFFDF9] flex items-center justify-center">·</span><div><p class="text-base font-bold">${h(task.title)}</p><p class="text-[15px] text-[#5A4638]">${h(task.instruction || "")}</p></div></div>`).join("");
    const special = [...(plan.specialRequirements || plan.specialInstructions || []).map((item) => ({ text: `注意：${item.text}`, sources: item.sources })), ...(plan.prohibitions || []).map((item) => ({ text: `禁止：${item.text}`, sources: item.sources }))];
    const conflicts = review.conflicts || [];
    return `<div class="space-y-3 pt-1"><header class="flex items-center justify-between px-1"><div><h1 class="font-hand text-xl">一页小小的约定</h1><p class="text-base text-[#9A8578]">${review.providerConfirmed ? "双方已确认，按此方案执行" : "双方确认前仅是草案"}</p></div><div class="postmark-stamp w-12 h-12 text-[15px]">v${h(current?.version || "—")}</div></header>${errorCard()}${stepsBanner(order, review)}${["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status) && !review.providerConfirmed ? detailForm(order) : ""}<div class="scrap-card p-4 pt-5 relative"><div class="washi-tape-apricot -top-2.5 left-1/2 -translate-x-1/2 rotate-1"></div><div class="flex items-center justify-between bg-[#FFF8F1] px-3 py-2 rounded-xl border border-dashed border-[#9A8578]/40 mb-3"><span class="text-base">宠主 · ${h(owner.user?.displayName || "当前用户")}</span><span class="text-base">${h(petName(order))}</span><span class="text-base">服务方 · ${order.providerId ? h(owner.candidates.find((candidate) => candidate.providerId === order.providerId)?.providerName || "已选择") : "待选择"}</span></div>${basicsBlock(order)}<div class="mb-1 flex items-center justify-between"><span class="text-[15px] font-bold">照护清单</span><span class="font-note text-base text-[#9A8578]">${date(order.createdAt)}</span></div><div class="space-y-1">${tasksHtml || '<p class="text-base text-[#9A8578]">方案尚未生成</p>'}</div>${special.map((line) => `<div class="mt-1"><p class="text-[15px] text-[#5A4638]">${h(line.text)}</p></div>`).join("")}${conflicts.map((item) => `<p class="text-[15px] text-[#B5442E] mt-1">${item.resolved ? "已确认" : "待双方确认"}：${h(item.question)}</p>`).join("")}<hr class="stitch-divider"><p class="text-base">${window.petWorldIcon("owner", "owner-quote-tag", 16)} 主人预算：${money(review.budgetCents)} · 服务方报价：${money(review.quoteCents)}</p><p class="text-base mt-1">取消条款：${h(review.cancellationProposal || "待补充")}</p><div class="grid grid-cols-2 gap-3 pt-3"><div class="border border-dashed rounded-xl p-2.5 text-center text-sm">宠主确认处<br>${review.ownerConfirmed ? `${window.petWorldIcon("owner", "owner-home-paw", 16)} 已确认` : "待确认"}</div><div class="border border-dashed rounded-xl p-2.5 text-center text-sm">服务方确认处<br>${review.providerConfirmed ? `${window.petWorldIcon("sitter", "sitter-accept-order", 16)} 已接单` : "待确认"}</div></div></div>${renderSitterRecommend()}${blockersCard(order, review)}${current && !review.ownerConfirmed ? `<section class="scrap-card p-3.5" id="owner-confirm"><label class="block text-base"><input type="checkbox" onchange="ownerConsent('quote', this.checked)" ${owner.quoteAccepted ? "checked" : ""}> 我确认上述后端报价</label><label class="block text-base mt-2"><input type="checkbox" onchange="ownerConsent('terms', this.checked)" ${owner.termsAccepted ? "checked" : ""}> 我同意上述取消条款</label><button onclick="handleOwnerStamp()" ${!review.canOwnerConfirm || !owner.quoteAccepted || !owner.termsAccepted || owner.busy ? "disabled" : ""} class="coral-sticker-btn mt-3 w-full py-2 rounded-xl text-base disabled:opacity-50">确认报价与照护方案</button>${!review.canOwnerConfirm || !owner.quoteAccepted || !owner.termsAccepted ? `<p class="mt-2 text-base text-[#B5442E]" data-testid="confirm-why">现在还不能点：${[!review.canOwnerConfirm ? "上面“还不能确认”的待办还没清完" : "", !owner.quoteAccepted || !owner.termsAccepted ? "请先勾选上面两个同意项" : ""].filter(Boolean).join("；")}。</p>` : ""}</section>` : ""}${review.ownerConfirmed ? `<button onclick="navigateTo('progress')" class="coral-sticker-btn w-full py-2.5 rounded-2xl font-hand text-lg">${review.providerConfirmed ? "查看服务进度" : "等待服务方确认 · 查看订单"} →</button>` : ""}</div>`;
  };
  window.ownerConsent = (which, checked) => { if (which === "quote") owner.quoteAccepted = checked; else owner.termsAccepted = checked; renderCurrentPage(); };
  handleOwnerStamp = () => {
    const order = activeOrder(), review = order?.contractReview, current = review?.current;
    if (!order || !current || !review.canOwnerConfirm || !owner.quoteAccepted || !owner.termsAccepted || review.quoteCents === null || owner.consentProposalKey !== proposalKey(order)) return;
    void act(async () => { await post(`/api/orders/${pathId(order.id)}/contract`, { action: "approve", contractId: current.contractId, contractHash: current.contractHash, quoteCents: review.quoteCents, acceptQuote: true, acceptCancellationTerms: true }); owner.quoteAccepted = false; owner.termsAccepted = false; appState.currentPage = "progress"; }, "已确认，等宠托师接单");
  };
  toggleAgreementItem = () => { owner.error = "照护清单不能在确认页直接改动；请补充资料并重新生成方案。"; renderCurrentPage(); };

  function selectOrderButtons() {
    if (owner.orders.length < 2) return "";
    return `<div class="flex gap-2 overflow-x-auto pb-1">${owner.orders.map((order) => `<button onclick="ownerSelectOrder('${h(order.id)}')" class="shrink-0 px-3 py-1.5 rounded-full border text-base ${order.id === owner.selectedOrderId ? "bg-[#E8674A] text-white" : "bg-[#FFFDF9]"}">${h(petName(order))} · ${h(orderStatus[order.status] || order.status)}</button>`).join("")}</div>`;
  }
  function orderUrl(id) {
    const url = new URL(location.href);
    if (id) url.searchParams.set("orderId", id);
    else url.searchParams.delete("orderId");
    return `${url.pathname}${url.search}`;
  }
  window.ownerOpenOrder = (id, panel = "details") => {
    owner.listReturn = { filter: owner.orderFilter || "ALL", scroll: document.getElementById("main-content")?.scrollTop || 0, windowScroll: scrollY };
    const url = new URL(location.href);
    url.searchParams.set("orderId", id);
    url.searchParams.set("panel", panel);
    url.searchParams.set("view", "progress");
    history.pushState({ orderId: id }, "", `${url.pathname}${url.search}`);
    owner.orderPanel = panel;
    owner.detailTab = "overview";
    appState.currentPage = "progress";
    void act(async () => { await loadOrder(id); });
  };
  window.ownerBackToOrders = () => {
    owner.orderFilter = owner.listReturn?.filter || owner.orderFilter || "ALL";
    navigateTo("orders");
    requestAnimationFrame(() => {
      const main = document.getElementById("main-content");
      if (main) main.scrollTop = owner.listReturn?.scroll || 0;
      scrollTo({ top: owner.listReturn?.windowScroll || 0, behavior: "instant" });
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
    // 只有在进度页、报告页里切换订单才把订单写进地址栏（刷新后停留在进度页）；
    // 在方案页切换两只宠物的订单时停留在方案页，不跳走。
    if (appState.currentPage === "progress" || appState.currentPage === "report") history.replaceState({ orderId: id }, "", orderUrl(id));
    void act(async () => { await loadOrder(id); });
  };
  const eventLabels = {
    REQUEST_CONFIRMED: "主人确认需求", CONTRACT_DRAFTED: "方案草案已生成", PROVIDER_SELECTED: "主人选择服务方",
    CONTRACT_OWNER_CONFIRMED: "主人确认报价与方案", CONTRACT_PROVIDER_CONFIRMED: "服务方确认接单", PROVIDER_DEPARTED: "服务方已出发",
    TASK_VERIFIED: "任务核验已记录", REPORT_DRAFTED: "服务报告草案已生成", REPORT_ACCEPTED: "主人已验收",
  };
  const ACTIVE_ORDER_STATUSES = ["PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"];
  /** 订单进度下方的主人操作：验收、付款（模拟余额）。主人没有任何“提交信息”的按钮。 */
  function ownerOrderActions(order) {
    const payment = order.payment || { paid: false };
    const balance = typeof owner.wallet?.balanceCents === "number" ? owner.wallet.balanceCents : null;
    if (payment.paid) {
      return `<section class="scrap-card p-3.5" data-pay-state="paid"><h3 class="font-hand text-lg">已付款</h3><p class="text-base text-[#3F6B37] mt-1">🐾 已从演示余额扣除 ${money(payment.amountCents)}，余额 ${money(payment.balanceAfterCents)}</p><p class="text-sm text-[#9A8578] mt-1">模拟付款，不涉及真实资金。本次会话已存入左上角的历史会话，下一个需求会开启新的会话。</p><button onclick="navigateTo('publish')" class="coral-sticker-btn w-full mt-2.5 py-2 rounded-xl text-base">发下一个需求</button></section>`;
    }
    if (order.status === "COMPLETED") {
      const enough = balance === null || balance >= (order.priceCents || 0);
      return `<section class="scrap-card p-3.5" data-pay-state="due"><h3 class="font-hand text-lg">服务完成，去付款</h3><p class="text-base mt-1">应付 <strong>${money(order.priceCents)}</strong> · 演示余额 ${balance === null ? "读取中" : money(balance)}</p>${enough ? "" : '<p class="text-[15px] text-[#B5442E] mt-1">演示余额不足，无法付款。</p>'}<button onclick="ownerPay()" ${owner.busy || !enough ? "disabled" : ""} class="coral-sticker-btn w-full mt-2.5 py-2 rounded-xl text-base disabled:opacity-50">模拟付款（扣除演示余额）</button><p class="text-sm text-[#9A8578] mt-1.5">模拟余额只在站内记账，不涉及真实支付。付款后本次会话自动进入历史会话。</p></section>`;
    }
    if (["SUBMITTED", "ACCEPTANCE_PENDING"].includes(order.status)) {
      return `<section class="scrap-card p-3.5"><h3 class="font-hand text-lg">服务已提交，等你验收</h3><p class="text-base text-[#5A4638] mt-1">查看报告并验收后，就可以付款。</p><button onclick="navigateTo('report')" class="coral-sticker-btn w-full mt-2.5 py-2 rounded-xl text-base">查看报告并验收</button></section>`;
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
        <span class="font-bold text-[15px] text-[#3B2B21]">${h(orderStatus[order.status] || order.status)}</span>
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
        const passed = task.fulfillmentState === "HUMAN_CONFIRMED";
        const needsVerify = !passed && !rejected && report?.status !== "ACCEPTED" && (task.status === "SUBMITTED" || evs.length > 0);
        const badgeHtml = passed
          ? `<span class="v4-task-badge ok">已通过 ✓</span>`
          : rejected
            ? `<span class="v4-task-badge err">已标记不通过</span>`
            : needsVerify
              ? `<span class="v4-task-badge wait">待你验收</span>`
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
        return `${subjectHeader}<article class="v4-task-card${needsVerify ? " highlight" : ""}" data-testid="task-card-${h(task.id)}">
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
    const thumbHtml = thumbs.map((ev) => { const src = `/api/evidences/${pathId(ev.id)}/preview`; return `<button type="button" class="pw-node-ev-thumb" data-node-photo data-photo-src="${h(src)}" data-photo-title="${h(node.title)}" data-photo-time=""><img src="${h(src)}" alt="${h(node.title)} 材料" loading="lazy"></button>`; }).join("");
    const childItems = (node.children || []).map((child) => `<li class="pw-node-child" data-state="${h(child.state)}"><button type="button" class="pw-node-child-btn" onclick="ownerOpenProgressNode('${h(child.id)}')"><span class="pw-progress-title"><strong>${h(child.title)}</strong><span class="pw-progress-label">${h(progressStates[child.state] || "待确认")}</span></span><span class="pw-progress-meta"><span>${h(child.actorLabel)}</span>${child.at ? `<time>${h(date(child.at))}</time>` : ""}</span><span class="pw-progress-text pw-progress-clamp">${h(child.summary)}</span></button></li>`).join("");
    const refButtons = (node.references || []).map((ref) => { const kind = String(ref.kind || ""); const id = String(ref.id || "");
      // verification 不是证据 id：带 task 锚定时回到对应任务，否则仅关闭弹窗并定位到任务面板。
      if (kind === "verification") return `<button type="button" class="pw-node-ref-btn" onclick="ownerProgressReference('verification','${h(id)}','${h(progressTaskRefOf(node)?.id || "")}')">${h(ref.label || "核验记录")}</button>`;
      return `<button type="button" class="pw-node-ref-btn" onclick="ownerProgressReference('${h(kind)}','${h(id)}')">${h(ref.label || "材料")}</button>`;
    }).join("");
    return `<div class="v3-modal-backdrop pw-node-backdrop" data-pw-node-modal onclick="if(event.target===this)ownerCloseProgressNode()">
      <div class="v3-modal-card pw-node-modal" role="dialog" aria-modal="true" aria-labelledby="pw-node-title" data-pw-node-dialog tabindex="-1">
        <div class="pw-node-head"><div class="min-w-0"><h3 id="pw-node-title" class="pw-node-title">${h(node.title)}</h3><p class="pw-node-sub"><span class="pw-node-state" data-state="${h(node.state)}">${h(stateLabel)}</span><span>${h(node.actorLabel)}</span>${node.at ? `<time>${h(date(node.at))}</time>` : ""}</p></div><button type="button" class="pw-node-close" aria-label="关闭" onclick="ownerCloseProgressNode()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
        <div class="pw-node-body"><p class="pw-node-summary">${h(node.summary)}</p>${node.nextAction ? `<p class="pw-node-next">下一步：${h(node.nextAction)}</p>` : ""}
        ${thumbs.length ? `<div class="pw-node-evs"><p class="pw-node-sec">现场材料 ${thumbs.length} 张</p><div class="pw-node-ev-grid">${thumbHtml}</div></div>` : ""}
        ${childItems ? `<div class="pw-node-children"><p class="pw-node-sec">子任务记录</p><ol class="pw-node-child-list">${childItems}</ol></div>` : ""}
        ${refButtons ? `<div class="pw-node-refs"><p class="pw-node-sec">关联材料</p><div class="pw-node-ref-row">${refButtons}</div></div>` : ""}</div>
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
    return `<label class="block"><span class="sr-only">切换查看的订单</span><select class="pw-order-picker" aria-label="切换订单" onchange="ownerSelectOrder(this.value)">${owner.orders.map(item => `<option value="${h(item.id)}" ${item.id === order.id ? "selected" : ""}>${h(petName(item))} · ${h(orderStatus[item.status] || item.status)} · ${h(date(item.createdAt))}</option>`).join("")}</select></label>`;
  }
  function ownerDetailFields(items) {
    return `<dl class="pw-order-fields">${items.map(([label, value]) => `<div><dt>${h(label)}</dt><dd>${h(value ?? "待补充")}</dd></div>`).join("")}</dl>`;
  }
  function renderOrderDetail(order) {
    const tab = owner.detailTab || new URL(location.href).searchParams.get("section") || "overview";
    const tabs = [["overview", "订单资料"], ["agreement", "照护约定"], ["tasks", "任务与材料"], ["report", "服务报告"], ["cost", "费用与付款"], ["after", "取消与售后"]];
    let content = "";
    if (tab === "overview") {
      const visit = order.visitsV13?.[0];
      content = ownerDetailFields([["订单编号", order.id], ["创建时间", date(order.createdAt)], ["当前状态", orderStatus[order.status] || order.status], ["照护宠物", petName(order)], ["服务项目", SERVICE_NAMES[order.serviceType] || order.serviceType], ["预约开始", visit?.plannedStart ? date(visit.plannedStart) : "待确认"], ["预约结束", visit?.plannedEnd ? date(visit.plannedEnd) : "待确认"], ["主人", order.owner?.displayName], ["服务方", order.provider?.businessName || (order.providerId ? "已选择服务方" : "尚未选择")], ["服务区域", order.district], ["上门地址", order.serviceAddress ? `${order.serviceAddress.city} ${order.serviceAddress.district} ${order.serviceAddress.detail}` : "尚未确认或当前无权查看"], ["照护需求", order.requestRaw || "暂无文字补充"]]);
    } else if (tab === "agreement") {
      content = ownerDetailFields([["协议版本", order.contracts?.[0] ? `v${order.contracts[0].version}` : "尚未生成"], ["主人确认", order.ownerConfirmedAt ? date(order.ownerConfirmedAt) : "尚未确认"], ["服务方确认", order.providerConfirmedAt ? date(order.providerConfirmedAt) : "尚未确认"]]) + `<div class="pw-progress-links"><button onclick="navigateTo('agreement')">查看完整协议与报价</button></div>`;
    } else if (tab === "tasks") {
      content = renderCollapsibleTaskLine(order) || `<p>尚未生成照护任务。</p>`;
    } else if (tab === "report") {
      content = `<p>${order.reportsV13?.length ? `已生成 ${h(order.reportsV13[0].version)} 版报告，可回查引用的证据及验收结果。` : "服务报告尚未生成。"}</p>${order.reportsV13?.length ? `<div class="pw-progress-links"><button onclick="navigateTo('report')">查看报告与验收</button></div>` : ""}`;
    } else if (tab === "cost") {
      content = ownerDetailFields([["确认报价", money(order.contractReview?.quoteCents ?? order.priceCents)], ["付款模式", "模拟付款，不涉及真实扣款"], ["付款状态", order.payment?.paid ? "模拟付款成功" : "尚未模拟付款"], ["已付金额", order.payment?.paid ? money(order.payment.amountCents) : "未付款"], ["付款时间", order.payment?.paidAt ? date(order.payment.paidAt) : "尚未发生"], ["当前模拟余额", money(owner.wallet?.balanceCents)]]) + ownerOrderActions(order) + (order.complaints || []).filter(c => c.refundCents > 0).map(c => `<p class="pw-progress-text">模拟返还 ${money(c.refundCents)} · ${h(c.refundState === "DONE" ? "已入账" : c.refundState === "PENDING" ? "待执行" : "未执行")}<button class="pw-btn" onclick="ownerOpenAftersales('${h(c.id)}')">查看对应售后</button></p>`).join("");
    } else {
      const actions = owner.orderActions?.actions || owner.orderActions;
      content = (actions?.cancellations || []).map(c => `<article class="pw-progress-card"><strong>取消申请 · ${h(({ PENDING: "待处理", APPROVED: "已同意", DECLINED: "未同意" })[c.status] || c.status)}</strong><p>${h(c.reason)}</p><p class="pw-progress-meta">${h(date(c.createdAt))}</p>${c.decisionReason ? `<p>${h(c.decisionReason)}</p>` : ""}</article>`).join("") + (order.complaints || []).map(c => `<div class="pw-progress-links"><button onclick="ownerOpenAftersales('${h(c.id)}')">售后 ${h(c.complaintNo || c.id)} · ${h(window.ownerComplaintStatus?.(c.status) || "查看处理记录")}</button></div>`).join("") + renderUserOrderControls(order);
    }
    return `<div class="pw-order-tabs" role="tablist" aria-label="本单相关资料">${tabs.map(([id, label]) => `<button role="tab" aria-selected="${id === tab}" onclick="ownerOrderPanel('details','${id}')">${label}</button>`).join("")}</div><section class="pw-progress-card" role="tabpanel">${content}</section>`;
  }
  function renderUserOrderControls(order) {
    const data = owner.orderActions?.actions || owner.orderActions || {};
    const permissions = data.permissions || {};
    return `<div class="pw-progress-links">${permissions.CANCEL_REQUEST ? `<button onclick="ownerCancelOrder('${h(order.id)}')">申请取消</button>` : ""}${permissions.HIDE ? `<button onclick="ownerPerformOrderAction('${h(order.id)}','HIDE')">从本人列表移除</button>` : ""}${permissions.RESTORE ? `<button onclick="ownerPerformOrderAction('${h(order.id)}','RESTORE')">恢复到本人列表</button>` : ""}${!["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(order.status) ? `<button onclick="ownerOpenAftersales()">申请售后 / 联系处理</button>` : ""}</div>`;
  }
  renderProgressPage = function () {
    if (owner.loading) return loadingCard("正在加载订单");
    const order = activeOrder();
    if (!order) return `<div class="pw-progress"><h1 class="font-hand text-xl">任务进度</h1>${errorCard()}${emptyCard("还没有服务订单。", "发个需求", "publish")}</div>`;
    const detail = (owner.orderPanel || new URL(location.href).searchParams.get("panel")) === "details";
    const track = progressTrackForOrder(order);
    const thumbFor = (node) => { const evs = progressEvidenceThumbs(node); const first = evs[0]; return first ? `<img class="pw-timeline-thumb" src="/api/evidences/${pathId(first.id)}/preview" alt="${h(node.title)} 材料" loading="lazy" onerror="this.remove()">` : ""; };
    const timeline = track ? `<ol class="pw-progress-list">${track.nodes.map(node => `<li class="pw-progress-node" data-state="${h(node.state)}"><i class="pw-progress-dot" aria-hidden="true"></i><button type="button" class="pw-progress-card pw-timeline-card" data-testid="progress-node" data-node-id="${h(node.id)}" onclick="ownerOpenProgressNode('${h(node.id)}')"><span class="pw-timeline-row"><span class="pw-progress-title"><strong>${h(node.title)}</strong><span class="pw-progress-label">${h(progressStates[node.state] || "待确认")}</span></span>${thumbFor(node)}</span><span class="pw-progress-meta"><span>${h(node.actorLabel)}</span>${node.at ? `<time>${h(date(node.at))}</time>` : ""}</span><span class="pw-progress-text pw-progress-clamp">${h(node.summary)}</span>${node.nextAction ? `<span class="pw-progress-action">${h(node.nextAction)}</span>` : ""}<span class="pw-timeline-more">查看详情 ›</span></button></li>`).join("")}</ol>` : `<div class="pw-inline-error">进度暂时未加载，请重试。<button onclick="ownerReload()">重新加载</button></div>`;
    // 只在弹窗仍属于本单且节点可解析时重绘；否则关闭残留弹窗，绝不跨订单复用旧节点数据。
    if (progressModalState.open) {
      const open = owner.progressNodeOpen;
      const node = open && open.orderId === order.id ? progressNodeFor(open.id) : null;
      if (node) { if (typeof window.setV3Modal === "function") window.setV3Modal(progressDetailsModalHtml(node, order)); }
      else releaseProgressModal();
    }
    return `<div class="pw-progress" data-testid="owner-order-progress", data-progress-scope="${h(progressScope())}"><header class="pw-progress-head"><button type="button" onclick="ownerBackToOrders()">‹ 我的订单</button><strong class="font-hand">${detail ? "本单详情" : "任务进度"}</strong><button onclick="ownerOrderPanel('${detail ? "progress" : "details"}')">${detail ? "任务进度" : "订单详情"} ›</button></header>${errorCard()}${ownerOrderPicker(order)}<section class="pw-progress-summary"><div class="pw-progress-eyebrow">${h(petName(order))} · ${h(SERVICE_NAMES[order.serviceType] || "宠物照护")}</div><h1 class="font-hand text-xl">${h(track?.currentLabel || orderStatus[order.status])}</h1><p class="text-[13px] text-[#9A8578]">订单 ${h(order.id.length > 12 ? order.id.slice(-8) : order.id)}</p>${track?.nextAction ? `<p class="pw-progress-action">${h(track.nextAction)}</p>` : ""}</section>${detail ? renderOrderDetail(order) : timeline + ownerOrderActions(order) + renderUserOrderControls(order)}<button onclick="ownerReload()" class="pw-order-picker">刷新本单记录</button></div>`;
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
        history.pushState({ orderId }, "", orderUrl(orderId));
        appState.currentPage = "progress";
      } else {
        owner.pinnedConversationId = sessionId;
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
      <input id="owner-confirm-reason-${h(task.id)}" maxlength="200" placeholder="验收备注（选填，如：已看过照片，吃得很香）" class="v4-ev-input">
      <div class="flex flex-wrap gap-1.5">${["已确认完成", "沟通清楚", "照片不清晰", "未按要求"].map((text) => `<button type="button" onclick="ownerReasonFill('${h(task.id)}', '${text}')" class="v4-ev-chip">${text}</button>`).join("")}</div>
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
    if (!order) return `<div class="space-y-3"><h1 class="font-hand text-xl">本单存档报告</h1>${emptyCard("还没有服务订单。")}</div>`;
    if (!report) return `<div class="space-y-3"><h1 class="font-hand text-xl">本单存档报告</h1>${errorCard()}${selectOrderButtons()}${emptyCard("报告尚未生成；签退后由服务方提交任务记录。")}</div>`;
    const tasks = details.tasks || [], items = new Map((report.snapshot?.items || []).map((item) => [item.taskId, item]));
    const unresolved = tasks.some((task) => task.issues?.some((issue) => issue.status !== "RESOLVED"));
    const taskHtml = tasks.map((task) => { const item = items.get(task.id), verification = window.PetWorldVerification.latest(task.verifications); return `<div class="border-b border-dashed border-[#9A8578]/30 py-2"><p class="text-base font-bold">${h(task.title)} · ${h(aiStateName(task, item?.fulfillmentState || task.fulfillmentState))}</p>${verification ? window.PetWorldVerification.html(verification, h) : ""}${task.issues?.map((issue) => `<p class="text-sm text-[#B5442E]">问题工单（${h({ OPEN: "待处理", RESOLVED: "已解决", IN_PROGRESS: "处理中" }[issue.status] || issue.status)}）：${h(issue.reason)}</p>`).join("") || ""}${ownerOverrideBlock(task, report)}</div>`; }).join("");
    const evidence = tasks.flatMap((task) => (task.evidences || []).map((item) => ({ ...item, taskTitle: task.title })));
    const evidenceHtml = evidence.map((item) => { const src = `/api/evidences/${pathId(item.id)}/preview`; return `<button data-photo-preview data-photo-src="${h(src)}" data-photo-title="${h(item.taskTitle)}" data-photo-time="${h(date(item.receivedAt))}" class="polaroid-frame cursor-pointer"><img src="${h(src)}" alt="${h(item.taskTitle)} ${h(item.evidenceRole)}" class="w-full h-14 object-cover"><p class="font-note text-[15px] text-center mt-1">${h(item.evidenceRole)}</p></button>`; }).join("");
    return `<div class="space-y-3.5 pt-1"><header class="flex items-center justify-between px-1"><div><h1 class="font-hand text-xl">本单存档报告</h1><p class="text-base text-[#9A8578]">报告 v${h(report.version)} · ${h(report.status === "ACCEPTED" ? "已验收" : "待验收")}</p></div><button onclick="navigateTo('progress')" class="text-base bg-[#FDEBDA] px-2.5 py-1 rounded-full">← 时间线</button></header>${errorCard()}${selectOrderButtons()}<div class="scrap-card-kraft p-4 pt-5 relative"><div class="absolute -top-2.5 left-4 bg-[#F3E3CE] px-3 py-0.5 rounded-t-lg text-sm">${h(petName(order))}的照护档案袋</div><div class="flex items-center justify-between mb-3"><div class="postmark-stamp w-16 h-16 text-sm">${h(report.status === "ACCEPTED" ? "已验收" : "待验收")}</div><div class="text-right"><p class="font-hand text-lg">${h(orderStatus[order.status] || order.status)}</p><p class="text-base">协议版本 v${h(report.contractVersion)}</p></div></div>${report.snapshot?.summary ? `<p class="text-base mb-3">${h(report.snapshot.summary)}</p>` : ""}<div class="bg-[#FFFDF9] rounded-xl p-3 border mb-3"><h3 class="font-hand text-base">① 今天做了这些事：</h3>${taskHtml || '<p class="text-base">尚无任务记录</p>'}</div><div class="mb-4"><h3 class="font-hand text-base mb-2">② 证据贴纸墙：</h3><div class="grid grid-cols-3 gap-2">${evidenceHtml || '<p class="text-base col-span-3">尚无照片证据</p>'}</div></div>${details.billing?.length ? `<div class="receipt-box px-3.5 py-2.5 text-base"><strong>③ 费用记录</strong>${details.billing.map((item) => `<p>${h(item.feeType)} · 平台费用 ${money(item.platformFeeCents)} · ${h(item.state === "SIMULATED" ? "模拟计费" : item.state)}</p>`).join("")}</div>` : ""}</div><div class="scrap-card p-3.5 mt-1"><h3 class="font-hand text-base">验收与评分</h3>${report.status === "ACCEPTED" ? `<p class="text-base text-[#3F6B37]">🐾 已于 ${date(report.acceptedAt)} 验收</p>` : `<button onclick="acceptReport()" ${unresolved || owner.busy ? "disabled" : ""} class="coral-sticker-btn w-full mt-2.5 py-2 rounded-xl text-base disabled:opacity-50">${unresolved ? "工单处理后可验收" : "确认验收这一单"}</button>`}${order.status === "COMPLETED" ? `<div class="flex gap-1 mt-2">${[1,2,3,4,5].map((score) => `<button onclick="setReportScore(${score})" class="score-star ${owner.score >= score ? "on" : ""}" aria-label="${score} 分">★</button>`).join("")}</div><button onclick="ownerRateService()" ${owner.score < 1 || owner.busy ? "disabled" : ""} class="pw-btn pw-btn-primary mt-2">提交服务评分</button>` : ""}</div></div>`;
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
    return `<div class="space-y-3.5 pt-1"><header class="flex items-center justify-between px-1"><div class="shrink-0"><h1 class="font-hand text-xl">小鱼干存折</h1><p class="text-base text-[#9A8578]">已完成的照护服务记录</p></div><div class="h-scroll-strip flex min-w-0 max-w-[55%] gap-1 overflow-x-auto whitespace-nowrap bg-[#FDEBDA] p-1 rounded-full">${owner.pets.map((item) => `<button onclick="ownerSwitchPet('${h(item.id)}')" class="shrink-0 px-2.5 py-0.5 rounded-full text-base ${item.id === pet.id ? "bg-[#E8674A] text-white" : ""}">${h(item.name)}</button>`).join("")}</div></header>${errorCard()}<div class="scrap-card-apricot p-4 relative"><div class="washi-tape-blue -top-2.5 right-6 rotate-2"></div><div class="flex items-center gap-3.5"><div class="w-16 h-16 rounded-2xl bg-[#FFFDF9] flex items-center justify-center text-3xl">${icon(pet)}</div><div><h2 class="font-hand text-xl">${h(pet.name)}</h2><p class="text-base text-[#5A4638]">${h(pet.species)}${pet.birthApprox ? ` · ${h(pet.birthApprox)}` : ""}</p></div></div><hr class="stitch-divider"><div class="space-y-2 text-base">${profileLines.length ? profileLines.map(([label, value]) => `<p><span class="font-bold">${h(label)}：</span>${h(value)}</p>`).join("") : '<p>档案详情尚未补充。</p>'}</div></div><div class="scrap-card p-3.5"><h3 class="font-hand text-lg">服务历史</h3>${petOrders.length ? petOrders.map((order) => `<button onclick="ownerOpenPetOrder('${h(order.id)}')" class="block w-full text-left border-b border-dashed py-2 text-base">${date(order.createdAt)} · ${h(orderStatus[order.status] || order.status)} →</button>`).join("") : '<p class="text-base text-[#9A8578] mt-2">还没有服务记录。</p>'}</div></div>`;
  };
  window.ownerSwitchPet = (id) => { owner.selectedPetId = id; renderCurrentPage(); };
  switchPetArchive = (index) => { owner.selectedPetId = owner.pets[index]?.id || ""; renderCurrentPage(); };
  window.ownerOpenPetOrder = (id) => { void act(async () => { await loadOrder(id); appState.currentPage = "report"; }); };

  function profileOrderCards() {
    const shown = owner.showAllOrders ? owner.orders : owner.orders.slice(0, 5);
    const cards = shown.map((order) => `
      <button type="button" data-order-card="${h(order.id)}" onclick="ownerOpenOrder('${h(order.id)}')" class="w-full rounded-xl border border-[#E7D8C6] bg-[#FFFDF9] p-3 text-left">
        <span class="flex items-center justify-between gap-2 text-base font-bold">
          <span class="min-w-0 truncate">${icon(order.pet)} ${h(petName(order))} · ${h(orderStatus[order.status] || order.status)}</span>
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
  renderProfilePage = function () {
    if (owner.loading) return loadingCard("正在加载我的手账");
    if (typeof window.setV3Modal === "function") window.setV3Modal("");
    const isCat = appState.companionType === "cat";
    const firstPet = activePet();
    const pocketUrl = firstPet ? `/mobile/pocket?petId=${pathId(firstPet.id)}` : "/mobile/archive";
    const walletText = owner.wallet ? money(owner.wallet.balanceCents) : "—";
    return `<div class="space-y-3">
      ${errorCard()}
      <section class="v3-me-banner v4-me-banner">
        <svg class="v4-me-deco" aria-hidden="true" viewBox="0 0 360 150" fill="none">
          <circle cx="315" cy="24" r="56" fill="url(#v4Sun)"/>
          <path d="M245 148c16-38 48-64 98-72-12 42-46 68-98 72z" fill="#8FB88A" fill-opacity=".22"/>
          <path d="M245 148c28-22 58-42 88-64" stroke="#5A8755" stroke-opacity=".26" stroke-width="2" stroke-linecap="round"/>
          <circle cx="48" cy="128" r="38" fill="#F2AE8B" fill-opacity=".18"/>
          <defs><radialGradient id="v4Sun" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(315 24) rotate(90) scale(56)"><stop stop-color="#F8B086" stop-opacity=".46"/><stop offset="1" stop-color="#F8B086" stop-opacity="0"/></radialGradient></defs>
        </svg>
        <div class="v2-me-top relative z-10">
          <div class="flex items-center gap-3 min-w-0">
            <div class="v2-me-avatar">
              ${owner.user?.avatarUrl
                ? `<img src="${h(owner.user.avatarUrl)}" alt="${h(owner.user.displayName || "头像")}" referrerpolicy="no-referrer">`
                : `<svg class="v2-ico v2-ico-lg" viewBox="0 0 24 24"><circle cx="12" cy="8.5" r="3.8"/><path d="M5.5 19.5a6.5 6.5 0 0113 0"/></svg>`}
            </div>
            <div class="min-w-0">
              <h1 class="font-hand text-xl text-[#3B2B21] truncate m-0">${h(owner.user?.displayName || "山海铲屎官")}</h1>
              <p class="text-[11.5px] text-[#7F6C5D] mt-0.5">我的手账屋 · 暖纸照护记录</p>
            </div>
          </div>
          <button type="button" onclick="toggleRole()" class="v2-sitter-pill" data-testid="become-sitter">
            <svg class="v2-ico v2-ico-sm" viewBox="0 0 24 24"><path d="M7 7h10l-2-3M17 17H7l2 3"/></svg>
            <span>${owner.user?.sitterListed ? "进入宠托师" : "成为宠托师"}</span>
          </button>
        </div>
        <div class="v3-me-stats v4-me-stats-glass relative z-10" data-wallet>
          <button type="button" onclick="navigateTo('archive')" class="text-center"><div class="v">${owner.pets.length}</div><div class="l">毛孩子</div></button>
          <button type="button" onclick="navigateTo('orders')" class="text-center"><div class="v">${owner.orders.length}</div><div class="l">照护订单</div></button>
          <button type="button" onclick="ownerToggleBalanceTip()" class="text-center"><div class="v coral">${walletText}</div><div class="l">演示余额</div></button>
        </div>
      </section>

      <section class="v2-comp-card">
        <div>
          <div class="text-xs font-bold text-[#3B2B21]">手账陪伴伙伴</div>
          <div class="text-[11px] text-[#9A8578] mt-0.5">对话与提醒默认由 TA 陪你</div>
        </div>
        <div class="v2-comp-pills">
          <button type="button" onclick="switchCompanion('cat')" class="v2-comp-pill${isCat ? " active" : ""}">
            <img src="/mascots/xiaoqi.webp" alt=""><span>小栖</span>
          </button>
          <button type="button" onclick="switchCompanion('dog')" class="v2-comp-pill${!isCat ? " active" : ""}">
            <img src="/mascots/alang/01-idle.webp" alt=""><span>阿浪</span>
          </button>
        </div>
      </section>

      <section class="v3-me-group" aria-label="功能列表">
        <button type="button" onclick="navigateTo('orders')" class="v3-me-row" data-testid="me-orders-entry">
          <span class="v2-me-row-l"><svg class="v2-ico" viewBox="0 0 24 24"><path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/></svg><span>我的照护订单</span></span>
          <span class="v2-me-row-r"><span style="color:#C94F35;font-weight:700">${owner.orders.length} 笔记录</span><span>›</span></span>
        </button>
        <a href="/addresses?next=%2Fmobile%2Fme" class="v3-me-row" data-testid="me-addresses-entry">
          <span class="v2-me-row-l"><svg class="v2-ico" viewBox="0 0 24 24"><path d="M12 21s-6-5.2-6-10a6 6 0 1112 0c0 4.8-6 10-6 10z"/><circle cx="12" cy="11" r="2"/></svg><span>常用上门地址</span></span>
          <span class="v2-me-row-r"><span>${owner.addresses.length} 个常用</span><span>›</span></span>
        </a>
        <a href="${pocketUrl}" class="v3-me-row">
          <span class="v2-me-row-l"><svg class="v2-ico" viewBox="0 0 24 24"><path d="M4.5 9.5h15v4a7.5 7.5 0 01-15 0v-4z"/><path d="M8 9.5L9.2 6l2 2.2h1.6L14.8 6 16 9.5"/></svg><span>口袋陪伴空间</span></span>
          <span class="v2-me-row-r"><span>${firstPet ? h(firstPet.name) : "去建档"}</span><span>›</span></span>
        </a>
        <button type="button" onclick="ownerOpenMemorialPicker()" class="v3-me-row" data-testid="me-keepsake-entry">
          <span class="v2-me-row-l"><svg class="v2-ico" viewBox="0 0 24 24"><path d="M12 3a6 6 0 009 9 9 9 0 11-9-9z"/></svg><span>星海时光馆</span></span>
          <span class="v2-me-row-r"><span>选择宠物</span><span>›</span></span>
        </button>
        <button type="button" onclick="ownerToggleBalanceTip()" class="v3-me-row" data-testid="me-balance-explain">
          <span class="v2-me-row-l"><svg class="v2-ico" viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z"/></svg><span>模拟余额说明</span></span>
          <span class="v2-me-row-r"><span>${owner.showBalanceTip ? "收起 ▴" : "查看说明 ▾"}</span></span>
        </button>
      </section>

      ${owner.showBalanceTip ? `<section class="v4-balance-tip" data-testid="balance-tip-card">
        <div class="font-bold text-[13px] text-[#3B2B21] mb-1">什么是站内演示余额？</div>
        <p class="text-[12px] text-[#6B5546] leading-relaxed m-0">当前为演示结算账户，新用户默认获赠 <b>¥500.00</b> 站内演示余额（当前剩余 <b>${walletText}</b>）。仅用于完整体验下单、现场验收结算扣款与取消订单原路退回流程，<b>不绑定、不扣除任何真实银行卡或微信资金</b>。</p>
      </section>` : ""}

      <section class="v3-me-group">
        <button type="button" onclick="ownerLogout(this)" class="v3-me-row" style="color:#c45136">
          <span class="v2-me-row-l"><svg class="v2-ico" viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/></svg><span>退出当前登录</span></span>
          <span class="v2-me-row-r"><span>›</span></span>
        </button>
      </section>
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
    if (!tasks.length) return "待确认";
    const total = tasks.length;
    const done = tasks.filter((t) => t.fulfillmentState === "HUMAN_CONFIRMED" || t.fulfillmentState === "EVIDENCE_SUPPORTED" || t.status === "SUBMITTED").length;
    if (!total) return "待确认";
    return `任务进度 ${done}/${total}`;
  };
  function ownerOrderCardHtml(o) {
    const canCancel = ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(o.status);
    const pet = o.pet || owner.pets.find((p) => p.id === (o.petId || o.pet?.id)) || activePet();
    const time = ORDER_TIME_LABEL(o);
    const cta = ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(o.status) ? "查看方案" : ["SUBMITTED", "ACCEPTANCE_PENDING"].includes(o.status) ? "去验收" : o.status === "COMPLETED" ? "去结算" : o.status === "ARCHIVED" ? "查看存档" : "查看任务线";
    const openDetail = `ownerOpenOrder('${h(o.id)}','details')`;
    const openProgress = `ownerOpenOrder('${h(o.id)}','progress')`;
    const tail = o.id ? o.id.slice(-8) : "";
    const moneyText = money(o.priceCents);
    return `<article class="pw-order-card" role="button" tabindex="0" data-testid="order-list-card" data-order-card="${h(o.id)}" aria-label="${h(petName(o))} ${h(SERVICE_TYPE_LABEL(o))} ${h(orderStatus[o.status] || o.status)}" onclick="${openDetail}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();${openDetail}}">
      <div class="pw-oc-row pw-oc-top">
        <span class="pw-oc-pet">${icon(pet, 22)}<strong>${h(petName(o))}</strong></span>
        <span class="pw-oc-status v4-status-badge status-${h(o.status)}">${h(orderStatus[o.status] || o.status)}</span>
      </div>
      <div class="pw-oc-row pw-oc-service"><span class="pw-oc-type">${h(SERVICE_TYPE_LABEL(o))}</span><span class="pw-oc-provider">${h(ORDER_PROVIDER_LABEL(o))}</span></div>
      <div class="pw-oc-row pw-oc-time"><span class="pw-oc-time-label">${h(time.label)}</span><span class="pw-oc-time-value">${h(time.text)}</span></div>
      <div class="pw-oc-row pw-oc-progress"><span class="pw-oc-progress-text">${h(ORDER_PROGRESS_LABEL(o))}</span><span class="pw-oc-money">${h(moneyText)}</span></div>
      <div class="pw-oc-row pw-oc-foot">
        <span class="pw-oc-orderId">订单 ${h(tail)}</span>
        <span class="pw-oc-actions">
          ${canCancel ? `<button type="button" class="pw-oc-btn-ghost" onclick="event.stopPropagation();ownerCancelOrder('${h(o.id)}')">取消订单</button>` : ""}
          ${["DRAFT", "NEEDS_INFO", "PLAN_REVIEW"].includes(o.status) ? "" : `<button type="button" class="pw-oc-btn-ghost" onclick="event.stopPropagation();${openProgress}">任务进度</button>`}
          <button type="button" class="pw-oc-btn-primary" onclick="event.stopPropagation();${openDetail}">${h(cta)}</button>
        </span>
      </div>
    </article>`;
  }
  window.ownerSetOrderFilter = (tab) => {
    const hidden = tab === "HIDDEN";
    owner.orderFilter = tab;
    if (Boolean(owner.showHiddenOrders) !== hidden) {
      owner.showHiddenOrders = hidden;
      owner.selectedOrderId = ""; owner.order = null;
      void reload(true);
    } else renderCurrentPage();
  };

  window.renderOrdersPage = function () {
    if (owner.loading) return loadingCard("正在加载照护订单");
    const filter = owner.orderFilter || "ALL";
    const tabs = [
      { id: "ALL", label: "全部" },
      { id: "ACTIVE", label: "进行中" },
      { id: "VERIFY", label: "待验收" },
      { id: "PAY", label: "待付款" },
      { id: "DONE", label: "已完成" },
      { id: "CANCELLED", label: "已取消" },
      { id: "HIDDEN", label: "已移除" },
    ];
    const filtered = owner.orders.filter((o) => {
      if (filter === "ALL") return true;
      if (filter === "ACTIVE") return ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS"].includes(o.status);
      if (filter === "VERIFY") return ["SUBMITTED", "ACCEPTANCE_PENDING"].includes(o.status);
      if (filter === "PAY") return o.status === "COMPLETED" && !(o.payment?.paid || o.walletEntries?.some(entry => entry.kind === "ORDER_PAYMENT"));
      if (filter === "DONE") return ["COMPLETED", "ARCHIVED"].includes(o.status);
      if (filter === "CANCELLED") return o.status === "CANCELLED";
      return true;
    });
    const pills = tabs.map((t) => `<button type="button" role="tab" aria-selected="${filter === t.id}" data-filter="${t.id}" onclick="ownerSetOrderFilter('${t.id}')" class="v4-filter-pill${filter === t.id ? " active" : ""}">${t.label}</button>`).join("");
    const cards = filtered.length
      ? filtered.map((o) => ownerOrderCardHtml(o)).join("")
      : `<div class="v4-empty-box"><p class="text-[13.5px] text-[#8B7668] mb-3">当前分类下还没有照护订单</p><button type="button" onclick="ownerStartNewChat()" class="v4-btn-primary">＋ 去发新需求</button></div>`;
    return `<div class="pw-orders-page space-y-3 pt-1" data-testid="orders-page">
      <header class="pw-orders-head">
        <button type="button" class="pw-orders-back" onclick="navigateTo('profile')" aria-label="返回我的"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span>我的</span></button>
        <h1 class="pw-orders-title font-hand">照护订单</h1>
        <button type="button" class="pw-orders-add" onclick="ownerStartNewChat()" aria-label="发需求" title="发需求"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
      </header>
      ${errorCard()}
      <div class="pw-order-filters" role="tablist" aria-label="订单分类">${pills}</div>
      <div class="pw-order-list">${cards}</div>
    </div>`;
  };
  window.ownerToggleMeOrders = () => { navigateTo("orders"); };

  const originalNavigate = navigateTo;
  navigateTo = function (page) {
    if (appState.role !== "owner") { originalNavigate(page); return; }
    if (!owner.loading && page !== "progress" && page !== "report" && page !== "agreement" && new URL(location.href).searchParams.has("orderId")) {
      history.replaceState({}, "", orderUrl(null));
    }
    if (appState.role === "owner" && page === "publish" && !owner.conversation?.conversationId && !owner.loading) {
      appState.currentPage = "publish";
      applyRoleChrome(); updateTabHighlight();
      void act(async () => { await ensureConversation(); appState.currentPage = "publish"; });
      return;
    }
    if (page === "progress") {
      if (owner.showHiddenOrders) { owner.showHiddenOrders = false; owner.selectedOrderId = ""; owner.order = null; void reload(true); }
      if (!owner.loading) {
        owner.orderPanel = "progress";
        const url = new URL(location.href); url.searchParams.delete("panel"); url.searchParams.delete("section");
        history.replaceState(history.state, "", `${url.pathname}${url.search}`);
      }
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
      const orderId = new URL(location.href).searchParams.get("orderId");
      if (!orderId) { appState.currentPage = window.PetWorldNavigation?.currentView() || "profile"; renderCurrentPage(); return; }
      appState.currentPage = window.PetWorldNavigation?.currentView() || "progress";
      void act(async () => { await loadOrder(orderId); });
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
