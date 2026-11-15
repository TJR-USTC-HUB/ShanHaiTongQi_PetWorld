/* Mobile owner adapter for the hand-drawn wireframe. All business facts come from APIs. */
(() => {
  const owner = {
    loading: true, busy: false, error: "", user: null, pets: [], addresses: [],
    conversation: null, messages: [], cards: [], order: null, orders: [],
    candidates: [], reportDetails: null, selectedPetId: "", selectedOrderId: "",
    pendingMessage: null, score: 0, quoteAccepted: false, termsAccepted: false, consentProposalKey: "",
    editingPetId: "", petEditMode: "", petAiDraft: null, showAllOrders: false,
    sitterFilter: "distance",
  };
  window.petWorldOwner = owner;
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
  const date = (value) => value ? new Date(value).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" }) : "待确定";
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
  const errorCard = () => owner.error ? `<div role="alert" class="scrap-card p-3 text-xs text-[#B5442E]">${h(owner.error)} <button onclick="ownerReload()" class="underline ml-2">重新加载</button></div>` : "";
  const loadingCard = (label = "正在加载手账") => `<div class="scrap-card p-5 text-center text-sm text-[#6B4F3A]">${h(label)}…</div>`;
  const emptyCard = (label, action, target) => `<div class="scrap-card p-5 text-center"><p class="text-sm text-[#5A4638]">${h(label)}</p>${action ? `<button onclick="navigateTo('${target}')" class="coral-sticker-btn mt-3 px-4 py-2 rounded-xl text-sm">${h(action)}</button>` : ""}</div>`;
  const activePet = () => owner.pets.find((p) => p.id === owner.selectedPetId) || owner.pets[0] || null;
  const activeOrder = () => owner.orders.find((o) => o.id === owner.selectedOrderId) || owner.order;
  const petName = (order) => order?.pet?.name || activePet()?.name || "毛孩子";
  const icon = (pet, size = 24) => window.petWorldIcon("owner", pet?.species === "狗" || pet?.species === "dog" ? "owner-pet-dog" : "owner-pet-cat", size);

  async function api(path, options) {
    const response = await fetch(path, { cache: "no-store", credentials: "same-origin", ...options });
    if (response.status === 401) { location.assign("/login?next=%2Fmobile"); throw new Error("请先登录"); }
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error?.message || `请求失败 (${response.status})`);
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
      const result = await api(`/api/orders?page=${page}&pageSize=50`);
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
  async function loadOrder(orderId) {
    if (!orderId) { owner.order = null; owner.candidates = []; owner.reportDetails = null; syncConsent(null); return; }
    const data = await api(`/api/orders/${pathId(orderId)}`);
    owner.order = data.order;
    syncConsent(owner.order);
    owner.selectedOrderId = orderId;
    const index = owner.orders.findIndex((order) => order.id === orderId);
    if (index < 0) owner.orders.unshift(data.order); else owner.orders[index] = data.order;
    const optional = await Promise.allSettled([
      api(`/api/orders/${pathId(orderId)}/candidates`),
      api(`/api/orders/${pathId(orderId)}/reports/details`),
    ]);
    owner.candidates = optional[0].status === "fulfilled" ? optional[0].value.candidates || [] : [];
    owner.reportDetails = optional[1].status === "fulfilled" ? optional[1].value.details : null;
  }
  async function reload() {
    owner.loading = true; owner.error = "";
    renderCurrentPage();
    try {
      const me = await api("/api/auth/me"); owner.user = me.user;
      const [pets, conversation, addresses, orders] = await Promise.allSettled([
        api("/api/pets"), api("/api/conversations"), api("/api/addresses"), listAllOrders(),
      ]);
      if (pets.status === "rejected") throw pets.reason;
      if (conversation.status === "rejected") throw conversation.reason;
      owner.pets = pets.value.pets || [];
      if (!owner.pets.some((pet) => pet.id === owner.selectedPetId)) owner.selectedPetId = owner.pets[0]?.id || "";
      owner.conversation = conversation.value.conversation;
      owner.messages = conversation.value.messages || [];
      owner.cards = cardsFromConversation(owner.conversation, owner.messages);
      owner.addresses = addresses.status === "fulfilled" ? addresses.value.addresses || [] : [];
      if (addresses.status === "rejected") owner.error = `常用地址暂时无法加载：${addresses.reason instanceof Error ? addresses.reason.message : "请求失败"}`;
      owner.orders = orders.status === "fulfilled" ? orders.value.orders || [] : [];
      if (orders.status === "rejected" && !/\(405\)/.test(String(orders.reason))) owner.error = `订单列表暂时无法加载：${orders.reason instanceof Error ? orders.reason.message : "请求失败"}`;
      const orderFromUrl = new URL(location.href).searchParams.get("orderId");
      const orderId = orderFromUrl || owner.selectedOrderId || owner.conversation?.orderId || owner.orders[0]?.id;
      if (orderId) await loadOrder(orderId);
      else { owner.order = null; owner.candidates = []; owner.reportDetails = null; }
      if (orderFromUrl) appState.currentPage = "progress";
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "手账暂时打不开"; }
    finally { owner.loading = false; applyRoleChrome(); updateTabHighlight(); renderCurrentPage(); }
  }
  window.ownerReload = () => { void reload(); };
  async function act(task) {
    if (owner.busy) return;
    owner.busy = true; owner.error = ""; renderCurrentPage();
    try { await task(); await reload(); }
    catch (cause) { owner.error = cause instanceof Error ? cause.message : "操作没有完成"; owner.busy = false; renderCurrentPage(); }
    finally { owner.busy = false; }
  }

  renderHomePage = function () {
    if (owner.loading) return loadingCard();
    const order = activeOrder();
    const pet = order?.pet || activePet();
    const current = order ? `<section onclick="navigateTo('progress')" class="scrap-card p-4 pt-5 mt-2 cursor-pointer transform -rotate-[0.6deg]"><div class="washi-tape-blue -top-2.5 left-1/2 -translate-x-1/2 -rotate-1"></div><div class="flex items-center justify-between mb-3"><span class="text-xs font-bold px-2.5 py-1 rounded-full bg-[#8FB8D8]/25">${h(orderStatus[order.status] || order.status)}</span><span class="text-xs text-[#9A8578]">查看订单 →</span></div><div class="flex items-center gap-3"><span class="text-3xl">${icon(pet)}</span><div><h2 class="font-hand text-lg">${h(petName(order))}的照护</h2><p class="text-xs text-[#5A4638]">订单 ${h(order.id)}</p><p class="text-xs text-[#9A8578]">${date(order.createdAt)}</p></div></div><hr class="stitch-divider"><p class="text-xs text-[#5A4638]">${order.providerId ? "已选择服务方" : "尚未选择服务方"} · ${money(order.priceCents)}</p></section>` : emptyCard("还没有服务订单。先和小栖说说照护需求。", "发个需求", "publish");
    return `<div class="space-y-4 pt-1"><header class="flex items-center justify-between px-1"><div><div class="flex items-center gap-1.5"><span class="font-hand text-2xl text-[#3B2B21]">山海同栖</span><span class="text-[10px] px-2 py-0.5 rounded-full bg-[#FDEBDA]">可信照护手账</span></div><p class="text-xs text-[#9A8578] mt-0.5">今天也要安心出门呀</p></div><div class="postmark-stamp w-14 h-14 text-[10px]">${h(new Date().toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }))}</div></header>${errorCard()}${current}<section class="grid grid-cols-2 gap-3 pt-1"><div onclick="navigateTo('archive')" class="scrap-card-apricot p-3.5 cursor-pointer transform -rotate-[1.2deg]"><div class="washi-tape-apricot -top-2 right-3 rotate-3"></div><span class="text-2xl">${window.petWorldIcon("owner", "owner-archive-fish", 28)}</span><h3 class="font-hand text-base">毛孩子档案</h3><p class="text-[11px] text-[#5A4638]">${owner.pets.length ? `${owner.pets.length} 份已保存档案` : "还没有档案"}</p></div><div onclick="navigateTo('publish')" class="scrap-card p-3.5 cursor-pointer transform rotate-[1.1deg]"><div class="washi-tape-blue -top-2 left-3 -rotate-3"></div><span class="text-2xl">${window.petWorldIcon("owner", "owner-service-envelope", 28)}</span><h3 class="font-hand text-base">发个需求</h3><p class="text-[11px] text-[#5A4638]">跟小栖说一声，整理照护方案</p></div></section>${order?.contractReview?.current ? `<section onclick="navigateTo('agreement')" class="scrap-card px-3.5 py-2.5 flex items-center justify-between cursor-pointer"><span class="text-xs">照护方案 v${h(order.contractReview.current.version)} · ${order.contractReview.providerConfirmed ? "双方已确认" : order.contractReview.ownerConfirmed ? "等待服务方确认" : "待你确认"}</span><span>→</span></section>` : ""}<footer class="pt-2 pb-4 text-center"><p class="font-note text-base text-[#9A8578]">“ 每一次照顾，都贴在本子上。 ”</p></footer></div>`;
  };

  renderChatMessages = function () {
    const messages = owner.messages.filter((message) => message.role === "user" || message.role === "assistant");
    if (!messages.length) return `<div class="scrap-card p-3 text-xs text-[#6B4F3A]">先说说宠物和这次照护需求，小栖会整理草案并追问缺的信息。</div>`;
    return messages.map((message) => message.role === "user" ? `<div class="chat-msg flex justify-end"><div class="max-w-[86%] bg-[#FFEBD6] border border-[#C7AC92]/55 rounded-2xl rounded-br-[7px] px-3 py-2"><p class="font-note text-[15px] leading-relaxed">${h(message.text)}</p></div></div>` : `<div class="chat-msg flex items-end gap-1.5"><div class="w-6 h-6 rounded-full bg-[#FFEBD6] flex items-center justify-center">${window.petWorldIcon("owner", "owner-pet-cat", 16)}</div><div class="max-w-[80%] bg-[#FFFDF9] border border-[#C7AC92]/50 rounded-2xl rounded-bl-[7px] px-3 py-2"><p class="text-[11.5px] leading-relaxed">${h(message.text)}</p>${message.replyMode ? `<span class="text-[9px] text-[#9A8578]">${message.replyMode === "real" ? "模型回复" : "规则回退"}</span>` : ""}</div></div>`).join("");
  };

  async function ensureConversation() {
    if (owner.conversation?.conversationId) return owner.conversation.conversationId;
    const data = await post("/api/conversations", {});
    owner.conversation = data.conversation;
    return data.conversation.conversationId;
  }
  submitChat = async function (rawText) {
    const message = String(rawText || "").trim();
    if (!message || owner.busy) return;
    const messageId = owner.pendingMessage?.message === message ? owner.pendingMessage.id : crypto.randomUUID();
    owner.pendingMessage = { id: messageId, message };
    owner.busy = true; owner.error = "";
    if (!owner.messages.some((item) => item.id === messageId)) owner.messages.push({ id: messageId, role: "user", text: message });
    renderCurrentPage(); scrollChatToBottom();
    try {
      const conversationId = await ensureConversation();
      const response = await fetch(`/api/conversations/${pathId(conversationId)}/messages/stream`, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify({ messageId, message }) });
      if (!response.ok) { const data = await response.json().catch(() => null); throw new Error(data?.error?.message || "消息没有送达"); }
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
          if (event.type === "done") done = event.response;
        }
      };
      while (true) { const chunk = await reader.read(); if (chunk.done) break; consume(decoder.decode(chunk.value, { stream: true })); }
      consume(decoder.decode() + "\n\n");
      if (!done) throw new Error("对话没有返回最终结果，请重试");
      owner.messages.push({ id: `assistant:${messageId}`, role: "assistant", text: done.text, replyMode: done.replyMode, card: done.cards });
      owner.cards = [...owner.cards.filter((card) => !done.cards.some((next) => next.kind === card.kind)), ...done.cards];
      owner.pendingMessage = null;
      const data = await api(`/api/conversations/${pathId(conversationId)}`);
      owner.conversation = data.conversation;
      owner.cards = cardsFromConversation(owner.conversation, data.messages || owner.messages);
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "消息没有送达"; }
    finally { owner.busy = false; renderCurrentPage(); scrollChatToBottom(); }
  };
  sendChatMessage = function () { const input = document.getElementById("chat-input"); if (!input) return; const text = input.value; if (!text.trim()) return; input.value = ""; void submitChat(text); };
  sendQuickPhrase = function (text) { void submitChat(text); };
  window.ownerRetryMessage = () => { if (owner.pendingMessage) void submitChat(owner.pendingMessage.message); };

  renderSitterRecommend = function () {
    const order = activeOrder();
    if (!order || !["PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status)) return "";
    const candidates = [...owner.candidates].sort((a, b) => owner.sitterFilter === "price" ? a.quoteCents - b.quoteCents : a.distanceM - b.distanceM);
    const cards = candidates.map((candidate) => `<div class="sitter-card scrap-card p-3 ${order.providerId === candidate.providerId ? "is-selected" : ""}"><div class="flex items-start gap-2.5"><div class="w-10 h-10 rounded-2xl bg-[#FFEBD6] flex items-center justify-center">🧑</div><div class="flex-1"><span class="font-hand text-sm">${h(candidate.providerName || "服务方")}</span><p class="text-[10px] text-[#9A8578]">${h(candidate.providerType || "宠托师")} · ${(candidate.distanceM / 1000).toFixed(1)} km</p><p class="text-[10px] text-[#5A4638]">${h(candidate.priceText || "")} · 后端报价 ${money(candidate.quoteCents)}</p></div><button onclick="selectSitter('${h(candidate.providerId)}')" ${owner.busy || order.providerId === candidate.providerId ? "disabled" : ""} class="text-[10px] px-2 py-1 rounded-full bg-[#E8674A] text-white">${order.providerId === candidate.providerId ? "已选" : "选择"}</button></div></div>`).join("");
    return `<section class="pt-1"><div class="flex items-center justify-between px-1 mb-2"><h3 class="font-hand text-base">可接单服务方 ${candidates.length} 位</h3><span class="text-[10px] text-[#9A8578]">按已保存服务地址匹配</span></div><div class="flex gap-1.5 overflow-x-auto pb-2"><button onclick="setSitterFilter('distance')" class="px-2.5 py-1 rounded-full text-[10px] border">距离</button><button onclick="setSitterFilter('price')" class="px-2.5 py-1 rounded-full text-[10px] border">报价</button></div><div class="space-y-2.5">${cards || emptyCard("当前没有符合范围的服务方。请先核对地址和服务区域。")}</div></section>`;
  };
  setSitterFilter = (key) => { owner.sitterFilter = key; renderCurrentPage(); };
  selectSitter = (id) => { const order = activeOrder(); if (!order) return; void act(async () => { await post(`/api/orders/${pathId(order.id)}/select-provider`, { providerId: id }); await loadOrder(order.id); }); };

  function petDraftCard(card) {
    const fields = record(card.data?.fields);
    const details = Object.entries(fields).map(([key, value]) => `<p class="text-xs text-[#5A4638]">${h({ name: "名字", species: "种类", color: "毛色", personality: "性格", diet: "饮食", taboos: "禁忌", careNotes: "照护提醒" }[key] || key)}：${h(value)}</p>`).join("");
    return `<section class="scrap-card p-4"><h3 class="font-hand text-base">宠物档案草稿</h3><div class="space-y-1 mt-2">${details}</div><p class="text-[10px] text-[#9A8578] mt-2">请核对原话；点击确认后才会保存档案。</p><button onclick="ownerConfirmPet('${h(card.data.draftId)}', ${Number(card.data.revision)})" ${owner.busy ? "disabled" : ""} class="coral-sticker-btn mt-3 px-4 py-2 rounded-xl text-sm">确认这只宠物</button></section>`;
  }
  function requestDraftCard(card) {
    const known = record(card.data?.known);
    const lines = [
      ["服务类型", known.serviceType], ["开始时间", known.preferredStart ? date(known.preferredStart) : ""],
      ["结束时间", known.preferredEnd ? date(known.preferredEnd) : ""],
      ["服务区域", known.district], ["预算", typeof known.budgetCents === "number" ? money(known.budgetCents) : ""],
    ].filter(([, value]) => value).map(([label, value]) => `<p class="text-xs text-[#5A4638]">${h(label)}：${h(value)}</p>`).join("");
    const missing = card.data?.missingRequired || [];
    return `<section class="scrap-card p-4 pt-5"><div class="washi-tape-blue -top-2.5 left-6 -rotate-2"></div><h3 class="font-hand text-base">照护方案 · 需求草稿</h3><div class="space-y-1 mt-2">${lines || '<p class="text-xs">请先描述这次照护。</p>'}</div>${missing.length ? `<p class="text-xs text-[#B5442E] mt-2">待补充：${h(missing.map((field) => missingLabels[field] || "其他待确认信息").join("、"))}</p>` : ""}<p class="text-[10px] text-[#9A8578] mt-2">仅为草稿；价格与协议由双方另行确认。</p><button onclick="submitDemandToAgreement()" ${owner.busy ? "disabled" : ""} class="coral-sticker-btn mt-3 px-4 py-2 rounded-xl text-sm">确认需求并建单</button></section>`;
  }
  function addressSelector() {
    const selected = owner.conversation?.context?.serviceAddressRef;
    const options = owner.addresses.map((address) => `<option value="${h(address.id)}" ${selected === `address:${address.id}` ? "selected" : ""}>${h(address.label)} · ${h(address.city)}${h(address.district)}${h(address.detail)}</option>`).join("");
    return `<section class="scrap-card p-3.5"><h3 class="font-hand text-base">本次服务地址</h3><p class="text-[10px] text-[#9A8578] mt-1">地址单独保存，不进入模型对话。</p>${owner.addresses.length ? `<div class="flex gap-2 mt-2"><select id="owner-address" aria-label="选择服务地址" class="w-full rounded-lg border p-2 text-xs"><option value="">请选择已保存地址</option>${options}</select><button onclick="ownerChooseAddress()" class="coral-sticker-btn px-3 rounded-xl text-xs">使用</button></div>` : `<p class="text-xs mt-2">还没有保存服务地址。</p>`}<details class="mt-2 text-xs"><summary class="text-[#E8674A] cursor-pointer">新增常用地址</summary><form onsubmit="ownerCreateAddress(event)" class="space-y-2 mt-2"><select name="label" aria-label="地址标签" class="w-full rounded-lg border p-2"><option>家</option><option>公司</option><option>其他</option></select><select name="district" aria-label="服务区域" class="w-full rounded-lg border p-2"><option>海淀区</option><option>朝阳区</option></select><textarea name="detail" aria-label="详细地址" minlength="5" required rows="2" placeholder="街道、楼栋、门牌号" class="w-full rounded-lg border p-2"></textarea><button class="coral-sticker-btn px-3 py-2 rounded-xl">保存地址</button></form></details><a href="/addresses?conversationId=${pathId(owner.conversation?.conversationId)}" class="inline-block mt-2 text-xs text-[#E8674A] underline">管理常用地址 →</a></section>`;
  }
  renderPublishPage = function () {
    if (owner.loading) return loadingCard("正在打开对话");
    const cards = owner.cards.map((card) => card.kind === "PET_PROFILE_CONFIRM" ? petDraftCard(card) : card.kind === "REQUEST_CONFIRM" ? requestDraftCard(card) : "").join("");
    const order = activeOrder();
    return `<div class="space-y-3.5 pt-1"><header class="flex items-center justify-between px-1"><div><h1 class="font-hand text-xl text-[#3B2B21]">跟小栖说一声</h1><p class="text-xs text-[#9A8578]">对话生成草稿，确认由你决定</p></div><button onclick="navigateTo('home')" class="text-xs bg-[#FDEBDA] px-2.5 py-1 rounded-full">先返回</button></header>${errorCard()}${owner.pendingMessage ? `<div role="alert" class="scrap-card p-3 text-xs">上一条消息尚未送达。<button onclick="ownerRetryMessage()" class="text-[#E8674A] underline" ${owner.busy ? "disabled" : ""}>重试</button></div>` : ""}<div id="chat-thread" class="space-y-2.5 pt-1">${renderChatMessages()}</div>${owner.busy ? loadingCard("小栖正在整理") : ""}${cards}${addressSelector()}${order ? `<section onclick="navigateTo('agreement')" class="scrap-card p-3.5 cursor-pointer"><h3 class="font-hand text-base">当前订单 · ${h(orderStatus[order.status] || order.status)}</h3><p class="text-xs text-[#5A4638]">查看报价与照护协议 →</p></section>` : ""}<div class="pt-2"><button onclick="navigateTo('agreement')" class="coral-sticker-btn w-full py-3 rounded-2xl font-hand text-lg">查看本次照护方案 →</button></div></div>`;
  };
  window.ownerConfirmPet = (draftId, revision) => { const conversationId = owner.conversation?.conversationId; if (!conversationId) return; void act(async () => { await post(`/api/conversations/${pathId(conversationId)}/confirm-pet`, { draftId, draftRevision: revision }); }); };
  window.ownerChooseAddress = () => {
    const conversationId = owner.conversation?.conversationId, addressId = document.getElementById("owner-address")?.value;
    if (!conversationId || !addressId) { owner.error = "请先选择已保存地址"; renderCurrentPage(); return; }
    void act(async () => { await post(`/api/conversations/${pathId(conversationId)}/location`, { addressId }); });
  };
  window.ownerCreateAddress = (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = { label: String(form.get("label") || "家"), district: String(form.get("district") || "海淀区"), detail: String(form.get("detail") || "").trim(), isDefault: owner.addresses.length === 0 };
    void act(async () => { await post("/api/addresses", input); });
  };
  fillDraftRemark = () => { owner.error = "特殊照护要求请直接在对话中说明；门锁密码请勿发送给模型。"; renderCurrentPage(); };
  submitDemandToAgreement = function () {
    const conversationId = owner.conversation?.conversationId;
    if (!conversationId) { owner.error = "请先与小栖对话，形成需求草稿"; renderCurrentPage(); return; }
    void act(async () => {
      const known = record(owner.conversation?.requestDraft?.known);
      const result = await post("/api/orders/from-conversation", { conversationId, ...(typeof known.petId === "string" ? { petId: known.petId } : {}) });
      owner.selectedOrderId = result.order.id;
      if (result.order.status === "PLAN_REVIEW") await post(`/api/orders/${pathId(result.order.id)}/contract`, { action: "draft" });
      appState.currentPage = "agreement";
    });
  };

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
    const select = (key, label) => `<label class="block text-xs mt-2">${label}<select name="${key}" class="w-full rounded-lg border p-2 mt-1"><option value="">请选择</option>${options[key].map((value) => `<option value="${h(value)}" ${details[key] === value ? "selected" : ""}>${h(value)}</option>`).join("")}</select></label>`;
    return `<section class="scrap-card p-4"><h3 class="font-hand text-base">补充本次照护资料</h3><p class="text-[10px] text-[#9A8578]">保存后将重新生成草案；未填项目仍需双方确认。</p><form id="owner-details-form" onsubmit="ownerSaveDetails(event)">${select("vaccinationStatus", "疫苗情况")}${select("waterType", "饮水类型")}<label class="block text-xs mt-2">用品位置<textarea name="suppliesLocation" class="w-full rounded-lg border p-2 mt-1" rows="2">${h(details.suppliesLocation || "")}</textarea></label><label class="block text-xs mt-2">应急方案<textarea name="emergencyPlan" class="w-full rounded-lg border p-2 mt-1" rows="2">${h(details.emergencyPlan || "")}</textarea></label>${select("cancellationTerms", "取消条款建议提案（选择后仍须双方确认）")}<button ${owner.busy ? "disabled" : ""} class="coral-sticker-btn mt-3 w-full py-2 rounded-xl text-sm">保存资料并生成新方案</button></form></section>`;
  }
  window.ownerSaveDetails = (event) => {
    event.preventDefault(); const order = activeOrder(); if (!order) return;
    const form = new FormData(event.currentTarget); const details = {};
    for (const [key, value] of form) if (String(value).trim()) details[key] = String(value).trim();
    void act(async () => { await post(`/api/orders/${pathId(order.id)}/contract`, { action: "update_details", details }); });
  };
  renderAgreementPage = function () {
    if (owner.loading) return loadingCard("正在读取方案");
    const order = activeOrder();
    if (!order) return `<div class="space-y-3 pt-1"><h1 class="font-hand text-xl">一页小小的约定</h1>${errorCard()}${emptyCard("还没有可确认的订单。先在对话中确认需求。", "去对话", "publish")}</div>`;
    syncConsent(order);
    const review = order.contractReview || {}, current = review.current, plan = current?.plan || record(order.contracts?.[0]?.content);
    const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
    const tasksHtml = tasks.map((task) => `<div class="flex items-start gap-2.5 p-2 rounded-lg"><span class="w-5 h-5 mt-0.5 rounded-[5px] border-2 border-[#6B4F3A] bg-[#FFFDF9] flex items-center justify-center">·</span><div><p class="text-xs font-bold">${h(task.title)}</p><p class="text-[11px] text-[#5A4638]">${h(task.instruction || "")}</p>${(task.evidenceRequirements || task.requiredEvidence || []).length ? `<p class="text-[10px] text-[#5C87A8]">必需证据：${h((task.evidenceRequirements || task.requiredEvidence).join("、"))}</p>` : ""}</div></div>`).join("");
    const special = [...(plan.specialRequirements || plan.specialInstructions || []).map((item) => `注意：${item.text}`), ...(plan.prohibitions || []).map((item) => `禁止：${item.text}`)];
    const conflicts = review.conflicts || [];
    return `<div class="space-y-3 pt-1"><header class="flex items-center justify-between px-1"><div><h1 class="font-hand text-xl">一页小小的约定</h1><p class="text-xs text-[#9A8578]">${review.providerConfirmed ? "双方已确认，按此方案执行" : "双方确认前仅是草案"}</p></div><div class="postmark-stamp w-12 h-12 text-[9px]">v${h(current?.version || "—")}</div></header>${errorCard()}${["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status) && !review.providerConfirmed ? detailForm(order) : ""}<div class="scrap-card p-4 pt-5 relative"><div class="washi-tape-apricot -top-2.5 left-1/2 -translate-x-1/2 rotate-1"></div><div class="flex items-center justify-between bg-[#FFF8F1] px-3 py-2 rounded-xl border border-dashed border-[#9A8578]/40 mb-3"><span class="text-xs">宠主 · ${h(owner.user?.displayName || "当前用户")}</span><span class="text-xs">${h(petName(order))}</span><span class="text-xs">服务方 · ${order.providerId ? h(owner.candidates.find((candidate) => candidate.providerId === order.providerId)?.providerName || "已选择") : "待选择"}</span></div><div class="mb-1 flex items-center justify-between"><span class="text-[11px] font-bold">照护清单</span><span class="font-note text-xs text-[#9A8578]">${date(order.createdAt)}</span></div><div class="space-y-1">${tasksHtml || '<p class="text-xs text-[#9A8578]">方案尚未生成</p>'}</div>${special.map((line) => `<p class="text-[11px] text-[#5A4638] mt-1">${h(line)}</p>`).join("")}${conflicts.map((item) => `<p class="text-[11px] text-[#B5442E] mt-1">${item.resolved ? "已确认" : "待双方确认"}：${h(item.question)}</p>`).join("")}<hr class="stitch-divider"><p class="text-xs">${window.petWorldIcon("owner", "owner-quote-tag", 16)} 主人预算：${money(review.budgetCents)} · 服务方报价：${money(review.quoteCents)}</p><p class="text-xs mt-1">取消条款：${h(review.cancellationProposal || "待补充")}</p><div class="grid grid-cols-2 gap-3 pt-3"><div class="border border-dashed rounded-xl p-2.5 text-center text-[10px]">宠主确认处<br>${review.ownerConfirmed ? `${window.petWorldIcon("owner", "owner-home-paw", 16)} 已确认` : "待确认"}</div><div class="border border-dashed rounded-xl p-2.5 text-center text-[10px]">服务方确认处<br>${review.providerConfirmed ? `${window.petWorldIcon("sitter", "sitter-accept-order", 16)} 已接单` : "待确认"}</div></div></div>${renderSitterRecommend()}${review.blockingReasons?.length ? `<div class="scrap-card p-3 text-xs">${review.blockingReasons.map((reason) => `<p>待补充：${h(reason)}</p>`).join("")}</div>` : ""}${current && !review.ownerConfirmed ? `<section class="scrap-card p-3.5"><label class="block text-xs"><input type="checkbox" onchange="ownerConsent('quote', this.checked)" ${owner.quoteAccepted ? "checked" : ""}> 我确认上述后端报价</label><label class="block text-xs mt-2"><input type="checkbox" onchange="ownerConsent('terms', this.checked)" ${owner.termsAccepted ? "checked" : ""}> 我同意上述取消条款</label><button onclick="handleOwnerStamp()" ${!review.canOwnerConfirm || !owner.quoteAccepted || !owner.termsAccepted || owner.busy ? "disabled" : ""} class="coral-sticker-btn mt-3 w-full py-2 rounded-xl text-sm disabled:opacity-50">确认报价与照护方案</button></section>` : ""}${review.ownerConfirmed ? `<button onclick="navigateTo('progress')" class="coral-sticker-btn w-full py-2.5 rounded-2xl font-hand text-base">${review.providerConfirmed ? "查看服务进度" : "等待服务方确认 · 查看订单"} →</button>` : ""}</div>`;
  };
  window.ownerConsent = (which, checked) => { if (which === "quote") owner.quoteAccepted = checked; else owner.termsAccepted = checked; renderCurrentPage(); };
  handleOwnerStamp = () => {
    const order = activeOrder(), review = order?.contractReview, current = review?.current;
    if (!order || !current || !review.canOwnerConfirm || !owner.quoteAccepted || !owner.termsAccepted || review.quoteCents === null || owner.consentProposalKey !== proposalKey(order)) return;
    void act(async () => { await post(`/api/orders/${pathId(order.id)}/contract`, { action: "approve", contractId: current.contractId, contractHash: current.contractHash, quoteCents: review.quoteCents, acceptQuote: true, acceptCancellationTerms: true }); owner.quoteAccepted = false; owner.termsAccepted = false; });
  };
  toggleAgreementItem = () => { owner.error = "照护清单不能在确认页直接改动；请补充资料并重新生成方案。"; renderCurrentPage(); };

  function selectOrderButtons() {
    if (owner.orders.length < 2) return "";
    return `<div class="flex gap-2 overflow-x-auto pb-1">${owner.orders.map((order) => `<button onclick="ownerSelectOrder('${h(order.id)}')" class="shrink-0 px-3 py-1.5 rounded-full border text-xs ${order.id === owner.selectedOrderId ? "bg-[#E8674A] text-white" : "bg-[#FFFDF9]"}">${h(petName(order))} · ${h(orderStatus[order.status] || order.status)}</button>`).join("")}</div>`;
  }
  function orderUrl(id) {
    const url = new URL(location.href);
    if (id) url.searchParams.set("orderId", id);
    else url.searchParams.delete("orderId");
    return `${url.pathname}${url.search}`;
  }
  window.ownerOpenOrder = (id) => {
    if (!owner.orders.some((order) => order.id === id)) return;
    history.pushState({ orderId: id }, "", orderUrl(id));
    appState.currentPage = "progress";
    void act(async () => { await loadOrder(id); });
  };
  window.ownerSelectOrder = (id) => {
    history.replaceState({ orderId: id }, "", orderUrl(id));
    void act(async () => { await loadOrder(id); });
  };
  const eventLabels = {
    REQUEST_CONFIRMED: "主人确认需求", CONTRACT_DRAFTED: "方案草案已生成", PROVIDER_SELECTED: "主人选择服务方",
    CONTRACT_OWNER_CONFIRMED: "主人确认报价与方案", CONTRACT_PROVIDER_CONFIRMED: "服务方确认接单", PROVIDER_DEPARTED: "服务方已出发",
    TASK_VERIFIED: "任务核验已记录", REPORT_DRAFTED: "服务报告草案已生成", REPORT_ACCEPTED: "主人已验收",
  };
  renderProgressPage = function () {
    if (owner.loading) return loadingCard("正在加载订单");
    const order = activeOrder();
    if (!order) return `<div class="space-y-3.5 pt-1"><h1 class="font-hand text-xl">它今天的一天</h1>${errorCard()}${emptyCard("还没有服务订单。", "发个需求", "publish")}</div>`;
    const events = Array.isArray(order.eventsV13) ? order.eventsV13 : [];
    const tasks = Array.isArray(order.visitsV13) ? order.visitsV13.flatMap((visit) => visit.tasks || []) : [];
    return `<div class="space-y-3.5 pt-1"><header class="flex items-center justify-between px-1"><div><h1 class="font-hand text-xl">它今天的一天</h1><p class="text-xs text-[#9A8578]">${h(petName(order))} · ${h(orderStatus[order.status] || order.status)}</p></div><button onclick="navigateTo('report')" class="text-xs font-bold bg-[#A8C6A1]/60 px-3 py-1.5 rounded-full">${window.petWorldIcon("owner", "owner-report-doc", 16)} 本单存档</button></header>${errorCard()}${selectOrderButtons()}<section class="scrap-card p-3.5"><p class="text-xs">订单 ${h(order.id)}</p><p class="text-xs text-[#5A4638]">后端报价：${money(order.priceCents)}</p><p class="text-xs text-[#5A4638]">${order.contractReview?.providerConfirmed ? "双方已确认" : order.contractReview?.ownerConfirmed ? "主人已确认，等待服务方" : "方案未生效"}</p></section><div class="relative pl-6 pr-1 pt-2 space-y-4"><div class="absolute left-[15px] top-3 bottom-4 w-[3px] border-l-[2.5px] border-dashed border-[#E8674A]/70"></div>${events.length ? events.map((event) => `<div class="relative"><span class="absolute -left-[22px] top-1 w-4 h-4 rounded-full bg-[#A8C6A1] border-2 border-[#3B2B21]"></span><div class="scrap-card p-3"><div class="flex items-center justify-between"><span class="text-xs font-bold">${h(eventLabels[event.eventType] || event.eventType)}</span><span class="font-note text-xs text-[#9A8578]">${date(event.createdAt)}</span></div></div></div>`).join("") : emptyCard("时间线尚无记录。")}</div>${tasks.length ? `<section class="scrap-card p-3.5"><h2 class="font-hand text-base">任务与证据</h2>${tasks.map((task) => `<div class="border-b border-dashed py-2"><p class="text-xs font-bold">${h(task.title)} · ${h(task.status)}</p><p class="text-[10px] text-[#5A4638]">${h(task.instruction || "")}</p><p class="text-[10px] text-[#5C87A8]">已接收证据 ${task.evidences?.length || 0} 条 · 核验 ${task.verifications?.length || 0} 次</p>${task.issues?.filter((issue) => issue.status !== "RESOLVED").map((issue) => `<p class="text-[10px] text-[#B5442E]">待处理：${h(issue.reason)}</p>`).join("") || ""}</div>`).join("")}</section>` : ""}<button onclick="ownerReload()" class="w-full text-xs py-2 rounded-xl border">刷新订单进度</button></div>`;
  };
  simulateUploadMissingPhoto = () => { owner.error = "证据只能由服务方现场上传，主人不能模拟补传。"; renderCurrentPage(); };

  renderReportPage = function () {
    if (owner.loading) return loadingCard("正在加载报告");
    const order = activeOrder(), details = owner.reportDetails, report = details?.report;
    if (!order) return `<div class="space-y-3"><h1 class="font-hand text-xl">本单存档报告</h1>${emptyCard("还没有服务订单。")}</div>`;
    if (!report) return `<div class="space-y-3"><h1 class="font-hand text-xl">本单存档报告</h1>${errorCard()}${selectOrderButtons()}${emptyCard("报告尚未生成；签退后由服务方提交任务记录。")}</div>`;
    const tasks = details.tasks || [], items = new Map((report.snapshot?.items || []).map((item) => [item.taskId, item]));
    const unresolved = tasks.some((task) => task.issues?.some((issue) => issue.status !== "RESOLVED"));
    const taskHtml = tasks.map((task) => { const item = items.get(task.id), verification = task.verifications?.at(-1); return `<div class="border-b border-dashed border-[#9A8578]/30 py-2"><p class="text-xs font-bold">${h(task.title)} · ${h(item?.fulfillmentState || task.fulfillmentState)}</p>${verification ? `<p class="text-[10px] text-[#5C87A8]">核验 v${verification.version}：${h(verification.reason || verification.fulfillmentState)}</p>` : ""}${task.issues?.map((issue) => `<p class="text-[10px] text-[#B5442E]">工单 ${h(issue.status)}：${h(issue.reason)}</p>`).join("") || ""}</div>`; }).join("");
    const evidence = tasks.flatMap((task) => (task.evidences || []).map((item) => ({ ...item, taskTitle: task.title })));
    const evidenceHtml = evidence.map((item) => { const src = `/api/evidences/${pathId(item.id)}/preview`; return `<button data-photo-preview data-photo-src="${h(src)}" data-photo-title="${h(item.taskTitle)}" data-photo-time="${h(date(item.receivedAt))}" class="polaroid-frame cursor-pointer"><img src="${h(src)}" alt="${h(item.taskTitle)} ${h(item.evidenceRole)}" class="w-full h-14 object-cover"><p class="font-note text-[9px] text-center mt-1">${h(item.evidenceRole)}</p></button>`; }).join("");
    return `<div class="space-y-3.5 pt-1"><header class="flex items-center justify-between px-1"><div><h1 class="font-hand text-xl">本单存档报告</h1><p class="text-xs text-[#9A8578]">报告 v${h(report.version)} · ${h(report.status === "ACCEPTED" ? "已验收" : "待验收")}</p></div><button onclick="navigateTo('progress')" class="text-xs bg-[#FDEBDA] px-2.5 py-1 rounded-full">← 时间线</button></header>${errorCard()}${selectOrderButtons()}<div class="scrap-card-kraft p-4 pt-5 relative"><div class="absolute -top-2.5 left-4 bg-[#F3E3CE] px-3 py-0.5 rounded-t-lg text-[10px]">${h(petName(order))}的照护档案袋</div><div class="flex items-center justify-between mb-3"><div class="postmark-stamp w-16 h-16 text-[10px]">${h(report.status === "ACCEPTED" ? "已验收" : "待验收")}</div><div class="text-right"><p class="font-hand text-lg">${h(orderStatus[order.status] || order.status)}</p><p class="text-xs">协议版本 v${h(report.contractVersion)}</p></div></div>${report.snapshot?.summary ? `<p class="text-xs mb-3">${h(report.snapshot.summary)}</p>` : ""}<div class="bg-[#FFFDF9] rounded-xl p-3 border mb-3"><h3 class="font-hand text-sm">① 今天做了这些事：</h3>${taskHtml || '<p class="text-xs">尚无任务记录</p>'}</div><div class="mb-4"><h3 class="font-hand text-sm mb-2">② 证据贴纸墙：</h3><div class="grid grid-cols-3 gap-2">${evidenceHtml || '<p class="text-xs col-span-3">尚无照片证据</p>'}</div></div>${details.billing?.length ? `<div class="receipt-box px-3.5 py-2.5 text-xs"><strong>③ 费用记录</strong>${details.billing.map((item) => `<p>${h(item.feeType)} · 平台费用 ${money(item.platformFeeCents)} · ${h(item.state === "SIMULATED" ? "模拟计费" : item.state)}</p>`).join("")}</div>` : ""}</div><div class="scrap-card p-3.5 mt-1"><h3 class="font-hand text-sm">验收与评分</h3>${report.status === "ACCEPTED" ? `<p class="text-xs text-[#3F6B37]">🐾 已于 ${date(report.acceptedAt)} 验收</p>` : `<button onclick="acceptReport()" ${unresolved || owner.busy ? "disabled" : ""} class="coral-sticker-btn w-full mt-2.5 py-2 rounded-xl text-sm disabled:opacity-50">${unresolved ? "工单处理后可验收" : "确认验收这一单"}</button>`}${order.status === "COMPLETED" ? `<div class="flex gap-1 mt-2">${[1,2,3,4,5].map((score) => `<button onclick="setReportScore(${score})" class="score-star ${owner.score >= score ? "on" : ""}" aria-label="${score} 分">★</button>`).join("")}</div><button onclick="ownerRateService()" ${owner.score < 1 || owner.busy ? "disabled" : ""} class="text-xs text-[#E8674A] underline mt-2">提交服务评分</button>` : ""}</div></div>`;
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
    return `<div class="space-y-3.5 pt-1"><header class="flex items-center justify-between px-1"><div class="shrink-0"><h1 class="font-hand text-xl">小鱼干存折</h1><p class="text-xs text-[#9A8578]">已完成的照护服务记录</p></div><div class="h-scroll-strip flex min-w-0 max-w-[55%] gap-1 overflow-x-auto whitespace-nowrap bg-[#FDEBDA] p-1 rounded-full">${owner.pets.map((item) => `<button onclick="ownerSwitchPet('${h(item.id)}')" class="shrink-0 px-2.5 py-0.5 rounded-full text-xs ${item.id === pet.id ? "bg-[#E8674A] text-white" : ""}">${h(item.name)}</button>`).join("")}</div></header>${errorCard()}<div class="scrap-card-apricot p-4 relative"><div class="washi-tape-blue -top-2.5 right-6 rotate-2"></div><div class="flex items-center gap-3.5"><div class="w-16 h-16 rounded-2xl bg-[#FFFDF9] flex items-center justify-center text-3xl">${icon(pet)}</div><div><h2 class="font-hand text-xl">${h(pet.name)}</h2><p class="text-xs text-[#5A4638]">${h(pet.species)}${pet.birthApprox ? ` · ${h(pet.birthApprox)}` : ""}</p></div></div><hr class="stitch-divider"><div class="space-y-2 text-xs">${profileLines.length ? profileLines.map(([label, value]) => `<p><span class="font-bold">${h(label)}：</span>${h(value)}</p>`).join("") : '<p>档案详情尚未补充。</p>'}</div></div><div class="scrap-card p-3.5"><h3 class="font-hand text-base">服务历史</h3>${petOrders.length ? petOrders.map((order) => `<button onclick="ownerOpenPetOrder('${h(order.id)}')" class="block w-full text-left border-b border-dashed py-2 text-xs">${date(order.createdAt)} · ${h(orderStatus[order.status] || order.status)} →</button>`).join("") : '<p class="text-xs text-[#9A8578] mt-2">还没有服务记录。</p>'}</div></div>`;
  };
  window.ownerSwitchPet = (id) => { owner.selectedPetId = id; renderCurrentPage(); };
  switchPetArchive = (index) => { owner.selectedPetId = owner.pets[index]?.id || ""; renderCurrentPage(); };
  window.ownerOpenPetOrder = (id) => { void act(async () => { await loadOrder(id); appState.currentPage = "report"; }); };

  function profileOrderCards() {
    const shown = owner.showAllOrders ? owner.orders : owner.orders.slice(0, 5);
    const cards = shown.map((order) => `
      <button type="button" data-order-card="${h(order.id)}" onclick="ownerOpenOrder('${h(order.id)}')" class="w-full rounded-xl border border-[#E7D8C6] bg-[#FFFDF9] p-3 text-left">
        <span class="flex items-center justify-between gap-2 text-xs font-bold">
          <span class="min-w-0 truncate">${icon(order.pet)} ${h(petName(order))} · ${h(orderStatus[order.status] || order.status)}</span>
          <span class="shrink-0 text-[#E8674A]">详情 →</span>
        </span>
        <span class="mt-1 block text-[10px] text-[#9A8578]">${date(order.createdAt)} · ${money(order.priceCents)}</span>
      </button>`).join("");
    return `<section class="scrap-card p-3.5 space-y-2 text-xs"><div class="flex justify-between border-b border-dashed pb-2"><strong>${window.petWorldIcon("owner", "owner-order-receipt", 16)} 我的订单</strong>${owner.orders.length > 5 ? `<button onclick="ownerToggleAllOrders()" class="text-[#E8674A]">${owner.showAllOrders ? "收起" : "查看全部 →"}</button>` : ""}</div>${cards || '<p class="text-[#9A8578]">还没有订单。</p>'}</section>`;
  }
  window.ownerToggleAllOrders = () => { owner.showAllOrders = !owner.showAllOrders; renderCurrentPage(); };

  renderProfilePage = function () {
    if (owner.loading) return loadingCard("正在加载我的手账");
    const isCat = appState.companionType === "cat";
    return `<div class="space-y-3.5 pt-1"><header class="px-1"><h1 class="font-hand text-xl">我的手账屋</h1><p class="text-xs text-[#9A8578]">管理毛孩子、常用地址与订单</p></header>${errorCard()}<div class="role-card p-3.5 flex items-center justify-between"><div><p class="text-xs font-bold">切换到宠托师身份</p><p class="text-[10px] text-[#5C87A8]">接单、任务线、现场证据</p></div><button onclick="toggleRole()" class="text-[11px] text-white bg-[#5C87A8] px-3 py-1.5 rounded-full">去接单 →</button></div><div class="scrap-card p-4 flex items-center justify-between"><div class="flex items-center gap-3"><span class="text-2xl">${window.petWorldIcon("owner", "owner-profile-house", 24)}</span><div><h2 class="font-hand text-lg">${h(owner.user?.displayName || "当前用户")}</h2><p class="text-xs text-[#9A8578]">${owner.pets.length} 只宠物 · ${owner.orders.length} 笔订单</p></div></div></div><div class="scrap-card-apricot p-4"><h3 class="font-hand text-base">选择你的手账陪伴伙伴</h3><div class="grid grid-cols-2 gap-2.5 mt-2"><button onclick="switchCompanion('cat')" class="p-2.5 rounded-xl border-2 text-left ${isCat ? "border-[#E8674A]" : "border-transparent"}">${window.petWorldIcon("owner", "owner-pet-cat", 20)} 小栖</button><button onclick="switchCompanion('dog')" class="p-2.5 rounded-xl border-2 text-left ${!isCat ? "border-[#E8674A]" : "border-transparent"}">${window.petWorldIcon("owner", "owner-pet-dog", 20)} 阿浪</button></div></div><div class="scrap-card p-3.5 space-y-2.5 text-xs"><div class="flex justify-between border-b border-dashed py-1"><span>${window.petWorldIcon("owner", "owner-address-pin", 16)} 常用上门地址</span><a href="/addresses?next=%2Fmobile" class="text-[#E8674A]">${owner.addresses.length} 个已保存 · 管理 →</a></div>${owner.addresses.slice(0, 2).map((address) => `<p class="text-[#5A4638]">${h(address.label)} · ${h(address.city)}${h(address.district)}${h(address.detail)}</p>`).join("")}</div>${profileOrderCards()}</div>`;
  };

  const originalNavigate = navigateTo;
  navigateTo = function (page) {
    if (appState.role !== "owner") { originalNavigate(page); return; }
    if (!owner.loading && page !== "progress" && page !== "report" && new URL(location.href).searchParams.has("orderId")) {
      history.replaceState({}, "", orderUrl(null));
    }
    if (appState.role === "owner" && page === "publish" && !owner.conversation?.conversationId && !owner.loading) {
      void act(async () => { await ensureConversation(); appState.currentPage = "publish"; });
      return;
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
  window.addEventListener("DOMContentLoaded", () => {
    window.addEventListener("popstate", () => {
      const orderId = new URL(location.href).searchParams.get("orderId");
      if (!orderId) { appState.currentPage = "profile"; renderCurrentPage(); return; }
      appState.currentPage = "progress";
      void act(async () => { await loadOrder(orderId); });
    });
    document.getElementById("main-content")?.addEventListener("click", (event) => {
      const preview = event.target instanceof Element ? event.target.closest("button[data-photo-preview]") : null;
      if (preview) openPhotoModal(preview.dataset.photoSrc || "", preview.dataset.photoTitle || "", preview.dataset.photoTime || "");
    });
    void reload();
  });
  window.petWorldOwnerReady = true;
})();
