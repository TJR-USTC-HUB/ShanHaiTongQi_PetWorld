/* 宠托师手账：只展示真实领域接口返回的资料、订单和核验结果。 */
(function () {
  'use strict';
  const state = { overview: null, order: null, selectedId: '', view: 'list', loading: false, detailLoading: false, busy: false, error: '', reportId: '', reportName: '', report: null, location: null, camera: null, cameraStream: null };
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
  const sticker = (title, detail, action) => `<div class="scrap-card p-5 text-center"><p class="font-hand text-base text-[#3B2B21]">${esc(title)}</p><p class="text-[11px] text-[#9A8578] mt-2">${esc(detail)}</p>${action || ''}</div>`;
  const notice = () => state.error ? `<div role="alert" class="scrap-card p-3 border border-[#E8674A] text-[11px] text-[#A3402D]">${esc(state.error)} <button class="ml-2 underline" onclick="PetWorldSitter.retry()">重试</button></div>` : '';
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
    state.loading = true; state.error = ''; rerender();
    try {
      state.overview = await request('/api/sitter/overview');
      if (!state.reportId) state.reportId = state.overview.application && state.overview.application.healthReportMediaId || '';
    } catch (error) {
      state.error = error.status === 401 ? '请先登录，再打开宠托师工作台。' : error.message;
    } finally { state.loading = false; rerender(); }
  }
  function ensureOverview() { if (!state.overview && !state.loading && !state.error) void refreshOverview(true); }
  async function refreshOrder(id) {
    if (!id) return;
    state.selectedId = id; state.detailLoading = true; state.error = ''; rerender();
    try { state.order = (await request(`/api/orders/${encodeURIComponent(id)}`)).order; }
    catch (error) { state.order = null; state.error = error.message; }
    finally { state.detailLoading = false; rerender(); }
  }
  async function perform(action, success) {
    if (state.busy) return;
    state.busy = true; state.error = ''; rerender();
    try {
      await action();
      await refreshOverview(true);
      if (state.selectedId) await refreshOrder(state.selectedId);
      if (success) toast(success);
    } catch (error) { state.error = error.message || '操作没有完成'; rerender(); }
    finally { state.busy = false; rerender(); }
  }
  function jsonPost(url, body) { return request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
  function reportDate(value) { return value ? new Date(value).toISOString().slice(0, 10) : ''; }
  function applicationForm() {
    const app = state.overview && state.overview.application;
    const p = state.overview && state.overview.profile;
    const district = app && app.districts && app.districts[0] || p && p.districts && p.districts[0] || '海淀区';
    const pricing = Array.isArray(app && app.tierPricing) ? app.tierPricing : [];
    const tier = index => pricing[index] && Number.isInteger(pricing[index].priceCents) ? String(pricing[index].priceCents / 100) : '';
    const canResubmit = !app || app.status === 'rejected' || app.status === 'needs_more_info';
    const status = app ? (statusText[app.status] || app.status) : '尚未提交资料';
    if (!canResubmit) return `${notice()}<div class="space-y-3.5 pt-1"><header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">宠托师资料</h1><p class="text-xs text-[#9A8578]">${esc(status)} · 第 ${esc(app.version)} 版</p></header>${sticker(status, app.reviewReason || (app.status === 'approved' ? '审核通过后，可在任务页查看匹配订单。' : '已提交，等待管理员逐项人工核对。'))}<button onclick="PetWorldSitter.retry()" class="w-full py-2.5 rounded-xl border-2 border-dashed border-[#8FBEDF] text-[#5C87A8] bg-[#FFFDF9] font-hand text-sm">刷新审核状态</button></div>`;
    return `${notice()}<div class="space-y-3.5 pt-1"><header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">完善宠托师资料</h1><p class="text-xs text-[#9A8578]">${esc(status)} · 提交后由人工审核</p></header>${app && app.reviewReason ? sticker('请按意见补充', app.reviewReason) : ''}<div class="role-card p-4 relative space-y-2.5"><p class="font-hand text-base text-[#3B2B21]">服务资料</p><p class="text-[11px] text-[#5A4638]">账号昵称：${esc(state.overview.user.displayName)} · P0 仅支持猫咪上门基础照护</p><label class="block text-[11px] font-bold">服务区域<select id="sitter-district" class="field mt-1"><option value="海淀区" ${district === '海淀区' ? 'selected' : ''}>北京市海淀区</option><option value="朝阳区" ${district === '朝阳区' ? 'selected' : ''}>北京市朝阳区</option></select></label><label class="block text-[11px] font-bold">出发点<button type="button" onclick="PetWorldSitter.getOrigin()" class="ml-2 text-[#5C87A8] underline">获取当前定位</button><select id="sitter-origin" class="field mt-1"><option value="current">当前位置（请先获取定位）</option></select></label><p class="text-[10px] text-[#9A8578]">${state.location ? '当前位置已获取，仅用于服务半径匹配。' : '提交资料前请获取真实出发点；定位只用于服务范围匹配。'}</p><label class="block text-[11px] font-bold">服务半径（公里）<input id="sitter-radius" type="number" min="0.5" max="20" step="0.5" class="field mt-1" value="${esc(app && app.serviceRadiusM ? app.serviceRadiusM / 1000 : '')}" placeholder="例如 5"></label><div class="grid grid-cols-3 gap-1.5">${[0, 1, 2].map((i) => `<label class="text-[10px] font-bold">${['3 公里内', '5 公里内', '9 公里内'][i]}（元）<input id="sitter-tier-${i}" type="number" min="0" step="0.01" class="field mt-1" value="${esc(tier(i))}" placeholder="填写报价"></label>`).join('')}</div><label class="block text-[11px] font-bold">服务经验<textarea id="sitter-bio" class="field mt-1" rows="3" maxlength="2000" placeholder="说说上门照护经验">${esc(app && app.bio || '')}</textarea></label><div class="border border-dashed border-[#8FBEDF]/65 rounded-xl px-3 py-2"><p class="text-[11px] font-bold">健康体检报告</p><input id="sitter-report-file" type="file" accept="image/jpeg,image/png,application/pdf" class="hidden" onchange="PetWorldSitter.uploadReport(this)"><button type="button" onclick="document.getElementById('sitter-report-file').click()" class="text-[10px] font-bold text-[#5C87A8] underline">选择并上传 JPG、PNG 或 PDF</button><p id="sitter-report-status" class="text-[10px] text-[#9A8578]">${esc(state.reportName || (state.reportId ? '报告已上传' : '尚未上传'))}</p><div class="grid grid-cols-2 gap-2 mt-2"><label class="text-[10px]">出具日期<input id="sitter-report-issued" type="date" class="field mt-1" value="${esc(reportDate(app && app.healthReportIssuedAt))}"></label><label class="text-[10px]">到期日期<input id="sitter-report-expires" type="date" class="field mt-1" value="${esc(reportDate(app && app.healthReportExpiresAt))}"></label></div></div><button onclick="PetWorldSitter.submitApplication()" ${state.busy ? 'disabled' : ''} class="coral-sticker-btn w-full py-2.5 rounded-xl font-hand text-base">${state.busy ? '正在提交' : '提交人工审核'}</button><p class="text-[10px] text-[#9A8578] text-center">提交后状态为待审核；只有管理员通过后才能接单。</p></div></div>`;
  }
  function orderCard(row) {
    return `<button onclick="PetWorldSitter.openOrder('${esc(row.id)}')" class="scrap-card p-3.5 w-full text-left active:scale-[0.99] transition-transform"><div class="flex items-start justify-between gap-2"><div><h3 class="font-hand text-base text-[#3B2B21]">上门照护 · ${esc(row.pet && row.pet.name || '猫咪')}</h3><p class="text-[10.5px] text-[#9A8578] mt-1">${esc(date(row.updatedAt))} · ${esc(row.district || '区域待确认')} · ${esc(statusText[row.status] || row.status)}</p></div><span class="font-hand text-base text-[#E8674A]">${esc(money(row.priceCents))}</span></div></button>`;
  }
  function tasksList() {
    const data = state.overview;
    if (!data) return '';
    const p = data.profile;
    if (!p || p.status !== 'approved' || !p.isListed) return applicationForm();
    const orders = data.orders || [];
    const pending = [...(data.recommended || []), ...orders.filter(o => o.status === 'PROVIDER_PENDING')];
    const active = orders.filter(o => ['CONFIRMED', 'IN_PROGRESS', 'SUBMITTED', 'ACCEPTANCE_PENDING'].includes(o.status));
    const history = orders.filter(o => ['COMPLETED', 'ARCHIVED'].includes(o.status));
    return `${notice()}<div class="space-y-3.5 pt-1"><header class="flex items-center justify-between px-1"><div><h1 class="font-hand text-xl text-[#3B2B21]">可接任务</h1><p class="text-xs text-[#9A8578]">按真实订单状态展示；接单后才看详细地址</p></div><span class="postmark-stamp w-11 h-11 text-[9px] font-bold"><span>人工</span><span>通过</span></span></header><div class="role-card p-3 flex items-center justify-between"><div><p class="text-xs font-bold text-[#3B2B21]">${esc(data.user.displayName)}</p><p class="text-[10px] text-[#5C87A8]">${esc(p.districts.join('、'))}</p></div><span class="text-[10px] text-[#5C87A8]">资料审核通过</span></div><h2 class="font-hand text-sm">待接单 · ${pending.length}</h2>${pending.length ? pending.map(orderCard).join('') : sticker('暂无可接任务', '有符合服务范围且待你接单的订单时，会出现在这里。')}<h2 class="font-hand text-sm">进行中的任务 · ${active.length}</h2>${active.length ? active.map(orderCard).join('') : sticker('暂无进行中任务', '接受订单后可在任务线逐项提交证据。')}<h2 class="font-hand text-sm">已完成 · ${history.length}</h2>${history.slice(0, 3).map(orderCard).join('') || '<p class="text-[11px] text-[#9A8578]">还没有已完成订单。</p>'}</div>`;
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
      return `${notice()}<div class="space-y-3 pt-1"><button onclick="PetWorldSitter.back()" class="text-xs text-[#5A4638] bg-[#FDEBDA] px-2.5 py-1 rounded-full border border-[#9A8578]/30">← 返回</button><div class="scrap-card p-4"><h2 class="font-hand text-lg">候选照护任务 · ${esc(order.pet && order.pet.species || '猫咪')}</h2><p class="text-[11px] text-[#5A4638] mt-2">服务区域：${esc(order.district || '待确认')}</p><p class="text-[11px] text-[#9A8578] mt-2">等待主人选择你作为服务方。选定后可查看照护方案、报价和取消条款，并自行决定是否确认接单。</p></div></div>`;
    }
    const review = order.contractReview || {};
    const plan = review.current && review.current.plan;
    const items = plan && Array.isArray(plan.tasks) ? plan.tasks : [];
    const canAccept = order.status === 'PROVIDER_PENDING' && review.canProviderConfirm && review.current && items.length > 0;
    const terms = review.cancellationProposal || '取消条款尚未提供';
    const address = accepted.has(order.status) && order.serviceAddress ? `${order.serviceAddress.city}${order.serviceAddress.district}${order.serviceAddress.detail}` : accepted.has(order.status) ? '本单尚未保存详细地址，请联系主人确认' : '接单后才可查看详细地址';
    return `${notice()}<div class="space-y-3 pt-1"><header class="flex items-center justify-between px-1"><button onclick="PetWorldSitter.back()" class="text-xs text-[#5A4638] bg-[#FDEBDA] px-2.5 py-1 rounded-full border border-[#9A8578]/30">← 返回</button><span class="text-[10px] text-[#9A8578]">任务详情</span></header><div class="scrap-card p-4 pt-5 relative"><div class="washi-tape-blue -top-2.5 left-1/2 -translate-x-1/2 -rotate-1"></div><div class="flex items-center justify-between mb-2"><h2 class="font-hand text-lg text-[#3B2B21]">上门照护 · ${esc(order.pet && order.pet.name || '猫咪')}</h2><span class="text-[10px] font-bold text-[#5C87A8]">${esc(statusText[order.status] || order.status)}</span></div><p class="text-[11px] text-[#5A4638]">服务区域：${esc(order.district || '待确认')} · 报价：${esc(money(review.quoteCents == null ? order.priceCents : review.quoteCents))}</p><p class="text-[11px] text-[#5A4638] mt-1">服务地址：${esc(address)}</p><hr class="stitch-divider"><h3 class="font-hand text-sm">照护约定 · ${esc(review.current && review.current.version ? `第 ${review.current.version} 版` : '待生成')}</h3>${items.length ? `<ul class="space-y-1 mt-2 text-[11px] text-[#5A4638]">${items.map(item => `<li>· ${esc(item.title || item.code)}：${esc(item.instruction || '')} · 证据 ${esc((item.requiredEvidence || []).join('、') || '文字记录')}</li>`).join('')}</ul>` : `<p class="text-[11px] text-[#9A8578] mt-2">${order.status === 'PROVIDER_PENDING' ? '待确认协议任务尚未向服务方提供，不能盲接单。' : '接单后会显示真实任务线。'}</p>`}${plan && plan.specialRequirements && plan.specialRequirements.length ? `<p class="text-[10px] text-[#5A4638] mt-2">注意：${esc(plan.specialRequirements.map(item => item.text).join('；'))}</p>` : ''}${plan && plan.prohibitions && plan.prohibitions.length ? `<p class="text-[10px] text-[#A3402D] mt-1">禁止：${esc(plan.prohibitions.map(item => item.text).join('；'))}</p>` : ''}<p class="text-[10px] text-[#9A8578] mt-2">取消条款：${esc(terms)}</p>${order.status === 'PROVIDER_PENDING' ? `<div class="mt-3 space-y-2"><label class="flex gap-2 text-[11px]"><input id="sitter-quote-consent" type="checkbox" onchange="PetWorldSitter.updateAcceptButton()">我确认服务方报价</label><label class="flex gap-2 text-[11px]"><input id="sitter-terms-consent" type="checkbox" onchange="PetWorldSitter.updateAcceptButton()">我同意上述取消条款及照护任务</label><button id="sitter-accept-button" onclick="PetWorldSitter.acceptOrder()" disabled class="w-full py-2.5 rounded-xl font-hand text-base bg-[#F1E6D9] text-[#B7A294]">${window.petWorldIcon('sitter', 'sitter-accept-order', 18)} ${canAccept ? '勾选后接受任务' : '协议任务未齐，暂不能接单'}</button></div>` : `<button onclick="PetWorldSitter.openLine()" class="coral-sticker-btn w-full mt-3 py-2.5 rounded-xl font-hand text-base">${window.petWorldIcon('sitter', 'sitter-task-checklist', 18)} 查看真实任务线 →</button>`}</div></div>`;
  }
  function rolesFor(task) { return Array.isArray(task.requiredEvidence) ? task.requiredEvidence.filter(role => ['BEFORE', 'AFTER', 'SINGLE'].includes(role)) : []; }
  function questionsFor(task) { return Array.isArray(task.verificationQuestions) ? task.verificationQuestions.filter(q => q && typeof q === 'object') : []; }
  function taskForm(task) {
    const code = String(task.code || '').toUpperCase();
    const amount = code.includes('FEED') || /\d+\s*(?:克|g)/i.test(task.instruction || '');
    const observation = code.includes('OBSERVE');
    const questions = questionsFor(task);
    return `<div class="mt-2 space-y-2">${rolesFor(task).map(role => { const evidence = (task.evidences || []).filter(item => item.evidenceRole === role); return `<div class="border border-dashed border-[#8FBEDF]/60 rounded-xl p-2"><p class="text-[10px] font-bold">${esc(role === 'BEFORE' ? '前图' : role === 'AFTER' ? '后图' : '单张照片')} · 已接收 ${evidence.length} 张</p><button onclick="PetWorldSitter.openCamera('${esc(task.id)}','${role}')" ${state.busy || task.status === 'SUBMITTED' ? 'disabled' : ''} class="text-[10px] text-[#5C87A8] underline">${window.petWorldIcon('sitter', 'sitter-photo-upload', 16)} 打开站内相机</button>${evidence.map(item => `<a class="block text-[10px] text-[#5C87A8] underline" target="_blank" rel="noreferrer" href="/api/evidences/${encodeURIComponent(item.id)}/preview">查看水印预览 · ${esc(locationText[item.sourceState] || item.sourceState)}</a>`).join('')}</div>`; }).join('')}${amount ? `<label class="block text-[10px]">本次喂食量（克）<input id="sitter-amount-${esc(task.id)}" type="number" min="0.1" step="0.1" class="field mt-1" value="${esc(task.submission && task.submission.amountG || '')}"></label>` : ''}${questions.map(q => `<label class="block text-[10px]">${esc(q.prompt || '核验问题')}<input data-sitter-question="${esc(task.id)}" data-question-id="${esc(q.id || '')}" class="field mt-1" placeholder="按现场实际填写"></label>`).join('')}${observation ? `<label class="block text-[10px]">现场观察记录<textarea id="sitter-observation-${esc(task.id)}" class="field mt-1" rows="2">${esc(task.submission && task.submission.observation || '')}</textarea></label>` : ''}<button onclick="PetWorldSitter.submitTask('${esc(task.id)}')" ${state.busy || task.status === 'SUBMITTED' ? 'disabled' : ''} class="text-[11px] font-bold px-3 py-1.5 rounded-lg bg-[#5C87A8] text-white">${task.status === 'SUBMITTED' ? '已提交' : '提交任务记录'}</button>${(task.issues || []).filter(issue => !['RESOLVED', 'UNRESOLVED'].includes(issue.status)).map(issue => `<div class="text-[10px] text-[#8A5A17]">待处理：${esc(issue.reason)}<button onclick="PetWorldSitter.recheck('${esc(issue.id)}')" class="ml-2 underline">补证后重新核验</button></div>`).join('')}</div>`;
  }
  function cameraView() {
    if (!state.camera) return '';
    return `<div class="scrap-card p-3 space-y-2"><p class="text-[11px] font-bold">${window.petWorldIcon('sitter', 'sitter-photo-upload', 16)} 站内相机 · ${esc(state.camera.role)}</p><video id="sitter-camera-video" autoplay muted playsinline class="w-full rounded-xl bg-black min-h-40"></video><div class="flex gap-2"><button onclick="PetWorldSitter.snapCamera()" class="coral-sticker-btn px-3 py-2 rounded-xl text-[11px]">${window.petWorldIcon('sitter', 'sitter-photo-upload', 16)} 拍下当前画面</button><button onclick="PetWorldSitter.closeCamera()" class="px-3 py-2 rounded-xl text-[11px] border">取消</button></div><p class="text-[10px] text-[#9A8578]">只上传本次站内相机拍摄的画面；若无法授权，请使用正式任务页申请人工确认。</p></div>`;
  }
  function line() {
    const orders = state.overview && state.overview.orders || [];
    const active = orders.filter(o => ['CONFIRMED', 'IN_PROGRESS', 'SUBMITTED', 'ACCEPTANCE_PENDING'].includes(o.status));
    if (!state.selectedId && active.length) { state.selectedId = active[0].id; void refreshOrder(state.selectedId); }
    if (!active.length && !state.selectedId) return `${notice()}${sticker('还没有进行中的任务', '先在「任务」页查看待接单订单。', '<button onclick="navigateTo(\'tasks\')" class="coral-sticker-btn mt-3 px-4 py-2 rounded-xl">去任务看看 →</button>')}`;
    if (state.detailLoading || !state.order || state.order.id !== state.selectedId) return `${notice()}${sticker('正在读取任务线', '以订单真实状态为准。')}`;
    const order = state.order;
    const visit = order.visitsV13 && order.visitsV13[0];
    const tasks = visit ? taskRows(order) : [];
    const departed = Array.isArray(order.eventsV13) && order.eventsV13.some(event => event.eventType === 'PROVIDER_DEPARTED');
    const ready = tasks.length > 0 && tasks.every(task => task.status === 'SUBMITTED');
    const location = visit ? (order.status === 'IN_PROGRESS' ? visit.checkinState : visit.checkoutState) : 'PENDING';
    const reportReady = ['SUBMITTED', 'ACCEPTANCE_PENDING', 'COMPLETED', 'ARCHIVED'].includes(order.status);
    const snapshot = state.report && state.report.snapshot;
    const reportPanel = snapshot ? `<div class="scrap-card p-3.5 space-y-2"><h2 class="font-hand text-sm">服务报告 · ${esc(state.report.status === 'ACCEPTED' ? '主人已验收' : '草案待主人验收')}</h2><p class="text-[11px] text-[#5A4638]">${esc(snapshot.summary || '暂无摘要')}</p>${Array.isArray(snapshot.items) ? snapshot.items.map(item => `<p class="text-[10px]">${esc(tasks.find(task => task.id === item.taskId)?.title || '照护任务')}：${esc(taskText[item.fulfillmentState] || item.fulfillmentState)}${item.note ? ` · ${esc(item.note)}` : ''}</p>`).join('') : ''}<p class="text-[10px] text-[#9A8578]">${esc(snapshot.generationMode === 'model' ? '模型草案' : '规则草案')}；实际验收由主人确认。</p></div>` : '';
    return `${notice()}<div class="space-y-3 pt-1"><header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">任务线 · ${esc(order.pet && order.pet.name || '猫咪')}</h1><p class="text-xs text-[#9A8578]">真实任务、原始证据和核验状态</p></header><div class="role-card p-3"><p class="text-[11px] font-bold">${esc(statusText[order.status] || order.status)}</p><p class="text-[10px] text-[#5C87A8]">签到：${esc(locationText[visit && visit.checkinState || 'PENDING'])} · 签退：${esc(locationText[visit && visit.checkoutState || 'PENDING'])}</p>${accepted.has(order.status) ? `<p class="text-[10px] text-[#5A4638] mt-1">服务地址：${esc(order.serviceAddress ? `${order.serviceAddress.city}${order.serviceAddress.district}${order.serviceAddress.detail}` : '尚无详细地址，请联系主人确认')}</p>` : ''}</div>${order.status === 'CONFIRMED' && visit ? `<button onclick="PetWorldSitter.locationAction('${departed ? 'check-in' : 'depart'}')" class="coral-sticker-btn w-full py-2 rounded-xl">${window.petWorldIcon('sitter', 'sitter-checkin-arrival', 18)} ${departed ? '到达签到（获取定位）' : '我出发了（获取定位）'}</button>` : ''}${order.status === 'IN_PROGRESS' ? `<p class="text-[10px] text-[#9A8578]">当前定位：${esc(locationText[location] || location)}</p>` : ''}${cameraView()}${reportPanel}<div class="space-y-2">${tasks.length ? tasks.map((task, index) => `<div class="flex gap-2.5"><div class="step-dot ${task.status === 'SUBMITTED' ? 'done' : ''}">${task.status === 'SUBMITTED' ? '✓' : index + 1}</div><div class="scrap-card p-3 flex-1"><div class="flex justify-between gap-2"><strong class="text-xs">${esc(task.title)}</strong><span class="text-[9px]">${esc(taskText[task.fulfillmentState] || task.status)}</span></div><p class="text-[10px] text-[#5A4638] mt-1">${esc(task.instruction)}</p>${order.status === 'IN_PROGRESS' ? taskForm(task) : ''}</div></div>`).join('') : sticker('任务尚未生成', '服务方确认协议后才会生成任务。')}</div>${order.status === 'IN_PROGRESS' ? `<button onclick="PetWorldSitter.locationAction('check-out')" ${ready ? '' : 'disabled'} class="w-full py-2.5 rounded-xl font-hand text-base ${ready ? 'coral-sticker-btn' : 'bg-[#F1E6D9] text-[#B7A294]'}">${ready ? '提交离开定位并生成报告草案' : '完成任务后才能签退'}</button>` : ''}${reportReady ? `<button onclick="PetWorldSitter.showReport()" class="w-full py-2.5 rounded-xl border-2 border-dashed border-[#8FBEDF] text-[#5C87A8] bg-[#FFFDF9] font-hand text-sm">${window.petWorldIcon('owner', 'owner-report-doc', 18)} 查看服务报告草案 →</button>` : ''}</div>`;
  }
  function profile() {
    const overview = state.overview;
    const p = overview.profile;
    const orders = overview.orders || [];
    const done = orders.filter(o => ['COMPLETED', 'ARCHIVED'].includes(o.status));
    const simulated = done.reduce((sum, order) => sum + (order.billingEntriesV13 || []).filter(item => item.state === 'SIMULATED').reduce((part, item) => part + item.providerShareCents, 0), 0);
    return `${notice()}<div class="space-y-3.5 pt-1"><header class="px-1"><h1 class="font-hand text-xl text-[#3B2B21]">我的 · 宠托师</h1><p class="text-xs text-[#9A8578]">只显示当前账号的真实记录</p></header><div class="role-card p-4"><p class="font-hand text-lg">${esc(overview.user.displayName)}</p><p class="text-[10px] text-[#5C87A8]">${esc(p ? statusText[p.status] || p.status : '尚未提交资料')} · ${esc(p && p.districts.join('、') || '区域待填写')}</p><div class="grid grid-cols-2 gap-2 text-center mt-3"><div><strong class="font-hand text-lg">${done.length}</strong><p class="text-[10px]">已完成订单</p></div><div><strong class="font-hand text-lg">${esc(money(simulated))}</strong><p class="text-[10px]">${window.petWorldIcon('sitter', 'sitter-fee-record', 16)} 模拟服务方分录</p></div></div><p class="text-[10px] text-[#9A8578] mt-2">模拟费用未发生真实收款；无已验证评价数据时不展示评分。</p></div><div class="scrap-card p-3.5"><h2 class="font-hand text-sm">最近完成</h2>${done.length ? done.slice(0, 5).map(orderCard).join('') : '<p class="text-[11px] text-[#9A8578] mt-2">还没有已完成订单。</p>'}</div><button onclick="toggleRole()" class="w-full py-2.5 rounded-xl border-2 border-dashed border-[#8FBEDF] text-[#5C87A8] bg-[#FFFDF9] font-hand text-sm">切换回主人手账 →</button></div>`;
  }
  async function location() {
    if (!navigator.geolocation || !window.isSecureContext) throw new Error('当前环境无法安全获取定位；请在 HTTPS 或 localhost 打开并允许定位。');
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
      pos => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracyM: pos.coords.accuracy }),
      () => reject(new Error('定位没有授权或超时，请检查浏览器权限后重试。')),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    ));
  }
  async function getOrigin() {
    try {
      state.location = await location();
      const option = document.querySelector('#sitter-origin option[value="current"]');
      if (option) option.disabled = false;
      const select = document.getElementById('sitter-origin');
      if (select) select.value = 'current';
      toast('当前位置已获取');
    } catch (error) { state.error = error.message; rerender(); }
  }
  async function uploadReport(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const status = document.getElementById('sitter-report-status');
    if (status) status.textContent = '正在上传报告…';
    try {
      const form = new FormData(); form.append('file', file);
      const uploaded = await request('/api/provider-applications/report', { method: 'POST', body: form });
      state.reportId = uploaded.documentId; state.reportName = file.name;
      if (status) status.textContent = `已上传：${file.name}`;
    } catch (error) { state.error = error.message; if (status) status.textContent = `上传失败：${error.message}`; }
  }
  async function submitApplication() {
    const read = id => document.getElementById(id);
    const district = read('sitter-district') && read('sitter-district').value;
    const origin = state.location;
    const radius = Number(read('sitter-radius') && read('sitter-radius').value);
    const tier = [0, 1, 2].map((i) => Number(read(`sitter-tier-${i}`) && read(`sitter-tier-${i}`).value));
    const bio = read('sitter-bio') && read('sitter-bio').value.trim();
    const issued = read('sitter-report-issued') && read('sitter-report-issued').value;
    const expires = read('sitter-report-expires') && read('sitter-report-expires').value;
    if (!origin || !Number.isFinite(radius) || radius < 0.5 || radius > 20 || tier.some(value => !Number.isFinite(value) || value <= 0) || !bio || !state.reportId || !issued || !expires) {
      state.error = '请获取真实出发点，并填写服务半径、三档报价、经验、有效体检报告及日期，再提交审核。'; rerender(); return;
    }
    const cents = tier.map(value => Math.round(value * 100));
    if (cents[1] < cents[0] || cents[2] < cents[1]) { state.error = '阶梯报价不能倒挂。'; rerender(); return; }
    if (new Date(`${expires}T00:00:00+08:00`).getTime() <= Date.now()) { state.error = '体检报告已过期，请更新有效报告。'; rerender(); return; }
    const payload = {
      serviceTypes: ['CAT_HOME_VISIT'], species: ['猫'], districts: [district],
      priceText: `3 公里内 ¥${tier[0]}；5 公里内 ¥${tier[1]}；9 公里内 ¥${tier[2]}`,
      bio, linkedPublicPetIds: [], originLatitude: origin.latitude, originLongitude: origin.longitude,
      serviceRadiusM: Math.round(radius * 1000),
      tierPricing: [{ maxDistanceM: 3000, priceCents: cents[0] }, { maxDistanceM: 5000, priceCents: cents[1] }, { maxDistanceM: 9000, priceCents: cents[2] }],
      healthReportMediaId: state.reportId,
      healthReportIssuedAt: new Date(`${issued}T00:00:00+08:00`).toISOString(),
      healthReportExpiresAt: new Date(`${expires}T00:00:00+08:00`).toISOString(),
    };
    await perform(async () => {
      await jsonPost('/api/provider-applications', payload);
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
    if (button) { button.disabled = !ready; button.className = `w-full py-2.5 rounded-xl font-hand text-base ${ready ? 'coral-sticker-btn' : 'bg-[#F1E6D9] text-[#B7A294]'}`; }
  }
  async function acceptOrder() {
    const order = state.order, review = order && order.contractReview;
    if (!order || order.status !== 'PROVIDER_PENDING' || !review || !review.current || !review.canProviderConfirm || !Array.isArray(review.current.plan && review.current.plan.tasks) || !review.current.plan.tasks.length || !document.getElementById('sitter-quote-consent')?.checked || !document.getElementById('sitter-terms-consent')?.checked) { state.error = '请先核对照护任务、报价和取消条款。'; rerender(); return; }
    await perform(async () => { await jsonPost(`/api/orders/${encodeURIComponent(order.id)}/provider-accept`, { contractId: review.current.contractId, contractHash: review.current.contractHash, quoteCents: review.quoteCents, acceptQuote: true, acceptCancellationTerms: true }); }, '接单成功，任务线已生成');
    if (state.order && state.order.status === 'CONFIRMED') { appState.currentPage = 'line'; rerender(); }
  }
  async function locationAction(phase) {
    const visit = state.order && state.order.visitsV13 && state.order.visitsV13[0];
    if (!visit) { state.error = '任务尚未生成，不能提交定位。'; rerender(); return; }
    try {
      const coords = await location();
      await perform(async () => { await jsonPost(`/api/visits/${encodeURIComponent(visit.id)}/${phase}`, { ...coords, idempotencyKey: key() }); }, phase === 'check-out' ? '签退已提交，报告以服务端结果为准' : '定位已提交，请查看核验状态');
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
    if (!camera || !video || !video.videoWidth) { state.error = '相机画面尚未准备好，请稍后重试。'; rerender(); return; }
    const canvas = document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob) { state.error = '照片生成失败，请重试。'; rerender(); return; }
    closeCamera();
    await perform(async () => {
      const token = await request(`/api/tasks/${encodeURIComponent(camera.taskId)}/capture-token`, { method: 'POST' });
      if (!token || !token.token) throw new Error('未取得一次性拍摄凭据，照片没有上传。');
      const form = new FormData(); form.append('file', new File([blob], `task-${camera.role}.jpg`, { type: 'image/jpeg' })); form.append('evidenceRole', camera.role); form.append('captureToken', token.token); form.append('idempotencyKey', key());
      await request(`/api/tasks/${encodeURIComponent(camera.taskId)}/evidences`, { method: 'POST', body: form });
    }, '照片已由服务端接收，请查看核验结果');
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
    await perform(async () => { await jsonPost(`/api/tasks/${encodeURIComponent(taskId)}/submission`, { ...(amount ? { amountG: Number(amount) } : {}), ...(Object.keys(answers).length ? { answers } : {}), ...(observation ? { observation } : {}), idempotencyKey: key() }); }, '任务记录已提交，核验结果以服务端为准');
  }
  async function recheck(issueId) { await perform(async () => { await request(`/api/issues/${encodeURIComponent(issueId)}/recheck`, { method: 'POST' }); }, '已请求重新核验'); }
  async function showReport() {
    if (!state.order) return;
    try {
      const data = await request(`/api/orders/${encodeURIComponent(state.order.id)}/reports/latest`);
      if (!data || !data.report) throw new Error('服务报告尚未生成，请稍后刷新。');
      state.report = data.report;
      rerender();
    } catch (error) { state.error = error.message; rerender(); }
  }
  window.PetWorldSitter = {
    renderTasks() { ensureOverview(); if (state.loading || !state.overview) return `${notice()}${sticker(state.error ? '任务暂时打不开' : '正在加载任务', state.error || '读取真实资料与订单。', state.error ? '<a href="/login" class="text-[#5C87A8] underline">去登录</a>' : '')}`; return state.view === 'detail' ? detail() : tasksList(); },
    renderLine() { ensureOverview(); if (state.loading || !state.overview) return `${notice()}${sticker('正在加载任务线', state.error || '读取真实订单。')}`; return line(); },
    renderProfile() { ensureOverview(); if (state.loading || !state.overview) return `${notice()}${sticker('正在加载资料', state.error || '读取当前账号。')}`; return profile(); },
    retry() { state.error = ''; void refreshOverview(true); if (state.selectedId) void refreshOrder(state.selectedId); },
    openOrder(id) { state.view = 'detail'; void refreshOrder(id); rerender(); },
    back() { state.view = 'list'; state.order = null; state.selectedId = ''; rerender(); },
    openLine() { appState.currentPage = 'line'; rerender(); },
    submitApplication, uploadReport, getOrigin, updateAcceptButton, acceptOrder, locationAction,
    openCamera, closeCamera, snapCamera, submitTask, recheck, showReport,
  };
})();
