/* 宠托师手账：只展示真实领域接口返回的资料、订单和核验结果。 */
(function () {
  'use strict';
  let initialOrderId = new URLSearchParams(window.location.search).get('orderId') || '';
  const SERVICE_TYPE_OPTIONS = [
    { id: 'PET_HOME_VISIT', label: '上门喂养照护' },
    { id: 'PET_GROOMING', label: '洗护美容' },
    { id: 'DOG_WALKING', label: '遛狗' },
  ];
  const state = {
    overview: null, order: null, selectedId: '', view: 'list', loading: false, detailLoading: false, busy: false, error: '',
    reportId: '', reportName: '', report: null, location: null, camera: null, cameraStream: null, busyText: '',
    experienceDocs: [],
    draft: null,
    editingApplication: false,
    viewingMaterials: false,
    accordionOpen: 0,
    agreedTerms: false,
    fieldErrors: {},
    areaPick: { country: '中国', province: '北京市', city: '北京市', district: '海淀区', town: '', village: '' },
  };
  function fieldCls(key, base) {
    const cls = base || 'field mt-1';
    return state.fieldErrors && state.fieldErrors[key] ? `${cls} field-error` : cls;
  }
  function fieldHint(key) {
    const msg = state.fieldErrors && state.fieldErrors[key];
    return msg ? `<p class="field-error-hint" data-field-error="${esc(key)}">${esc(msg)}</p>` : '';
  }
  function failFields(errors, accordion) {
    state.fieldErrors = errors || {};
    const keys = Object.keys(state.fieldErrors);
    state.accordionOpen = accordion;
    state.error = keys.length
      ? `请处理标红项：${keys.map((key) => state.fieldErrors[key]).join('；')}`
      : '请按提示补齐资料后再提交。';
    rerender();
    requestAnimationFrame(() => {
      const el = document.querySelector('[data-field-error]') || document.querySelector('.field-error, .field-error-wrap');
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }
  function clearFieldErrors() { state.fieldErrors = {}; }
  function reportDate(value) { return value ? new Date(value).toISOString().slice(0, 10) : ''; }
  function needsApplicationForm() {
    const p = state.overview && state.overview.profile;
    return !p || p.status !== 'approved' || !p.isListed;
  }
  /** First-time fill opens editor; later statuses stay readonly until 修改资料. */
  function isFirstApplicationFill() {
    const app = state.overview && state.overview.application;
    const p = state.overview && state.overview.profile;
    if (app) return false;
    if (!p) return true;
    return !p.districts?.length || p.priceText === '待完善';
  }
  function isEditingApplication() {
    return state.editingApplication || isFirstApplicationFill();
  }
  function priceTipsHtml() {
    return `<div class="rounded-xl border border-[#E7D3B8] bg-[#FFF8EE] px-3 py-2.5 space-y-1.5" data-testid="sitter-price-tips">
      <p class="text-[15px] font-bold text-[#3B2B21]">参考报价（合理区间）</p>
      <p class="text-sm text-[#9A8578]">上门喂养 / 洗护 / 遛狗，按路程浮动；自填一档即可，勿虚高。</p>
      <ul class="text-sm text-[#5A4638] space-y-0.5 list-disc pl-4">
        <li>约 3 公里内：45～80 元</li>
        <li>约 5 公里内：60～100 元</li>
        <li>约 9 公里内：80～130 元</li>
      </ul>
    </div>`;
  }
  function ensureDraft() {
    if (state.draft) return state.draft;
    const app = state.overview && state.overview.application;
    const p = state.overview && state.overview.profile;
    const districts = (app && app.districts && app.districts.length ? app.districts : p && p.districts && p.districts.length ? p.districts : []).slice();
    const pricing = Array.isArray(app && app.tierPricing) ? app.tierPricing : [];
    const first = pricing[0];
    const radiusKm = app && app.serviceRadiusM
      ? String(app.serviceRadiusM / 1000)
      : (p && p.serviceRadiusM ? String(p.serviceRadiusM / 1000) : (first && Number.isInteger(first.maxDistanceM) ? String(first.maxDistanceM / 1000) : '5'));
    const priceYuan = first && Number.isInteger(first.priceCents) ? String(first.priceCents / 100) : '';
    const types = (app && app.serviceTypes && app.serviceTypes.length ? app.serviceTypes : p && p.serviceTypes && p.serviceTypes.length ? p.serviceTypes : ['PET_HOME_VISIT', 'PET_GROOMING', 'DOG_WALKING']).slice();
    state.draft = {
      districts,
      species: (app && app.species && app.species.length ? app.species : p && p.species && p.species.length ? p.species : ['猫', '狗']).join('、'),
      radius: radiusKm,
      price: priceYuan,
      bio: (app && app.bio) || (p && p.bio) || '',
      businessName: (p && p.businessName) || '',
      serviceTypes: types,
      issued: reportDate(app && app.healthReportIssuedAt),
      expires: reportDate(app && app.healthReportExpiresAt),
      districtCustom: '',
    };
    if (app && app.originLatitude != null && app.originLongitude != null && !state.location) {
      state.location = { latitude: app.originLatitude, longitude: app.originLongitude, accuracyM: null };
    } else if (p && p.latitude != null && p.longitude != null && !state.location) {
      state.location = { latitude: p.latitude, longitude: p.longitude, accuracyM: null };
    }
    return state.draft;
  }
  function syncDraftFromDom() {
    const draft = ensureDraft();
    const read = (id) => document.getElementById(id);
    const species = read('sitter-species');
    const radius = read('sitter-price-km');
    const price = read('sitter-price-yuan');
    const bio = read('sitter-bio');
    const businessName = read('sitter-business-name');
    const issued = read('sitter-report-issued');
    const expires = read('sitter-report-expires');
    const agree = read('sitter-agree-terms');
    if (species) draft.species = species.value;
    if (radius) draft.radius = radius.value;
    if (price) draft.price = price.value;
    if (bio) draft.bio = bio.value;
    if (businessName) draft.businessName = businessName.value;
    if (issued) draft.issued = issued.value;
    if (expires) draft.expires = expires.value;
    if (agree) state.agreedTerms = agree.checked;
    const checkedTypes = Array.from(document.querySelectorAll('[data-sitter-service-type]:checked')).map((el) => el.value);
    if (document.querySelector('[data-sitter-service-type]')) draft.serviceTypes = checkedTypes;
    const country = read('sitter-area-country');
    const province = read('sitter-area-province');
    const city = read('sitter-area-city');
    const district = read('sitter-area-district');
    const districtText = read('sitter-area-district-text');
    const town = read('sitter-area-town');
    const village = read('sitter-area-village');
    if (country) state.areaPick.country = country.value;
    if (province) state.areaPick.province = province.value;
    if (city) state.areaPick.city = city.value;
    if (district) {
      state.areaPick.district = district.value;
      if (district.value !== '__custom__') draft.districtCustom = '';
    }
    if (districtText) {
      draft.districtCustom = districtText.value.trim();
      if (!district) state.areaPick.district = draft.districtCustom || '';
    }
    if (town) state.areaPick.town = town.value.trim();
    if (village) state.areaPick.village = village.value.trim();
  }
  const statusText = { pending: '资料人工审核中', needs_more_info: '请补充资料', rejected: '审核未通过', approved: '资料审核通过', PROVIDER_PENDING: '待接单', CONFIRMED: '已接单', IN_PROGRESS: '服务中', SUBMITTED: '已签退', ACCEPTANCE_PENDING: '待主人验收', COMPLETED: '已完成', ARCHIVED: '已归档' };
  const taskText = { SELF_REPORTED: '等待提交', EVIDENCE_SUPPORTED: '证据与任务要求相符', INSUFFICIENT: '证据不足', INCONSISTENT: '与约定不一致，待确认', HUMAN_REVIEW: '等待人工复核', HUMAN_CONFIRMED: '人工已确认' };
  const locationText = { LOCATION_PLAUSIBLE: '定位显示在约定区域附近', LOCATION_UNVERIFIED: '定位未验证，等待人工确认', LOCATION_FLAGGED: '定位偏离约定区域，等待人工确认', PENDING: '未提交' };
  const accepted = new Set(['CONFIRMED', 'IN_PROGRESS', 'SUBMITTED', 'ACCEPTANCE_PENDING', 'COMPLETED', 'ARCHIVED']);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const money = cents => Number.isInteger(cents) ? `¥${(cents / 100).toFixed(2)}` : '待报价';
  const key = () => crypto.randomUUID();
  const date = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '待定';
  const toast = value => { if (typeof showToast === 'function') showToast(value); };
  const rerender = () => { if (typeof appState !== 'undefined' && appState.role === 'sitter' && typeof renderCurrentPage === 'function') renderCurrentPage(); };
  const sticker = (title, detail, action) => `<div class="scrap-card p-5 text-center"><p class="font-hand text-lg text-[#3B2B21]">${esc(title)}</p><p class="text-[15px] text-[#9A8578] mt-2">${esc(detail)}</p>${action || ''}</div>`;
  const errorNotice = () => state.error ? `<div role="alert" class="scrap-card p-3 border border-[#E8674A] text-[15px] text-[#A3402D]">${esc(state.error)} <button class="pw-btn pw-btn-primary pw-btn-sm ml-2" onclick="PetWorldSitter.retry()">重试</button></div>` : '';
  const notice = () => `${state.busy && state.busyText ? `<div role="status" class="scrap-card p-3 border border-[#8FBEDF] text-[15px] text-[#3B6F94]">⏳ ${esc(state.busyText)}</div>` : ''}${errorNotice()}`;
  const demoOn = () => Boolean(state.overview && state.overview.features && state.overview.features.demoUpload);
  const V = () => window.PetWorldVerification;
  async function request(url, options) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...(options || {}) });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(body && body.error && body.error.message || `请求未完成（${response.status}）`);
      error.status = response.status;
      throw error;
    }
    return body && body.data;
  }
  async function refreshOverview(force) {
    if (state.loading || (state.overview && !force)) return;
    // 已有数据时原地刷新，不切到“正在加载”页面
    const quiet = Boolean(state.overview);
    if (!quiet) { state.loading = true; state.error = ''; rerender(); } else state.error = '';
    try {
      state.overview = await request('/api/sitter/overview');
      if (!state.reportId) state.reportId = state.overview.application && state.overview.application.healthReportMediaId || '';
      if (initialOrderId && state.overview?.profile?.status === 'approved' && state.overview?.profile?.isListed) {
        const target = initialOrderId;
        initialOrderId = '';
        state.view = 'detail';
        void refreshOrder(target);
      }
    } catch (error) {
      state.error = error.status === 401 ? '请先登录，再打开宠托师工作台。' : error.message;
    } finally { state.loading = false; rerender(); }
  }
  function ensureOverview() { if (!state.overview && !state.loading && !state.error) void refreshOverview(true); }
  async function refreshOrder(id) {
    if (!id) return;
    // 同一订单已经在页面上时原地刷新（不显示“正在读取任务线”）
    const quiet = Boolean(state.order && state.order.id === id);
    state.selectedId = id; state.error = '';
    if (!quiet) { state.detailLoading = true; rerender(); }
    try { state.order = (await request(`/api/orders/${encodeURIComponent(id)}`)).order; }
    catch (error) { if (!quiet) state.order = null; state.error = error.message; }
    finally { state.detailLoading = false; rerender(); }
  }
  async function perform(action, success, busyText) {
    if (state.busy) return;
    state.busy = true; state.busyText = busyText || ''; state.error = ''; rerender();
    try {
      const result = await action();
      await refreshOverview(true);
      if (state.selectedId) await refreshOrder(state.selectedId);
      const message = typeof success === 'function' ? success(result) : success;
      if (message) toast(message);
    } catch (error) { state.error = error.message || '操作没有完成'; rerender(); }
    finally { state.busy = false; state.busyText = ''; rerender(); }
  }
  function jsonPost(url, body) { return request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
  function areaCascadeHtml() {
    const D = window.PetWorldDistricts;
    const pick = state.areaPick;
    const draft = ensureDraft();
    if (!D || !D.loaded) {
      return `<p class="text-sm text-[#9A8578]">地区数据加载中…</p>`;
    }
    const china = pick.country === '中国';
    const hasDistricts = china && D.hasDistrictList(pick.province, pick.city);
    // Align with owner address form: catalog cities -> district select; else free-text district.
    const districtTextValue = draft.districtCustom
      || (pick.district && pick.district !== '__custom__' && pick.district !== pick.city ? pick.district : '');
    const districtField = !china
      ? `<label class="text-sm font-bold">州 / 城市 / 区（可选）<input id="sitter-area-district-text" class="field mt-1" value="${esc(districtTextValue || pick.district || '')}" placeholder="区/街区（可选）" oninput="PetWorldSitter.syncDraft()"></label>`
      : hasDistricts
        ? `<label class="text-sm font-bold">区 / 县<select id="sitter-area-district" class="field mt-1" onchange="PetWorldSitter.areaChanged('district')">${D.districtOptions(pick.province, pick.city, pick.district)}</select></label>`
        : `<label class="text-sm font-bold">区 / 县（可选，与主人地址一致）<input id="sitter-area-district-text" class="field mt-1" value="${esc(districtTextValue)}" placeholder="区/县（可选，不填则按城市）" oninput="PetWorldSitter.syncDraft()"></label>`;
    return `<div class="space-y-1.5" data-testid="sitter-area-cascade">
      <label class="text-sm font-bold">国家 / 地区<select id="sitter-area-country" class="field mt-1" onchange="PetWorldSitter.areaChanged('country')">${D.countryOptions(pick.country)}</select></label>
      ${china ? `<label class="text-sm font-bold">省 / 直辖市<select id="sitter-area-province" class="field mt-1" onchange="PetWorldSitter.areaChanged('province')">${D.provinceOptions(pick.province)}</select></label>
      <label class="text-sm font-bold">市<select id="sitter-area-city" class="field mt-1" onchange="PetWorldSitter.areaChanged('city')">${D.cityOptions(pick.province, pick.city)}</select></label>
      ${districtField}
      <div class="grid grid-cols-2 gap-1.5"><label class="text-sm font-bold">镇（选填）<input id="sitter-area-town" class="field mt-1" value="${esc(pick.town)}" placeholder="例如 某某镇"></label><label class="text-sm font-bold">乡（选填）<input id="sitter-area-village" class="field mt-1" value="${esc(pick.village)}" placeholder="例如 某某乡"></label></div>` : districtField}
      <div class="flex flex-wrap gap-1.5 pt-1">
        <button type="button" class="pw-btn pw-btn-blue pw-btn-sm" onclick="PetWorldSitter.addArea()">添加所选区域</button>
        <button type="button" class="pw-btn pw-btn-ghost pw-btn-sm" onclick="PetWorldSitter.addSpecialArea('全国')">全国</button>
        <button type="button" class="pw-btn pw-btn-ghost pw-btn-sm" onclick="PetWorldSitter.addSpecialArea('全球')">全球</button>
      </div>
    </div>`;
  }
  function optionFallback(selected) {
    const value = selected || '';
    return `<option value="${esc(value)}" selected>${esc(value || '请选择或在下方细化')}</option><option value="__custom__">其他（手填）</option>`;
  }
  function areaChipsHtml(districts) {
    const wrapCls = state.fieldErrors && state.fieldErrors.districts ? 'field-error-wrap rounded-xl border border-dashed p-2' : '';
    const empty = !districts.length
      ? `<p class="text-sm text-[#9A8578]">尚未添加服务区域：选好转省市区后点「添加所选区域」（或点全国）。</p>`
      : '';
    const chips = districts.length
      ? `<div class="flex flex-wrap gap-1.5" data-testid="sitter-area-chips">${districts.map((name, index) =>
        `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FDEBDA] border border-[#9A8578]/30 text-sm">${esc(name)}<button type="button" class="text-[#B5442E]" aria-label="移除 ${esc(name)}" onclick="PetWorldSitter.removeArea(${index})">×</button></span>`
      ).join('')}</div>`
      : '';
    return `<div class="${wrapCls}" data-field="districts">${empty}${chips}${fieldHint('districts')}</div>`;
  }
  function experienceDocsHtml() {
    const docs = state.experienceDocs || [];
    return `<div class="border border-dashed border-[#8FBEDF]/65 rounded-xl px-3 py-2 mt-2">
      <p class="text-[15px] font-bold">经验附件（可选，可多选）</p>
      <p class="text-sm text-[#9A8578]">照护记录、证书或证明（JPG / PNG / PDF），一次可选多个，最多 8 个。</p>
      <input id="sitter-experience-file" type="file" accept="image/jpeg,image/png,application/pdf" class="hidden" multiple onchange="PetWorldSitter.uploadExperience(this)">
      <button type="button" onclick="document.getElementById('sitter-experience-file').click()" class="pw-btn pw-btn-blue mt-1" ${docs.length >= 8 || state.busy ? 'disabled' : ''}>选择多个附件上传</button>
      <p id="sitter-experience-status" class="text-sm text-[#9A8578] mt-1">${docs.length ? `已上传 ${docs.length} / 8 个附件` : '尚未上传经验附件'}</p>
      ${docs.length ? `<ul class="text-sm text-[#5A4638] mt-1 space-y-0.5">${docs.map((doc, index) =>
        `<li class="flex items-center justify-between gap-2"><span class="truncate">${esc(doc.name)}</span><button type="button" class="text-[#B5442E]" onclick="PetWorldSitter.removeExperience(${index})">移除</button></li>`
      ).join('')}</ul>` : ''}
    </div>`;
  }
  function backToOwnerBar() {
    return `<div class="px-1"><button type="button" onclick="toggleRole()" class="text-base text-[#5C87A8] bg-[rgba(143,190,223,.22)] px-2.5 py-1 rounded-full border border-[#8FBEDF]/45" data-testid="sitter-back-owner">← 返回主人</button></div>`;
  }
  function accordionSection(index, title, note, body) {
    const open = state.accordionOpen === index;
    return `<div class="scrap-card sitter-accordion" data-accordion="${index}">
      <button type="button" class="w-full flex items-center justify-between gap-2 px-3.5 py-3 text-left" onclick="PetWorldSitter.toggleAccordion(${index})">
        <span class="font-hand text-base text-[#3B2B21]">${index + 1}. ${esc(title)}</span>
        <span class="text-sm text-[#9A8578]">${open ? '收起 ▴' : '展开 ▾'}</span>
      </button>
      ${open ? `<div class="px-3.5 pb-3.5 space-y-2 border-t border-[#E7D3B8]/70 pt-2.5">${note ? `<p class="text-sm text-[#9A8578]">${note}</p>` : ''}${body}</div>` : ''}
    </div>`;
  }
  function applicationSummary() {
    const app = state.overview && state.overview.application;
    const p = state.overview && state.overview.profile;
    const draft = ensureDraft();
    const status = app ? (statusText[app.status] || app.status) : (p ? (statusText[p.status] || p.status) : '尚未提交资料');
    const types = (draft.serviceTypes || []).map((id) => (SERVICE_TYPE_OPTIONS.find((item) => item.id === id) || {}).label || id).join('、') || '未选';
    return `${notice()}<div class="space-y-3.5 pt-1" data-sitter-application-form="1">${backToOwnerBar()}<header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">宠托师资料</h1><p class="text-base text-[#9A8578]">${esc(status)}${app ? ` · 第 ${esc(app.version)} 版` : ''}</p></header>
${app && app.reviewReason ? sticker('审核意见', app.reviewReason) : sticker(status, app && app.status === 'pending' ? '已提交，等待管理员逐项人工核对。' : (p && p.status === 'approved' && p.isListed ? '可接单；改需审字段须再提交审核。' : '资料摘要如下，点「修改资料」后再编辑。'))}
<div class="role-card p-4 space-y-2 text-[15px] text-[#5A4638]">
  <p><span class="font-bold text-[#3B2B21]">对外服务名</span> ${esc(draft.businessName || '未填')} · <span class="text-sm text-[#9A8578]">免审</span></p>
  <p><span class="font-bold text-[#3B2B21]">服务类型</span> ${esc(types)} · <span class="text-sm text-[#9A8578]">需审</span></p>
  <p><span class="font-bold text-[#3B2B21]">服务区域</span> ${esc((draft.districts || []).join('、') || '未填')} · <span class="text-sm text-[#9A8578]">需审</span></p>
  <p><span class="font-bold text-[#3B2B21]">适用宠物</span> ${esc(draft.species || '未填')} · <span class="text-sm text-[#9A8578]">免审</span></p>
  <p><span class="font-bold text-[#3B2B21]">报价</span> ${esc(draft.price ? `${draft.radius || '?'} 公里内 ¥${draft.price}` : (p && p.priceText) || '未填')} · <span class="text-sm text-[#9A8578]">需审</span></p>
  <p><span class="font-bold text-[#3B2B21]">经验</span> ${esc((draft.bio || '').slice(0, 80) || '未填')}${(draft.bio || '').length > 80 ? '…' : ''} · <span class="text-sm text-[#9A8578]">免审</span></p>
  <p><span class="font-bold text-[#3B2B21]">体检</span> ${esc(state.reportId || (app && app.healthReportMediaId) ? `已上传${draft.issued ? ` · ${draft.issued} 至 ${draft.expires || '?'}` : ''}` : '未上传')} · <span class="text-sm text-[#9A8578]">需审</span></p>
</div>
<div class="flex flex-col gap-2">
  <button type="button" onclick="PetWorldSitter.startEditApplication()" class="coral-sticker-btn w-full py-2.5 rounded-xl font-hand text-lg">修改资料</button>
  <button type="button" onclick="PetWorldSitter.retry()" class="w-full py-2.5 rounded-xl border-2 border-dashed border-[#8FBEDF] text-[#5C87A8] bg-[#FFFDF9] font-hand text-base">刷新状态</button>
  <button type="button" onclick="PetWorldSitter.cancelEditApplication()" class="w-full py-2 rounded-xl border border-dashed border-[#9A8578]/40 text-[#5C87A8] text-sm">返回我的</button>
</div></div>`;
  }
  function applicationEditor() {
    const app = state.overview && state.overview.application;
    const draft = ensureDraft();
    const status = app ? (statusText[app.status] || app.status) : '尚未提交资料';
    const phone = (state.overview && state.overview.user && state.overview.user.phone) || '未绑定';
    const typeChecks = SERVICE_TYPE_OPTIONS.map((item) =>
      `<label class="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" data-sitter-service-type value="${item.id}" ${draft.serviceTypes.includes(item.id) ? 'checked' : ''} onchange="PetWorldSitter.syncDraft()"> ${item.label}</label>`
    ).join('');
    const basic = `
      <p class="text-[15px] text-[#5A4638]">账号昵称（只读）：${esc(state.overview.user.displayName)}</p>
      <p class="text-[15px] text-[#5A4638]">手机（只读）：${esc(phone)}</p>
      <label class="block text-[15px] font-bold">对外服务名 <span class="text-sm font-normal text-[#9A8578]">免审</span>
        <input id="sitter-business-name" class="${fieldCls('businessName')}" maxlength="80" value="${esc(draft.businessName)}" placeholder="例如 阿浪的上门照护" oninput="PetWorldSitter.syncDraft()">
        ${fieldHint('businessName')}
      </label>
      <div class="${state.fieldErrors && state.fieldErrors.serviceTypes ? 'field-error-wrap rounded-xl p-2' : ''}" data-field="serviceTypes">
        <p class="text-[15px] font-bold mb-1">服务类型 <span class="text-sm font-normal text-[#9A8578]">需审</span></p>
        <div class="flex flex-wrap gap-2">${typeChecks}</div>
        <p class="text-sm text-[#9A8578] mt-1">暂不含寄养</p>
        ${fieldHint('serviceTypes')}
      </div>`;
    const scope = `
      ${areaCascadeHtml()}
      ${areaChipsHtml(draft.districts)}
      <p class="text-sm text-[#9A8578]">服务区域 · 需审（选好转省市区后须点「添加所选区域」）</p>
      <label class="block text-[15px] font-bold">适用宠物（顿号分隔） <span class="text-sm font-normal text-[#9A8578]">免审</span>
        <input id="sitter-species" class="${fieldCls('species')}" value="${esc(draft.species)}" placeholder="例如 猫、狗" oninput="PetWorldSitter.syncDraft()">
        ${fieldHint('species')}
      </label>
      <div class="${state.fieldErrors && state.fieldErrors.origin ? 'field-error-wrap rounded-xl p-2' : ''}" data-field="origin">
        <p class="text-[15px] font-bold">出发点 <span class="text-sm font-normal text-[#9A8578]">需审</span></p>
        <div class="sitter-origin-actions flex flex-wrap gap-1.5" data-testid="sitter-origin-actions">
          <button type="button" onclick="event.stopPropagation(); PetWorldSitter.getOrigin()" class="pw-btn pw-btn-blue">获取当前定位</button>
          <button type="button" onclick="event.stopPropagation(); PetWorldSitter.useAreaOrigin()" class="pw-btn pw-btn-ghost" data-testid="area-origin">使用所选区域中心</button>
          ${demoOn() ? '<button type="button" onclick="event.stopPropagation(); PetWorldSitter.useDemoOrigin()" class="pw-btn pw-btn-ghost" data-testid="demo-origin">使用演示出发点</button>' : ''}
        </div>
        <p id="sitter-origin" class="${fieldCls('origin')}">${esc(originLabel())}</p>
        ${fieldHint('origin')}
        ${originResult()}${state.originNote ? `<p class="text-[15px] text-[#B5442E] leading-relaxed" data-testid="origin-note">${esc(state.originNote)}</p>` : ''}
      </div>`;
    const pricing = `${priceTipsHtml()}
      <label class="block text-[15px] font-bold">服务报价（自填一档） <span class="text-sm font-normal text-[#9A8578]">需审</span></label>
      <div class="grid grid-cols-2 gap-1.5">
        <label class="text-sm font-bold">服务公里<input id="sitter-price-km" type="number" min="0.5" max="20" step="0.5" class="${fieldCls('radius')}" value="${esc(draft.radius)}" placeholder="例如 5" oninput="PetWorldSitter.syncDraft()">${fieldHint('radius')}</label>
        <label class="text-sm font-bold">报价（元）<input id="sitter-price-yuan" type="number" min="0" step="0.01" class="${fieldCls('price')}" value="${esc(draft.price)}" placeholder="参考区间内自填" oninput="PetWorldSitter.syncDraft()">${fieldHint('price')}</label>
      </div>`;
    const materials = `
      <label class="block text-[15px] font-bold">经验说明 <span class="text-sm font-normal text-[#9A8578]">免审</span>
        <textarea id="sitter-bio" class="${fieldCls('bio')}" rows="3" maxlength="2000" placeholder="说说上门照护经验" oninput="PetWorldSitter.syncDraft()">${esc(draft.bio)}</textarea>
        ${fieldHint('bio')}
      </label>
      ${experienceDocsHtml()}
      <div class="border border-dashed ${state.fieldErrors && (state.fieldErrors.report || state.fieldErrors.issued || state.fieldErrors.expires) ? 'border-[#E8674A] field-error-wrap' : 'border-[#8FBEDF]/65'} rounded-xl px-3 py-2" data-field="report">
        <p class="text-[15px] font-bold">健康体检报告 <span class="text-sm font-normal text-[#9A8578]">需审</span></p>
        <input id="sitter-report-file" type="file" accept="image/jpeg,image/png,application/pdf" class="hidden" onchange="PetWorldSitter.uploadReport(this)">
        <button type="button" onclick="document.getElementById('sitter-report-file').click()" class="pw-btn pw-btn-blue">选择并上传 JPG、PNG 或 PDF</button>
        <p id="sitter-report-status" class="text-sm text-[#9A8578]">${esc(state.reportName || (state.reportId ? '报告已上传' : '尚未上传'))}</p>
        ${fieldHint('report')}
        <div class="grid grid-cols-2 gap-2 mt-2">
          <label class="text-sm">出具日期<input id="sitter-report-issued" type="date" class="${fieldCls('issued')}" value="${esc(draft.issued)}" oninput="PetWorldSitter.syncDraft()">${fieldHint('issued')}</label>
          <label class="text-sm">到期日期<input id="sitter-report-expires" type="date" class="${fieldCls('expires')}" value="${esc(draft.expires)}" oninput="PetWorldSitter.syncDraft()">${fieldHint('expires')}</label>
        </div>
      </div>`;
    const confirm = `
      <label class="flex items-start gap-2 text-[15px] text-[#5A4638] ${state.fieldErrors && state.fieldErrors.agree ? 'field-error-wrap rounded-xl p-2' : ''}" data-field="agree">
        <input id="sitter-agree-terms" type="checkbox" class="mt-1" ${state.agreedTerms ? 'checked' : ''} onchange="PetWorldSitter.syncDraft()">
        <span>我确认以上需审资料真实，并同意平台服务条款与资料人工审核规则。</span>
      </label>
      ${fieldHint('agree')}
      <div class="grid grid-cols-2 gap-2 pt-1">
        <button type="button" onclick="PetWorldSitter.saveFreeProfile()" ${state.busy ? 'disabled' : ''} class="pw-btn pw-btn-blue w-full py-2.5 font-hand text-base">${state.busy ? '保存中' : '保存（免审）'}</button>
        <button type="button" onclick="PetWorldSitter.submitApplication()" ${state.busy ? 'disabled' : ''} class="coral-sticker-btn w-full py-2.5 rounded-xl font-hand text-base">${state.busy ? '提交中' : '提交审核'}</button>
      </div>
      <p class="text-sm text-[#9A8578] text-center">保存只写免审项，不进审核队列；提交审核会校验需审必填，已通过者将暂时下架直至再通过。</p>
      <button type="button" onclick="PetWorldSitter.cancelEditApplication()" class="w-full py-2 rounded-xl border border-dashed border-[#9A8578]/40 text-[#5C87A8] text-sm">${isFirstApplicationFill() ? '返回我的' : '取消修改，返回摘要'}</button>`;
    return `${notice()}<div class="space-y-3 pt-1" data-sitter-application-form="1">${backToOwnerBar()}<header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">完善宠托师信息</h1><p class="text-base text-[#9A8578]">${esc(status)} · 分段填写，可随时切换</p></header>
${app && app.reviewReason ? sticker('请按意见补充', app.reviewReason) : ''}
${accordionSection(0, '基本信息', '对外名免审；服务类型需审', basic)}
${accordionSection(1, '服务范围', '区域与出发点需审；适用宠物免审', scope)}
${accordionSection(2, '服务报价', '报价档需审', pricing)}
${accordionSection(3, '经验与材料', '说明与经验附件免审；体检需审', materials)}
${accordionSection(4, '确认', '勾选条款后可保存或提交', confirm)}
</div>`;
  }
  function applicationForm() {
    return isEditingApplication() ? applicationEditor() : applicationSummary();
  }
  function orderCard(row) {
    return `<button onclick="PetWorldSitter.openOrder('${esc(row.id)}')" class="scrap-card p-3.5 w-full text-left active:scale-[0.99] transition-transform"><div class="flex items-start justify-between gap-2"><div><h3 class="font-hand text-lg text-[#3B2B21]">上门照护 · ${esc(row.pet && row.pet.name || '宠物')}</h3><p class="text-[10.5px] text-[#9A8578] mt-1">${esc(date(row.updatedAt))} · ${esc(row.district || '区域待确认')} · ${esc(statusText[row.status] || row.status)}</p></div><span class="font-hand text-lg text-[#E8674A]">${esc(money(row.priceCents))}</span></div></button>`;
  }
  function tasksList() {
    const data = state.overview;
    if (!data) return '';
    const p = data.profile;
    const orders = data.orders || [];
    const pending = [...(data.recommended || []), ...orders.filter(o => o.status === 'PROVIDER_PENDING')];
    const active = orders.filter(o => ['CONFIRMED', 'IN_PROGRESS', 'SUBMITTED', 'ACCEPTANCE_PENDING'].includes(o.status));
    const history = orders.filter(o => ['COMPLETED', 'ARCHIVED'].includes(o.status));
    if (needsApplicationForm()) {
      return `${notice()}<div class="space-y-3.5 pt-1" data-testid="sitter-order-tasks">${backToOwnerBar()}
<header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">订单任务</h1><p class="text-base text-[#9A8578]">接单与做过的订单都在这里</p></header>
${sticker('暂还不能接单', '请先在「我的」完善宠托师信息，通过审核后再来看订单。', '<button type="button" onclick="navigateTo(\'sitterProfile\')" class="coral-sticker-btn mt-3 px-4 py-2 rounded-xl">去完善宠托师信息 →</button>')}
${history.length ? `<h2 class="font-hand text-base">已完成 · ${history.length}</h2>${history.map(orderCard).join('')}` : ''}
</div>`;
    }
    return `${notice()}<div class="space-y-3.5 pt-1" data-testid="sitter-order-tasks">${backToOwnerBar()}
<header class="flex items-center justify-between px-1"><div><h1 class="font-hand text-xl text-[#3B2B21]">订单任务</h1><p class="text-base text-[#9A8578]">待接、进行中与已完成订单</p></div><span class="postmark-stamp w-11 h-11 text-[15px] font-bold"><span>人工</span><span>通过</span></span></header>
<div class="role-card p-3 flex items-center justify-between"><div><p class="text-base font-bold text-[#3B2B21]">${esc(p.businessName || data.user.displayName)}</p><p class="text-sm text-[#5C87A8]">${esc(p.districts.join('、'))}</p></div><span class="text-sm text-[#5C87A8]">资料审核通过</span></div>
<h2 class="font-hand text-base">待接单 · ${pending.length}</h2>${pending.length ? pending.map(orderCard).join('') : sticker('暂无可接订单', '有符合服务范围且待你接单的订单时，会出现在这里。')}
<h2 class="font-hand text-base">进行中 · ${active.length}</h2>${active.length ? active.map(orderCard).join('') : sticker('暂无进行中订单', '接受订单后可在任务线逐项提交证据。')}
<h2 class="font-hand text-base">已完成 · ${history.length}</h2>${history.length ? history.map(orderCard).join('') : '<p class="text-[15px] text-[#9A8578]">还没有已完成订单。</p>'}
</div>`;
  }
  /** 多只宠物的订单：任务按宠物分组，组头写“第 n 只 · 名字”；单只宠物不出现组头 */
  function groupHead(tasks, index) {
    const name = tasks[index].subjectName;
    if (!name || (index > 0 && tasks[index - 1].subjectName === name)) return '';
    const order = [...new Set(tasks.map(item => item.subjectName).filter(Boolean))].indexOf(name) + 1;
    return `<p class="text-base font-bold text-[#5C87A8] pt-1" data-testid="task-group">第 ${order} 只 · ${esc(name)}</p>`;
  }
  function taskRows(order) {
    const tasks = order.visitsV13 && order.visitsV13[0] && order.visitsV13[0].tasks || [];
    return tasks.filter(t => t.code !== 'CHECKIN' && t.code !== 'CHECKOUT');
  }
  function detail() {
    if (state.detailLoading) return sticker('正在打开任务', '读取订单与照护协议。');
    const order = state.order;
    if (!order || order.id !== state.selectedId) return sticker('任务暂时打不开', state.error || '请返回列表后重试。', '<button onclick="PetWorldSitter.back()" class="coral-sticker-btn mt-3 px-4 py-2 rounded-xl">返回任务列表</button>');
    if (!order.providerId && order.status === 'PROVIDER_PENDING') {
      return `${notice()}<div class="space-y-3 pt-1"><button onclick="PetWorldSitter.back()" class="text-base text-[#5A4638] bg-[#FDEBDA] px-2.5 py-1 rounded-full border border-[#9A8578]/30">← 返回</button><div class="scrap-card p-4"><h2 class="font-hand text-lg">候选照护任务 · ${esc(order.pet && order.pet.species || '猫咪')}</h2><p class="text-[15px] text-[#5A4638] mt-2">服务区域：${esc(order.district || '待确认')}</p><p class="text-[15px] text-[#9A8578] mt-2">等待主人选择你作为服务方。选定后可查看照护方案、报价和取消条款，并自行决定是否确认接单。</p></div></div>`;
    }
    const review = order.contractReview || {};
    const plan = review.current && review.current.plan;
    const items = plan && Array.isArray(plan.tasks) ? plan.tasks : [];
    const canAccept = order.status === 'PROVIDER_PENDING' && review.canProviderConfirm && review.current && items.length > 0;
    const terms = review.cancellationProposal || '取消条款尚未提供';
    const address = accepted.has(order.status) && order.serviceAddress ? `${order.serviceAddress.city}${order.serviceAddress.district}${order.serviceAddress.detail}` : accepted.has(order.status) ? '本单尚未保存详细地址，请联系主人确认' : '接单后才可查看详细地址';
    return `${notice()}<div class="space-y-3 pt-1"><header class="flex items-center justify-between px-1"><button onclick="PetWorldSitter.back()" class="text-base text-[#5A4638] bg-[#FDEBDA] px-2.5 py-1 rounded-full border border-[#9A8578]/30">← 返回</button><span class="text-sm text-[#9A8578]">任务详情</span></header><div class="scrap-card p-4 pt-5 relative"><div class="washi-tape-blue -top-2.5 left-1/2 -translate-x-1/2 -rotate-1"></div><div class="flex items-center justify-between mb-2"><h2 class="font-hand text-lg text-[#3B2B21]">上门照护 · ${esc(order.pet && order.pet.name || '猫咪')}</h2><span class="text-sm font-bold text-[#5C87A8]">${esc(statusText[order.status] || order.status)}</span></div><p class="text-[15px] text-[#5A4638]">服务区域：${esc(order.district || '待确认')} · 报价：${esc(money(review.quoteCents == null ? order.priceCents : review.quoteCents))}</p><p class="text-[15px] text-[#5A4638] mt-1">服务地址：${esc(address)}</p><hr class="stitch-divider"><h3 class="font-hand text-base">照护约定 · ${esc(review.current && review.current.version ? `第 ${review.current.version} 版` : '待生成')}</h3>${items.length ? `<ul class="space-y-1 mt-2 text-[15px] text-[#5A4638]">${items.map(item => `<li>· ${esc(item.title || item.code)}：${esc(item.instruction || '')}</li>`).join('')}</ul>` : `<p class="text-[15px] text-[#9A8578] mt-2">${order.status === 'PROVIDER_PENDING' ? '待确认协议任务尚未向服务方提供，不能盲接单。' : '接单后会显示真实任务线。'}</p>`}${plan && plan.specialRequirements && plan.specialRequirements.length ? `<p class="text-sm text-[#5A4638] mt-2">注意：${esc(plan.specialRequirements.map(item => item.text).join('；'))}</p>` : ''}${plan && plan.prohibitions && plan.prohibitions.length ? `<p class="text-sm text-[#A3402D] mt-1">禁止：${esc(plan.prohibitions.map(item => item.text).join('；'))}</p>` : ''}<p class="text-sm text-[#9A8578] mt-2">取消条款：${esc(terms)}</p>${order.status === 'PROVIDER_PENDING' ? `<div class="mt-3 space-y-2"><label class="flex gap-2 text-[15px]"><input id="sitter-quote-consent" type="checkbox" onchange="PetWorldSitter.updateAcceptButton()">我确认服务方报价</label><label class="flex gap-2 text-[15px]"><input id="sitter-terms-consent" type="checkbox" onchange="PetWorldSitter.updateAcceptButton()">我同意上述取消条款及照护任务</label><button id="sitter-accept-button" onclick="PetWorldSitter.acceptOrder()" disabled class="w-full py-2.5 rounded-xl font-hand text-lg bg-[#F1E6D9] text-[#B7A294]">${window.petWorldIcon('sitter', 'sitter-accept-order', 18)} ${canAccept ? '勾选后接受任务' : '协议任务未齐，暂不能接单'}</button></div>` : `<button onclick="PetWorldSitter.openLine()" class="coral-sticker-btn w-full mt-3 py-2.5 rounded-xl font-hand text-lg">${window.petWorldIcon('sitter', 'sitter-task-checklist', 18)} 查看真实任务线 →</button>`}</div></div>`;
  }
  function rolesFor(task) { return Array.isArray(task.requiredEvidence) ? task.requiredEvidence.filter(role => ['BEFORE', 'AFTER', 'SINGLE'].includes(role)) : []; }
  function questionsFor(task) { return Array.isArray(task.verificationQuestions) ? task.verificationQuestions.filter(q => q && typeof q === 'object') : []; }

  /* ---------- 遛狗：实时定位上报 ---------- */
  const walk = { taskId: '', watching: false, watchId: null, timer: null, buffer: [], view: null, note: '' };
  function walkText(view) {
    if (!view) return '尚未开始';
    const s = view.summary || {};
    return `已遛 ${s.durationMinutes || 0} 分钟 · 累计 ${s.distanceM || 0} 米 · ${view.last ? `最近定位 ${view.last.ageSeconds} 秒前` : '还没有定位点'}`;
  }
  function walkPanel(task) {
    if (String(task.code || '').toUpperCase() !== 'WALK' || task.status === 'SUBMITTED') return '';
    const mine = walk.taskId === task.id;
    const view = mine ? walk.view : null;
    const verdict = view && view.verdict ? `<p class="text-sm ${view.verdict.state === 'EVIDENCE_SUPPORTED' ? 'text-[#3F6B37]' : 'text-[#B5442E]'}" data-testid="walk-verdict">${esc(view.verdict.reason)}</p>` : '';
    const expect = view && view.expect ? `<p class="text-sm text-[#9A8578]">约定：至少 ${esc(view.expect.minMinutes)} 分钟、${esc(view.expect.minMeters)} 米</p>` : '';
    return `<div class="border border-dashed border-[#8FBEDF]/60 rounded-xl p-2" data-testid="walk-panel"><p class="text-sm font-bold">遛狗轨迹 · <span data-testid="walk-summary">${esc(walkText(view))}</span></p>${expect}${verdict}${walk.note && mine ? `<p class="text-sm text-[#B5442E]">${esc(walk.note)}</p>` : ''}`
      + `<div class="flex flex-wrap gap-2 mt-1">`
      + (walk.watching && mine ? `<button onclick="PetWorldSitter.walkStop('${esc(task.id)}')" class="coral-sticker-btn px-3 py-1.5 rounded-xl text-base">结束遛狗</button>` : `<button onclick="PetWorldSitter.walkStart('${esc(task.id)}')" ${state.busy ? 'disabled' : ''} class="coral-sticker-btn px-3 py-1.5 rounded-xl text-base">开始遛狗（实时定位）</button>`)
      + (demoOn() ? `<button onclick="PetWorldSitter.walkDemo('${esc(task.id)}')" ${state.busy ? 'disabled' : ''} class="pw-btn pw-btn-blue pw-btn-sm" data-testid="walk-demo">模拟遛狗路线（演示）</button>` : '')
      + `</div><p class="text-[15px] text-[#9A8578] mt-1">开始后请保持页面打开和定位开启；主人能看到你的实时位置，结束后再提交任务。</p></div>`;
  }
  async function walkFlush(taskId) {
    if (!walk.buffer.length) return;
    const points = walk.buffer.splice(0, 60);
    try { walk.view = (await jsonPost(`/api/tasks/${encodeURIComponent(taskId)}/track`, { points })); walk.note = ''; }
    catch (error) { walk.buffer.unshift(...points); walk.note = error.message || '定位上报失败，稍后自动重试'; }
    rerender();
  }
  function walkStart(taskId) {
    if (!navigator.geolocation || !window.isSecureContext) { walk.taskId = taskId; walk.note = '当前网页不是 HTTPS，手机不允许持续定位；演示请用“模拟遛狗路线”，真机请用 HTTPS 地址。'; rerender(); return; }
    walk.taskId = taskId; walk.buffer = []; walk.note = ''; walk.watching = true;
    walk.watchId = navigator.geolocation.watchPosition(
      position => { walk.buffer.push({ latitude: Number(position.coords.latitude.toFixed(6)), longitude: Number(position.coords.longitude.toFixed(6)), accuracyM: Math.round(position.coords.accuracy), recordedAt: new Date(position.timestamp).toISOString() }); },
      error => { walk.note = error.code === 1 ? '没有获得定位权限，请在浏览器里允许定位后重新开始。' : '暂时没有取得定位，请保持定位开启。'; rerender(); },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
    walk.timer = setInterval(() => { void walkFlush(taskId); }, 10000);
    rerender();
  }
  async function walkStop(taskId) {
    if (walk.watchId !== null) navigator.geolocation.clearWatch(walk.watchId);
    clearInterval(walk.timer); walk.watching = false; walk.watchId = null;
    await walkFlush(taskId);
    toast('已结束遛狗，可以提交任务了');
  }
  async function walkDemo(taskId) {
    walk.taskId = taskId; state.busy = true; rerender();
    try { walk.view = await jsonPost(`/api/tasks/${encodeURIComponent(taskId)}/track`, { demo: { minutes: 60, meters: 3000 } }); walk.note = ''; toast('已生成模拟遛狗路线（演示）'); }
    catch (error) { walk.note = error.message || '模拟路线生成失败'; }
    finally { state.busy = false; rerender(); }
  }
  function taskForm(task) {
    const code = String(task.code || '').toUpperCase();
    const amount = code.includes('FEED') || /\d+\s*(?:克|g)/i.test(task.instruction || '');
    const observation = code.includes('OBSERVE');
    const questions = questionsFor(task);
    return `<div class="mt-2 space-y-2">${rolesFor(task).map(role => { const evidence = (task.evidences || []).filter(item => item.evidenceRole === role); return `<div class="border border-dashed border-[#8FBEDF]/60 rounded-xl p-2"><p class="text-sm font-bold">${esc(role === 'BEFORE' ? '前图' : role === 'AFTER' ? '后图' : '单张照片')} · 已接收 ${evidence.length} 张</p><button onclick="PetWorldSitter.openCamera('${esc(task.id)}','${role}')" ${state.busy || task.status === 'SUBMITTED' ? 'disabled' : ''} class="pw-btn pw-btn-blue">${window.petWorldIcon('sitter', 'sitter-photo-upload', 16)} 打开水印相机</button>${task.status !== 'SUBMITTED' ? `<label class="pw-btn pw-btn-blue ml-2 cursor-pointer" data-testid="album-upload">从相册选图<input type="file" accept="image/jpeg,image/png,image/webp" class="hidden" ${state.busy ? 'disabled' : ''} onchange="PetWorldSitter.uploadFile('${esc(task.id)}','${role}',this)"></label>` : ''}<div class="flex flex-wrap">${evidence.map(item => `<div class="text-center">${V().thumb(item, esc, role === 'BEFORE' ? '前图' : role === 'AFTER' ? '后图' : '单张照片')}<button onclick="PetWorldSitter.withdrawEvidence('${esc(item.id)}','${esc(task.id)}')" ${state.busy ? 'disabled' : ''} class="pw-btn pw-btn-danger pw-btn-sm mt-1" data-testid="withdraw-evidence">撤销这张</button></div>`).join('')}</div></div>`; }).join('')}${amount ? `<label class="block text-sm">本次喂食量（克）<input id="sitter-amount-${esc(task.id)}" type="number" min="0.1" step="0.1" class="field mt-1" value="${esc(task.submission && task.submission.amountG || '')}"></label>` : ''}${walkPanel(task)}${questions.map(q => `<label class="block text-sm">${esc(q.prompt || '核验问题')}<input data-sitter-question="${esc(task.id)}" data-question-id="${esc(q.id || '')}" class="field mt-1" placeholder="按现场实际填写"></label>`).join('')}${observation ? `<label class="block text-sm">现场观察记录<textarea id="sitter-observation-${esc(task.id)}" class="field mt-1" rows="2">${esc(task.submission && task.submission.observation || '')}</textarea></label>` : ''}<button onclick="PetWorldSitter.submitTask('${esc(task.id)}')" ${state.busy || task.status === 'SUBMITTED' ? 'disabled' : ''} class="text-[15px] font-bold px-3 py-1.5 rounded-lg bg-[#5C87A8] text-white">${task.status === 'SUBMITTED' ? '已提交' : '提交任务记录'}</button>${(task.issues || []).filter(issue => !['RESOLVED', 'UNRESOLVED'].includes(issue.status)).map(issue => `<div class="text-sm text-[#8A5A17]">待处理：${esc(issue.reason)}<button onclick="PetWorldSitter.recheck('${esc(issue.id)}','${esc(task.id)}')" class="pw-btn pw-btn-primary pw-btn-sm ml-2">补证后重新核验</button></div>`).join('')}</div>`;
  }
  /** 任务线只放定高摘要；完整证据和填写操作在详情弹窗内。 */
  function taskCardHtml(order, task, index) {
    const submitted = task.status === 'SUBMITTED' || task.fulfillmentState === 'HUMAN_CONFIRMED';
    const warning = ['INSUFFICIENT', 'INCONSISTENT', 'HUMAN_REVIEW'].includes(task.fulfillmentState);
    const evidence = (task.evidences || []).length;
    return `<div class="sitter-task-row relative" data-task-card="${esc(task.id)}"><div class="step-dot ${submitted ? 'done' : ''}">${submitted ? '✓' : index + 1}</div><button type="button" onclick="PetWorldSitter.openTask('${esc(task.id)}')" data-task-open="${esc(task.id)}" aria-haspopup="dialog" class="scrap-card sitter-task-summary ${warning ? 'needs-attention' : ''}"><span class="sitter-task-summary-head"><strong>${esc(task.title)}</strong><span class="sitter-task-badge">${esc((task.issues || []).some(issue => issue.type === 'OWNER_REJECTED' && !['RESOLVED', 'UNRESOLVED'].includes(issue.status)) ? '主人未通过' : (submitted && task.fulfillmentState === 'SELF_REPORTED' && !(task.verifications || []).length ? 'AI 核验中' : (taskText[task.fulfillmentState] || (submitted ? '已提交' : '待执行'))))}</span></span><span class="sitter-task-summary-foot"><span>${walk.watching && walk.taskId === task.id ? '正在记录轨迹' : (evidence ? `已传 ${evidence} 张照片` : '')}</span><span>›</span></span></button></div>`;
  }
  const taskDrafts = new Map();
  let taskDialog = null, activeTaskId = '', dialogKey = '';
  const inputKey = el => el.id || el.getAttribute('data-question-id');
  function saveTaskDraft() {
    if (!activeTaskId || !taskDialog) return;
    const values = new Map();
    taskDialog.querySelectorAll('input:not([type=file]), textarea, select').forEach(el => { if (inputKey(el)) values.set(inputKey(el), el.value); });
    if (values.size) taskDrafts.set(activeTaskId, values);
  }
  function closeTask() {
    if (!activeTaskId) return;
    const previous = activeTaskId;
    saveTaskDraft(); activeTaskId = ''; dialogKey = '';
    if (state.cameraStream) state.cameraStream.getTracks().forEach(track => track.stop());
    state.cameraStream = null; state.camera = null;
    if (taskDialog?.open) taskDialog.close();
    document.querySelector(`[data-task-open="${CSS.escape(previous)}"]`)?.focus({ preventScroll: true });
  }
  function ensureTaskDialog() {
    if (taskDialog) return;
    taskDialog = document.createElement('dialog'); taskDialog.id = 'sitter-task-dialog';
    taskDialog.setAttribute('aria-labelledby', 'sitter-task-dialog-title');
    taskDialog.innerHTML = '<header class="sitter-task-dialog-header"><div><span>本次照护任务</span><h2 id="sitter-task-dialog-title"></h2></div><button type="button" data-close-task aria-label="关闭任务详情">关闭</button></header><div id="sitter-task-dialog-body"></div>';
    document.getElementById('app-frame').append(taskDialog);
    taskDialog.querySelector('[data-close-task]').addEventListener('click', closeTask);
    taskDialog.addEventListener('close', closeTask);
    taskDialog.addEventListener('click', event => {
      if (event.target !== taskDialog) return;
      const rect = taskDialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeTask();
    });
  }
  function taskDetails(task) {
    const photos = rolesFor(task).map(role => `<section><p class="text-sm font-bold">${esc(roleName(role))}</p><div class="flex flex-wrap">${(task.evidences || []).filter(item => item.evidenceRole === role).map(item => V().thumb(item, esc, roleName(role))).join('') || '<p class="text-sm text-[#9A8578]">暂无照片</p>'}</div></section>`).join('');
    const submission = task.submission || {};
    const completed = `<div class="space-y-3">${photos}${submission.amountG != null ? `<p>本次喂食量：${esc(submission.amountG)} 克</p>` : ''}${submission.observation ? `<p>现场观察记录：${esc(submission.observation)}</p>` : ''}</div>`;
    // 主人“不通过”的理由（选填）和其他未处理的问题：宠托师在任务详情里一进来就能看到
    const open = (task.issues || []).filter(issue => !['RESOLVED', 'UNRESOLVED'].includes(issue.status));
    const rejection = open.map(issue => `<div class="rounded-xl border-2 border-[#B5442E] bg-[#FFF0EC] p-3 mb-2" data-testid="${issue.type === 'OWNER_REJECTED' ? 'owner-rejection' : 'open-issue'}"><p class="font-bold text-lg text-[#B5442E]">${issue.type === 'OWNER_REJECTED' ? '主人未通过' : '待处理'}</p><p class="text-base text-[#3B2B21]">${esc(issue.reason)}</p></div>`).join('');
    return `${rejection}<p class="sitter-task-full-instruction">${esc(task.instruction)}</p><p class="sitter-task-detail-status">${esc(task.status === 'SUBMITTED' && task.fulfillmentState === 'SELF_REPORTED' && !(task.verifications || []).length ? 'AI 核验中，稍后显示建议' : (taskText[task.fulfillmentState] || (task.status === 'SUBMITTED' ? '已提交' : '待执行')))}</p>${V().beforeAfterGap(task.evidences) ? `<p class="text-sm text-[#5C87A8] mt-1" data-testid="photo-gap">${esc(V().beforeAfterGap(task.evidences))}</p>` : ''}${V().html((task.verifications || [])[0], esc)}${state.order.status === 'IN_PROGRESS' ? taskForm(task) : completed}`;
  }
  function syncTaskDialog() {
    if (!activeTaskId) return;
    const task = taskRows(state.order || {}).find(item => item.id === activeTaskId);
    if (appState.role !== 'sitter' || appState.currentPage !== 'line' || !task) { closeTask(); return; }
    const nextKey = JSON.stringify([task, state.order.status, state.cardBusy, state.busy, state.error, state.camera, walk.view, walk.watching, walk.note]);
    if (nextKey === dialogKey) return;
    saveTaskDraft(); dialogKey = nextKey;
    const body = taskDialog.querySelector('#sitter-task-dialog-body');
    const top = body.scrollTop;
    const focus = document.activeElement;
    const focusId = body.contains(focus) ? inputKey(focus) : '';
    taskDialog.querySelector('h2').textContent = task.title;
    body.innerHTML = `${state.error ? `<p role="alert" class="sitter-task-error">${esc(state.error)}</p>` : ''}${state.cardBusy ? '<p role="status" class="sitter-task-working">正在保存，请稍候…</p>' : ''}${cameraView()}<fieldset class="sitter-task-fields" ${state.cardBusy || state.busy ? 'disabled' : ''}>${taskDetails(task)}</fieldset>`;
    if (task.status === 'SUBMITTED') taskDrafts.delete(task.id);
    else {
      const values = taskDrafts.get(task.id);
      body.querySelectorAll('input:not([type=file]), textarea, select').forEach(el => { if (values?.has(inputKey(el))) el.value = values.get(inputKey(el)); });
    }
    body.querySelectorAll('[data-question-id]').forEach(el => {
      if (!taskDrafts.get(task.id)?.has(inputKey(el))) el.value = task.submission?.answers?.[el.getAttribute('data-question-id')] ?? '';
    });
    if (task.status === 'SUBMITTED') body.querySelectorAll('input:not([type=file]), textarea, select').forEach(el => { el.disabled = true; });
    if (focusId) [...body.querySelectorAll('input, textarea, select')].find(el => inputKey(el) === focusId)?.focus({ preventScroll: true });
    body.scrollTop = top;
    const video = body.querySelector('video');
    if (video && state.cameraStream) { video.srcObject = state.cameraStream; void video.play().catch(() => {}); }
  }
  function openTask(taskId) {
    if (!taskRows(state.order || {}).some(task => task.id === taskId)) return;
    if (activeTaskId && activeTaskId !== taskId) closeTask();
    ensureTaskDialog();
    if (activeTaskId !== taskId) taskDialog.querySelector('#sitter-task-dialog-body').replaceChildren();
    activeTaskId = taskId; dialogKey = '';
    syncTaskDialog();
    if (!taskDialog.open) taskDialog.showModal();
    taskDialog.querySelector('#sitter-task-dialog-body').scrollTop = 0;
  }
  /** 只刷新这一张卡：卡片上显示转圈，重新读取订单后原地替换这张卡，整页不重绘、滚动位置不动。 */
  async function cardAction(taskId, action, success, busyText) {
    if (state.busy || state.cardBusy) return;
    const cardEl = () => document.querySelector(`[data-task-card="${CSS.escape(taskId)}"]`);
    state.cardBusy = taskId; state.error = '';
    syncTaskDialog();
    const el = cardEl();
    if (el) el.insertAdjacentHTML('beforeend', `<div data-card-loading class="absolute inset-0 rounded-2xl bg-white/70 flex items-center justify-center gap-2 text-[15px] text-[#3E6F94] z-10"><span class="pw-spinner"></span>${esc(busyText || '处理中…')}</div>`);
    try {
      const result = await action();
      const fresh = (await request(`/api/orders/${encodeURIComponent(state.selectedId)}`)).order;
      const before = taskRows(state.order).map(item => item.status).join();
      state.order = fresh;
      const rows = taskRows(fresh);
      const index = rows.findIndex(item => item.id === taskId);
      const target = cardEl();
      if (target && index >= 0 && rows.map(item => item.status).join() === before) target.outerHTML = taskCardHtml(fresh, rows[index], index);
      else rerender();
      const message = typeof success === 'function' ? success(result) : success;
      if (message) toast(message);
    } catch (error) {
      state.error = error.message || '操作没有完成';
      const target = cardEl(); const loading = target && target.querySelector('[data-card-loading]'); if (loading) loading.remove();
      rerender();
    } finally { state.cardBusy = ''; syncTaskDialog(); }
  }
  function cameraView() {
    if (!state.camera) return '';
    return `<div class="scrap-card p-3 space-y-2"><p class="text-[15px] font-bold">${window.petWorldIcon('sitter', 'sitter-photo-upload', 16)} 站内相机 · ${esc(state.camera.role)}</p><video id="sitter-camera-video" autoplay muted playsinline class="w-full rounded-xl bg-black min-h-40"></video><div class="flex gap-2"><button onclick="PetWorldSitter.snapCamera()" class="coral-sticker-btn px-3 py-2 rounded-xl text-[15px]">${window.petWorldIcon('sitter', 'sitter-photo-upload', 16)} 拍下当前画面</button><button onclick="PetWorldSitter.closeCamera()" class="px-3 py-2 rounded-xl text-[15px] border">取消</button></div><p class="text-sm text-[#9A8578]">只上传本次站内相机拍摄的画面；若无法授权，请使用正式任务页申请人工确认。</p></div>`;
  }
  function line() {
    const orders = state.overview && state.overview.orders || [];
    const active = orders.filter(o => ['CONFIRMED', 'IN_PROGRESS', 'SUBMITTED', 'ACCEPTANCE_PENDING'].includes(o.status));
    // 任务线 = 进行中订单：先列清单，点进某一单再看任务进度。
    if (!state.selectedId) {
      if (!active.length) {
        return `${notice()}<div class="space-y-3.5 pt-1">${backToOwnerBar()}
<header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">任务线</h1><p class="text-base text-[#9A8578]">进行中的订单与上门任务</p></header>
${sticker('暂无进行中订单', '在「订单任务」接单后，进行中的单会出现在这里。', '<button onclick="navigateTo(\'tasks\')" class="coral-sticker-btn mt-3 px-4 py-2 rounded-xl">去订单任务 →</button>')}
</div>`;
      }
      return `${notice()}<div class="space-y-3.5 pt-1" data-testid="sitter-active-orders">${backToOwnerBar()}
<header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">任务线</h1><p class="text-base text-[#9A8578]">进行中 · ${active.length} 单</p></header>
${active.map(orderCard).join('')}
</div>`;
    }
    if (state.detailLoading || !state.order || state.order.id !== state.selectedId) return `${notice()}${sticker('正在读取任务线', '')}`;
    const order = state.order;
    const visit = order.visitsV13 && order.visitsV13[0];
    const tasks = visit ? taskRows(order) : [];
    const departed = Array.isArray(order.eventsV13) && order.eventsV13.some(event => event.eventType === 'PROVIDER_DEPARTED');
    const ready = tasks.length > 0 && tasks.every(task => task.status === 'SUBMITTED' || task.fulfillmentState === 'HUMAN_CONFIRMED');
    const location = visit ? (order.status === 'IN_PROGRESS' ? visit.checkinState : visit.checkoutState) : 'PENDING';
    const reportReady = ['SUBMITTED', 'ACCEPTANCE_PENDING', 'COMPLETED', 'ARCHIVED'].includes(order.status);
    const snapshot = state.report && state.report.snapshot;
    const reportPanel = snapshot ? `<div class="scrap-card p-3.5 space-y-2"><h2 class="font-hand text-base">服务报告 · ${esc(state.report.status === 'ACCEPTED' ? '主人已验收' : '草案待主人验收')}</h2><p class="text-[15px] text-[#5A4638]">${esc(snapshot.summary || '暂无摘要')}</p>${Array.isArray(snapshot.items) ? snapshot.items.map(item => `<p class="text-sm">${esc(tasks.find(task => task.id === item.taskId)?.title || '照护任务')}：${esc(taskText[item.fulfillmentState] || item.fulfillmentState)}${item.note ? ` · ${esc(item.note)}` : ''}</p>`).join('') : ''}<p class="text-sm text-[#9A8578]">${esc(snapshot.generationMode === 'model' ? '模型草案' : '规则草案')}；实际验收由主人确认。</p></div>` : '';
    return `${notice()}<div class="space-y-3 pt-1"><header class="flex items-center justify-between px-1"><button type="button" onclick="PetWorldSitter.back()" class="text-base text-[#5A4638] bg-[#FDEBDA] px-2.5 py-1 rounded-full border border-[#9A8578]/30">← 进行中订单</button><span class="text-sm text-[#9A8578]">任务线</span></header><header class="px-1"><h1 class="font-hand text-3xl text-[#3B2B21]">任务线 · ${esc(order.pet && order.pet.name || '猫咪')}</h1></header><div class="role-card p-3.5"><p class="text-xl font-bold">${esc(statusText[order.status] || order.status)}</p><p class="text-base text-[#5C87A8]">签到：${esc(locationText[visit && visit.checkinState || 'PENDING'])}${visit && visit.checkinLocation && visit.checkinLocation.demo ? '（演示定位）' : ''} · 签退：${esc(locationText[visit && visit.checkoutState || 'PENDING'])}</p>${accepted.has(order.status) ? `<p class="text-base text-[#5A4638] mt-1">服务地址：${esc(order.serviceAddress ? `${order.serviceAddress.city}${order.serviceAddress.district}${order.serviceAddress.detail}` : '尚无详细地址，请联系主人确认')}</p>` : ''}</div>${order.status === 'CONFIRMED' && visit ? `<button onclick="PetWorldSitter.locationAction('${departed ? 'check-in' : 'depart'}')" class="coral-sticker-btn w-full py-2 rounded-xl">${window.petWorldIcon('sitter', 'sitter-checkin-arrival', 18)} ${departed ? '到达签到（获取定位）' : '我出发了（获取定位）'}</button>` : ''}${order.status === 'IN_PROGRESS' ? `<p class="text-base text-[#9A8578]">当前定位：${esc(locationText[location] || location)}</p>` : ''}${demoLocationButtons(order, visit, departed, ready)}${reportPanel}<div class="space-y-2">${tasks.length ? tasks.map((task, index) => groupHead(tasks, index) + taskCardHtml(order, task, index)).join('') : sticker('任务尚未生成', '服务方确认协议后才会生成任务。')}</div>${order.status === 'IN_PROGRESS' ? `<button onclick="PetWorldSitter.locationAction('check-out')" ${ready ? '' : 'disabled'} class="w-full py-2.5 rounded-xl font-hand text-lg ${ready ? 'coral-sticker-btn' : 'bg-[#F1E6D9] text-[#B7A294]'}">${ready ? '提交离开定位并生成报告草案' : '完成任务后才能签退'}</button>` : ''}${reportReady ? `<button onclick="PetWorldSitter.showReport()" class="w-full py-2.5 rounded-xl border-2 border-dashed border-[#8FBEDF] text-[#5C87A8] bg-[#FFFDF9] font-hand text-base">${window.petWorldIcon('owner', 'owner-report-doc', 18)} 查看服务报告草案 →</button>` : ''}</div>`;
  }
  /** 主人端“任务完成进度”：与宠托师任务线同样的版式和内容，只读，没有提交信息的按钮。 */
  function readonlyLine(order) {
    const visit = order.visitsV13 && order.visitsV13[0];
    const real = visit ? taskRows(order) : [];
    // 服务方接单前还没有任务：用协议里的计划任务占位，显示为“待执行”
    const plan = order.contractReview && order.contractReview.current && order.contractReview.current.plan;
    const planned = !real.length && plan && Array.isArray(plan.tasks) ? plan.tasks.map(item => ({ id: `plan-${item.code}`, title: item.title, subjectName: item.subject && item.subject.name, instruction: item.instruction, status: 'PENDING', fulfillmentState: 'SELF_REPORTED', requiredEvidence: item.requiredEvidence, evidences: [], verifications: [], issues: [] })) : [];
    const tasks = real.length ? real : planned;
    const done = tasks.filter(task => task.status === 'SUBMITTED' || task.fulfillmentState === 'HUMAN_CONFIRMED').length;
    const percent = tasks.length ? Math.round(done / tasks.length * 100) : 0;
    const waiting = !visit && ['PLAN_REVIEW', 'PROVIDER_PENDING'].includes(order.status);
    const roleName = role => role === 'BEFORE' ? '前图' : role === 'AFTER' ? '后图' : '单张照片';
    const taskCard = (task, index) => {
      const evidences = task.evidences || [];
      const roles = rolesFor(task);
      const photos = roles.length ? `<div class="mt-1.5 space-y-1">${roles.map(role => { const list = evidences.filter(item => item.evidenceRole === role); return `<div><p class="text-base font-bold">${esc(roleName(role))} · ${list.length} 张</p><div class="flex flex-wrap">${list.map(item => V().thumb(item, esc, roleName(role))).join('')}</div></div>`; }).join('')}</div>` : '';
      const pending = (task.issues || []).filter(issue => !['RESOLVED', 'UNRESOLVED'].includes(issue.status));
      return `<div class="flex gap-2.5" data-readonly-task><div class="step-dot ${task.status === 'SUBMITTED' || task.fulfillmentState === 'HUMAN_CONFIRMED' ? 'done' : ''}">${task.status === 'SUBMITTED' || task.fulfillmentState === 'HUMAN_CONFIRMED' ? '✓' : index + 1}</div><div class="scrap-card p-3 flex-1"><div class="flex justify-between gap-2"><strong class="text-xl">${esc(task.title)}</strong><span class="text-lg">${esc(task.status === 'SUBMITTED' || task.fulfillmentState === 'HUMAN_CONFIRMED' ? (taskText[task.fulfillmentState] || '已提交') : '待执行')}</span></div>${photos}${V().html(V().latest(task.verifications), esc)}${typeof window.ownerOverrideBlock === 'function' && !String(task.id).startsWith('plan-') ? window.ownerOverrideBlock(task, null) : ''}${pending.map(issue => `<p class="text-sm text-[#8A5A17]">待处理：${esc(issue.reason)}（等待宠托师补充）</p>`).join('')}</div></div>`;
    };
    const demo = visit && visit.checkinLocation && visit.checkinLocation.demo ? '（演示定位）' : '';
    const status = waiting ? (order.status === 'PLAN_REVIEW' ? '方案待你确认' : '等待服务方确认接单') : (statusText[order.status] || order.status);
    return `<div class="space-y-3 pt-1" data-readonly-line><header class="px-1"><h1 class="font-hand text-3xl text-[#3B2B21]">任务线 · ${esc(order.pet && order.pet.name || '宠物')}</h1></header><div class="role-card p-3.5"><div class="flex items-center justify-between"><p class="text-xl font-bold">${esc(status)}</p><p class="text-base text-[#5C87A8]">任务完成 ${done}/${tasks.length}</p></div><div class="h-1.5 rounded-full bg-[#F1E6D9] mt-1.5 overflow-hidden"><div data-progress-bar class="h-full bg-[#E8674A]" style="width:${percent}%"></div></div><p class="text-sm text-[#5C87A8] mt-1.5">签到：${esc(locationText[visit && visit.checkinState || 'PENDING'])}${demo} · 签退：${esc(locationText[visit && visit.checkoutState || 'PENDING'])}</p>${order.serviceAddress ? `<p class="text-base text-[#5A4638] mt-1">服务地址：${esc(`${order.serviceAddress.city}${order.serviceAddress.district}${order.serviceAddress.detail}`)}</p>` : ''}</div><div class="space-y-2">${tasks.length ? tasks.map((task, index) => groupHead(tasks, index) + taskCard(task, index)).join('') : sticker('任务尚未生成', '协议确认并由服务方接单后，这里会显示每个任务的进度。')}</div></div>`;
  }
  function demoLocationButtons(order, visit, departed, ready) {
    if (!demoOn() || !visit) return '';
    const note = '<span class="block text-[15px] text-[#9A8578]">演示模式：不读取真实位置，使用服务区中心点，记录里会标注“演示定位”。</span>';
    if (order.status === 'CONFIRMED') return `<div><button onclick="PetWorldSitter.locationAction('${departed ? 'check-in' : 'depart'}', true)" ${state.busy ? 'disabled' : ''} class="w-full py-2 rounded-xl border-2 border-dashed border-[#8FBEDF] text-[#5C87A8] bg-[#FFFDF9] text-base">${departed ? '演示定位：到达签到' : '演示定位：我出发了'}</button>${note}</div>`;
    if (order.status === 'IN_PROGRESS' && ready) return `<div><button onclick="PetWorldSitter.locationAction('check-out', true)" ${state.busy ? 'disabled' : ''} class="w-full py-2 rounded-xl border-2 border-dashed border-[#8FBEDF] text-[#5C87A8] bg-[#FFFDF9] text-base">演示定位：签退并生成报告草案</button>${note}</div>`;
    return '';
  }
  function profile() {
    // 我的：账号信息；完善资料入口在本页一行，申请表也在本页展开。
    if (state.editingApplication || state.viewingMaterials) return applicationForm();
    const overview = state.overview;
    if (!overview) return `${notice()}${sticker('正在加载资料', '')}`;
    const p = overview.profile;
    const app = overview.application;
    const draft = ensureDraft();
    const orders = overview.orders || [];
    const done = orders.filter(o => ['COMPLETED', 'ARCHIVED'].includes(o.status));
    const active = orders.filter(o => ['CONFIRMED', 'IN_PROGRESS', 'SUBMITTED', 'ACCEPTANCE_PENDING'].includes(o.status));
    const simulated = done.reduce((sum, order) => sum + (order.billingEntriesV13 || []).filter(item => item.state === 'SIMULATED').reduce((part, item) => part + item.providerShareCents, 0), 0);
    const status = app ? (statusText[app.status] || app.status) : (p ? (statusText[p.status] || p.status) : '尚未提交资料');
    const types = (draft.serviceTypes || []).map((id) => (SERVICE_TYPE_OPTIONS.find((item) => item.id === id) || {}).label || id).join('、') || '未选';
    const materialsHint = app
      ? (statusText[app.status] || app.status)
      : (p && p.status === 'approved' ? '已通过 · 可改资料' : '尚未提交');
    return `${notice()}<div class="space-y-3.5 pt-1" data-testid="sitter-me">${backToOwnerBar()}
<header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">我的 · 宠托师</h1><p class="text-base text-[#9A8578]">账号与服务概况</p></header>
<div class="role-card p-4 space-y-2">
  <p class="font-hand text-lg text-[#3B2B21]">${esc(p && p.businessName || overview.user.displayName)}</p>
  <p class="text-[15px] text-[#5A4638]">账号昵称：${esc(overview.user.displayName)}</p>
  <p class="text-[15px] text-[#5A4638]">手机：${esc(overview.user.phone || '未绑定')}</p>
  <p class="text-sm text-[#5C87A8]">${esc(status)}${app ? ` · 第 ${esc(app.version)} 版` : ''} · ${esc((p && p.districts && p.districts.join('、')) || draft.districts.join('、') || '区域待填写')}</p>
  <p class="text-sm text-[#9A8578]">服务类型：${esc(types)}</p>
  <p class="text-sm text-[#9A8578]">适用宠物：${esc(draft.species || (p && p.species && p.species.join('、')) || '未填')}</p>
  <div class="grid grid-cols-3 gap-2 text-center mt-2 pt-2 border-t border-[#E7D3B8]/70">
    <div><strong class="font-hand text-lg">${active.length}</strong><p class="text-sm">进行中</p></div>
    <div><strong class="font-hand text-lg">${done.length}</strong><p class="text-sm">已完成</p></div>
    <div><strong class="font-hand text-lg">${esc(money(simulated))}</strong><p class="text-sm">模拟分录</p></div>
  </div>
  <p class="text-sm text-[#9A8578] mt-1">模拟费用未发生真实收款；订单明细在「订单任务」。</p>
</div>
<button type="button" onclick="PetWorldSitter.openMaterialsFromMe()" class="scrap-card p-3.5 w-full text-left flex items-center justify-between active:scale-[0.99] transition-transform" data-testid="sitter-complete-info">
  <span><span class="font-hand text-base text-[#3B2B21]">完善宠托师信息</span><span class="block text-sm text-[#9A8578] mt-0.5">${esc(materialsHint)}</span></span>
  <span class="text-[#5C87A8] text-base">→</span>
</button>
<button onclick="toggleRole()" class="w-full py-2.5 rounded-xl border-2 border-dashed border-[#8FBEDF] text-[#5C87A8] bg-[#FFFDF9] font-hand text-base">切换回主人手账 →</button>
</div>`;
  }
  /** 取一次定位；失败时给出具体原因和怎么办，不再笼统说“无法获取”。 */
  async function location() {
    const where = window.location;
    if (!navigator.geolocation) throw new Error('这个浏览器不支持定位，请换用手机 Chrome。');
    if (!window.isSecureContext) {
      throw new Error(where.protocol === 'https:'
        ? '这个 HTTPS 页面的证书没有被手机信任（地址栏有红色叉号），Chrome 会把它当作“不安全页面”并禁止定位。解决：先在手机“设置→安全→加密与凭据→安装证书→CA 证书”安装电脑上的证书（.certs/ca.crt，下载地址 http://' + where.hostname + ':3000/demo-ca.crt），再重新打开本页；演示时也可点“使用演示出发点”。'
        : '现在用的是 http 地址，手机浏览器不允许定位。请改用 HTTPS 二维码打开；演示时可点“使用演示出发点”。');
    }
    if (navigator.permissions && navigator.permissions.query) {
      try { const status = await navigator.permissions.query({ name: 'geolocation' }); if (status.state === 'denied') throw Object.assign(new Error('定位权限已被禁止：点地址栏左侧图标 → 权限 → 位置 → 允许，然后重试。'), { code: 1 }); }
      catch (error) { if (error && error.code === 1) throw error; }
    }
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
      pos => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracyM: pos.coords.accuracy }),
      error => reject(new Error(error.code === 1 ? '没有获得定位权限：请在弹出的授权框点“允许”，或到浏览器设置里允许本站使用位置。'
        : error.code === 2 ? '手机暂时确定不了位置：请打开系统的“位置信息/定位”开关，并到窗边或室外再试。'
        : '定位超时（10 秒）：请打开系统定位、保持页面在前台，到信号好的地方再试。')),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    ));
  }
  const placeName = place => place ? [place.province, place.city && place.city !== place.province ? place.city : '', place.district].filter(Boolean).join(' ') || place.country : '';
  /** 出发点下拉里显示真实坐标和精度，而不是一直写“请先获取定位”。 */
  function originLabel() {
    const loc = state.location;
    if (!loc) return '出发点未设置（定位或区域中心）';
    const source = state.originDemo ? '演示出发点' : state.originFromArea ? '区域中心' : '当前位置';
    return `${source}：北纬 ${loc.latitude.toFixed(4)}°，东经 ${loc.longitude.toFixed(4)}°${Number.isFinite(loc.accuracyM) ? `（精度约 ±${Math.round(loc.accuracyM)} 米）` : ''}`;
  }
  /** 定位结果区：成功与否、定位到哪个地区、服务区域是否已按定位更新。 */
  function originResult() {
    if (!state.location) {
      return '<p class="text-sm text-[#9A8578]">可用手机定位，或用上方所选区域的近似中心点（来自地区库，精度低于 GPS，足够做服务范围匹配）。</p>';
    }
    if (state.originFromArea) {
      return `<p class="text-[15px] leading-relaxed text-[#3F6B37]" data-testid="origin-result">✓ 已使用所选区域中心作出发点（近似坐标）。若要更准，可再点“获取当前定位”。</p>`;
    }
    const place = state.originPlace;
    const coarse = place && place.precision === 'COUNTRY';
    const where = place ? (coarse ? `大致在${place.country}（只能粗略定位到国家，请手动确认服务区域）` : `${placeName(place)}附近（距所在${place.district ? '区' : '城市'}中心约 ${place.distanceKm.toFixed(1)} 公里）`) : '暂时没匹配到所在地区，请手动确认服务区域';
    const filled = state.originFilled ? `，已把“${esc(state.originFilled)}”加入上面的服务区域（可修改）` : '，上面的服务区域已包含这个地区';
    return `<p class="text-[15px] leading-relaxed ${coarse || !place ? 'text-[#B5442E]' : 'text-[#3F6B37]'}" data-testid="origin-result">✓ 定位成功：${esc(where)}${place && !coarse ? filled : ''}。仅用于服务范围匹配。</p>`;
  }
  /** 拿到定位后：反查所在地区，并把它补进服务区域芯片（没有时才加），让人一眼看出定位是否可信。 */
  function applyLocation(demo) {
    const loc = state.location, D = window.PetWorldDistricts;
    const place = D && D.loaded && typeof D.nearest === 'function' ? D.nearest(loc.latitude, loc.longitude) : null;
    state.originDemo = Boolean(demo); state.originPlace = place; state.originFilled = '';
    const name = place ? (place.district || place.city || place.country) : '';
    const draft = ensureDraft();
    if (name && place && place.precision !== 'COUNTRY') {
      if (!draft.districts.includes(name) && !draft.districts.some((item) => /^(全国|全球)$/.test(item))) {
        draft.districts.unshift(name);
        state.originFilled = name;
      }
      if (place.country) state.areaPick.country = place.country;
      if (place.province) state.areaPick.province = place.province;
      if (place.city) state.areaPick.city = place.city;
      if (place.district) state.areaPick.district = place.district;
    }
    state.originNote = '';
    rerender();
  }
  function areaChanged(level) {
    syncDraftFromDom();
    const D = window.PetWorldDistricts;
    const pick = state.areaPick;
    if (level === 'country') {
      if (pick.country === '中国') {
        pick.province = '北京市';
        pick.city = '北京市';
        pick.district = '海淀区';
        pick.town = '';
        pick.village = '';
      } else {
        pick.province = ''; pick.city = ''; pick.district = ''; pick.town = ''; pick.village = '';
      }
    } else if (level === 'province' && D) {
      pick.city = '';
      pick.district = '';
      pick.town = '';
      pick.village = '';
      ensureDraft().districtCustom = '';
      const cityMatch = D.cityOptions(pick.province, '').match(/value="([^"]+)"/);
      if (cityMatch) pick.city = cityMatch[1];
      if (D.hasDistrictList(pick.province, pick.city)) {
        const names = typeof D.districtNames === 'function' ? D.districtNames(pick.province, pick.city) : [];
        pick.district = names[0] || '';
      }
    } else if (level === 'city' && D) {
      pick.district = '';
      pick.town = '';
      pick.village = '';
      ensureDraft().districtCustom = '';
      if (D.hasDistrictList(pick.province, pick.city)) {
        const names = typeof D.districtNames === 'function' ? D.districtNames(pick.province, pick.city) : [];
        pick.district = names[0] || '';
      }
    } else if (level === 'district') {
      ensureDraft().districtCustom = '';
    }
    rerender();
  }
  function resolvePickedAreaName() {
    syncDraftFromDom();
    const pick = state.areaPick;
    const draft = ensureDraft();
    if (pick.country !== '中国') {
      return draft.districtCustom || pick.district || pick.city || pick.country;
    }
    // Prefer catalog leaf for matching: district > city > province > country.
    let leaf = '';
    if (draft.districtCustom) leaf = draft.districtCustom;
    else if (pick.district && pick.district !== '__custom__') leaf = pick.district;
    else if (pick.city && pick.city !== '其他城市（手动填写）') leaf = pick.city;
    else leaf = pick.province || pick.country;
    if (!leaf) return '';
    const detail = [pick.town, pick.village].filter(Boolean).join('·');
    return detail ? `${leaf}·${detail}` : leaf;
  }
  function addArea() {
    const name = resolvePickedAreaName().trim();
    if (!name) {
      failFields({ districts: '【流程】请先选择国家/省/市/区，再点「添加所选区域」。' }, 1);
      return;
    }
    const draft = ensureDraft();
    if (draft.districts.includes(name)) { toast('该区域已添加'); return; }
    if (draft.districts.some((item) => /^(全国|全球)$/.test(item))) {
      draft.districts = draft.districts.filter((item) => !/^(全国|全球)$/.test(item));
    }
    draft.districts.push(name);
    if (state.fieldErrors) delete state.fieldErrors.districts;
    state.error = '';
    rerender();
  }
  function addSpecialArea(name) {
    const draft = ensureDraft();
    draft.districts = [name];
    state.error = '';
    rerender();
  }
  function removeArea(index) {
    const draft = ensureDraft();
    if (index < 0 || index >= draft.districts.length) return;
    draft.districts.splice(index, 1);
    rerender();
  }
  async function getOrigin() {
    try {
      state.originFromArea = false;
      state.location = await location();
      applyLocation(false);
      toast(state.originPlace ? `定位成功：${placeName(state.originPlace)}` : '当前位置已获取');
    } catch (error) { state.originNote = error.message; rerender(); }
  }
  /** 用所选服务区域在地区库里的近似中心点作出发点（可，精度低于 GPS）。 */
  function useAreaOrigin() {
    syncDraftFromDom();
    const D = window.PetWorldDistricts;
    const pick = state.areaPick;
    const draft = ensureDraft();
    if (!D || !D.loaded || typeof D.centre !== 'function') {
      state.originNote = '地区数据尚未加载完，请稍后再试。';
      rerender();
      return;
    }
    const district = pick.district === '__custom__' ? draft.districtCustom : pick.district;
    const place = {
      country: pick.country || '中国',
      province: pick.province || null,
      city: pick.city && pick.city !== '其他城市（手动填写）' ? pick.city : null,
      district: district && district !== '__custom__' ? district : null,
    };
    const centre = D.centre(place);
    if (!centre || !Number.isFinite(centre[0]) || !Number.isFinite(centre[1])) {
      state.originNote = '当前所选区域没有可用中心点，请换一个有区划数据的区域，或改用手机定位。';
      rerender();
      return;
    }
    state.location = { latitude: centre[0], longitude: centre[1], accuracyM: 2000 };
    state.originFromArea = true;
    state.originDemo = false;
    state.originPlace = { ...place, distanceKm: 0, precision: place.district ? 'DISTRICT' : place.city ? 'CITY' : 'COUNTRY' };
    state.originFilled = '';
    state.originNote = '';
    toast(`已使用区域中心：${[place.province, place.city, place.district].filter(Boolean).join(' ') || place.country}`);
    rerender();
  }
  /** 演示：定位不可用时用海淀区中心作为出发点（只在 DEMO_MODE 出现）。 */
  function useDemoOrigin() {
    state.originFromArea = false;
    state.location = { latitude: 39.983, longitude: 116.307, accuracyM: 50 };
    applyLocation(true);
    toast('已使用演示出发点（海淀区中心）');
  }
  async function uploadReport(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    syncDraftFromDom();
    const status = document.getElementById('sitter-report-status');
    if (status) status.textContent = '正在上传报告…';
    try {
      const form = new FormData(); form.append('file', file); form.append('type', 'HEALTH_REPORT');
      const uploaded = await request('/api/provider-applications/report', { method: 'POST', body: form });
      state.reportId = uploaded.documentId; state.reportName = file.name;
      if (status) status.textContent = `已上传：${file.name}`;
    } catch (error) { state.error = error.message; if (status) status.textContent = `上传失败：${error.message}`; }
  }
  async function uploadExperience(input) {
    const files = input.files ? Array.from(input.files) : [];
    if (!files.length) return;
    syncDraftFromDom();
    const existing = state.experienceDocs || [];
    const room = 8 - existing.length;
    if (room <= 0) { state.error = '经验附件最多 8 个。'; rerender(); return; }
    const status = document.getElementById('sitter-experience-status');
    const batch = files.slice(0, room);
    if (status) status.textContent = `正在上传 ${batch.length} 个附件…`;
    const next = existing.slice();
    try {
      for (const file of batch) {
        const form = new FormData(); form.append('file', file); form.append('type', 'EXPERIENCE_PROOF');
        const uploaded = await request('/api/provider-applications/report', { method: 'POST', body: form });
        next.push({ id: uploaded.documentId, name: file.name });
      }
      state.experienceDocs = next;
      state.error = '';
      input.value = '';
      rerender();
    } catch (error) {
      state.experienceDocs = next;
      state.error = error.message;
      if (status) status.textContent = `上传失败：${error.message}`;
      rerender();
    }
  }
  function removeExperience(index) {
    syncDraftFromDom();
    state.experienceDocs = (state.experienceDocs || []).filter((_, i) => i !== index);
    rerender();
  }
  function startEditApplication() {
    state.viewingMaterials = true;
    state.editingApplication = true;
    state.accordionOpen = 0;
    state.error = '';
    clearFieldErrors();
    if (typeof navigateTo === 'function' && typeof appState !== 'undefined' && appState.currentPage !== 'sitterProfile') {
      navigateTo('sitterProfile');
      return;
    }
    rerender();
  }
  /** 我的 → 完善宠托师信息：本页打开资料摘要/手风琴。 */
  function openMaterialsFromMe() {
    state.error = '';
    clearFieldErrors();
    state.viewingMaterials = true;
    state.editingApplication = isFirstApplicationFill();
    state.accordionOpen = 0;
    rerender();
  }
  function cancelEditApplication() {
    syncDraftFromDom();
    state.editingApplication = false;
    state.viewingMaterials = false;
    state.error = '';
    clearFieldErrors();
    rerender();
  }
  function toggleAccordion(index) {
    syncDraftFromDom();
    state.accordionOpen = state.accordionOpen === index ? -1 : index;
    rerender();
  }
  async function saveFreeProfile() {
    syncDraftFromDom();
    clearFieldErrors();
    const draft = ensureDraft();
    const businessName = String(draft.businessName || '').trim();
    const bio = String(draft.bio || '').trim();
    const species = String(draft.species || '').split(/[、,，\s]+/).filter(Boolean);
    const experienceDocumentIds = (state.experienceDocs || []).map((doc) => doc.id);
    const errors = {};
    if (businessName && businessName.length > 80) errors.businessName = '【格式】对外服务名最多 80 字。';
    if (bio && bio.length > 2000) errors.bio = '【格式】经验说明最多 2000 字。';
    if (!businessName && !bio && !species.length && !experienceDocumentIds.length) {
      errors.businessName = '【空】免审保存至少填一项：对外服务名 / 经验说明 / 适用宠物 / 经验附件。';
      failFields(errors, 0);
      return;
    }
    if (Object.keys(errors).length) { failFields(errors, errors.bio ? 3 : 0); return; }
    const body = {};
    if (businessName) body.businessName = businessName;
    if (bio) body.bio = bio;
    if (species.length) body.species = species;
    if (experienceDocumentIds.length) body.experienceDocumentIds = experienceDocumentIds;
    await perform(async () => {
      await request('/api/sitter/profile', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      state.draft = null;
      state.editingApplication = false;
      state.viewingMaterials = false;
      clearFieldErrors();
    }, '免审资料已保存，审核状态未变');
  }
  async function submitApplication() {
    syncDraftFromDom();
    clearFieldErrors();
    const draft = ensureDraft();
    // 流程：选了省市区但忘点「添加」时，自动并入一次，避免误以为区域无效。
    if (!draft.districts.length) {
      const picked = resolvePickedAreaName().trim();
      if (picked) draft.districts.push(picked);
    }
    const districts = draft.districts.slice();
    const origin = state.location;
    const radiusRaw = String(draft.radius || '').trim();
    const priceRaw = String(draft.price || '').trim();
    const radius = Number(radiusRaw);
    const price = Number(priceRaw);
    const bio = String(draft.bio || '').trim();
    const businessName = String(draft.businessName || '').trim();
    const issued = draft.issued;
    const expires = draft.expires;
    const serviceTypes = (draft.serviceTypes || []).filter(Boolean);
    const species = String(draft.species || '').split(/[、,，\s]+/).filter(Boolean);
    const errors = {};
    let accordion = 4;
    const bump = (section) => { if (section < accordion) accordion = section; };

    if (!serviceTypes.length) { errors.serviceTypes = '【空】请至少勾选一种服务类型。'; bump(0); }
    if (!businessName) { errors.businessName = '【空】请填写对外服务名。'; bump(0); }
    else if (businessName.length > 80) { errors.businessName = '【格式】对外服务名最多 80 字。'; bump(0); }

    if (!districts.length) {
      errors.districts = '【流程】服务区域还是空的：选好转省市区后点「添加所选区域」，或点「全国」。';
      bump(1);
    }
    if (!species.length) { errors.species = '【空】请填写适用宠物，例如：猫、狗。'; bump(1); }
    if (!origin || !Number.isFinite(origin.latitude) || !Number.isFinite(origin.longitude)) {
      errors.origin = '【空】请设置出发点（定位 / 使用所选区域中心' + (demoOn() ? ' / 演示出发点' : '') + '）。';
      bump(1);
    }

    if (!radiusRaw) { errors.radius = '【空】请填写服务公里。'; bump(2); }
    else if (!Number.isFinite(radius) || radius < 0.5 || radius > 20) { errors.radius = '【格式】服务公里须在 0.5～20 之间。'; bump(2); }
    if (!priceRaw) { errors.price = '【空】请填写报价（元）。'; bump(2); }
    else if (!Number.isFinite(price) || price <= 0) { errors.price = '【格式】报价须大于 0。'; bump(2); }

    if (!bio) { errors.bio = '【空】请填写经验说明。'; bump(3); }
    if (!state.reportId) { errors.report = '【空】请上传健康体检报告（JPG / PNG / PDF）。'; bump(3); }
    if (!issued) { errors.issued = '【空】请填写体检出具日期。'; bump(3); }
    if (!expires) { errors.expires = '【空】请填写体检到期日期。'; bump(3); }
    if (issued && expires) {
      const issuedAt = new Date(`${issued}T00:00:00+08:00`).getTime();
      const expiresAt = new Date(`${expires}T00:00:00+08:00`).getTime();
      if (!(expiresAt > issuedAt)) { errors.expires = '【格式】到期日须晚于出具日。'; bump(3); }
      else if (expiresAt <= Date.now()) { errors.expires = '【格式】体检报告已过期，请更新有效报告。'; bump(3); }
    }
    if (!state.agreedTerms) { errors.agree = '【流程】请勾选确认条款后再提交审核。'; bump(4); }

    if (Object.keys(errors).length) { failFields(errors, accordion); return; }

    const cents = Math.round(price * 100);
    // Matching uses catalog names; keep leaf district/city before optional 镇/乡 annotation.
    const matchDistricts = districts.map((name) => name.split('·')[0]).filter(Boolean);
    if (!matchDistricts.length) {
      failFields({ districts: '【格式】服务区域名称无效，请重新添加。' }, 1);
      return;
    }
    const payload = {
      serviceTypes, species, districts: matchDistricts,
      priceText: `${radius} 公里内 ¥${price}`,
      bio, businessName, linkedPublicPetIds: [], originLatitude: origin.latitude, originLongitude: origin.longitude,
      serviceRadiusM: Math.round(radius * 1000),
      tierPricing: [{ maxDistanceM: Math.round(radius * 1000), priceCents: cents }],
      healthReportMediaId: state.reportId,
      healthReportIssuedAt: new Date(`${issued}T00:00:00+08:00`).toISOString(),
      healthReportExpiresAt: new Date(`${expires}T00:00:00+08:00`).toISOString(),
      experienceDocumentIds: (state.experienceDocs || []).map((doc) => doc.id),
    };
    await perform(async () => {
      try {
        await jsonPost('/api/provider-applications', payload);
      } catch (error) {
        const message = error && error.message ? String(error.message) : '提交没有完成';
        if (/区域|district|服务范围/i.test(message)) failFields({ districts: `【格式】${message}` }, 1);
        else if (/体检|报告|health/i.test(message)) failFields({ report: `【格式】${message}` }, 3);
        else if (/坐标|出发点|经纬|半径/i.test(message)) failFields({ origin: `【格式】${message}` }, 1);
        else if (/报价|价格|tier/i.test(message)) failFields({ price: `【格式】${message}` }, 2);
        else { state.error = message; rerender(); }
        throw error;
      }
      state.draft = null;
      state.editingApplication = false;
      state.viewingMaterials = false;
      clearFieldErrors();
      try {
        const mode = await jsonPost('/api/auth/view-mode', { mode: 'sitter' });
        if (mode && !mode.registrationRequired) sessionStorage.removeItem('petworld_sitter_registration');
      } catch { /* The application is saved; the owner can switch views again. */ }
    }, '资料已提交，等待人工审核');
  }
  function updateAcceptButton() {
    const button = document.getElementById('sitter-accept-button');
    const review = state.order && state.order.contractReview;
    const tasks = review && review.current && review.current.plan && review.current.plan.tasks;
    const ready = review && review.canProviderConfirm && review.current && Array.isArray(tasks) && tasks.length > 0 && document.getElementById('sitter-quote-consent')?.checked && document.getElementById('sitter-terms-consent')?.checked;
    if (button) { button.disabled = !ready; button.className = `w-full py-2.5 rounded-xl font-hand text-lg ${ready ? 'coral-sticker-btn' : 'bg-[#F1E6D9] text-[#B7A294]'}`; }
  }
  async function acceptOrder() {
    const order = state.order, review = order && order.contractReview;
    if (!order || order.status !== 'PROVIDER_PENDING' || !review || !review.current || !review.canProviderConfirm || !Array.isArray(review.current.plan && review.current.plan.tasks) || !review.current.plan.tasks.length || !document.getElementById('sitter-quote-consent')?.checked || !document.getElementById('sitter-terms-consent')?.checked) { state.error = '请先核对照护任务、报价和取消条款。'; rerender(); return; }
    await perform(async () => { await jsonPost(`/api/orders/${encodeURIComponent(order.id)}/provider-accept`, { contractId: review.current.contractId, contractHash: review.current.contractHash, quoteCents: review.quoteCents, acceptQuote: true, acceptCancellationTerms: true }); }, '接单成功，任务线已生成');
    if (state.order && state.order.status === 'CONFIRMED') { appState.currentPage = 'line'; rerender(); }
  }
  async function locationAction(phase, demo) {
    const visit = state.order && state.order.visitsV13 && state.order.visitsV13[0];
    if (!visit) { state.error = '任务尚未生成，不能提交定位。'; rerender(); return; }
    try {
      // 演示定位：只声明 demo，坐标由服务端取订单的服务位置填入（任何地区都能演示）
      const coords = demo ? { demo: true } : await location();
      await perform(async () => { await jsonPost(`/api/visits/${encodeURIComponent(visit.id)}/${phase}`, { ...coords, idempotencyKey: key() }); }, phase === 'check-out' ? '签退已提交，报告以服务端结果为准' : '定位已提交，请查看核验状态');
      // 签退后直接把服务报告（含 AI 总结）显示出来，不用再去点“查看服务报告”
      if (phase === 'check-out' && !state.error) await showReport();
    } catch (error) { state.error = error.message; rerender(); }
  }
  async function openCamera(taskId, role) {
    if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) { state.error = '当前环境无法打开站内相机；请使用 HTTPS 或 localhost 并允许相机权限。'; rerender(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      state.camera = { taskId, role }; state.cameraStream = stream; rerender();
      const video = document.getElementById('sitter-camera-video');
      if (video) { video.srcObject = stream; await video.play(); }
    } catch { state.error = '相机没有授权或无法启动；可在正式任务页请求人工确认。'; rerender(); }
  }
  function closeCamera() { if (state.cameraStream) state.cameraStream.getTracks().forEach(track => track.stop()); state.cameraStream = null; state.camera = null; rerender(); }
  async function snapCamera() {
    const camera = state.camera, video = document.getElementById('sitter-camera-video');
    if (camera && video && !video.videoWidth) {
      await new Promise((resolve) => {
        const done = () => { video.removeEventListener('loadeddata', done); video.removeEventListener('loadedmetadata', done); clearTimeout(timer); resolve(); };
        const timer = setTimeout(done, 2500);
        video.addEventListener('loadeddata', done, { once: true });
        video.addEventListener('loadedmetadata', done, { once: true });
        if (video.videoWidth) done();
      });
    }
    if (!camera || !video || !video.videoWidth) { state.error = '相机画面尚未准备好，请稍后重试。'; rerender(); return; }
    const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    const shotAt = new Date();
    PetWorldPhoto.stampCanvas(canvas, ['拍摄时间 ' + PetWorldPhoto.formatTime(shotAt) + '（手机系统时间）', '山海同栖 · ' + roleName(camera.role) + ' · 站内相机']);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob) { state.error = '照片生成失败，请重试。'; rerender(); return; }
    closeCamera();
    await uploadEvidence(camera.taskId, camera.role, blob, 'CAMERA', { capturedAt: shotAt, capturedAtSource: 'DEVICE_CLOCK' });
  }
  const roleName = role => role === 'BEFORE' ? '前图' : role === 'AFTER' ? '后图' : '单张照片';
  /** 上传一张证据：先领一次性采集凭据，再上传；服务端核验（含图片内容检查）后返回结果。 */
  async function uploadEvidence(taskId, role, blob, source, meta) {
    await cardAction(taskId, async () => {
      const token = await request(`/api/tasks/${encodeURIComponent(taskId)}/capture-token`, { method: 'POST' });
      if (!token || !token.token) throw new Error('未取得一次性拍摄凭据，照片没有上传。');
      const form = new FormData();
      form.append('file', new File([blob], `task-${role}.jpg`, { type: blob.type || 'image/jpeg' }));
      form.append('evidenceRole', role); form.append('captureToken', token.token); form.append('idempotencyKey', key());
      if (source) form.append('captureSource', source);
      if (meta && meta.capturedAt) { form.append('capturedAt', meta.capturedAt.toISOString()); form.append('capturedAtSource', meta.capturedAtSource); }
      return request(`/api/tasks/${encodeURIComponent(taskId)}/evidences`, { method: 'POST', body: form });
    }, result => {
      const vision = result && result.verification ? V().findings(result.verification).find(item => item.kind === 'vision') : null;
      return vision ? `${vision.icon} ${vision.title}` : '照片已由服务端接收，请查看核验结果';
    }, '正在上传并核验。若开启了图片内容检查，需要几秒，请稍候…');
  }
  async function uploadFile(taskId, role, input) {
    const file = input && input.files && input.files[0];
    if (input) input.value = '';
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 10 * 1024 * 1024) { state.error = '仅支持不超过 10MB 的 JPEG、PNG 或 WebP 图片。'; rerender(); return; }
    const shot = PetWorldPhoto.captureTimeOf(file, await file.arrayBuffer(), new Date());
    await uploadEvidence(taskId, role, file, 'ALBUM', shot ? { capturedAt: shot.at, capturedAtSource: shot.source } : undefined);
  }
  async function submitTask(taskId) {
    const task = taskRows(state.order).find(item => item.id === taskId);
    if (!task || state.order.status !== 'IN_PROGRESS') return;
    const amountEl = document.getElementById(`sitter-amount-${taskId}`);
    const observationEl = document.getElementById(`sitter-observation-${taskId}`);
    const amount = amountEl && amountEl.value.trim();
    const observation = observationEl && observationEl.value.trim();
    const answers = {};
    document.querySelectorAll(`[data-sitter-question="${CSS.escape(taskId)}"]`).forEach(element => { if (element.value.trim()) answers[element.dataset.questionId] = element.value.trim(); });
    if (amountEl && (!amount || Number(amount) <= 0)) { state.error = '请填写实际喂食量。'; rerender(); return; }
    if (observationEl && !observation) { state.error = '请如实填写观察记录。'; rerender(); return; }
    if (questionsFor(task).some(q => !answers[q.id])) { state.error = '请填写协议要求的核验问题。'; rerender(); return; }
    const evidence = rolesFor(task);
    if (evidence.some(role => !(task.evidences || []).some(item => item.evidenceRole === role))) { state.error = '请按协议提交必需的照片证据。'; rerender(); return; }
    await cardAction(taskId, async () => { await jsonPost(`/api/tasks/${encodeURIComponent(taskId)}/submission`, { ...(amount ? { amountG: Number(amount) } : {}), ...(Object.keys(answers).length ? { answers } : {}), ...(observation ? { observation } : {}), idempotencyKey: key() }); }, '任务记录已提交，核验结果以服务端为准');
  }
  /** 撤销已上传的照片（拍错、传错）：服务端保留证据并标记撤回，任务回到待提交，可以重新拍摄上传。 */
  async function withdrawEvidence(evidenceId, taskId) {
    const reason = window.prompt('填写撤回原因。原件和历史记录会保留，撤回后请重新上传。', '拍错或传错照片');
    if (reason === null) return;
    if (!reason.trim() || reason.trim().length > 500) { state.error = '请填写 1～500 字的撤回原因'; rerender(); return; }
    await cardAction(taskId, async () => { await request(`/api/evidences/${encodeURIComponent(evidenceId)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: reason.trim() }) }); }, '照片已撤销，可以重新拍摄上传', '正在撤销…');
  }
  async function recheck(issueId, taskId) { await cardAction(taskId, async () => { await request(`/api/issues/${encodeURIComponent(issueId)}/recheck`, { method: 'POST' }); }, '已请求重新核验', '正在重新核验…'); }
  async function showReport() {
    if (!state.order) return;
    try {
      const data = await request(`/api/orders/${encodeURIComponent(state.order.id)}/reports/latest`);
      if (!data || !data.report) throw new Error('服务报告尚未生成，请稍后刷新。');
      state.report = data.report;
      rerender();
    } catch (error) { state.error = error.message; rerender(); }
  }
  // 自动刷新：主人通过、验收或重新选择后，宠托师界面几秒内就能看到。
  // 填资料表单 / 打字 / 拍照 / 任务详情时不刷新，避免整页闪烁并冲掉输入。
  setInterval(() => {
    if (document.visibilityState !== 'visible' || typeof appState === 'undefined' || appState.role !== 'sitter') return;
    if (!state.overview || state.loading || state.detailLoading || state.busy || state.camera || state.cameraStream || walk.watching) return;
    if (needsApplicationForm() || state.editingApplication) return;
    const active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(active.tagName)) return;
    if (document.querySelector('[data-sitter-application-form]')) return;
    if (taskDialog && taskDialog.open) return;
    void refreshOverview(true);
    if (state.selectedId) void refreshOrder(state.selectedId);
  }, 8000);
  // Wait for regions.json so cascading selects don't flash empty.
  if (window.PetWorldDistricts && window.PetWorldDistricts.ready) {
    void window.PetWorldDistricts.ready.then(() => {
      if (typeof appState !== 'undefined' && appState.role === 'sitter' && needsApplicationForm()) rerender();
    });
  }
  window.PetWorldSitter = {
    openTask, closeTask, syncTaskDialog,
    renderTasks() { ensureOverview(); if (state.loading || !state.overview) return `${notice()}${sticker(state.error ? '任务暂时打不开' : '正在加载任务', state.error || '读取真实资料与订单。', state.error ? '<a href="/login" class="pw-btn pw-btn-primary">去登录</a>' : '')}`; return state.view === 'detail' ? detail() : tasksList(); },
    renderLine() { ensureOverview(); if (state.loading || !state.overview) return `${notice()}${sticker('正在加载任务线', state.error || '读取真实订单。')}`; return line(); },
    renderProfile() { ensureOverview(); if (state.loading || !state.overview) return `${notice()}${sticker('正在加载资料', state.error || '读取当前账号。')}`; return profile(); },
    retry() { state.error = ''; void refreshOverview(true); if (state.selectedId) void refreshOrder(state.selectedId); },
    openOrder(id) { state.view = 'detail'; void refreshOrder(id); rerender(); },
    showActiveOrderList() { state.view = 'list'; state.order = null; state.selectedId = ''; },
    back() { state.view = 'list'; state.order = null; state.selectedId = ''; rerender(); },
    uploadFile(taskId, role, input) { void uploadFile(taskId, role, input); },
    renderReadonlyLine(order) { return readonlyLine(order); },
    openLine() { appState.currentPage = 'line'; rerender(); },
    submitApplication, saveFreeProfile, startEditApplication, openMaterialsFromMe, cancelEditApplication, toggleAccordion,
    uploadReport, uploadExperience, removeExperience, getOrigin, useAreaOrigin, useDemoOrigin, updateAcceptButton, acceptOrder, locationAction,
    openCamera, closeCamera, snapCamera, submitTask, recheck, withdrawEvidence, showReport, walkStart, walkStop, walkDemo,
    areaChanged, addArea, addSpecialArea, removeArea, syncDraft: syncDraftFromDom,
  };
})();
