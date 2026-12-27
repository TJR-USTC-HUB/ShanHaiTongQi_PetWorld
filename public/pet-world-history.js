/* 手机端左上角“历史会话”：支持放大镜关键词搜索、纯净新建照护对话与按时间列出每一次任务。 */
(function () {
  'use strict';
  const state = { open: false, loading: false, error: '', items: [], mode: 'owner', searchOpen: false, query: '' };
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

  function syncSearchUi() {
    const bar = document.getElementById('history-search-bar');
    const toggle = document.querySelector('[data-history-search-toggle]');
    if (bar) bar.classList.toggle('hidden', !state.searchOpen);
    if (toggle) toggle.setAttribute('aria-expanded', state.searchOpen ? 'true' : 'false');
    const createBtn = document.querySelector('[data-history-create]');
    if (createBtn) createBtn.hidden = state.mode !== 'owner';
  }

  function filteredItems() {
    const q = state.query.trim().toLowerCase();
    if (!q) return state.items;
    return state.items.filter((item) => {
      const hay = `${item.title || '新对话'} ${describe(item)} ${formatTime(item.updatedAt)}`.toLowerCase();
      return hay.includes(q);
    });
  }

  function render() {
    const list = document.getElementById('history-list');
    const sub = document.getElementById('history-sub');
    if (!list) return;
    syncSearchUi();
    if (sub) sub.textContent = state.mode === 'sitter' ? '已完成的服务订单' : '每次任务的内容和时间';
    if (state.loading && !state.items.length) { list.innerHTML = '<p class="text-base text-[#9A8578] py-6 text-center" role="status">正在读取历史会话…</p>'; return; }
    if (state.error) { list.innerHTML = `<p class="text-base text-[#B5442E] py-6 text-center" role="alert">${esc(state.error)}</p><button onclick="PetWorldHistory.reload()" class="pw-btn pw-btn-primary mx-auto" style="display:flex">重试</button>`; return; }
    const rows = filteredItems();
    if (!rows.length) {
      list.innerHTML = state.query.trim()
        ? '<p class="text-sm text-[#9A8578] py-6 text-center">没有找到匹配的历史会话</p>'
        : '<p class="text-base text-[#9A8578] py-6 text-center" data-history-empty>还没有历史会话。点击右上角「新建会话」即可开始新对话。</p>';
      return;
    }
    const current = currentId();
    const avatar = () => (typeof window.petWorldIcon === 'function'
      ? window.petWorldIcon('owner', 'owner-pet-cat', 22, true)
      : '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="9" cy="10" r="1.2"/><circle cx="15" cy="10" r="1.2"/><path d="M8.5 15c1.2 1.2 5.8 1.2 7 0"/></svg>');
    list.innerHTML = rows.map((item) => `<div class="history-row ${item.id === current ? 'current' : ''}" data-history-item>
      <button type="button" class="history-row-main" onclick="PetWorldHistory.pickById('${esc(item.id)}')">
        <span class="history-row-avatar" aria-hidden="true">${avatar()}</span>
        <span class="min-w-0 flex-1"><span class="history-title block text-[15px] font-bold text-[#3B2B21] truncate">${esc(item.title || '新对话')}</span><span class="block text-sm text-[#9A8578] mt-0.5">${esc(describe(item))}</span></span>
        <span class="shrink-0 text-sm text-[#9A8578] pt-0.5" data-history-time>${esc(formatTime(item.updatedAt))}</span>
      </button>
      ${state.mode === 'owner' ? `<button type="button" class="history-row-delete" data-testid="history-delete" aria-label="彻底删除会话" title="彻底删除" onclick="PetWorldHistory.remove('${esc(item.id)}')">删除</button>` : ''}
    </div>`).join('');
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
    toggleSearch() {
      state.searchOpen = !state.searchOpen;
      syncSearchUi();
      if (state.searchOpen) {
        setTimeout(() => { document.getElementById('history-search-input')?.focus(); }, 30);
      } else if (state.query) {
        state.query = '';
        const input = document.getElementById('history-search-input');
        if (input) input.value = '';
        render();
      }
    },
    setQuery(val) {
      state.query = String(val ?? '');
      render();
    },
    clearQuery() {
      state.query = '';
      const input = document.getElementById('history-search-input');
      if (input) { input.value = ''; input.focus(); }
      render();
    },
    async startNew() {
      const button = document.querySelector('[data-history-create]');
      if (button?.disabled) return;
      if (button) button.disabled = true;
      if (typeof window.ownerStartNewChat === 'function') {
        try {
          const ok = await window.ownerStartNewChat();
          if (ok) setOpen(false);
        } finally {
          if (button) button.disabled = false;
        }
        return;
      }
      if (button) button.disabled = false;
      setOpen(false);
      if (typeof navigateTo === 'function') navigateTo('publish');
    },
    pickById(id) {
      const item = state.items.find(x => x.id === id);
      if (!item) return;
      setOpen(false);
      if (state.mode === 'sitter') {
        if (typeof navigateTo === 'function') navigateTo('tasks');
        if (window.PetWorldSitter) window.PetWorldSitter.openOrder(item.orderId);
        return;
      }
      if (typeof window.ownerOpenSession === 'function') window.ownerOpenSession(item.id, item.orderId || '');
    },
    pick(index) {
      const item = filteredItems()[index];
      if (item) this.pickById(item.id);
    },
    async remove(id) {
      if (!id || state.mode !== 'owner') return;
      if (!window.confirm('彻底删除该会话？对话记录不可恢复（已建订单不受影响）。')) return;
      try {
        const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        });
        const body = await response.json().catch(() => null);
        if (response.status === 401) {
          location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
          return;
        }
        if (!response.ok) throw new Error(body?.error?.message || '删除失败，请稍后重试');
        state.items = state.items.filter((item) => item.id !== id);
        if (currentId() === id && typeof window.ownerStartNewChat === 'function') {
          await window.ownerStartNewChat();
        }
        render();
      } catch (error) {
        state.error = error instanceof Error ? error.message : '删除失败，请稍后重试';
        render();
      }
    },
  };
})();
