/* The mobile archive uses the same authenticated pet and order APIs as the owner adapter. */
(() => {
  const owner = window.petWorldOwner;
  if (!owner) return;

  const h = (value) => escapeHtml(value ?? "");
  const record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const pathId = (value) => encodeURIComponent(String(value));
  const activePet = () => owner.pets.find((pet) => pet.id === owner.selectedPetId) || owner.pets[0];
  const petIcon = (pet, size = 20) => window.petWorldIcon("owner", pet?.species === "狗" || pet?.species === "dog" ? "owner-pet-dog" : "owner-pet-cat", size);
  const fieldLabels = { name: "名字", species: "种类", birthApprox: "出生信息", color: "毛色", personality: "性格", diet: "饮食", taboos: "禁忌", healthNotes: "健康备注", careNotes: "照护提醒" };
  function savedDraftFor(petId) {
    return [...owner.messages].reverse().map((message) => record(message.card)).find((card) =>
      card.kind === "PET_PROFILE_UPDATE_RESULT" && card.draft?.petId === petId && !card.draft.confirmedAt)?.draft || null;
  }

  async function api(path, options) {
    const response = await fetch(path, { credentials: "same-origin", cache: "no-store", ...options });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error?.message || `请求失败 (${response.status})`);
    return body?.data || {};
  }
  const post = (path, data) => api(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  });

  function petPicker(pet) {
    return `
      <details class="scrap-card px-3 py-2.5">
        <summary data-pet-picker-toggle class="flex cursor-pointer list-none items-center justify-between gap-2 text-xs" aria-label="选择宠物档案">
          <span class="min-w-0 truncate">当前档案：<strong>${h(pet.name)}</strong></span>
          <span class="shrink-0 text-[#E8674A]">${owner.pets.length} 只 · 切换 ▾</span>
        </summary>
        <input data-pet-picker-search type="search" aria-label="搜索宠物" placeholder="按名字搜索宠物" oninput="ownerFilterPets(this.value)" class="field mt-3">
        <div id="pet-choice-list" class="mt-2 max-h-44 space-y-1 overflow-y-auto">
          ${owner.pets.map((item) => `
            <button type="button" data-pet-choice data-pet-option="${h(item.id)}" data-pet-id="${h(item.id)}" data-pet-name="${h(item.name)}"
              class="w-full rounded-lg px-3 py-2 text-left text-xs ${item.id === pet.id ? "bg-[#FFEBD6] font-bold" : "bg-[#FFFDF9]"}">
              ${petIcon(item)} ${h(item.name)}<span class="ml-2 text-[#9A8578]">${h(item.species)}</span>
            </button>`).join("")}
        </div>
        <p id="pet-choice-empty" class="mt-2 hidden text-xs text-[#9A8578]">没有匹配的宠物。</p>
      </details>`;
  }

  function manualEditor(pet) {
    const profile = record(pet.profile);
    const input = (key, label, value) => `<label class="block text-xs">${label}<input name="${key}" value="${h(value)}" maxlength="${key === "name" ? 40 : key === "species" || key === "birthApprox" ? 30 : 300}" class="field mt-1" ${key === "name" || key === "species" ? "required" : ""}></label>`;
    const textarea = (key, label) => `<label class="block text-xs">${label}<textarea name="${key}" rows="2" maxlength="1000" class="field mt-1">${h(profile[key] || "")}</textarea></label>`;
    return `<form onsubmit="ownerSavePet(event)" class="scrap-card p-4 space-y-3">
      <h3 class="font-hand text-base">手动修改档案</h3>
      ${input("name", "名字", pet.name)}
      <div class="grid grid-cols-2 gap-2">${input("species", "种类", pet.species)}${input("birthApprox", "出生信息", pet.birthApprox || "")}</div>
      ${input("color", "毛色", profile.color || "")}
      ${textarea("personality", "性格")}${textarea("diet", "饮食")}
      ${textarea("taboos", "禁忌")}${textarea("healthNotes", "健康备注")}${textarea("careNotes", "照护提醒")}
      <p class="text-[10px] text-[#9A8578]">保存后更新这只宠物的档案；已有订单协议不会被自动改写。</p>
      <div class="flex gap-2">
        <button type="submit" ${owner.busy ? "disabled" : ""} class="coral-sticker-btn flex-1 rounded-xl py-2 text-xs disabled:opacity-50">保存档案</button>
        <button type="button" onclick="ownerCancelPetEdit()" class="rounded-xl border px-3 py-2 text-xs">取消</button>
      </div>
    </form>`;
  }

  function aiEditor(pet) {
    const draft = owner.petAiDraft?.petId === pet.id ? owner.petAiDraft : null;
    const changes = record(draft?.changes);
    const lines = Object.entries(changes).map(([key, value]) => `<p class="text-xs"><strong>${h(fieldLabels[key] || key)}：</strong>${h(value)}</p>`).join("");
    return `<section class="scrap-card p-4">
      <h3 class="font-hand text-base">请小栖整理档案修改</h3>
      <p class="mt-1 text-[10px] text-[#9A8578]">只描述要改的档案信息，不要填写地址、电话或门锁密码。</p>
      <form onsubmit="ownerGeneratePetUpdate(event)" class="mt-3 space-y-2">
        <textarea name="message" aria-label="告诉小栖档案怎么改" rows="3" minlength="2" maxlength="1000" required
          oninput="ownerSetPetAiInput(this.value)"
          placeholder="例如：性格改为怕生；饮食改为早晚各 40 克猫粮。" class="field">${h(owner.petAiInput || "")}</textarea>
        <button type="submit" ${owner.busy ? "disabled" : ""} class="coral-sticker-btn w-full rounded-xl py-2 text-xs disabled:opacity-50">生成待确认修改</button>
      </form>
      ${draft ? `<div class="mt-3 rounded-xl border border-[#E7D8C6] bg-[#FFF8F1] p-3 space-y-1">
        <strong class="text-xs">请核对修改草稿 ${draft.mode === "real" ? "· 模型整理" : "· 规则整理"}</strong>
        ${lines || '<p class="text-xs">未提取到可修改的档案字段，请补充说明。</p>'}
        ${lines ? `<p class="text-[10px] text-[#9A8578]">确认后才会写入档案。</p>
          <button type="button" onclick="ownerConfirmPetUpdate()" ${owner.busy ? "disabled" : ""} class="coral-sticker-btn mt-2 w-full rounded-xl py-2 text-xs disabled:opacity-50">确认更新这只宠物</button>` : ""}
      </div>` : ""}
      <button type="button" onclick="ownerCancelPetEdit()" class="mt-3 text-xs text-[#9A8578] underline">返回档案</button>
    </section>`;
  }

  renderArchivePage = function () {
    if (owner.loading) return '<div class="scrap-card p-5 text-center text-sm">正在加载档案…</div>';
    const pet = activePet();
    if (!pet) return `<div class="space-y-3"><h1 class="font-hand text-xl">小鱼干存折</h1>
      <div class="scrap-card p-4 text-xs">还没有宠物档案。请在对话中描述宠物并确认草稿。</div>
      <button onclick="navigateTo('publish')" class="coral-sticker-btn rounded-xl px-4 py-2 text-xs">去对话建档</button></div>`;
    const profile = record(pet.profile);
    const profileLines = [["性格", profile.personality], ["饮食", profile.diet], ["禁忌", profile.taboos], ["健康备注", profile.healthNotes], ["照护提醒", profile.careNotes], ["毛色", profile.color]]
      .filter(([, value]) => typeof value === "string" && value.trim());
    const petOrders = owner.orders.filter((order) =>
      (order.pet?.id === pet.id || order.petId === pet.id) && ["COMPLETED", "ARCHIVED"].includes(order.status));
    const editing = owner.editingPetId === pet.id;
    return `<div class="space-y-3.5 pt-1">
      <header class="flex items-center justify-between px-1">
        <div><h1 class="font-hand text-xl">小鱼干存折</h1><p class="text-xs text-[#9A8578]">已完成的照护服务记录</p></div>
        <span class="text-[10px] text-[#9A8578]">一宠一档</span>
      </header>
      ${petPicker(pet)}
      ${owner.error ? `<div role="alert" class="scrap-card p-3 text-xs text-[#B5442E]">${h(owner.error)}</div>` : ""}
      <div class="scrap-card-apricot p-4 relative">
        <div class="washi-tape-blue -top-2.5 right-6 rotate-2"></div>
        <div class="flex items-center gap-3.5">
          <button type="button" data-pet-id="${h(pet.id)}" onclick="ownerPickPetAvatar(this.dataset.petId)"
            aria-label="更换${h(pet.name)}的照片" class="relative h-16 w-16 shrink-0 rounded-2xl bg-[#FFFDF9]">
            <span class="absolute inset-0 flex items-center justify-center">${petIcon(pet, 32)}</span>
            ${pet.avatarMediaId ? `<img data-pet-avatar src="/api/media/${pathId(pet.avatarMediaId)}" alt="${h(pet.name)}的照片"
              class="absolute inset-0 h-full w-full rounded-2xl object-cover" onerror="this.remove()">` : ""}
            <span class="absolute -bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#FFFDF9] px-1.5 text-[9px] text-[#E8674A] shadow">更换照片</span>
          </button>
          <input id="pet-avatar-file" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" onchange="ownerPreviewPetAvatar(event)">
          <div class="min-w-0"><h2 class="font-hand truncate text-xl">${h(pet.name)}</h2>
          <p class="text-xs text-[#5A4638]">${h(pet.species)}${pet.birthApprox ? ` · ${h(pet.birthApprox)}` : ""}</p></div>
        </div>
        <hr class="stitch-divider">
        <div class="space-y-2 text-xs">${profileLines.length
          ? profileLines.map(([label, value]) => `<p><strong>${h(label)}：</strong>${h(value)}</p>`).join("")
          : '<p>档案详情尚未补充。</p>'}</div>
        <div class="mt-3 flex gap-2">
          <button onclick="ownerStartPetEdit('manual')" class="rounded-xl bg-[#FFFDF9] px-3 py-2 text-xs">手动修改</button>
          <button onclick="ownerStartPetEdit('ai')" class="rounded-xl bg-[#FFFDF9] px-3 py-2 text-xs">请小栖整理</button>
        </div>
      </div>
      ${editing ? owner.petEditMode === "ai" ? aiEditor(pet) : manualEditor(pet) : ""}
      <div class="scrap-card p-3.5"><h3 class="font-hand text-base">服务历史</h3>
        ${petOrders.length ? petOrders.map((order) => `<button onclick="ownerOpenOrder('${h(order.id)}')" class="block w-full border-b border-dashed py-2 text-left text-xs">
          ${h(order.pet?.name || pet.name)} · ${h(new Date(order.createdAt).toLocaleDateString("zh-CN"))} · 查看订单 →</button>`).join("")
          : '<p class="mt-2 text-xs text-[#9A8578]">还没有服务记录。</p>'}
      </div>
    </div>`;
  };

  window.ownerFilterPets = (query) => {
    const term = String(query).trim().toLocaleLowerCase();
    let visible = 0;
    document.querySelectorAll("[data-pet-choice]").forEach((button) => {
      const match = String(button.getAttribute("data-pet-name") || "").toLocaleLowerCase().includes(term);
      button.classList.toggle("hidden", !match);
      if (match) visible += 1;
    });
    document.getElementById("pet-choice-empty")?.classList.toggle("hidden", visible > 0);
  };
  window.ownerSwitchPet = (id) => {
    if (!owner.pets.some((pet) => pet.id === id)) return;
    owner.selectedPetId = id;
    owner.editingPetId = "";
    owner.petAiDraft = null;
    owner.petAiInput = "";
    renderCurrentPage();
  };
  window.ownerStartPetEdit = (mode) => {
    owner.editingPetId = activePet()?.id || "";
    owner.petEditMode = mode === "ai" ? "ai" : "manual";
    if (owner.petEditMode === "ai") owner.petAiDraft = savedDraftFor(owner.editingPetId);
    owner.error = "";
    renderCurrentPage();
  };
  window.ownerCancelPetEdit = () => {
    owner.editingPetId = "";
    owner.petAiDraft = null;
    owner.petAiInput = "";
    owner.error = "";
    renderCurrentPage();
  };
  window.ownerSetPetAiInput = (value) => { owner.petAiInput = value; };
  window.ownerSavePet = async (event) => {
    event.preventDefault();
    const pet = activePet();
    if (!pet || owner.busy) return;
    const form = new FormData(event.currentTarget);
    const value = (key) => String(form.get(key) || "").trim();
    const name = value("name"), species = value("species");
    if (!name || !species) { owner.error = "名字和种类不能为空"; renderCurrentPage(); return; }
    const profile = { ...record(pet.profile) };
    for (const key of ["color", "personality", "diet", "taboos", "healthNotes", "careNotes"]) profile[key] = value(key);
    owner.busy = true;
    try {
      const result = await api(`/api/pets/${pathId(pet.id)}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, species, birthApprox: value("birthApprox"), profile }),
      });
      const index = owner.pets.findIndex((item) => item.id === pet.id);
      owner.pets[index] = result.pet;
      owner.editingPetId = "";
      owner.error = "";
      renderCurrentPage();
      window.ownerReload();
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "保存档案失败"; renderCurrentPage(); }
    finally { owner.busy = false; renderCurrentPage(); }
  };
  window.ownerGeneratePetUpdate = async (event) => {
    event.preventDefault();
    const pet = activePet();
    if (!pet || owner.busy) return;
    const message = String(new FormData(event.currentTarget).get("message") || "").trim();
    if (!message) return;
    owner.petAiInput = message;
    owner.busy = true; owner.error = ""; renderCurrentPage();
    try {
      let conversationId = owner.conversation?.conversationId;
      if (!conversationId) {
        const result = await post("/api/conversations", {});
        owner.conversation = result.conversation;
        conversationId = result.conversation.conversationId;
      }
      const result = await post(`/api/conversations/${pathId(conversationId)}/pet-profile-drafts`, {
        petId: pet.id, messageId: crypto.randomUUID(), message,
      });
      owner.petAiDraft = result.draft || null;
      if (!owner.petAiDraft) owner.error = result.reply || "小栖没有提取到可修改的档案信息，请补充说明。";
      renderCurrentPage();
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "生成修改草稿失败"; renderCurrentPage(); }
    finally { owner.busy = false; renderCurrentPage(); }
  };
  window.ownerConfirmPetUpdate = async () => {
    const draft = owner.petAiDraft;
    const conversationId = owner.conversation?.conversationId;
    if (!draft || !conversationId || owner.busy) return;
    owner.busy = true;
    try {
      await post(`/api/conversations/${pathId(conversationId)}/confirm-pet-update`, {
        draftId: draft.draftId, revision: draft.revision,
      });
      owner.petAiDraft = null;
      owner.petAiInput = "";
      owner.editingPetId = "";
      owner.error = "";
      window.ownerReload();
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "确认更新失败"; renderCurrentPage(); }
    finally { owner.busy = false; renderCurrentPage(); }
  };
  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("main-content")?.addEventListener("click", (event) => {
      const button = event.target instanceof Element ? event.target.closest("[data-pet-choice]") : null;
      if (button) window.ownerSwitchPet(button.getAttribute("data-pet-id"));
    });
  });
  window.petWorldArchiveReady = true;
})();
