/* 手机端左上角“历史会话”：一长一短两道横线的按钮，点开抽屉，按时间列出每一次任务。
 * 标题是任务内容的概括（由服务端生成），右侧小字是时间。主人付款后，这次会话自动进入这里。 */
(function () {
  'use strict';
  const state = { open: false, loading: false, error: '', items: [], mode: 'owner' };
  const TZ = 'Asia/Shanghai';
  const orderStatus = {
    DRAFT: '草稿', NEEDS_INFO: '待补充', PLAN_REVIEW: '方案待确认', PROVIDER_PENDING: '等待接单', CONFIRMED: '已接单',
    IN_PROGRESS: '服务中', SUBMITTED: '待验收', ACCEPTANCE_PENDING: '待验收', COMPLETED: '待付款', ARCHIVED: '已完成', CANCELLED: '已取消',
  };
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const role = () => (typeof appState !== 'undefined' && appState.role === 'sitter') ? 'sitter' : 'owner';

  function formatTime(value) {
    const time = new Date(value);
    if (Number.isNaN(time.getTime())) return '';
    const clock = time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
    const day = date => date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: TZ });
    if (day(time) === day(new Date())) return `今天 ${clock}`;
    return `${time.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', timeZone: TZ })} ${clock}`;
  }
  const money = cents => Number.isInteger(cents) ? `¥${(cents / 100).toFixed(2)}` : '';

  function describe(item) {
    if (state.mode === 'sitter') return `已完成${item.priceCents ? ` · ${money(item.priceCents)}` : ''}`;
    if (item.archived) return `已付款${item.priceCents ? ` · ${money(item.priceCents)}` : ''}`;
    if (item.orderStatus) return orderStatus[item.orderStatus] || item.orderStatus;
    return '对话中';
  }
  function currentId() {
    const owner = window.petWorldOwner;
    return state.mode === 'owner' && owner && owner.conversation ? owner.conversation.conversationId : '';
  }

  function newChatButtonHtml() {
    const button = document.querySelector('[data-history-create]');
    if (button) button.hidden = state.mode !== 'owner';
    return '';
  }

  function render() {
    const list = document.getElementById('history-list');
    const sub = document.getElementById('history-sub');
    if (!list) return;
    if (sub) sub.textContent = state.mode === 'sitter' ? '已完成的服务订单' : '每次任务的内容和时间';
    const topBtn = newChatButtonHtml();
    if (state.loading && !state.items.length) { list.innerHTML = `${topBtn}<p class="text-base text-[#9A8578] py-6 text-center" role="status">正在读取历史会话…</p>`; return; }
    if (state.error) { list.innerHTML = `${topBtn}<p class="text-base text-[#B5442E] py-6 text-center" role="alert">${esc(state.error)}</p><button onclick="PetWorldHistory.reload()" class="pw-btn pw-btn-primary mx-auto" style="display:flex">重试</button>`; return; }
    if (!state.items.length) { list.innerHTML = `${topBtn}<p class="text-base text-[#9A8578] py-6 text-center" data-history-empty>还没有历史会话。完成一次任务并付款后，会出现在这里。</p>`; return; }
    const current = currentId();
    list.innerHTML = topBtn + state.items.map((item, index) => `<button class="history-row ${item.id === current ? 'current' : ''}" data-history-item onclick="PetWorldHistory.pick(${index})"><span class="min-w-0"><span class="history-title block text-[15px] font-bold text-[#3B2B21] truncate">${esc(item.title || '新对话')}</span><span class="block text-sm text-[#9A8578] mt-0.5">${esc(describe(item))}</span></span><span class="shrink-0 text-sm text-[#9A8578] pt-0.5" data-history-time>${esc(formatTime(item.updatedAt))}</span></button>`).join('');
  }

  async function load() {
    state.mode = role(); state.loading = true; state.error = '';
    render();
    try {
      const response = await fetch(`/api/me/history?mode=${state.mode}`, { credentials: 'same-origin', cache: 'no-store' });
      const body = await response.json().catch(() => null);
      if (response.status === 401) { location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`); return; }
      if (!response.ok) throw new Error(body && body.error && body.error.message || '历史会话暂时打不开');
      const data = body && body.data || {};
      state.items = state.mode === 'sitter' ? (data.orders || []).map(order => ({ id: order.id, orderId: order.id, title: order.title, updatedAt: order.updatedAt, priceCents: order.priceCents })) : (data.sessions || []).filter(session => !session.empty);
    } catch (error) { state.error = error instanceof Error ? error.message : '历史会话暂时打不开'; }
    finally { state.loading = false; render(); }
  }

  function setOpen(open) {
    state.open = open;
    const overlay = document.getElementById('history-overlay');
    const drawer = document.getElementById('history-drawer');
    if (overlay) overlay.classList.toggle('open', open);
    if (drawer) { drawer.classList.toggle('open', open); drawer.setAttribute('aria-hidden', open ? 'false' : 'true'); }
  }

  window.openHistory = function () { setOpen(true); void load(); };
  window.closeHistory = function () { setOpen(false); };
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && state.open) setOpen(false); });
  window.PetWorldHistory = {
    reload() { void load(); },
    async startNew() {
      const button = document.querySelector('[data-history-create]');
      if (button?.disabled) return;
      if (button) button.disabled = true;
      if (typeof window.ownerStartNewChat === 'function') {
        try { if (await window.ownerStartNewChat()) setOpen(false); }
        finally { if (button) button.disabled = false; }
        return;
      }
      if (button) button.disabled = false;
      if (typeof navigateTo === 'function') navigateTo('publish');
    },
    pick(index) {
      const item = state.items[index];
      if (!item) return;
      setOpen(false);
      if (state.mode === 'sitter') {
        if (typeof navigateTo === 'function') navigateTo('tasks');
        if (window.PetWorldSitter) window.PetWorldSitter.openOrder(item.orderId);
        return;
      }
      if (typeof window.ownerOpenSession === 'function') window.ownerOpenSession(item.id, item.orderId || '');
    },
  };
})();
