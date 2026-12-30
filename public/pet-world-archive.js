/* The mobile archive uses authenticated pet/order APIs with multi-card pagination, search, custom fields, and owner archive (never hard-delete). */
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
  const customFieldsOf = (rawProfile) => {
    const raw = record(rawProfile).customFields;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item) => item && typeof item === "object")
      .map((item) => ({ label: String(item.label || "").trim(), value: String(item.value || "").trim() }))
      .filter((item) => item.label && item.value);
  };
  const displayProfile = (value) => {
    const raw = record(value);
    return {
      ...raw,
      color: raw.coatColor || raw.color,
      personality: raw.temperament || raw.personality,
      taboos: raw.dietaryTaboo || raw.taboos,
      careNotes: raw.careReminders || raw.careNotes,
      weight: typeof raw.weight === "number" ? `${raw.weight} kg` : raw.weight,
      customFields: customFieldsOf(raw),
      ownerArchivedAt: typeof raw.ownerArchivedAt === "string" && raw.ownerArchivedAt.trim() ? raw.ownerArchivedAt : "",
    };
  };
  const birthText = (value) => {
    const text = String(value || "").trim();
    if (/^\d{4}$/.test(text)) return `${text}年出生`;
    return text || "出生信息待补充";
  };
  const petIcon = (pet, size = 20) => {
    const species = pet?.species || "";
    const icon = /狗|犬|dog/i.test(species) ? "owner-pet-dog" : /猫|cat/i.test(species) ? "owner-pet-cat" : "owner-home-paw";
    return window.petWorldIcon("owner", icon, size);
  };
  const fieldLabels = { name: "名字", species: "种类", birthApprox: "出生信息", color: "毛色", weight: "体重", personality: "性格", diet: "饮食", taboos: "禁忌", healthNotes: "健康备注", careNotes: "照护提醒" };

  const PAGE_SIZE = 10;
  const listState = {
    status: "active", // "active" | "archived"
    query: "",
    items: [],
    page: 1,
    total: 0,
    activeCount: 0,
    archivedCount: 0,
    hasMore: false,
    loading: false,
    initialized: false,
    error: "",
  };
  let searchTimer = 0;
  let pendingReset = false;
  let pendingFilter = false;
  const loadingCards = '<div role="status" class="v3-id-card text-center py-8 text-sm text-[#8B7668]">正在加载宠物档案…</div>';
  function waitForFilter() {
    pendingFilter = true;
    // Keep the live input in place for IME composition. Stale cards must not be actionable.
    const stream = document.getElementById("archive-cards-stream");
    if (stream) stream.innerHTML = loadingCards;
  }
  let activeModal = ""; // "" | "create-choice" | "detail" | "history" | "create" | "edit-manual" | "edit-ai"
  let customDraftRows = []; // [{label, value}]

  const activePet = () => {
    const found = listState.items.find((p) => p.id === owner.selectedPetId)
      || owner.pets.find((p) => p.id === owner.selectedPetId)
      || listState.items[0]
      || owner.pets[0];
    return found || null;
  };

  function updatePetInArchive(pet) {
    if (!pet?.id) return;
    const index = listState.items.findIndex((item) => item.id === pet.id);
    if (index >= 0) listState.items[index] = pet;
  }

  const ICONS = {
    search: '<svg class="v2-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.6" cy="10.6" r="6.8"/><path d="M20 20l-4.5-4.5"/></svg>',
    plus: '<svg class="v2-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    chat: '<svg class="v2-ico v2-ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 01-12.5 7.5L4 20l1.2-4.2A8.5 8.5 0 1121 11.5z"/></svg>',
    next: '<svg class="archive-arrow" viewBox="0 0 10 16" fill="none" aria-hidden="true"><path d="m3 2 5 6-5 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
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

  async function fetchPetsPage({ reset = false } = {}) {
    if (listState.loading) {
      if (reset) pendingReset = true;
      return;
    }
    const status = listState.status;
    const query = listState.query.trim();
    const nextPage = reset ? 1 : listState.page + 1;
    listState.loading = true;
    listState.error = "";
    if (appState.currentPage === "archive" && !listState.initialized) renderCurrentPage();
    try {
      const params = new URLSearchParams({
        status,
        page: String(nextPage),
        pageSize: String(PAGE_SIZE),
      });
      if (query) params.set("q", query);
      const data = await api(`/api/pets?${params.toString()}`);
      if (status !== listState.status || query !== listState.query.trim()) return;
      const rows = Array.isArray(data.pets) ? data.pets : [];
      pendingFilter = false;
      listState.items = reset ? rows : [...listState.items, ...rows.filter((r) => !listState.items.some((e) => e.id === r.id))];
      listState.page = data.page || nextPage;
      listState.total = Number.isFinite(data.total) ? data.total : listState.items.length;
      listState.activeCount = Number.isFinite(data.activeCount) ? data.activeCount : listState.activeCount;
      listState.archivedCount = Number.isFinite(data.archivedCount) ? data.archivedCount : listState.archivedCount;
      listState.hasMore = Boolean(data.hasMore);
      listState.initialized = true;
      if (status === "active" && !query && reset) {
        owner.pets = listState.hasMore ? [...rows, ...owner.pets.filter(p => !rows.some(row => row.id === p.id))] : [...rows];
      }
    } catch (cause) {
      if (status === listState.status && query === listState.query.trim()) {
        if (pendingFilter) {
          listState.items = [];
          listState.hasMore = false;
          pendingFilter = false;
        }
        listState.error = cause instanceof Error ? cause.message : "档案列表加载失败";
        listState.initialized = true;
      }
    } finally {
      listState.loading = false;
      if (pendingReset) {
        pendingReset = false;
        void fetchPetsPage({ reset: true });
      } else if (appState.currentPage === "archive" && !(activeModal === "edit-manual" && owner.editingPetId)) {
        // Closing the editor redraws the list. A background fetch must not reset the form or its focus.
        renderCurrentPage();
      }
    }
  }

  function mountModal(html) {
    if (typeof window.setV3Modal === "function") {
      window.setV3Modal(html);
      return "";
    }
    return html;
  }

  function archiveArt(viewBox, className) {
    const [, , width, height] = viewBox.split(" ");
    return `<svg class="archive-art ${className}" width="${width}" height="${height}" viewBox="${viewBox}" aria-hidden="true" focusable="false"><image href="/mobile-v2/me-art/art.png" width="941" height="1672"/></svg>`;
  }

  function detailGlyph(name) {
    const paths = {
      "owner-publish-paw": "M12 21 3.7 13C-2 6.6 6.4 0 12 6.4 17.6 0 26 6.6 20.3 13Z",
      "owner-feed-bowl": "M4 10H20L23 19Q12 23 1 19ZM5 10Q4 5 9 6Q11 1 15 5Q20 4 19 10",
      "owner-alert-warning": "M21 12A9 9 0 1 1 3 12 9 9 0 1 1 21 12M6 6 18 18",
      "owner-message-bell": "M5 11Q5 5 12 4Q19 5 19 11V14L22 18H2L5 14ZM12 4V2M10 21Q12 23 14 21",
      edit: "M3 21 4 16 17 3Q18 2 19 3L21 5Q22 6 21 7L8 20ZM14 6 18 10",
      magic: "M13 3Q14 10 21 11Q14 12 13 19Q12 12 5 11Q12 10 13 3ZM5 16V22M2 19H8",
      archive: "M2 4H22V9H2ZM5 9V20H19V9M10 13H14",
      export: "M4 12V21H20V12M12 15V2M7 7 12 2 17 7",
      star: "M12 2 15 8 22 9 17 14 18 21 12 18 6 21 7 14 2 9 9 8Z",
    };
    if (name === "owner-care-agreement") return '<i class="detail-print" aria-hidden="true"></i>';
    return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[name]}"/></svg>`;
  }

  function archiveHeader() {
    return `<header class="archive-journal-head">
      ${archiveArt("0 0 413 104", "archive-head-blossom")}
      ${archiveArt("0 54 199 221", "archive-head-seal")}
      <div class="archive-heading">
        <h1>毛孩子档案${window.petWorldIcon("owner", "owner-publish-paw", 23, true)}</h1>
      </div>
      <button type="button" onclick="ownerOpenCreatePet()" class="archive-action archive-add-pet">${ICONS.plus}<span>新建档案</span></button>
    </header>`;
  }

  function avatarHtml(pet, allowUpload = false) {
    const photo = window.ownerPetPhoto(pet);
    return `<div class="archive-pet-photo">
      ${allowUpload ? '<span class="archive-pet-clip" aria-hidden="true">' + window.petWorldIcon("owner", "owner-publish-paw", 22, true) + '</span>' : ""}
      <div class="v2-pet-avatar">
        <span aria-hidden="true">${petIcon(pet, 36)}</span>
        ${photo ? `<img data-pet-avatar src="${h(photo)}" alt="${h(pet.name)}的照片" onerror="this.remove()">` : ""}
      </div>
      ${allowUpload ? `<button type="button" data-pet-id="${h(pet.id)}" onclick="event.stopPropagation(); ownerPickPetAvatar(this.dataset.petId)" class="v2-pet-avatar-btn archive-action" aria-label="更换${h(pet.name)}的照片">${window.petWorldIcon("owner", "owner-camera-evidence", 15)}<span>换照片</span></button>` : ""}
    </div>`;
  }

  function careFacts(profile, detail = false) {
    const facts = [
      [detail ? "性格特点" : "性格", profile.personality, "owner-publish-paw"],
      [detail ? "饮食安排" : "饮食", profile.diet, "owner-feed-bowl"],
      [detail ? "饮食禁忌" : "禁忌", profile.taboos, "owner-alert-warning"],
      ["照护提醒", profile.careNotes || (detail ? profile.healthNotes : ""), "owner-message-bell"],
    ];
    const rows = facts.map(([label, value, icon]) => [label, profileText(value), icon]);
    if (!detail && profile.customFields.length) {
      const [first] = profile.customFields;
      const remaining = profile.customFields.length - 1;
      rows.push([first.label, remaining ? `${first.value} · +${remaining}` : first.value, "owner-care-agreement"]);
    }
    return `<dl class="archive-pet-facts${detail ? " archive-pet-facts-detail" : ""}">${rows.map(([label, value, icon]) => `
      <div class="archive-pet-fact" data-fact="${icon}">
        <dt><span class="archive-fact-icon">${window.petWorldIcon("owner", icon, 20, !detail)}</span><span>${h(label)}</span></dt>
        <dd${value === "待补充" ? ' class="is-missing"' : ""}>${h(value)}</dd>
      </div>`).join("")}</dl>`;
  }

  function customRowsHtml() {
    const rows = customDraftRows.length ? customDraftRows : [];
    return `<div class="v5-custom-box">
      <div class="v5-custom-head">
        <div>
          <span class="v5-custom-title">自定义说明</span>
          <span class="v5-badge-opt">选填 · 可自由新增</span>
        </div>
        <button type="button" onclick="ownerAddCustomRow()" class="v5-custom-add">＋ 添加一项</button>
      </div>
      ${rows.length
        ? `<div class="space-y-1.5">${rows.map((row, idx) => `
          <div class="v5-custom-row" data-custom-idx="${idx}">
            <input type="text" maxlength="30" placeholder="如：常用医院" value="${h(row.label)}" oninput="ownerUpdateCustomRow(${idx}, 'label', this.value)">
            <input type="text" maxlength="400" placeholder="填写具体说明" value="${h(row.value)}" oninput="ownerUpdateCustomRow(${idx}, 'value', this.value)">
            <button type="button" aria-label="删除此自定义项" onclick="ownerRemoveCustomRow(${idx})" class="v5-custom-del">×</button>
          </div>`).join("")}</div>`
        : `<p class="text-[11px] text-[#8B7668]">自定义内容可供 AI 对话和宠托师查看。</p>`}
    </div>`;
  }

  function reqBadge(required) {
    return required ? `<span class="v5-badge-req">必填</span>` : `<span class="v5-badge-opt">选填</span>`;
  }

  function renderTopModal(pet, petOrders) {
    if (!activeModal) return mountModal("");

    if (activeModal === "create-choice") {
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseArchiveModal()">
        <div class="v3-modal-card archive-journal-sheet archive-create-choice" role="dialog" aria-modal="true" aria-label="新建档案">
          <div class="v2-modal-head">
            <div>
              <h3 class="v2-modal-title">新建档案</h3>
              <p class="text-[11px] text-[#8B7668] mt-0.5">选择手动填写，或跟小栖对话自动建档</p>
            </div>
            <button type="button" class="v2-modal-close" aria-label="取消" onclick="ownerCloseArchiveModal()">取消</button>
          </div>
          <div class="archive-create-choice-actions">
            <button type="button" class="v2-btn-solid journal-paw-action archive-create-choice-primary" onclick="ownerStartManualCreate()">
              <span>手动创建</span>
            </button>
            <button type="button" class="v2-btn-outline archive-create-choice-secondary" onclick="ownerStartChatCreate()">
              ${ICONS.chat}<span>去对话创建</span>${ICONS.next}
            </button>
          </div>
          <p class="archive-create-choice-hint">取消关闭后回到档案列表，已有资料不会丢失。</p>
        </div>
      </div>`);
    }

    if (activeModal === "create") {
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseArchiveModal()">
        <div class="v3-modal-card v5-modal-scroll archive-journal-sheet archive-create-sheet" role="dialog" aria-modal="true" aria-label="手动创建宠物档案">
          <div class="v2-modal-head">
            <div>
              <h3 class="v2-modal-title">${window.petWorldIcon("owner", "owner-publish-paw", 22, true)}手动创建宠物档案</h3>
              <p class="text-[11px] text-[#8B7668] mt-0.5">仅带「必填」两项为必须，其余可随时补充</p>
            </div>
            <button type="button" class="v2-modal-close" onclick="ownerCloseArchiveModal()" aria-label="关闭">关闭</button>
          </div>
          <div class="archive-create-hero" aria-hidden="true">
            <div class="archive-create-hero-photo">${petIcon({ species: "猫" }, 42)}</div>
            <span class="archive-create-hero-books" aria-hidden="true"></span>
          </div>
          <form onsubmit="ownerCreatePetManual(event)" class="v2-field-stack archive-journal-form">
            <fieldset class="archive-fieldset">
              <legend>基本资料</legend>
              <div class="archive-fields-primary">
                <label><span class="v5-lbl-row">名字 ${reqBadge(true)}</span><input name="name" required maxlength="40" placeholder="如：奶牛" autocomplete="off"></label>
                <label><span class="v5-lbl-row">种类 ${reqBadge(true)}</span><input name="species" required maxlength="30" placeholder="如：猫、狗、兔" autocomplete="off"></label>
              </div>
              <div class="archive-fields-optional">
                <label><span class="v5-lbl-row">毛色 ${reqBadge(false)}</span><input name="color" maxlength="40" placeholder="黑白"></label>
                <label><span class="v5-lbl-row">年龄 ${reqBadge(false)}</span><input name="birthApprox" maxlength="30" placeholder="1 岁"></label>
                <label><span class="v5-lbl-row">体重 ${reqBadge(false)}</span><input name="weight" maxlength="20" placeholder="4.2 kg"></label>
              </div>
            </fieldset>
            <fieldset class="archive-fieldset archive-fields-care">
              <legend>照护笔记</legend>
              <label><span class="v5-lbl-row"><span class="archive-fact-icon">${window.petWorldIcon("owner", "owner-feed-bowl", 18)}</span>饮食习惯 ${reqBadge(false)}</span><input name="diet" maxlength="300" placeholder="如：每次 40 克猫粮"></label>
              <label><span class="v5-lbl-row"><span class="archive-fact-icon">${window.petWorldIcon("owner", "owner-publish-paw", 18)}</span>性格特点 ${reqBadge(false)}</span><input name="personality" maxlength="200" placeholder="如：怕生，喜欢摸头"></label>
              <label><span class="v5-lbl-row"><span class="archive-fact-icon">${window.petWorldIcon("owner", "owner-alert-warning", 18)}</span>饮食禁忌 ${reqBadge(false)}</span><input name="taboos" maxlength="200" placeholder="如：不能喂零食"></label>
              <label><span class="v5-lbl-row"><span class="archive-fact-icon">${window.petWorldIcon("owner", "owner-message-bell", 18)}</span>照护提醒 ${reqBadge(false)}</span><textarea name="careNotes" rows="2" maxlength="500" placeholder="进门后先让它适应"></textarea></label>
            </fieldset>
            ${customRowsHtml()}
            <div class="archive-create-actions">
              <button type="submit" ${owner.busy ? "disabled" : ""} class="v2-btn-solid archive-create-save journal-paw-action"><span>${owner.busy ? "正在保存…" : "保存宠物档案"}</span></button>
              <button type="button" onclick="ownerCloseArchiveModal()" class="archive-create-cancel">取消</button>
            </div>
          </form>
        </div>
      </div>`);
    }

    if (!pet) return mountModal("");
    const profile = displayProfile(pet.profile);
    const isArchived = Boolean(profile.ownerArchivedAt);
    const pocketInfo = window.__petPocketCache;
    const keepsakeHref = `/mobile/pocket/keepsake?petId=${pathId(pet.id)}${pocketInfo?.twin?.keepsakeEnabledAt ? "&reopen=1" : "&confirm=1"}`;

    if (activeModal === "detail") {
      const basicTags = [
        [pet.species, profile.color].filter(Boolean).join(" · "),
        birthText(pet.birthApprox),
        profile.weight ? profileText(profile.weight) : "",
      ].filter((tag) => tag && tag !== "出生信息待补充");
      const detailFacts = [
        ["基本信息", basicTags.length ? basicTags : "待补充", "owner-care-agreement"],
        ["性格特点", profileText(profile.personality), "owner-publish-paw"],
        ["饮食安排", profileText(profile.diet), "owner-feed-bowl"],
        ["饮食禁忌", profileText(profile.taboos), "owner-alert-warning"],
        ["照护提醒", profileText(profile.careNotes || profile.healthNotes), "owner-message-bell"],
      ];
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseArchiveModal()">
        <div class="v3-modal-card v5-modal-scroll archive-journal-sheet archive-detail-sheet" role="dialog" aria-modal="true" aria-label="${h(pet.name)}档案详情">
          <div class="v2-modal-head">
            <h3 class="v2-modal-title">${h(pet.name)} · 档案详情${isArchived ? "（已归档）" : ""}</h3>
            <button type="button" class="v2-modal-close" onclick="ownerCloseArchiveModal()" aria-label="关闭">×</button>
          </div>
          <div class="archive-detail-portrait">
            <span class="archive-detail-art" aria-hidden="true"></span>
            ${avatarHtml(pet)}
            <div class="archive-pet-identity">
              <strong class="v2-pet-name archive-detail-name-badge">${window.petWorldIcon("owner", "owner-publish-paw", 16, true)}<span>${h(pet.name)}</span></strong>
              ${isArchived ? '<span class="v2-meta-pill">已归档</span>' : ""}
            </div>
          </div>
          <section class="detail-inset">
          <dl class="archive-pet-facts archive-pet-facts-detail archive-detail-fact-pills">
            ${detailFacts.map(([label, value, icon]) => `
              <div class="archive-pet-fact" data-fact="${icon}">
                <dt><span class="archive-fact-icon">${detailGlyph(icon)}</span><span>${h(label)}</span></dt>
                <dd${value === "待补充" ? ' class="is-missing"' : ""}>${[value].flat().map(tag => `<span class="archive-detail-pill">${h(tag)}</span>`).join("")}</dd>
              </div>`).join("")}
          </dl>
          ${profile.customFields.length ? `<div class="v3-detail-row">
            <div class="v3-detail-k">自定义说明（${profile.customFields.length} 项）</div>
            <div class="space-y-1 mt-1">${profile.customFields.map((f) => `<div class="text-xs text-[#3B2B21]"><strong>${h(f.label)}：</strong>${h(f.value)}</div>`).join("")}</div>
          </div>` : ""}
          <div class="v2-dual-create archive-detail-edit-actions">
            <button type="button" onclick="ownerStartPetEdit('manual')" class="v2-btn-outline">${detailGlyph("edit")}<span>手动修改</span></button>
            <button type="button" onclick="ownerStartPetEdit('ai')" class="v2-btn-solid">${detailGlyph("magic")}<span>请小栖整理</span></button>
          </div>
          </section>
          <div class="archive-detail-menu" data-testid="pet-archive-action-box">
            <button type="button" data-testid="pet-archive-toggle" class="archive-detail-menu-row" onclick="ownerToggleArchivePet('${h(pet.id)}', ${isArchived ? "false" : "true"})" ${owner.busy ? "disabled" : ""}>
              <span class="archive-detail-menu-label">${detailGlyph("archive")}<span>${isArchived ? "恢复此档案" : "归档此档案"}</span></span>
              <span class="archive-detail-menu-chevron" aria-hidden="true">${ICONS.next}</span>
            </button>
            <a class="archive-detail-menu-row" href="/api/pets/${pathId(pet.id)}/pocket/export" download>
              <span class="archive-detail-menu-label">${detailGlyph("export")}<span>导出档案与记录</span></span>
              <span class="archive-detail-menu-chevron" aria-hidden="true">${ICONS.next}</span>
            </a>
            <a class="archive-detail-menu-row" href="${keepsakeHref}">
              <span class="archive-detail-menu-label">${detailGlyph("star")}<span>${pocketInfo?.twin?.keepsakeEnabledAt ? "回到星海时光馆" : "星海时光馆"}</span></span>
              <span class="archive-detail-menu-chevron" aria-hidden="true">${ICONS.next}</span>
            </a>
          </div>
        </div>
      </div>`);
    }

    if (activeModal === "history") {
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCloseArchiveModal()">
        <div class="v3-modal-card v5-modal-scroll archive-journal-sheet" role="dialog" aria-modal="true" aria-label="${h(pet.name)}服务历史">
          <div class="v2-modal-head">
            <h3 class="v2-modal-title">${h(pet.name)}的服务历史（${petOrders.length} 次）</h3>
            <button type="button" class="v2-modal-close" onclick="ownerCloseArchiveModal()">关闭</button>
          </div>
          <div class="space-y-2">
            ${petOrders.length
              ? petOrders.map((order) => `
                <button type="button" onclick="ownerCloseArchiveModal(); ownerOpenOrder('${h(order.id)}','${order.reportsV13?.length ? "report" : "details"}')" class="v3-detail-row w-full text-left flex items-center justify-between gap-2">
                  <div>
                    <div class="text-xs font-semibold text-[#3B2B21]">${h(order.pet?.name || pet.name)} · 照护服务</div>
                    <div class="text-[11px] text-[#9A8578] mt-0.5">${h(new Date(order.createdAt).toLocaleDateString("zh-CN"))} · ${order.reportsV13?.length ? "查看报告" : "查看订单详情"}</div>
                  </div>
                  <span class="text-[11px] text-[#6d9a7a] bg-[#e9f3ec] px-2 py-0.5 rounded-full font-semibold shrink-0">已完成</span>
                </button>`).join("")
              : '<p class="text-xs text-[#9A8578] text-center py-6">这只毛孩子还没有已完成的服务记录。</p>'}
          </div>
        </div>
      </div>`);
    }

    if (activeModal === "edit-manual") {
      const draft = owner.petEditDraft?.petId === pet.id ? owner.petEditDraft : null;
      const fieldValue = (key, fallback = "") => draft && Object.prototype.hasOwnProperty.call(draft, key) ? String(draft[key] ?? "") : String(fallback ?? "");
      const input = (key, label, value, required = false) => `<label><span class="v5-lbl-row">${label} ${reqBadge(required)}</span><input aria-label="${h(label)}" name="${key}" value="${h(fieldValue(key, value))}" maxlength="${key === "name" ? 40 : key === "species" || key === "birthApprox" ? 30 : 300}" ${required ? "required" : ""}></label>`;
      const textarea = (key, label) => `<label><span class="v5-lbl-row">${label} ${reqBadge(false)}</span><textarea aria-label="${h(label)}" name="${key}" rows="2" maxlength="1000">${h(fieldValue(key, profile[key] ? profileText(profile[key]) : ""))}</textarea></label>`;
      const fromHomeCare = Boolean(owner.careEditReturn?.petId === pet.id);
      return mountModal(`<div class="v3-modal-backdrop" onclick="if(event.target===this)ownerCancelPetEdit()">
        <div class="v3-modal-card v5-modal-scroll archive-journal-sheet" role="dialog" aria-modal="true" aria-label="手动修改档案">
          <div class="v2-modal-head">
            <div>
              <h3 class="v2-modal-title">手动修改档案</h3>
              <p class="text-[11px] text-[#8B7668] mt-0.5">仅名字和种类必填，可自由新增自定义说明</p>
            </div>
            <button type="button" class="v2-modal-close" onclick="ownerCancelPetEdit()">关闭</button>
          </div>
          <form onsubmit="ownerSavePet(event)" class="v2-field-stack archive-journal-form">
            ${input("name", "名字", pet.name, true)}
            <div class="grid grid-cols-2 gap-2">${input("species", "种类", pet.species, true)}${input("birthApprox", "年龄 / 出生信息", pet.birthApprox || "")}</div>
            <div class="grid grid-cols-2 gap-2">${input("color", "毛色", profile.color || "")}${input("weight", "体重", profile.weight || "")}</div>
            ${textarea("personality", "性格")}${textarea("diet", "饮食")}
            ${textarea("taboos", "禁忌")}${textarea("healthNotes", "健康备注")}${textarea("careNotes", "照护提醒（含就医与用药）")}
            ${customRowsHtml()}
            <div class="flex gap-2 pt-2">
              <button type="submit" ${owner.busy ? "disabled" : ""} class="v2-btn-solid flex-1">保存档案</button>
              <button type="button" onclick="ownerCancelPetEdit()" class="v2-btn-outline px-4">${fromHomeCare ? "取消" : "返回"}</button>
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
        <div class="v3-modal-card v5-modal-scroll archive-journal-sheet" role="dialog" aria-modal="true" aria-label="请小栖整理档案修改">
          <div class="v2-modal-head">
            <h3 class="v2-modal-title">请小栖整理档案修改</h3>
            <button type="button" class="v2-modal-close" onclick="ownerCloseArchiveModal()">关闭</button>
          </div>
          <p class="text-xs text-[#9A8578] mb-2">只描述要改的档案信息，不要填写地址、电话或门锁密码。</p>
          <form onsubmit="ownerGeneratePetUpdate(event)" class="v2-field-stack archive-journal-form">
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

  function petCardHtml(pet) {
    const profile = displayProfile(pet.profile);
    const isArchived = Boolean(profile.ownerArchivedAt);
    const petOrders = owner.orders.filter((order) =>
      (order.pet?.id === pet.id || order.petId === pet.id) && ["COMPLETED", "ARCHIVED"].includes(order.status));
    const petId = h(pet.id);

    return `<article class="v2-pet-card archive-journal-pet${isArchived ? " is-archived" : ""}" data-testid="pet-card-${petId}"
      onclick="ownerOpenPetDetail('${petId}')">
      <div class="v2-pet-top archive-pet-portrait-row">
        ${avatarHtml(pet, true)}
        <div class="archive-pet-identity">
          <h2 class="v2-pet-name">${h(pet.name)}</h2>
          <p class="archive-pet-meta">${h([pet.species, profile.color].filter(Boolean).join(" · "))}</p>
          <p class="archive-pet-meta">${h([birthText(pet.birthApprox), profile.weight].filter(Boolean).join(" · "))}</p>
          ${isArchived ? '<span class="v2-meta-pill">已归档</span>' : ""}
          <button type="button" onclick="event.stopPropagation(); ownerOpenPetHistory('${petId}')" class="archive-pet-history" aria-label="查看服务历史">
            服务历史${petOrders.length ? ` ${petOrders.length}` : ""} ${ICONS.next}
          </button>
        </div>
        <span class="archive-pet-books" aria-hidden="true"></span>
      </div>
      ${careFacts(profile)}
      <div class="archive-pet-actions">
        <button type="button" class="archive-action" data-archive-details onclick="event.stopPropagation(); ownerOpenPetDetail('${petId}')" aria-label="查看${h(pet.name)}完整档案">轻触查看详情${ICONS.next}</button>
        ${isArchived
          ? `<button type="button" class="archive-action archive-action-accent" onclick="event.stopPropagation(); ownerToggleArchivePet('${petId}', false)">恢复档案</button>`
          : `<a href="/mobile/pocket?petId=${pathId(pet.id)}" data-archive-pocket onclick="event.stopPropagation()" class="archive-action archive-action-accent" aria-label="口袋陪伴">${window.petWorldIcon("owner", "owner-publish-paw", 20, true)}<span>口袋陪伴</span>${ICONS.next}</a>`}
      </div>
    </article>`;
  }

  renderArchivePage = function () {
    if (!listState.initialized && !listState.loading) {
      void fetchPetsPage({ reset: true });
    }
    const activePetObj = activePet();
    const activePetOrders = activePetObj
      ? owner.orders.filter((order) => (order.pet?.id === activePetObj.id || order.petId === activePetObj.id) && ["COMPLETED", "ARCHIVED"].includes(order.status))
      : [];
    const modalFallback = renderTopModal(activePetObj, activePetOrders);

    return `<div class="archive-journal" data-testid="archive-multi-view">
      ${archiveHeader()}
      <div class="v5-archive-search" role="search">
        ${ICONS.search}
        <input type="text" role="searchbox" inputmode="search" id="archive-search-input" data-testid="archive-search-input" value="${h(listState.query)}"
          aria-label="搜索档案" placeholder="搜索名字、种类或禁忌"
          oninput="if(!event.isComposing)ownerSearchArchivePets(this.value)" oncompositionend="ownerSearchArchivePets(this.value)" autocomplete="off">
        ${listState.query ? '<button type="button" onclick="ownerClearArchiveSearch()" class="archive-search-clear">清空</button>' : '<span class="archive-search-sprig" aria-hidden="true"></span>'}
      </div>
      <div class="v5-archive-subbar">
        <button type="button" data-testid="archive-tab-active" aria-pressed="${listState.status === "active"}" onclick="ownerSwitchArchiveStatus('active')" class="v5-status-pill${listState.status === "active" ? " active" : ""}">当前档案（${listState.activeCount}）</button>
        <button type="button" data-testid="archive-tab-archived" aria-pressed="${listState.status === "archived"}" onclick="ownerSwitchArchiveStatus('archived')" class="v5-status-pill${listState.status === "archived" ? " active" : ""}">已归档（${listState.archivedCount}）</button>
      </div>
      <input id="pet-avatar-file" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" onclick="event.stopPropagation()" onchange="ownerPreviewPetAvatar(event)">
      ${owner.error || listState.error ? `<div role="alert" class="scrap-card p-3 text-sm text-[#B5442E]">
        ${h(owner.error || listState.error)}
        ${listState.error ? '<button type="button" onclick="ownerReloadArchive()" class="archive-search-clear">重试</button>' : ""}
      </div>` : ""}

      <div class="space-y-2.5" id="archive-cards-stream">
        ${pendingFilter ? loadingCards : listState.items.length
          ? listState.items.map(petCardHtml).join("")
          : listState.loading
            ? loadingCards
            : listState.error ? "" : `<div class="v3-id-card archive-journal-empty">
                <div class="archive-empty-medallion" aria-hidden="true">${petIcon(null, 34)}</div>
                <p class="font-hand text-lg text-[#3B2B21]">${listState.query ? "没有找到匹配的宠物" : listState.status === "archived" ? "还没有已归档的档案" : "还没有毛孩子档案"}</p>
                <p class="text-xs text-[#7F6C5D]">${listState.query ? "换个关键词试试，或清空搜索" : listState.status === "archived" ? "归档后的档案会安全保留在这里，随时可恢复" : "可以手动填写基本资料，或跟小栖聊两句自动建档"}</p>
              </div>`}
      </div>

      ${!pendingFilter && listState.items.length ? `<div class="archive-count">
        ${listState.hasMore
          ? `<button type="button" onclick="ownerLoadMorePets()" ${listState.loading ? "disabled" : ""} class="v5-load-more-btn">${listState.loading ? "正在加载更多…" : `已展示 ${listState.items.length} / ${listState.total} 只 · 点击或下滑加载更多`}</button>`
          : `<span>已展示全部 ${listState.items.length} 只档案</span>`}
      </div>` : ""}

      ${listState.status === "active" && listState.items.length && !listState.hasMore ? `<footer class="archive-journal-foot">
        <div class="archive-vignette" aria-hidden="true"></div>
      </footer>` : ""}
      ${modalFallback}
    </div>`;
  };

  window.ownerSearchArchivePets = (value) => {
    listState.query = String(value ?? "");
    waitForFilter();
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { void fetchPetsPage({ reset: true }); }, 220);
  };
  window.ownerClearArchiveSearch = () => {
    clearTimeout(searchTimer);
    listState.query = "";
    waitForFilter();
    const input = document.getElementById("archive-search-input");
    if (input) {
      input.value = "";
      input.focus();
    }
    void fetchPetsPage({ reset: true });
  };
  window.ownerReloadArchive = () => fetchPetsPage({ reset: true });
  window.ownerArchivePetById = (id) => listState.items.find((pet) => pet.id === id);
  window.ownerUpdateArchivePet = updatePetInArchive;
  window.ownerSwitchArchiveStatus = (status) => {
    if (listState.status === status) return;
    listState.status = status === "archived" ? "archived" : "active";
    clearTimeout(searchTimer);
    waitForFilter();
    void fetchPetsPage({ reset: true });
  };
  window.ownerLoadMorePets = () => { if (listState.hasMore && !listState.loading) void fetchPetsPage({ reset: false }); };
  window.ownerOpenPetDetail = (id) => { if (id) owner.selectedPetId = id; activeModal = "detail"; renderCurrentPage(); };
  window.ownerOpenPetHistory = (id) => { if (id) owner.selectedPetId = id; activeModal = "history"; renderCurrentPage(); };
  window.ownerOpenCreatePet = () => { activeModal = "create-choice"; owner.error = ""; renderCurrentPage(); };
  window.ownerStartManualCreate = () => { customDraftRows = []; activeModal = "create"; owner.error = ""; renderCurrentPage(); };
  window.ownerStartChatCreate = () => { activeModal = ""; owner.editingPetId = ""; navigateTo("publish"); };
  window.ownerCloseArchiveModal = () => { activeModal = ""; owner.editingPetId = ""; renderCurrentPage(); };
  window.ownerCloseCreatePet = window.ownerCloseArchiveModal;

  window.ownerAddCustomRow = () => {
    if (customDraftRows.length >= 20) return;
    customDraftRows.push({ label: "", value: "" });
    renderCurrentPage();
  };
  window.ownerUpdateCustomRow = (idx, key, val) => {
    if (!customDraftRows[idx]) return;
    customDraftRows[idx][key] = String(val ?? "");
  };
  window.ownerRemoveCustomRow = (idx) => {
    customDraftRows.splice(idx, 1);
    renderCurrentPage();
  };

  function collectCustomFields() {
    return customDraftRows
      .map((row) => ({ label: String(row.label || "").trim(), value: String(row.value || "").trim() }))
      .filter((row) => row.label && row.value)
      .slice(0, 20);
  }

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
      for (const k of ["color", "weight", "diet", "personality", "taboos", "careNotes"]) if (val(k)) profile[k] = val(k);
      const customFields = collectCustomFields();
      if (customFields.length) profile.customFields = customFields;
      const res = await post("/api/pets", { name, species, birthApprox: val("birthApprox") || undefined, profile });
      if (res.pet) { owner.selectedPetId = res.pet.id; }
      customDraftRows = [];
      activeModal = "";
      listState.status = "active";
      listState.query = "";
      if (typeof showToast === "function") showToast(`已为「${name}」建立档案`);
      await fetchPetsPage({ reset: true });
    } catch (cause) {
      owner.error = cause instanceof Error ? cause.message : "创建宠物档案失败";
    } finally { owner.busy = false; renderCurrentPage(); }
  };

  window.ownerToggleArchivePet = async (petId, archived) => {
    if (!petId || owner.busy) return;
    owner.busy = true; owner.error = ""; renderCurrentPage();
    try {
      await post(`/api/pets/${pathId(petId)}/archive`, { archived: Boolean(archived) });
      activeModal = "";
      // Search results and archived rows are only a subset of the home pet picker.
      const current = listState.items.find(item => item.id === petId);
      if (archived) owner.pets = owner.pets.filter(item => item.id !== petId);
      else if (current && !owner.pets.some(item => item.id === petId)) owner.pets.push(current);
      if (!owner.pets.some(item => item.id === owner.selectedPetId)) owner.selectedPetId = owner.pets[0]?.id || "";
      if (typeof showToast === "function") showToast(archived ? "已归档，可随时在「已归档」中恢复" : "已恢复到当前档案");
      await fetchPetsPage({ reset: true });
    } catch (cause) {
      owner.error = cause instanceof Error ? cause.message : "操作失败，请重试";
    } finally { owner.busy = false; renderCurrentPage(); }
  };

  window.ownerSwitchPet = (id) => {
    owner.selectedPetId = id; activeModal = ""; owner.editingPetId = ""; owner.petAiDraft = null; owner.petAiInput = "";
    if (location.pathname === "/mobile/archive") {
      const url = new URL(location.href);
      url.searchParams.set("petId", id);
      history.replaceState(history.state, "", url.pathname + url.search);
    }
    renderCurrentPage();
  };
  window.ownerStartPetEdit = (mode, opts = {}) => {
    const pet = activePet();
    owner.editingPetId = pet?.id || "";
    owner.petEditDraft = null;
    if (!opts.fromHomeCare) owner.careEditReturn = null;
    customDraftRows = pet ? customFieldsOf(pet.profile).map((x) => ({ ...x })) : [];
    activeModal = mode === "ai" ? "edit-ai" : "edit-manual";
    if (activeModal === "edit-ai") {
      owner.careEditReturn = null;
      owner.petAiDraft = savedDraftFor(owner.editingPetId);
    }
    owner.error = "";
    renderCurrentPage();
  };
  window.ownerCancelPetEdit = () => {
    owner.error = "";
    owner.petEditDraft = null;
    if (owner.careEditReturn?.petId) {
      activeModal = "";
      owner.editingPetId = "";
      if (typeof window.ownerResumeHomeCareReturn === "function") window.ownerResumeHomeCareReturn();
      else renderCurrentPage();
      return;
    }
    activeModal = "detail";
    renderCurrentPage();
  };
  window.ownerSetPetAiInput = (value) => { owner.petAiInput = value; };
  window.ownerSavePet = async (event) => {
    event.preventDefault();
    const pet = activePet();
    if (!pet || owner.busy) return;
    const form = new FormData(event.currentTarget);
    const value = (key) => String(form.get(key) || "").trim();
    const draft = {
      petId: pet.id,
      name: value("name"),
      species: value("species"),
      birthApprox: value("birthApprox"),
      color: value("color"),
      weight: value("weight"),
      personality: value("personality"),
      diet: value("diet"),
      taboos: value("taboos"),
      healthNotes: value("healthNotes"),
      careNotes: value("careNotes"),
    };
    owner.petEditDraft = draft;
    if (!draft.name || !draft.species) { owner.error = "名字和种类不能为空"; renderCurrentPage(); return; }
    const profile = { ...record(pet.profile) };
    for (const key of ["color", "weight", "personality", "diet", "taboos", "healthNotes", "careNotes"]) profile[key] = draft[key];
    for (const [canonical, legacy] of Object.entries({ coatColor: "color", temperament: "personality", dietaryTaboo: "taboos", careReminders: "careNotes" })) profile[canonical] = draft[legacy];
    profile.customFields = collectCustomFields();
    owner.busy = true;
    renderCurrentPage();
    try {
      const result = await api(`/api/pets/${pathId(pet.id)}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: draft.name, species: draft.species, birthApprox: draft.birthApprox, profile }),
      });
      updatePetInArchive(result.pet);
      const oIdx = owner.pets.findIndex((item) => item.id === pet.id);
      if (oIdx >= 0) owner.pets[oIdx] = result.pet;
      owner.editingPetId = "";
      owner.petEditDraft = null;
      owner.error = "";
      if (typeof showToast === "function") showToast("档案已保存");
      if (owner.careEditReturn?.petId === pet.id) {
        activeModal = "";
        if (typeof window.ownerResumeHomeCareReturn === "function") window.ownerResumeHomeCareReturn();
        else renderCurrentPage();
      } else {
        activeModal = "detail";
        renderCurrentPage();
      }
    } catch (cause) {
      owner.error = cause instanceof Error ? cause.message : "保存档案失败";
      activeModal = "edit-manual";
      renderCurrentPage();
    } finally { owner.busy = false; renderCurrentPage(); }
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
      await fetchPetsPage({ reset: true });
    } catch (cause) { owner.error = cause instanceof Error ? cause.message : "确认更新失败"; renderCurrentPage(); }
    finally { owner.busy = false; renderCurrentPage(); }
  };

  document.addEventListener("DOMContentLoaded", () => {
    const main = document.getElementById("main-content");
    if (main) {
      main.addEventListener("scroll", () => {
        if (appState.currentPage !== "archive" || !listState.hasMore || listState.loading) return;
        if (main.scrollTop + main.clientHeight >= main.scrollHeight - 140) {
          void fetchPetsPage({ reset: false });
        }
      }, { passive: true });
    }
  });

  window.petWorldArchiveReady = true;
})();
