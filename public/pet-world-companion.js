/* Companion interaction is presentation only; no write requests or model calls. */
(() => {
  'use strict';
  const model = window.PetWorldCompanionState;
  const dock = document.getElementById('pet-companion-dock');
  const avatar = document.getElementById('pet-avatar-btn');
  const picture = document.getElementById('pet-svg-container');
  const bubble = document.getElementById('pet-bubble');
  const nameTag = document.getElementById('pet-name-tag');
  const text = document.getElementById('pet-bubble-text');
  if (!model || !dock || !avatar || !picture) return;
  let temporary = null, restoreTimer = 0, holdTimer = 0, held = false, pointer = null;
  let contextKey = '', visualKey = '', lastBaseState = '', refreshing = false;
  const preferenceKey = 'petworld-companion';
  appState.companionType = 'dog';
  try { if (localStorage.getItem(preferenceKey) === 'cat') appState.companionType = 'cat'; } catch { /* Default to Alang when storage is unavailable. */ }
  const diaryButton = document.createElement('button');
  diaryButton.id = 'companion-diary-open'; diaryButton.type = 'button';
  diaryButton.textContent = '本单记录 ↗';
  bubble.append(diaryButton);
  const compact = document.createElement('div');
  compact.id = 'companion-chat-status'; compact.hidden = true;
  compact.innerHTML = '<img alt=""><span></span>';
  document.querySelector('#chat-composer > .relative')?.prepend(compact);
  const diary = document.createElement('dialog');
  diary.id = 'companion-diary'; diary.setAttribute('aria-labelledby', 'companion-diary-title');
  diary.innerHTML = '<header><h2 id="companion-diary-title"></h2><button type="button" data-close>关闭</button></header><p>只展示本单已记录的动作；报告草案仍需核对。</p><p id="companion-diary-status" role="status"></p><button type="button" data-refresh>刷新记录</button><ol id="companion-diary-list"></ol>';
  document.getElementById('app-frame').append(diary);
  const status = diary.querySelector('#companion-diary-status');
  const list = diary.querySelector('#companion-diary-list');
  const activeOrder = () => {
    const owner = window.petWorldOwner;
    return owner?.order && (!owner.selectedOrderId || owner.order.id === owner.selectedOrderId) ? owner.order : null;
  };
  const name = () => appState.companionType === 'dog' ? '阿浪' : '小栖';
  const imageSrc = scene => appState.companionType === 'dog' ? `/mascots/alang/${model.states[scene].file}.webp` : '/mascots/xiaoqi.webp';
  function makeProp(scene) {
    const prop = document.createElement('span'); prop.className = `companion-prop companion-prop-${scene}`; prop.setAttribute('aria-hidden', 'true');
    const icons = { note: 'owner-care-agreement', waiting: 'owner-archive-fish', issue: 'owner-alert-warning', diary: 'owner-report-doc' };
    if (icons[scene]) {
      const icon = document.createElement('img'); icon.src = `/icons/owner/${icons[scene]}.active.svg`; icon.alt = ''; prop.append(icon);
    } else if (scene === 'flag') {
      prop.innerHTML = '<svg viewBox="0 0 24 28"><path d="M5 26V2M6 3L21 8L6 14" fill="var(--primary-coral)" stroke="var(--text-warm)" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    } else if (scene === 'report') {
      prop.innerHTML = '<svg viewBox="0 0 28 32"><path d="M7 20L5 30L12 26L20 30L20 20" fill="var(--primary-coral)"/><circle cx="14" cy="13" r="11" fill="var(--warn-honey)" stroke="var(--text-warm)"/><ellipse cx="14" cy="16" rx="4" ry="3" fill="var(--primary-coral)"/><g fill="var(--primary-coral)"><circle cx="8" cy="11" r="2"/><circle cx="12" cy="8" r="2"/><circle cx="17" cy="8" r="2"/><circle cx="20" cy="12" r="2"/></g></svg>';
    } else prop.textContent = scene === 'idle' ? 'zZ' : model.states[scene].prop;
    return prop;
  }
  function renderRecords() {
    diary.querySelector('h2').textContent = `${name()}的本单记录`;
    const order = activeOrder();
    diary.querySelector('[data-refresh]').disabled = !order;
    const rows = model.records(order);
    list.replaceChildren();
    if (!rows.length) {
      const li = document.createElement('li');
      li.textContent = order ? '这笔订单还没有动作记录。' : '还没有关联订单，建单后可在这里查看记录。';
      list.append(li);
    }
    rows.forEach(row => {
      const li = document.createElement('li'), title = document.createElement('strong'), time = document.createElement('time');
      title.textContent = row.title;
      const timestamp = new Date(row.createdAt);
      time.textContent = Number.isNaN(timestamp.getTime()) ? '时间未提供' : timestamp.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      li.append(title, time); list.append(li);
    });
  }
  function sync() {
    const owner = window.petWorldOwner;
    const currentContext = `${appState.role}:${appState.currentPage}:${activeOrder()?.id || ''}`;
    if (contextKey && contextKey !== currentContext) {
      temporary = null; clearTimeout(restoreTimer); clearHold();
      if (diary.open) diary.close();
    }
    contextKey = currentContext;
    const base = model.derive({ order: activeOrder(), page: appState.currentPage, loading: owner?.loading, error: owner?.error });
    // A newly discovered problem must not wait behind a playful animation.
    if (base.state === 'issue' && lastBaseState !== 'issue' && temporary?.state === 'pat') { temporary = null; clearTimeout(restoreTimer); }
    lastBaseState = base.state;
    const view = temporary || base;
    appState.petMood = view.state;
    const type = appState.companionType === 'dog' ? 'dog' : 'cat';
    const nextVisualKey = `${type}:${view.state}:${view.text}`;
    dock.dataset.state = view.state; dock.dataset.companionType = type;
    if (nextVisualKey !== visualKey) {
      visualKey = nextVisualKey;
      const img = document.createElement('img');
      img.src = imageSrc(view.state); img.alt = `${name()} · ${view.label}`; img.width = 96; img.height = 96; img.draggable = false;
      picture.replaceChildren(img, makeProp(view.state));
      nameTag.textContent = `${name()} · 照护伙伴`;
      text.textContent = view.text;
      avatar.setAttribute('aria-label', `点${name()}互动，长按查看本单记录`);
      avatar.title = `点${name()}互动，长按查看本单记录`;
    }
    const publishing = appState.role === 'owner' && appState.currentPage === 'publish';
    const keyboard = window.visualViewport && window.innerHeight - window.visualViewport.height > 150;
    const editing = document.activeElement?.matches('input:not([type=checkbox]):not([type=radio]), textarea, select');
    dock.hidden = appState.role !== 'owner' || publishing || Boolean(keyboard) || Boolean(editing);
    compact.hidden = !publishing || Boolean(keyboard) || Boolean(editing);
    const compactImage = compact.querySelector('img');
    const compactSrc = imageSrc('note');
    if (compactImage.getAttribute('src') !== compactSrc) compactImage.src = compactSrc;
    compact.querySelector('span').textContent = owner?.busy ? `${name()}正在整理，确认由你决定` : `${name()}在听，告诉我照护细节吧`;
    if (diary.open) renderRecords();
    return view;
  }
  function tap() {
    if (diary.open) return;
    clearTimeout(restoreTimer);
    temporary = { state: 'pat', ...model.states.pat, text: appState.companionType === 'dog' ? '汪，听见啦～' : '呼噜呼噜，再摸摸嘛～' };
    sync();
    restoreTimer = window.setTimeout(() => { temporary = null; sync(); }, 2400);
  }
  function setCompanion(type) {
    appState.companionType = type === 'dog' ? 'dog' : 'cat';
    try { localStorage.setItem(preferenceKey, appState.companionType); } catch { /* Keep the choice for this page. */ }
    sync();
  }
  async function refresh() {
    if (refreshing || document.hidden || appState.role !== 'owner' || !activeOrder() || window.petWorldOwner?.busy) return;
    refreshing = true;
    const expectedContext = contextKey;
    try {
      const updated = await window.ownerRefreshCompanion?.();
      if (expectedContext === contextKey && updated && diary.open) status.textContent = '已读取最新记录';
    } catch {
      if (expectedContext === contextKey) {
        if (diary.open) status.textContent = '最新记录暂时未能读取，下面保留上次内容。请重试。';
        else text.textContent = '进度暂未刷新，点「本单记录」重试';
      }
    } finally { refreshing = false; }
  }
  function openDiary() {
    clearTimeout(restoreTimer);
    temporary = { state: 'diary', ...model.states.diary };
    sync(); renderRecords(); status.textContent = activeOrder() ? '正在读取最新记录…' : '';
    if (!diary.open) diary.showModal();
    void refresh();
  }
  function clearHold() { clearTimeout(holdTimer); holdTimer = 0; pointer = null; }
  avatar.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    held = false; clearHold(); pointer = { x: event.clientX, y: event.clientY };
    holdTimer = window.setTimeout(() => { held = true; openDiary(); }, 650);
  });
  avatar.addEventListener('pointermove', event => { if (pointer && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 10) { held = true; clearHold(); } });
  avatar.addEventListener('pointerup', clearHold);
  avatar.addEventListener('pointercancel', () => { held = true; clearHold(); });
  avatar.addEventListener('pointerleave', clearHold);
  avatar.addEventListener('click', event => { event.preventDefault(); if (!held) tap(); held = false; });
  avatar.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') held = false; });
  avatar.addEventListener('contextmenu', event => event.preventDefault());
  diaryButton.addEventListener('click', event => { event.stopPropagation(); openDiary(); });
  diary.querySelector('[data-close]').addEventListener('click', () => diary.close());
  diary.querySelector('[data-refresh]').addEventListener('click', () => { status.textContent = '正在读取最新记录…'; void refresh(); });
  diary.addEventListener('close', () => { temporary = null; sync(); avatar.focus({ preventScroll: true }); });
  diary.addEventListener('click', event => { if (event.target === diary) { const rect = diary.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) diary.close(); } });
  document.addEventListener('focusin', sync);
  document.addEventListener('focusout', () => window.setTimeout(sync, 0));
  document.addEventListener('visibilitychange', () => { sync(); if (!document.hidden) void refresh(); });
  window.visualViewport?.addEventListener('resize', sync);
  window.setInterval(() => { void refresh(); }, 20000);
  window.PetWorldCompanion = Object.freeze({ sync, tap, setCompanion, openDiary });
  window.addEventListener('DOMContentLoaded', sync);
})();
