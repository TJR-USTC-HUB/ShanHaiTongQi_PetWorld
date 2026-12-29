/* Unified mobile router sync, pocket companion bridge, and new-user onboarding. */
(() => {
  'use strict';
  const owner = window.petWorldOwner; if (!owner) return;
  const cache = new Map();
  let seeding = false;
  let memorialOpen = false;
  let memorialSelection = '';

  const pet = () => owner.pets.find((p) => p.id === owner.selectedPetId) || owner.pets[0];
  const h = (v) => escapeHtml(String(v ?? ''));
  const href = (suffix = '', extra = '') => `/mobile/pocket${suffix}?petId=${encodeURIComponent(pet()?.id || '')}${extra}`;

  const viewToSection = {
    home: 'home',
    progress: 'service',
    report: 'service',
    orders: 'service',
    publish: 'publish',
    agreement: 'publish',
    archive: 'archive',
    profile: 'me',
  };
  const sectionToView = {
    home: { view: 'home', role: 'owner' },
    service: { view: 'progress', role: 'owner' },
    publish: { view: 'publish', role: 'owner' },
    archive: { view: 'archive', role: 'owner' },
    me: { view: 'profile', role: 'owner' },
    sitter: { view: 'tasks', role: 'sitter' },
  };

  function routeConfigFromLocation() {
    const m = location.pathname.match(/^\/mobile\/([a-z]+)\/?$/i);
    if (m) {
      const section = m[1].toLowerCase();
      const view = new URLSearchParams(location.search).get('view');
      if (section === 'service' && (view === 'report' || view === 'orders')) {
        return { view, role: 'owner' };
      }
      if (section === 'publish' && view === 'agreement') {
        return { view: 'agreement', role: 'owner' };
      }
      if (sectionToView[section]) return sectionToView[section];
    }
    return window.__MOBILE_ROUTE_CONFIG__ || null;
  }

  // Override PetWorldNavigation.initialView & currentView so bootstrap respects /mobile/<section>
  if (window.PetWorldNavigation) {
    const origInitialView = window.PetWorldNavigation.initialView;
    const origCurrentView = window.PetWorldNavigation.currentView;
    window.PetWorldNavigation.initialView = function () {
      const cfg = routeConfigFromLocation();
      if (cfg && cfg.role === 'owner') return cfg.view;
      return typeof origInitialView === 'function' ? origInitialView() : 'home';
    };
    window.PetWorldNavigation.currentView = function () {
      const cfg = routeConfigFromLocation();
      if (cfg && cfg.role === 'owner') return cfg.view;
      return typeof origCurrentView === 'function' ? origCurrentView() : 'home';
    };
  }

  function syncUrl(replace = false) {
    const section = appState.role === 'sitter' ? 'sitter' : (viewToSection[appState.currentPage] || 'home');
    const url = new URL(location.href);
    url.pathname = `/mobile/${section}`;
    if (appState.currentPage === 'report' || appState.currentPage === 'agreement' || appState.currentPage === 'orders') {
      url.searchParams.set('view', appState.currentPage);
    } else {
      url.searchParams.delete('view');
    }
    url.searchParams.delete('confirm');
    url.searchParams.delete('reopen');
    if (appState.role === 'owner') {
      const view = appState.currentPage;
      if (['agreement', 'progress', 'report'].includes(view)) {
        if (owner.selectedOrderId) url.searchParams.set('orderId', owner.selectedOrderId);
      } else url.searchParams.delete('orderId');
      if (view !== 'progress' || owner.orderPanel !== 'details') {
        url.searchParams.delete('panel');
        url.searchParams.delete('section');
      }
      if (view !== 'publish') url.searchParams.delete('conversationId');
      if (view === 'orders' && owner.orderFilter && owner.orderFilter !== 'ALL') url.searchParams.set('filter', owner.orderFilter);
      else url.searchParams.delete('filter');
      if (view !== 'archive') {
        url.searchParams.delete('tab');
        url.searchParams.delete('petId');
      }
    }
    const target = `${url.pathname}${url.search}`;
    if (`${location.pathname}${location.search}` !== target) {
      const state = ['agreement', 'progress', 'report'].includes(appState.currentPage)
        ? { section, orderListReturn: history.state?.orderListReturn }
        : { section };
      history[replace ? 'replaceState' : 'pushState'](state, '', target);
    }
  }

  function applyRouteFromPath() {
    const cfg = routeConfigFromLocation();
    if (!cfg) return;
    if (cfg.role === 'sitter') {
      if (typeof setRole === 'function') setRole('sitter', true);
      else { appState.role = 'sitter'; appState.currentPage = 'tasks'; }
    } else if (cfg.role === 'owner') {
      appState.role = 'owner';
      appState.currentPage = cfg.view || 'home';
      const params = new URLSearchParams(location.search);
      if (cfg.view === 'orders') {
        const filter = params.get('filter');
        owner.orderFilter = ['ACTIVE','VERIFY','PAY','DONE','CANCELLED','HIDDEN'].includes(filter) ? filter : 'ALL';
      }
      const hidden = cfg.view === 'orders' && owner.orderFilter === 'HIDDEN';
      if (Boolean(owner.showHiddenOrders) !== hidden) {
        owner.showHiddenOrders = hidden;
        owner.orders = [];
        if (!owner.loading) window.ownerRefreshData();
      }
      owner.orderPanel = params.get('panel') === 'details' ? 'details' : 'progress';
      owner.detailTab = params.get('section') || 'overview';
    }
  }

  function load(current) {
    if (!current || cache.has(current.id)) return;
    cache.set(current.id, null);
    fetch(`/api/pets/${encodeURIComponent(current.id)}/pocket`, { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        cache.set(current.id, body?.data || {});
        if (pet()?.id === current.id) renderCurrentPage();
      })
      .catch(() => cache.set(current.id, {}));
  }

  function renderMemorialPicker() {
    if (!memorialOpen) return;
    const choices = owner.pets.map((item) => {
      const initialized = cache.get(item.id);
      const enabled = initialized?.twin?.mode === 'KEEPSAKE';
      return `<label class="v5-memorial-choice"><input type="radio" name="memorial-pet" value="${h(item.id)}" ${memorialSelection === item.id ? 'checked' : ''}><span><strong>${h(item.name)}</strong><small>${h(item.species || '宠物')} · ${enabled ? '已开启纪念空间' : '选择后再次确认，暂不更改档案'}</small></span></label>`;
    }).join('');
    window.setV3Modal?.(`<div class="v3-modal-backdrop" data-memorial-backdrop><section class="v3-modal-card v5-memorial-dialog" role="dialog" aria-modal="true" aria-labelledby="memorial-title" aria-describedby="memorial-help"><div class="v2-modal-head"><h2 id="memorial-title" class="v2-modal-title">为谁点亮星海？</h2><button type="button" class="v2-modal-close" data-memorial-close>关闭</button></div><p id="memorial-help" class="v5-memorial-help">星海时光馆用于纪念已离世的宠物。请先选对宠物，下一步核对后才会开启；这里不会更改档案或订单。</p>${choices ? `<fieldset class="v5-memorial-options"><legend class="sr-only">选择要纪念的宠物</legend>${choices}</fieldset><button type="button" class="v2-btn-solid v5-memorial-continue" data-memorial-continue ${memorialSelection ? '' : 'disabled'}>继续确认</button>` : '<p class="v5-memorial-help">还没有宠物档案，请先到「档案」建立真实资料。</p><button type="button" class="v2-btn-outline" data-memorial-create>去建档</button>'}</section></div>`);
  }
  window.ownerOpenMemorialPicker = () => {
    memorialOpen = true;
    memorialSelection = '';
    renderMemorialPicker();
    requestAnimationFrame(() => document.querySelector('[data-memorial-close]')?.focus());
  };
  const closeMemorial = () => {
    memorialOpen = false;
    memorialSelection = '';
    window.setV3Modal?.('');
    document.querySelector('[data-testid="me-keepsake-entry"]')?.focus();
  };
  document.addEventListener('change', (event) => {
    const input = event.target;
    if (!memorialOpen || !(input instanceof HTMLInputElement) || input.name !== 'memorial-pet') return;
    if (!owner.pets.some((item) => item.id === input.value)) return;
    memorialSelection = input.value;
    const submit = document.querySelector('[data-memorial-continue]');
    if (submit) submit.disabled = false;
  });
  document.addEventListener('click', (event) => {
    if (!memorialOpen || !(event.target instanceof Element)) return;
    const target = event.target;
    if (target.closest('[data-memorial-close]') || target.matches('[data-memorial-backdrop]')) closeMemorial();
    else if (target.closest('[data-memorial-create]')) { closeMemorial(); navigateTo('archive'); }
    else if (target.closest('[data-memorial-continue]') && owner.pets.some((item) => item.id === memorialSelection)) {
      location.assign(`/mobile/pocket/keepsake?petId=${encodeURIComponent(memorialSelection)}`);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (!memorialOpen) return;
    if (event.key === 'Escape') { event.preventDefault(); closeMemorial(); return; }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(document.querySelectorAll('.v5-memorial-dialog button:not(:disabled),.v5-memorial-dialog input'));
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  });

  function onboardingCard() {
    const name = owner.user?.displayName || '朋友';
    return `<section class="pocket-onboarding-card" data-sample-onboarding>
      <div class="pocket-onboarding-head">
        <span aria-hidden="true">✦</span>
        <div>
          <strong>欢迎你，${h(name)}</strong>
          <small>还没有毛孩子档案，可以先新建自己的宠物，或一键导入示例宠物体验完整功能</small>
        </div>
      </div>
      <div class="pocket-onboarding-actions">
        <button type="button" class="pocket-btn-primary" data-seed-sample ${seeding ? 'disabled' : ''}>${seeding ? '正在导入奶牛…' : '一键导入示例宠物（奶牛）'}</button>
        <button type="button" class="pocket-btn-secondary" onclick="navigateTo('archive')">手动创建宠物</button>
      </div>
    </section>`;
  }

  async function seedSamplePet() {
    if (seeding) return;
    seeding = true;
    renderCurrentPage();
    try {
      const res = await fetch('/api/pets/seed-sample', { method: 'POST', credentials: 'same-origin' });
      if (!res.ok) throw new Error('导入示例宠物失败');
      document.dispatchEvent(new Event('petworld:sample-imported'));
      location.reload();
    } catch (e) {
      seeding = false;
      if (typeof showToast === 'function') showToast(e?.message || '导入失败，请稍后重试');
      renderCurrentPage();
    }
  }

  document.addEventListener('click', (event) => {
    const btn = event.target instanceof Element ? event.target.closest('[data-seed-sample]') : null;
    if (btn) void seedSamplePet();
  });

  const origArchive = renderArchivePage;
  renderArchivePage = function () {
    const rawHtml = origArchive(), current = pet();
    if (!current || owner.loading) return rawHtml;
    load(current);
    const info = cache.get(current.id);
    window.__petPocketCache = info || null;
    const cards = (info?.orders || []).map((order) => {
      const card = info.postcards.find((p) => p.orderId === order.id);
      const url = card ? href(`/postcards/${encodeURIComponent(card.id)}`) : href('', `&orderId=${encodeURIComponent(order.id)}`);
      return `<a href="${url}"><span>${new Date(order.updatedAt).toLocaleDateString('zh-CN')} · 已完成照护</span><span>${card ? '看明信片 ›' : '制作明信片 ›'}</span></a>`;
    }).join('');
    return `${rawHtml}${cards ? `<section class="pocket-history-links"><h3>照护明信片</h3>${cards}</section>` : ''}`;
  };

  const origNavigate = navigateTo;
  navigateTo = function (page) {
    const restoring = owner.loading && routeConfigFromLocation()?.view === page;
    origNavigate(page);
    // The first render precedes the order and pet requests. Preserve deep-link IDs.
    if (!restoring) syncUrl(false);
  };

  if (typeof setRole === 'function') {
    const origSetRole = setRole;
    setRole = function (role, restoreView) {
      origSetRole(role, restoreView);
      syncUrl(true);
    };
  }

  if (typeof toggleRole === 'function') {
    const origToggle = toggleRole;
    toggleRole = async function () {
      await origToggle();
      syncUrl(false);
    };
  }

  function updateHomeArchiveCard(current) {
    const sub = document.querySelector('[data-home-archive-sub]');
    const badge = document.querySelector('[data-home-archive-badge]');
    if (!sub || !current) return;
    const info = cache.get(current.id);
    if (info?.stats) {
      sub.textContent = `${current.name} · 已收藏 ${info.stats.stickers} 个名场面`;
      if (badge) {
        if (info.stats.unread > 0) {
          badge.textContent = `收到 ${info.stats.unread} 封明信片 ✉`;
          badge.classList.remove('hidden');
        } else {
          badge.classList.add('hidden');
        }
      }
    } else {
      sub.textContent = `${current.name} · 查看档案与照护记录`;
    }
  }

  const previous = renderCurrentPage;
  renderCurrentPage = function () {
    previous();
    if (memorialOpen && appState.role === 'owner' && ['profile', 'home'].includes(appState.currentPage)) renderMemorialPicker();
    else if (memorialOpen) closeMemorial();
    if (appState.role !== 'owner' || appState.currentPage !== 'home') return;
    const container = document.querySelector('#main-content > div');
    if (!container) return;
    const current = pet();
    if (!current && !owner.loading) {
      if (!container.querySelector('[data-sample-onboarding], [data-seed-sample]')) {
        container.insertAdjacentHTML('beforeend', onboardingCard());
      }
      return;
    }
    if (!current) return;
    load(current);
    updateHomeArchiveCard(current);
  };

  window.addEventListener('popstate', () => {
    applyRouteFromPath();
    const requestedPet = new URLSearchParams(location.search).get('petId');
    if (location.pathname === '/mobile/archive' && owner.pets.some((item) => item.id === requestedPet)) owner.selectedPetId = requestedPet;
    if (typeof applyRoleChrome === 'function') applyRoleChrome();
    if (typeof updateTabHighlight === 'function') updateTabHighlight();
    renderCurrentPage();
  });

  applyRouteFromPath();
  if (typeof applyRoleChrome === 'function') applyRoleChrome();
  if (typeof updateTabHighlight === 'function') updateTabHighlight();
  if (!owner.loading) renderCurrentPage();
})();
