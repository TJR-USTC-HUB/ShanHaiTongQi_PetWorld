/* The mobile archive uses the same authenticated pet and order APIs as the owner adapter. */
(() => {
  const owner = window.petWorldOwner;
  if (!owner) return;

  const h = (value) => escapeHtml(value ?? "");
  const record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const pathId = (value) => encodeURIComponent(String(value));
  const profileText = (value) => {
    const text = Array.isArray(value) ? value.filter((item) => typeof item === "string").join("；") : typeof value === "string" ? value.trim() : "";
    return text || "待补充";
  };
  const displayProfile = (value) => {
    const raw = record(value);
    return { ...raw, color: raw.coatColor || raw.color, personality: raw.temperament || raw.personality, taboos: raw.dietaryTaboo || raw.taboos, careNotes: raw.careReminders || raw.careNotes, weight: typeof raw.weight === "number" ? `${raw.weight} kg` : raw.weight };
  };
  const birthText = (value) => /^\d{4}$/.test(String(value || "")) ? `${value}年出生` : value ? `出生 / 年龄：${value}` : "出生信息待补充";
  const activePet = () => owner.pets.find((pet) => pet.id === owner.selectedPetId) || owner.pets[0];
  const petIcon = (pet, size = 20) => window.petWorldIcon("owner", pet?.species === "狗" || pet?.species === "dog" ? "owner-pet-dog" : "owner-pet-cat", size);
  const fieldLabels = { name: "名字", species: "种类", birthApprox: "出生信息", color: "毛色", weight: "体重", personality: "性格", diet: "饮食", taboos: "禁忌", healthNotes: "健康备注", careNotes: "照护提醒" };

  let pickerOpen = false;
  let activeModal = ""; // "" | "detail" | "history" | "create" | "edit-manual" | "edit-ai"

  const ICONS = {
    check: '<svg class="v2-ico v2-ico-sm" style="color:#6d9a7a" viewBox="0 0 24 24"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>',
    plus: '<svg class="v2-ico v2-ico-sm" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    chat: '<svg class="v2-ico v2-ico-sm" viewBox="0 0 24 24"><path d="M21 11.5a8.5 8.5 0 01-12.5 7.5L4 20l1.2-4.2A8.5 8.5 0 1121 11.5z"/></svg>',
    pocket: '<svg class="v2-ico" viewBox="0 0 24 24"><path d="M4.5 9.5h15v4a7.5 7.5 0 01-15 0v-4z"/><path d="M8 9.5L9.2 6l2 2.2h1.6L14.8 6 16 9.5"/><circle cx="10.2" cy="12.5" r="0.8" fill="currentColor" stroke="none"/><circle cx="13.8" cy="12.5" r="0.8" fill="currentColor" stroke="none"/></svg>',
  };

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

  function mountModal(html) {
    if (typeof window.setV3Modal === "function") {
      window.setV3Modal(html);
      return "";
    }
    return html;
  }

  function fishTitleRow(countText) {
    // 剪贴画「鱼」是标题的一部分：alt 参与 innerText/读屏可访问名，但浏览器会在元素边界插空格，
    // 读出来变成「小 鱼 干存折」。标题显式给 aria-label 保证可访问名完整，alt 保留让文本抽取不丢字。
    return `<div class="v2-fish-title-row">
      <h1 class="v2-fish-title" aria-label="小鱼干存折">小<img class="fish-cutout-inline" src="/mobile-v2/assets/dried-fish-cutout.png" alt="鱼" />干存折</h1>
      ${countText ? `<span class="text-xs text-[#9A8578]">${h(countText)}</span>` : ""}
    </div>`;
  }

  function floatingSwitcher(pet, completedCount) {
    return `<div class="v2-archive-bar">
      <div class="v2-level-label">${ICONS.check}<span>已完成照护记录 · ${completedCount} 次</span></div>
      <div class="v2-switcher-wrap">
        <button type="button" data-pet-picker-toggle aria-label="选择宠物档案" aria-expanded="${pickerOpen ? "true" : "false"}" onclick="ownerTogglePetPicker()" class="v2-switcher-btn">
          <span class="v2-sw-name">${h(pet.name)}</span>
          <span class="v2-sw-count">${owner.pets.length}只 · ${pickerOpen ? "收起 ▴" : "切换 ▾"}</span>
        </button>
        <div class="v2-switcher-menu${pickerOpen ? " open" : ""}" role="listbox" aria-label="切换宠物">
          ${owner.pets.length >= 3 ? `<input data-pet-picker-search type="search" aria-label="搜索宠物" placeholder="按名字搜索" oninput="ownerFilterPets(this.value)" class="w-full mb-1.5 rounded-lg border border-[#E5D5C3] bg-[#FCF8F2] px-2.5 py-1.5 text-xs">` : ""}
          <div id="pet-choice-list" class="max-h-48 overflow-y-auto space-y-0.5">
            ${owner.pets.map((item) => `
              <button type="button" data-pet-choice data-pet-option="${h(item.id)}" data-pet-id="${h(item.id)}" data-pet-name="${h(item.name)}"
                class="v2-switcher-item${item.id === pet.id ? " active" : ""}">
                <span class="truncate">${h(item.name)} · ${h(item.species)}</span>
                <span class="text-[11px] shrink-0">${item.id === pet.id ? "当前" : "切换"}</span>
              </button>`).join("")}
          </div>
          <p id="pet-choice-empty" class="mt-1 hidden text-center text-xs text-[#9A8578]">没有匹配的宠物</p>
        </div>
      </div>
    </div>`;
  }

  function renderTopModal(pet, petOrders) {
    if (!activeModal) return mountModal("");
    if (activeModal === "create") {
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseArchiveModal()">
        <div class="v3-modal-card" role="dialog" aria-modal="true" aria-label="手动创建宠物档案">
          <div class="v2-modal-head">
            <h3 class="v2-modal-title">手动创建宠物档案</h3>
            <button type="button" class="v2-modal-close" onclick="ownerCloseArchiveModal()">关闭</button>
          </div>
          <form onsubmit="ownerCreatePetManual(event)" class="v2-field-stack">
            <div class="grid grid-cols-2 gap-2.5">
              <label>名字 *<input name="name" required maxlength="40" placeholder="如：奶牛"></label>
              <label>种类 *<input name="species" required maxlength="30" placeholder="如：猫 / 狗"></label>
            </div>
            <div class="grid grid-cols-3 gap-2">
              <label>毛色<input name="color" maxlength="40" placeholder="黑白"></label>
              <label>年龄/生日<input name="birthApprox" maxlength="30" placeholder="2岁"></label>
              <label>体重<input name="weight" maxlength="20" placeholder="4.5kg"></label>
            </div>
            <label>性格特点<input name="personality" maxlength="200" placeholder="如：慢热粘人、爱趴书桌"></label>
            <label>饮食禁忌<input name="taboos" maxlength="200" placeholder="如：禁喂牛奶与洋葱"></label>
            <label>照护提醒<textarea name="careNotes" rows="2" maxlength="500" placeholder="日常喂食量、换水或门窗注意事项"></textarea></label>
            <div class="flex gap-2.5 pt-2">
              <button type="submit" ${owner.busy ? "disabled" : ""} class="v2-btn-solid flex-1">${owner.busy ? "正在保存…" : "保存宠物档案"}</button>
              <button type="button" onclick="ownerCloseArchiveModal()" class="v2-btn-outline px-4">取消</button>
            </div>
          </form>
        </div>
      </div>`);
    }

    if (!pet) return mountModal("");
    const profile = displayProfile(pet.profile);
    const pocketInfo = window.__petPocketCache;
    const keepsakeHref = `/mobile/pocket?petId=${pathId(pet.id)}${pocketInfo?.twin?.keepsakeEnabledAt ? "&reopen=1" : "&confirm=1"}`;

    if (activeModal === "detail") {
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseArchiveModal()">
        <div class="v3-modal-card" role="dialog" aria-modal="true" aria-label="${h(pet.name)}档案详情">
          <div class="v2-modal-head">
            <h3 class="v2-modal-title">${h(pet.name)} · 档案详情</h3>
            <button type="button" class="v2-modal-close" onclick="ownerCloseArchiveModal()">关闭</button>
          </div>
          <div class="grid grid-cols-2 gap-2 mb-2">
            <div class="v3-detail-row"><div class="v3-detail-k">品种与毛色</div><div class="v3-detail-v">${h(profile.color ? `${profile.color}${pet.species}` : pet.species)}</div></div>
            <div class="v3-detail-row"><div class="v3-detail-k">年龄 / 体重</div><div class="v3-detail-v">${h([pet.birthApprox, profile.weight].filter(Boolean).join(" · ") || "待补充")}</div></div>
          </div>
          <div class="v3-detail-row"><div class="v3-detail-k">性格特点</div><div class="v3-detail-v">${h(profile.personality || "暂未填写")}</div></div>
          <div class="v3-detail-row"><div class="v3-detail-k">饮食安排</div><div class="v3-detail-v">${h(profileText(profile.diet))}</div></div>
          <div class="v3-detail-row"><div class="v3-detail-k">饮食禁忌</div><div class="v3-detail-v">${h(profileText(profile.taboos))}</div></div>
          <div class="v3-detail-row"><div class="v3-detail-k">照护提醒</div><div class="v3-detail-v">${h(profileText(profile.careNotes || profile.healthNotes))}</div></div>
          <div class="v2-dual-create" style="margin-top:12px">
            <button type="button" onclick="ownerStartPetEdit('manual')" class="v2-btn-outline">手动修改</button>
            <button type="button" onclick="ownerStartPetEdit('ai')" class="v2-btn-solid">请小栖整理</button>
          </div>
          <div class="v3-detail-links">
            <a href="/api/pets/${pathId(pet.id)}/pocket/export" download>导出档案与记录</a>
            <a href="${keepsakeHref}">${pocketInfo?.twin?.keepsakeEnabledAt ? "回到星海时光馆 ›" : "星海时光馆 ›"}</a>
          </div>
        </div>
      </div>`);
    }

    if (activeModal === "history") {
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseArchiveModal()">
        <div class="v3-modal-card" role="dialog" aria-modal="true" aria-label="${h(pet.name)}服务历史">
          <div class="v2-modal-head">
            <h3 class="v2-modal-title">${h(pet.name)}的服务历史（${petOrders.length} 次）</h3>
            <button type="button" class="v2-modal-close" onclick="ownerCloseArchiveModal()">关闭</button>
          </div>
          <div class="space-y-2">
            ${petOrders.length
              ? petOrders.map((order) => `
                <button type="button" onclick="ownerCloseArchiveModal(); ownerOpenOrder('${h(order.id)}')" class="v3-detail-row w-full text-left flex items-center justify-between gap-2">
                  <div>
                    <div class="text-xs font-semibold text-[#3B2B21]">${h(order.pet?.name || pet.name)} · 上门照护服务</div>
                    <div class="text-[11px] text-[#9A8578] mt-0.5">${h(new Date(order.createdAt).toLocaleDateString("zh-CN"))} · 点击查看报告</div>
                  </div>
                  <span class="text-[11px] text-[#6d9a7a] bg-[#e9f3ec] px-2 py-0.5 rounded-full font-semibold shrink-0">已完成</span>
                </button>`).join("")
              : '<p class="text-xs text-[#9A8578] text-center py-6">这只毛孩子还没有已完成的服务记录。</p>'}
          </div>
        </div>
      </div>`);
    }

    if (activeModal === "edit-manual") {
      const input = (key, label, value) => `<label>${label}<input aria-label="${h(label)}" name="${key}" value="${h(value)}" maxlength="${key === "name" ? 40 : key === "species" || key === "birthApprox" ? 30 : 300}" ${key === "name" || key === "species" ? "required" : ""}></label>`;
      const textarea = (key, label) => `<label>${label}<textarea aria-label="${h(label)}" name="${key}" rows="2" maxlength="1000">${h(profile[key] ? profileText(profile[key]) : "")}</textarea></label>`;
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseArchiveModal()">
        <div class="v3-modal-card" role="dialog" aria-modal="true" aria-label="手动修改档案">
          <div class="v2-modal-head">
            <h3 class="v2-modal-title">手动修改档案</h3>
            <button type="button" class="v2-modal-close" onclick="ownerCloseArchiveModal()">关闭</button>
          </div>
          <form onsubmit="ownerSavePet(event)" class="v2-field-stack">
            ${input("name", "名字", pet.name)}
            <div class="grid grid-cols-2 gap-2">${input("species", "种类", pet.species)}${input("birthApprox", "年龄 / 出生信息", pet.birthApprox || "")}</div>
            <div class="grid grid-cols-2 gap-2">${input("color", "毛色", profile.color || "")}${input("weight", "体重", profile.weight || "")}</div>
            ${textarea("personality", "性格")}${textarea("diet", "饮食")}
            ${textarea("taboos", "禁忌")}${textarea("healthNotes", "健康备注")}${textarea("careNotes", "照护提醒")}
            <div class="flex gap-2 pt-2">
              <button type="submit" ${owner.busy ? "disabled" : ""} class="v2-btn-solid flex-1">保存档案</button>
              <button type="button" onclick="ownerOpenPetDetail()" class="v2-btn-outline px-4">返回</button>
            </div>
          </form>
        </div>
      </div>`);
    }

    if (activeModal === "edit-ai") {
      const draft = owner.petAiDraft?.petId === pet.id ? owner.petAiDraft : null;
      const changes = record(draft?.changes);
      const lines = Object.entries(changes).map(([key, value]) => `<p class="text-xs"><strong>${h(fieldLabels[key] || key)}：</strong>${h(value)}</p>`).join("");
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseArchiveModal()">
        <div class="v3-modal-card" role="dialog" aria-modal="true" aria-label="请小栖整理档案修改">
          <div class="v2-modal-head">
            <h3 class="v2-modal-title">请小栖整理档案修改</h3>
            <button type="button" class="v2-modal-close" onclick="ownerCloseArchiveModal()">关闭</button>
          </div>
          <p class="text-xs text-[#9A8578] mb-2">只描述要改的档案信息，不要填写地址、电话或门锁密码。</p>
          <form onsubmit="ownerGeneratePetUpdate(event)" class="v2-field-stack">
            <textarea name="message" aria-label="告诉小栖档案怎么改" rows="3" minlength="2" maxlength="1000" required
              oninput="ownerSetPetAiInput(this.value)"
              placeholder="例如：性格改为怕生；饮食改为早晚各 40 克猫粮。">${h(owner.petAiInput || "")}</textarea>
            <button type="submit" ${owner.busy ? "disabled" : ""} class="v2-btn-solid w-full">生成待确认修改</button>
          </form>
          ${draft ? `<div class="mt-3 rounded-xl border border-[#E7D8C6] bg-[#FFF8F1] p-3 space-y-1">
            <strong class="text-xs">请核对修改草稿 · ${draft.mode === "real" ? "模型整理" : "规则整理"}</strong>
            ${lines || '<p class="text-xs">未提取到可修改的档案字段，请补充说明。</p>'}
            ${lines ? `<button type="button" onclick="ownerConfirmPetUpdate()" ${owner.busy ? "disabled" : ""} class="v2-btn-solid mt-2 w-full">确认更新这只宠物</button>` : ""}
          </div>` : ""}
        </div>
      </div>`);
    }
    return mountModal("");
  }

  renderArchivePage = function () {
    if (owner.loading) { mountModal(""); return '<div class="scrap-card p-5 text-center text-sm">正在加载档案…</div>'; }
    const pet = activePet();
    if (!pet) {
      const modalFallback = renderTopModal(null, []);
      return `<div class="space-y-3 pt-1">
        ${fishTitleRow("尚未建档")}
        ${owner.error ? `<div role="alert" class="scrap-card p-3 text-sm text-[#B5442E]">${h(owner.error)}</div>` : ""}
        <div class="v3-id-card text-center py-6 space-y-1.5">
          <p class="font-hand text-lg text-[#3B2B21]">还没有毛孩子档案</p>
          <p class="text-xs text-[#7F6C5D]">可以手动填写基本资料，或跟小栖聊两句自动生成档案</p>
        </div>
        <div class="v2-dual-create">
          <button type="button" onclick="ownerOpenCreatePet()" class="v2-btn-outline">${ICONS.plus}<span>手动创建档案</span></button>
          <button type="button" onclick="navigateTo('publish')" class="v2-btn-solid">${ICONS.chat}<span>去对话建档</span></button>
        </div>
        ${modalFallback}
      </div>`;
    }

    const profile = displayProfile(pet.profile);
    const petOrders = owner.orders.filter((order) =>
      (order.pet?.id === pet.id || order.petId === pet.id) && ["COMPLETED", "ARCHIVED"].includes(order.status));
    const petIdx = Math.max(1, owner.pets.findIndex((p) => p.id === pet.id) + 1);
    const summaryText = [profile.personality, profile.careNotes].filter((v) => typeof v === "string" && v.trim()).join(" · ") || "轻触卡片补充性格、饮食禁忌与日常照护提醒";
    const modalFallback = renderTopModal(pet, petOrders);

    return `<div class="space-y-2.5 pt-0.5">
      ${fishTitleRow(`已建档 ${owner.pets.length} 只`)}
      ${floatingSwitcher(pet, petOrders.length)}
      ${owner.error ? `<div role="alert" class="scrap-card p-3 text-sm text-[#B5442E]">${h(owner.error)}</div>` : ""}

      <article class="v3-id-card" role="button" tabindex="0" onclick="ownerOpenPetDetail()" onkeydown="if(event.target===this && (event.key==='Enter' || event.key===' ')){event.preventDefault();ownerOpenPetDetail()}" aria-label="查看${h(pet.name)}完整档案">
        <div class="v3-id-head">
          <span class="v3-id-no">宠物照护档案 · ${String(petIdx).padStart(2, "0")}</span>
          <button type="button" onclick="event.stopPropagation(); ownerOpenPetHistory()" class="v3-id-history" aria-label="查看服务历史">
            <span>服务历史${petOrders.length ? ` ${petOrders.length}` : ""}</span><span>›</span>
          </button>
        </div>

        <div class="v3-id-main">
          <div class="v2-pet-avatar" onclick="event.stopPropagation()">
            <span>${petIcon(pet, 28)}</span>
            ${pet.avatarMediaId ? `<img data-pet-avatar src="/api/media/${pathId(pet.avatarMediaId)}" alt="${h(pet.name)}的照片" onerror="this.remove()">` : ""}
            <button type="button" data-pet-id="${h(pet.id)}" onclick="event.stopPropagation(); ownerPickPetAvatar(this.dataset.petId)" class="v2-pet-avatar-btn" aria-label="更换${h(pet.name)}的照片">换照片</button>
          </div>
          <input id="pet-avatar-file" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" onclick="event.stopPropagation()" onchange="ownerPreviewPetAvatar(event)">
          <div class="min-w-0 flex-1">
            <h2 class="v2-pet-name truncate">${h(pet.name)}</h2>
            <div class="v3-id-tags">
              <span class="v3-id-tag">${h(profile.color ? `${profile.color}${pet.species}` : pet.species)}</span>
              <span class="v3-id-tag">${h(birthText(pet.birthApprox))}</span>
              ${profile.weight ? `<span class="v3-id-tag">体重 ${h(profile.weight)}</span>` : ""}
            </div>
            <p class="v3-id-summary">${h(summaryText)}</p>
          </div>
        </div>

        <dl class="v5-profile-facts" aria-label="日常照护摘要">
          <div><dt>性格特点</dt><dd>${h(profileText(profile.personality))}</dd></div>
          <div><dt>饮食安排</dt><dd>${h(profileText(profile.diet))}</dd></div>
          <div class="v5-profile-caution"><dt>禁忌与注意</dt><dd>${h(profileText(profile.taboos))}</dd></div>
          <div><dt>照护提醒</dt><dd>${h(profileText(profile.careNotes || profile.healthNotes))}</dd></div>
        </dl>

        <div class="v3-id-foot">
          <span class="v3-id-hint">资料由主人填写与确认 · 未填写内容显示待补充</span>
          <span class="v3-id-pocket">查看 / 修改 ›</span>
        </div>
      </article>

      <div class="v2-dual-create">
        <button type="button" onclick="ownerOpenCreatePet()" class="v2-btn-outline">${ICONS.plus}<span>手动创建档案</span></button>
        <button type="button" onclick="navigateTo('publish')" class="v2-btn-solid">${ICONS.chat}<span>去对话建档</span></button>
      </div>
      ${modalFallback}
    </div>`;
  };

  window.ownerTogglePetPicker = () => { pickerOpen = !pickerOpen; renderCurrentPage(); };
  window.ownerOpenPetDetail = () => { activeModal = "detail"; pickerOpen = false; renderCurrentPage(); };
  window.ownerOpenPetHistory = () => { activeModal = "history"; pickerOpen = false; renderCurrentPage(); };
  window.ownerOpenCreatePet = () => { activeModal = "create"; pickerOpen = false; owner.error = ""; renderCurrentPage(); };
  window.ownerCloseArchiveModal = () => { activeModal = ""; owner.editingPetId = ""; renderCurrentPage(); };
  window.ownerCloseCreatePet = window.ownerCloseArchiveModal;

  window.ownerCreatePetManual = async (event) => {
    event.preventDefault();
    if (owner.busy) return;
    const form = new FormData(event.currentTarget);
    const val = (k) => String(form.get(k) || "").trim();
    const name = val("name"), species = val("species");
    if (!name || !species) { owner.error = "请填写宠物名字和种类"; renderCurrentPage(); return; }
    owner.busy = true; owner.error = ""; renderCurrentPage();
    try {
      const profile = {};
      for (const k of ["color", "weight", "personality", "taboos", "careNotes"]) if (val(k)) profile[k] = val(k);
      const res = await post("/api/pets", { name, species, birthApprox: val("birthApprox") || undefined, profile });
      if (res.pet) { owner.pets.unshift(res.pet); owner.selectedPetId = res.pet.id; }
      activeModal = "";
      if (typeof showToast === "function") showToast(`已为「${name}」建立档案`);
      window.ownerReload?.();
    } catch (cause) {
      owner.error = cause instanceof Error ? cause.message : "创建宠物档案失败";
    } finally { owner.busy = false; renderCurrentPage(); }
  };
  window.ownerFilterPets = (query) => {
    const term = String(query).trim().toLocaleLowerCase();
    let visible = 0;
    document.querySelectorAll("[data-pet-choice]").forEach((button) => {
      const match = String(button.getAttribute("data-pet-name") || "").toLocaleLowerCase().includes(term);
      button.classList.toggle("hidden", !match);
      button.hidden = !match;
      if (button instanceof HTMLElement) button.style.display = match ? "" : "none";
      if (match) visible += 1;
    });
    document.getElementById("pet-choice-empty")?.classList.toggle("hidden", visible > 0);
  };
  window.ownerSwitchPet = (id) => {
    if (!owner.pets.some((pet) => pet.id === id)) return;
    owner.selectedPetId = id; activeModal = ""; owner.editingPetId = ""; owner.petAiDraft = null; owner.petAiInput = ""; pickerOpen = false;
    if (location.pathname === '/mobile/archive') {
      const url = new URL(location.href);
      url.searchParams.set('petId', id);
      history.replaceState(history.state, '', url.pathname + url.search);
    }
    renderCurrentPage();
  };
  window.ownerStartPetEdit = (mode) => {
    owner.editingPetId = activePet()?.id || "";
    activeModal = mode === "ai" ? "edit-ai" : "edit-manual";
    if (activeModal === "edit-ai") owner.petAiDraft = savedDraftFor(owner.editingPetId);
    owner.error = "";
    renderCurrentPage();
  };
  window.ownerCancelPetEdit = () => { activeModal = "detail"; owner.error = ""; renderCurrentPage(); };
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
    for (const key of ["color", "weight", "personality", "diet", "taboos", "healthNotes", "careNotes"]) profile[key] = value(key);
    for (const [canonical, legacy] of Object.entries({coatColor:'color',temperament:'personality',dietaryTaboo:'taboos',careReminders:'careNotes'})) profile[canonical] = value(legacy);
    owner.busy = true;
    try {
      const result = await api(`/api/pets/${pathId(pet.id)}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, species, birthApprox: value("birthApprox"), profile }),
      });
      const index = owner.pets.findIndex((item) => item.id === pet.id);
      if (index >= 0) owner.pets[index] = result.pet;
      activeModal = "detail"; owner.editingPetId = ""; owner.error = "";
      renderCurrentPage();
      window.ownerReload?.();
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "保存档案失败"; renderCurrentPage(); }
    finally { owner.busy = false; renderCurrentPage(); }
  };
  window.ownerGeneratePetUpdate = async (event) => {
    event.preventDefault();
    const pet = activePet();
    if (!pet || owner.busy) return;
    const message = String(new FormData(event.currentTarget).get("message") || "").trim();
    if (!message) return;
    owner.petAiInput = message; owner.busy = true; owner.error = ""; renderCurrentPage();
    try {
      let conversationId = owner.conversation?.conversationId;
      if (!conversationId) { const result = await post("/api/conversations", {}); owner.conversation = result.conversation; conversationId = result.conversation.conversationId; }
      const result = await post(`/api/conversations/${pathId(conversationId)}/pet-profile-drafts`, { petId: pet.id, messageId: crypto.randomUUID(), message });
      owner.petAiDraft = result.draft || null;
      if (!owner.petAiDraft) owner.error = result.reply || "小栖没有提取到可修改的档案信息，请补充说明。";
      renderCurrentPage();
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "生成修改草稿失败"; renderCurrentPage(); }
    finally { owner.busy = false; renderCurrentPage(); }
  };
  window.ownerConfirmPetUpdate = async () => {
    const draft = owner.petAiDraft, conversationId = owner.conversation?.conversationId;
    if (!draft || !conversationId || owner.busy) return;
    owner.busy = true;
    try {
      await post(`/api/conversations/${pathId(conversationId)}/confirm-pet-update`, { draftId: draft.draftId, revision: draft.revision });
      owner.petAiDraft = null; owner.petAiInput = ""; activeModal = "detail"; owner.editingPetId = ""; owner.error = "";
      window.ownerReload?.();
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "确认更新失败"; renderCurrentPage(); }
    finally { owner.busy = false; renderCurrentPage(); }
  };
  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("main-content")?.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target?.closest("[data-pet-choice]");
      if (button) { window.ownerSwitchPet(button.getAttribute("data-pet-id")); return; }
      if (pickerOpen && !target?.closest(".v2-switcher-wrap")) { pickerOpen = false; renderCurrentPage(); }
    });
  });
  window.petWorldArchiveReady = true;
})();
