/* Unified mobile router sync, pocket companion bridge, and new-user onboarding. */
(() => {
  'use strict';
  const owner = window.petWorldOwner; if (!owner) return;
  const cache = new Map();
  let seeding = false;

  const pet = () => owner.pets.find((p) => p.id === owner.selectedPetId) || owner.pets[0];
  const h = (v) => escapeHtml(String(v ?? ''));
  const href = (suffix = '', extra = '') => `/mobile/pocket${suffix}?petId=${encodeURIComponent(pet()?.id || '')}${extra}`;

  const viewToSection = {
    home: 'home',
    progress: 'service',
    report: 'service',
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
      if (section === 'service' && new URLSearchParams(location.search).get('view') === 'report') {
        return { view: 'report', role: 'owner' };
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
    if (appState.currentPage === 'report') {
      url.searchParams.set('view', 'report');
    } else {
      url.searchParams.delete('view');
    }
    url.searchParams.delete('confirm');
    url.searchParams.delete('reopen');
    if (section !== 'service' && section !== 'sitter') {
      url.searchParams.delete('orderId');
    }
    const target = `${url.pathname}${url.search}`;
    if (`${location.pathname}${location.search}` !== target) {
      history[replace ? 'replaceState' : 'pushState']({ section }, '', target);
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

  function segTabs(current) {
    return `<div class="archive-seg-tabs" role="tablist" aria-label="档案视图切换"><a href="${href()}" role="tab" aria-selected="false" class="archive-seg-tab"><svg class="v2-ico v2-ico-sm" viewBox="0 0 24 24"><path d="M4.5 9.5h15v4a7.5 7.5 0 01-15 0v-4z"/><path d="M8 9.5L9.2 6l2 2.2h1.6L14.8 6 16 9.5"/></svg><span>口袋陪伴</span></a><button type="button" role="tab" aria-selected="true" class="archive-seg-tab active"><svg class="v2-ico v2-ico-sm" viewBox="0 0 24 24"><path d="M6 4h11a2 2 0 012 2v14H6a2 2 0 01-2-2V6a2 2 0 012-2z"/><path d="M8 9h7M8 13h5"/></svg><span>档案与记录</span></button></div>`;
  }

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
    const html = `${segTabs(current)}${rawHtml}`;
    const cards = (info?.orders || []).map((order) => {
      const card = info.postcards.find((p) => p.orderId === order.id);
      const url = card ? href(`/postcards/${encodeURIComponent(card.id)}`) : href('', `&orderId=${encodeURIComponent(order.id)}`);
      return `<a href="${url}"><span>${new Date(order.updatedAt).toLocaleDateString('zh-CN')} · 已完成照护</span><span>${card ? '看明信片 ›' : '制作明信片 ›'}</span></a>`;
    }).join('');
    return `${html}${cards ? `<section class="pocket-history-links"><h3>照护明信片</h3>${cards}</section>` : ''}<details class="pocket-archive-manage"><summary>档案管理（导出 / 星海时光馆）</summary><a href="/api/pets/${encodeURIComponent(current.id)}/pocket/export" download>导出照护档案与服务记录</a><a href="${href('', info?.twin?.keepsakeEnabledAt ? '&reopen=1' : '&confirm=1')}">${info?.twin?.keepsakeEnabledAt ? '回到星海时光馆 ›' : `如果${h(current.name)}去了喵星 / 汪星…`}</a></details>`;
  };

  const origNavigate = navigateTo;
  navigateTo = function (page) {
    if (page === 'archive' && appState.role === 'owner' && pet()) {
      location.assign(href());
      return;
    }
    origNavigate(page);
    syncUrl(false);
  };

  if (typeof toggleRole === 'function') {
    const origToggle = toggleRole;
    toggleRole = function () {
      origToggle();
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
      sub.textContent = `${current.name} · 点击进入口袋陪伴`;
    }
  }

  const previous = renderCurrentPage;
  renderCurrentPage = function () {
    previous();
    if (appState.currentPage === 'profile') {
      const container = document.querySelector('#main-content > div');
      if (container && !container.querySelector('[data-zhihu-connection]')) {
        container.insertAdjacentHTML(
          'beforeend',
          '<a href="/integrations/zhihu" class="pocket-entry" data-zhihu-connection><span aria-hidden="true">知</span><span><strong>连接知乎资料</strong><small>按需查看自己的创作、关注与收藏</small></span><span aria-hidden="true">↗</span></a>',
        );
      }
    }
    if (appState.role !== 'owner' || appState.currentPage !== 'home') return;
    const container = document.querySelector('#main-content > div');
    if (!container) return;
    const current = pet();
    if (!current && !owner.loading) {
      if (!container.querySelector('[data-sample-onboarding]')) {
        container.insertAdjacentHTML('afterbegin', onboardingCard());
      }
      return;
    }
    if (!current) return;
    load(current);
    updateHomeArchiveCard(current);
  };

  window.addEventListener('popstate', () => {
    applyRouteFromPath();
    if (typeof applyRoleChrome === 'function') applyRoleChrome();
    if (typeof updateTabHighlight === 'function') updateTabHighlight();
    renderCurrentPage();
  });

  applyRouteFromPath();
  if (typeof applyRoleChrome === 'function') applyRoleChrome();
  if (typeof updateTabHighlight === 'function') updateTabHighlight();
  if (!owner.loading) renderCurrentPage();
})();
