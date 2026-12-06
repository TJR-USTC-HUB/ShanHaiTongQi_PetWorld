/* Retain the original archive; the companion is an independent page. */
(() => {
  'use strict';
  const owner = window.petWorldOwner; if (!owner) return;
  const cache = new Map();
  const pet = () => owner.pets.find((p) => p.id === owner.selectedPetId) || owner.pets[0];
  const h = (v) => escapeHtml(String(v ?? ''));
  const href = (suffix = '', extra = '') => `/mobile-v2/pocket${suffix}?petId=${encodeURIComponent(pet()?.id || '')}${extra}`;
  function load(current) {
    if (!current || cache.has(current.id)) return;
    cache.set(current.id, null);
    fetch(`/api/pets/${encodeURIComponent(current.id)}/pocket`, { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((body) => {
      cache.set(current.id, body?.data || {}); if (pet()?.id === current.id) renderCurrentPage();
    }).catch(() => cache.set(current.id, {}));
  }
  function entry(current) {
    const info = cache.get(current.id);
    const caption = info?.stats ? `已收藏 ${info.stats.stickers} 个名场面 · ${info.stats.voices} 段原声${info.stats.unread ? ` · ${info.stats.unread} 封新明信片` : ''}` : '摸摸头、一起专注，把日常留下来';
    return `<a class="pocket-entry" href="${href()}"><span aria-hidden="true">♧</span><span><strong>${h(current.name)}的口袋陪伴</strong><small>${h(caption)}</small></span><span aria-hidden="true">↗</span></a>`;
  }
  const archive = renderArchivePage;
  renderArchivePage = function () {
    const html = archive(), current = pet(); if (!current || owner.loading) return html;
    load(current); const info = cache.get(current.id);
    const cards = (info?.orders || []).map((order) => {
      const card = info.postcards.find((p) => p.orderId === order.id);
      const url = card ? href(`/postcards/${encodeURIComponent(card.id)}`) : href('', `&orderId=${encodeURIComponent(order.id)}`);
      return `<a href="${url}"><span>${new Date(order.updatedAt).toLocaleDateString('zh-CN')} · 已完成照护</span><span>${card ? '看明信片 ✉' : '制作明信片 →'}</span></a>`;
    }).join('');
    return `${html}${entry(current)}${cards ? `<section class="pocket-history-links"><h3>照护明信片</h3>${cards}</section>` : ''}<details class="pocket-archive-manage"><summary>档案管理</summary><a href="/api/pets/${encodeURIComponent(current.id)}/pocket/export" download>导出照护档案与服务记录</a><a href="${href('', info?.twin?.keepsakeEnabledAt ? '&reopen=1' : '&confirm=1')}">${info?.twin?.keepsakeEnabledAt ? '✦ 回到星海时光馆' : `✦ 如果${h(current.name)}去了喵星 / 汪星…`}</a></details>`;
  };
  const previous = renderCurrentPage;
  renderCurrentPage = function () {
    previous();
    if (appState.currentPage === 'profile') {
      const home = document.querySelector('#main-content > div');
      if (home && !home.querySelector('[data-zhihu-connection]')) home.insertAdjacentHTML('beforeend', '<a href="/integrations/zhihu" class="pocket-entry" data-zhihu-connection><span aria-hidden="true">知</span><span><strong>连接知乎资料</strong><small>按需查看自己的创作、关注与收藏</small></span><span aria-hidden="true">↗</span></a>');
    }
    if (appState.role !== 'owner' || appState.currentPage !== 'home') return;
    const current = pet(); if (!current) return; load(current);
    const home = document.querySelector('#main-content > div');
    if (home && !home.querySelector('.pocket-entry')) home.insertAdjacentHTML('beforeend', entry(current));
  };
  if (!owner.loading) renderCurrentPage();
})();
