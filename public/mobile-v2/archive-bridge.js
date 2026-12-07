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
    return (m && sectionToView[m[1].toLowerCase()]) || window.__MOBILE_ROUTE_CONFIG__ || null;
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
    url.searchParams.delete('view');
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

  function entry(current) {
    const info = cache.get(current.id);
    const caption = info?.stats
      ? `已收藏 ${info.stats.stickers} 个名场面 · ${info.stats.voices} 段原声${info.stats.unread ? ` · ${info.stats.unread} 封新明信片` : ''}`
      : '摸摸头、一起专注，把日常留下来';
    return `<a class="pocket-entry" href="${href()}"><span aria-hidden="true">♧</span><span><strong>${h(current.name)}的口袋陪伴</strong><small>${h(caption)}</small></span><span aria-hidden="true">↗</span></a>`;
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
        <button type="button" class="pocket-btn-primary" data-seed-sample ${seeding ? 'disabled' : ''}>${seeding ? '正在导入奶糖…' : '一键导入示例宠物（奶糖）'}</button>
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
    const html = origArchive(), current = pet();
    if (!current || owner.loading) return html;
    load(current);
    const info = cache.get(current.id);
    const cards = (info?.orders || []).map((order) => {
      const card = info.postcards.find((p) => p.orderId === order.id);
      const url = card ? href(`/postcards/${encodeURIComponent(card.id)}`) : href('', `&orderId=${encodeURIComponent(order.id)}`);
      return `<a href="${url}"><span>${new Date(order.updatedAt).toLocaleDateString('zh-CN')} · 已完成照护</span><span>${card ? '看明信片 ✉' : '制作明信片 →'}</span></a>`;
    }).join('');
    return `${html}${entry(current)}${cards ? `<section class="pocket-history-links"><h3>照护明信片</h3>${cards}</section>` : ''}<details class="pocket-archive-manage"><summary>档案管理（导出 / 星海时光馆）</summary><a href="/api/pets/${encodeURIComponent(current.id)}/pocket/export" download>导出照护档案与服务记录</a><a href="${href('', info?.twin?.keepsakeEnabledAt ? '&reopen=1' : '&confirm=1')}">${info?.twin?.keepsakeEnabledAt ? '✦ 回到星海时光馆' : `✦ 如果${h(current.name)}去了喵星 / 汪星…`}</a></details>`;
  };

  const origNavigate = navigateTo;
  navigateTo = function (page) {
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
    if (!container.querySelector('.pocket-entry')) {
      container.insertAdjacentHTML('beforeend', entry(current));
    }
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
