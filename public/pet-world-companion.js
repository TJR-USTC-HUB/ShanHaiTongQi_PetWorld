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
  if (!model || !dock || !avatar || !picture || !bubble) return;
  const shell = document.getElementById('app-frame') || document.body;
  const restoreBtn = document.getElementById('pet-companion-restore');
  // Feature guards: clearance math relies on ResizeObserver only when available.
  const hasResizeObserver = typeof window.ResizeObserver === 'function';
  const CLEARANCE_GAP = 12;
  const CLEARANCE_MAX = 220;
  if (restoreBtn) restoreBtn.setAttribute('data-testid', 'companion-restore');

  const preferenceKey = 'petworld-companion';
  const DOCK_HIDE_KEY = 'pw_companion_hidden_v4';
  const BUBBLE_HIDE_KEY = 'pw_companion_bubble_v1';
  const POS_KEY_BASE = 'pw_companion_pos_v5';
  const LEGACY_POS_KEY = 'pw_companion_pos_v4';
  const DRAG_THRESHOLD = 7;
  const SAFE_SIDE = 8;
  const SAFE_TOP = 8;
  const SAFE_BOTTOM = 84;

  let temporary = null, restoreTimer = 0, holdTimer = 0, held = false;
  let contextKey = '', visualKey = '', lastBaseState = '', refreshing = false;
  let press = null, suppressClick = false;
  let dockHidden = false, bubbleHidden = false;
  let expandedOnEmptyProgress = false;
  let clearanceObserver = null, lastClearance = -1;
  try { dockHidden = localStorage.getItem(DOCK_HIDE_KEY) === '1'; } catch { /* Keep the dock visible when storage is blocked. */ }
  try { bubbleHidden = localStorage.getItem(BUBBLE_HIDE_KEY) === '1'; } catch { /* Keep the bubble open when storage is blocked. */ }

  appState.companionType = 'dog';
  try { if (localStorage.getItem(preferenceKey) === 'cat') appState.companionType = 'cat'; } catch { /* Default to Alang when storage is unavailable. */ }

  const diaryButton = document.createElement('button');
  diaryButton.id = 'companion-diary-open';
  diaryButton.type = 'button';
  diaryButton.textContent = '本单记录 ↗';
  bubble.append(diaryButton);

  const bubbleClose = document.createElement('button');
  bubbleClose.type = 'button';
  bubbleClose.textContent = '收起';
  bubbleClose.setAttribute('aria-label', '收起气泡');
  bubbleClose.setAttribute('data-testid', 'companion-bubble-close');
  bubbleClose.style.cssText = 'border:0;background:transparent;color:var(--text-light);font-size:11px;min-height:24px;margin-left:6px;padding:0;';
  bubble.append(bubbleClose);

  const compact = document.createElement('div');
  compact.id = 'companion-chat-status';
  compact.hidden = true;
  const compactImage = document.createElement('img');
  compactImage.alt = '';
  const compactText = document.createElement('span');
  compact.append(compactImage, compactText);
  document.querySelector('#chat-composer > .relative')?.prepend(compact);

  const diary = document.createElement('dialog');
  diary.id = 'companion-diary';
  diary.setAttribute('aria-labelledby', 'companion-diary-title');
  const diaryHeader = document.createElement('header');
  const diaryTitle = document.createElement('h2');
  diaryTitle.id = 'companion-diary-title';
  const diaryCloseBtn = document.createElement('button');
  diaryCloseBtn.type = 'button';
  diaryCloseBtn.textContent = '关闭';
  diaryCloseBtn.setAttribute('data-testid', 'companion-diary-close');
  diaryHeader.append(diaryTitle, diaryCloseBtn);
  const diaryNote = document.createElement('p');
  diaryNote.textContent = '只展示本单已记录的动作；报告草案仍需核对。';
  const status = document.createElement('p');
  status.id = 'companion-diary-status';
  status.setAttribute('role', 'status');
  const diaryRefresh = document.createElement('button');
  diaryRefresh.type = 'button';
  diaryRefresh.textContent = '刷新记录';
  const list = document.createElement('ol');
  list.id = 'companion-diary-list';
  diary.append(diaryHeader, diaryNote, status, diaryRefresh, list);
  shell.append(diary);

  // Measured clearance = visible bottom floating dock/bubble actual height + gap.
  // 0 when dockHidden. If the dock is hidden but the bubble/avatar still sits at
  // the bottom edge, expose the avatar bubble height so the last button can
  // still scroll above it. Read from real layout only; never guess pixels.
  function measureClearance() {
    if (!shellAllowed() || dockHidden || dock.hidden) return 0;
    let measured = 0;
    if (!dock.hidden) {
      const dockRect = dock.getBoundingClientRect();
      if (dockRect.height > 0) measured = dockRect.height;
    }
    if (!bubble.hidden) {
      const bubbleRect = bubble.getBoundingClientRect();
      if (bubbleRect.height > 0) measured = Math.max(measured, bubbleRect.bottom - bubbleRect.top);
    }
    if (measured <= 0) return 0;
    return Math.round(Math.min(CLEARANCE_MAX, measured + CLEARANCE_GAP));
  }

  function applyClearance() {
    const next = measureClearance();
    if (next === lastClearance) return;
    lastClearance = next;
    shell.style.setProperty('--pw-companion-clearance', `${next}px`);
  }

  function watchClearance() {
    if (!hasResizeObserver || clearanceObserver) return;
    // Observe the dock and bubble boxes only; writing the CSS variable on the
    // shell does not resize these elements, so this cannot feed back.
    clearanceObserver = new ResizeObserver(() => applyClearance());
    clearanceObserver.observe(dock);
    clearanceObserver.observe(bubble);
  }

  const activeOrder = () => {
    const owner = window.petWorldOwner;
    return owner?.order && (!owner.selectedOrderId || owner.order.id === owner.selectedOrderId) ? owner.order : null;
  };
  const name = () => appState.companionType === 'dog' ? '阿浪' : '小栖';
  const imageSrc = scene => appState.companionType === 'dog' ? `/mascots/alang/${model.states[scene].file}.webp` : '/mascots/xiaoqi.webp';

  function makeProp(scene) {
    const prop = document.createElement('span');
    prop.className = `companion-prop companion-prop-${scene}`;
    prop.setAttribute('aria-hidden', 'true');
    const icons = { note: 'owner-care-agreement', waiting: 'owner-archive-fish', issue: 'owner-alert-warning', diary: 'owner-report-doc' };
    if (icons[scene]) {
      const icon = document.createElement('img');
      icon.src = `/icons/owner/${icons[scene]}.active.svg`;
      icon.alt = '';
      prop.append(icon);
    } else if (scene === 'flag') {
      prop.innerHTML = '<svg viewBox="0 0 24 28"><path d="M5 26V2M6 3L21 8L6 14" fill="var(--primary-coral)" stroke="var(--text-warm)" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    } else if (scene === 'report') {
      prop.innerHTML = '<svg viewBox="0 0 28 32"><path d="M7 20L5 30L12 26L20 30L20 20" fill="var(--primary-coral)"/><circle cx="14" cy="13" r="11" fill="var(--warn-honey)" stroke="var(--text-warm)"/><ellipse cx="14" cy="16" rx="4" ry="3" fill="var(--primary-coral)"/><g fill="var(--primary-coral)"><circle cx="8" cy="11" r="2"/><circle cx="12" cy="8" r="2"/><circle cx="17" cy="8" r="2"/><circle cx="20" cy="12" r="2"/></g></svg>';
    } else {
      prop.textContent = scene === 'idle' ? 'zZ' : model.states[scene].prop;
    }
    return prop;
  }

  function renderRecords() {
    diaryTitle.textContent = `${name()}的本单记录`;
    const order = activeOrder();
    diaryRefresh.disabled = !order;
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
      li.append(title, time);
      list.append(li);
    });
  }

  function sync() {
    const owner = window.petWorldOwner;
    const currentContext = `${appState.role}:${appState.currentPage}:${activeOrder()?.id || ''}`;
    if (contextKey && contextKey !== currentContext) {
      expandedOnEmptyProgress = false;
      temporary = null;
      clearTimeout(restoreTimer);
      restoreTimer = 0;
      clearHold();
      if (diary.open) diary.close();
    }
    contextKey = currentContext;
    const base = model.derive({ order: activeOrder(), page: appState.currentPage, loading: owner?.loading, error: owner?.error });
    // A newly discovered problem must not wait behind a playful animation.
    if (base.state === 'issue' && lastBaseState !== 'issue' && temporary?.state === 'pat') {
      temporary = null;
      clearTimeout(restoreTimer);
      restoreTimer = 0;
    }
    lastBaseState = base.state;
    const view = temporary || base;
    appState.petMood = view.state;
    const type = appState.companionType === 'dog' ? 'dog' : 'cat';
    const nextVisualKey = `${type}:${view.state}:${view.text}`;
    dock.dataset.state = view.state;
    dock.dataset.companionType = type;
    if (nextVisualKey !== visualKey) {
      visualKey = nextVisualKey;
      const img = document.createElement('img');
      img.src = imageSrc(view.state);
      img.alt = `${name()} · ${view.label}`;
      img.width = 96;
      img.height = 96;
      img.draggable = false;
      picture.replaceChildren(img, makeProp(view.state));
      if (nameTag) nameTag.textContent = `${name()} · 照护伙伴`;
      if (text) text.textContent = view.text;
      avatar.setAttribute('aria-label', `点${name()}互动，长按查看本单记录`);
      avatar.title = `点${name()}互动，长按查看本单记录`;
    }
    const compactSrc = imageSrc('note');
    if (compactImage.getAttribute('src') !== compactSrc) compactImage.src = compactSrc;
    compactText.textContent = owner?.busy ? `${name()}正在整理，确认由你决定` : `${name()}在听，告诉我照护细节吧`;
    if (diary.open) renderRecords();
    return view;
  }

  function tap() {
    if (diary.open) return;
    if (bubbleHidden) openPetBubble();
    clearTimeout(restoreTimer);
    temporary = { state: 'pat', ...model.states.pat, text: appState.companionType === 'dog' ? '汪，听见啦～' : '呼噜呼噜，再摸摸嘛～' };
    syncWithDock();
    restoreTimer = window.setTimeout(() => { temporary = null; syncWithDock(); }, 2400);
  }

  function setCompanion(type) {
    appState.companionType = type === 'dog' ? 'dog' : 'cat';
    try { localStorage.setItem(preferenceKey, appState.companionType); } catch { /* Keep the choice for this page. */ }
    syncWithDock();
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
        else if (text) text.textContent = '进度暂未刷新，点「本单记录」重试';
      }
    } finally { refreshing = false; }
  }

  function openDiary() {
    clearTimeout(restoreTimer);
    temporary = { state: 'diary', ...model.states.diary };
    syncWithDock();
    renderRecords();
    status.textContent = activeOrder() ? '正在读取最新记录…' : '';
    if (!diary.open) diary.showModal();
    void refresh();
  }

  let pos = { x: 0, y: 0 };
  let pendingNorm = null;
  let pendingLegacy = null;
  let loadedPosKey = '';
  let lastSavedPosition = '';
  const posKey = () => `${POS_KEY_BASE}:${appState.role === 'owner' ? 'owner' : 'guest'}:${window.petWorldOwner?.user?.id || 'anon'}`;
  const clampNumber = (value, min, max) => Math.min(max, Math.max(min, value));

  function visibleBounds() {
    let left = 0, top = 0, right = window.innerWidth, bottom = window.innerHeight;
    const rect = shell.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      left = Math.max(left, rect.left);
      top = Math.max(top, rect.top);
      right = Math.min(right, rect.right);
      bottom = Math.min(bottom, rect.bottom);
    }
    const vv = window.visualViewport;
    if (vv) {
      left = Math.max(left, vv.offsetLeft);
      top = Math.max(top, vv.offsetTop);
      right = Math.min(right, vv.offsetLeft + vv.width);
      bottom = Math.min(bottom, vv.offsetTop + vv.height);
    }
    // Keep the avatar clear of the bottom navigation even inside the desktop phone frame.
    const bottomGap = Math.min(SAFE_BOTTOM, Math.max(SAFE_SIDE, (bottom - top) * 0.2));
    return { left: left + SAFE_SIDE, right: right - SAFE_SIDE, top: top + SAFE_TOP, bottom: bottom - bottomGap };
  }

  function measureRanges() {
    const rect = avatar.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const safe = visibleBounds();
    const baseLeft = rect.left - pos.x, baseRight = rect.right - pos.x;
    const baseTop = rect.top - pos.y, baseBottom = rect.bottom - pos.y;
    let minX = safe.left - baseLeft, maxX = safe.right - baseRight;
    let minY = safe.top - baseTop, maxY = safe.bottom - baseBottom;
    if (maxX < minX) { const mid = (minX + maxX) / 2; minX = mid; maxX = mid; }
    if (maxY < minY) { const mid = (minY + maxY) / 2; minY = mid; maxY = mid; }
    return { minX, maxX, minY, maxY };
  }

  function savePosition(ranges) {
    const rx = ranges.maxX > ranges.minX ? (pos.x - ranges.minX) / (ranges.maxX - ranges.minX) : 0;
    const ry = ranges.maxY > ranges.minY ? (pos.y - ranges.minY) / (ranges.maxY - ranges.minY) : 0;
    const serialized = JSON.stringify({ rx: Number(rx.toFixed(4)), ry: Number(ry.toFixed(4)) });
    if (serialized === lastSavedPosition) return;
    lastSavedPosition = serialized;
    try {
      localStorage.setItem(posKey(), serialized);
      localStorage.removeItem(LEGACY_POS_KEY);
    } catch { /* Position persistence is best effort. */ }
  }

  function loadPosition() {
    const key = posKey();
    if (key === loadedPosKey) return;
    loadedPosKey = key;
    lastSavedPosition = '';
    pendingNorm = null;
    pendingLegacy = null;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch { saved = null; }
    if (saved && Number.isFinite(saved.rx) && Number.isFinite(saved.ry)) {
      pendingNorm = { rx: saved.rx, ry: saved.ry };
      return;
    }
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      pendingLegacy = { x: saved.x, y: saved.y };
      return;
    }
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_POS_KEY) || 'null');
      if (legacy && Number.isFinite(legacy.x) && Number.isFinite(legacy.y)) pendingLegacy = { x: legacy.x, y: legacy.y };
    } catch { /* No legacy position available. */ }
  }

  function commit(persist) {
    const ranges = measureRanges();
    if (!ranges) return;
    let migrated = false;
    if (pendingNorm) {
      pos = {
        x: ranges.minX + clampNumber(pendingNorm.rx, 0, 1) * (ranges.maxX - ranges.minX),
        y: ranges.minY + clampNumber(pendingNorm.ry, 0, 1) * (ranges.maxY - ranges.minY),
      };
      pendingNorm = null;
    } else if (pendingLegacy) {
      pos = { x: pendingLegacy.x, y: pendingLegacy.y };
      pendingLegacy = null;
      migrated = true;
    }
    pos = {
      x: Math.round(clampNumber(pos.x, ranges.minX, ranges.maxX)),
      y: Math.round(clampNumber(pos.y, ranges.minY, ranges.maxY)),
    };
    dock.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
    if (persist || migrated) savePosition(ranges);
  }

  function isEditing() {
    const el = document.activeElement;
    return !!el && typeof el.matches === 'function' && el.matches('input:not([type=checkbox]):not([type=radio]), textarea, select');
  }

  function keyboardOpen() {
    const vv = window.visualViewport;
    return !!vv && window.innerHeight - vv.height > 150;
  }

  function shellAllowed() {
    return appState.role === 'owner' && appState.currentPage !== 'publish' && appState.currentPage !== 'agreement' && appState.currentPage !== 'report' && !keyboardOpen() && !isEditing();
  }

  function applyVisibility() {
    const allowed = shellAllowed();
    // Keep the first request action clear without changing the saved dock preference.
    const folded = restoreBtn && appState.currentPage === 'progress' && !activeOrder() && !expandedOnEmptyProgress;
    const dockVisible = allowed && !dockHidden && !folded;
    dock.hidden = !dockVisible;
    if (restoreBtn) {
      const showRestore = allowed && !dockVisible;
      restoreBtn.hidden = !showRestore;
      restoreBtn.style.display = showRestore ? 'flex' : 'none';
    }
    const publishing = appState.role === 'owner' && appState.currentPage === 'publish';
    compact.hidden = !(publishing && !keyboardOpen() && !isEditing() && !dockHidden);
    applyClearance();
  }

  function applyBubble() {
    bubble.hidden = bubbleHidden;
    bubble.style.display = bubbleHidden ? 'none' : '';
    applyClearance();
  }

  function closePetBubble() {
    bubbleHidden = true;
    try { localStorage.setItem(BUBBLE_HIDE_KEY, '1'); } catch { /* Preference stays in memory. */ }
    applyBubble();
  }

  function openPetBubble() {
    bubbleHidden = false;
    try { localStorage.setItem(BUBBLE_HIDE_KEY, '0'); } catch { /* Preference stays in memory. */ }
    applyBubble();
  }

  window.hideCompanionDock = () => {
    dockHidden = true;
    try { localStorage.setItem(DOCK_HIDE_KEY, '1'); } catch { /* Preference stays in memory. */ }
    applyVisibility();
    scheduleLayout(false);
  };
  window.showCompanionDock = () => {
    expandedOnEmptyProgress = appState.currentPage === 'progress' && !activeOrder();
    dockHidden = false;
    try { localStorage.setItem(DOCK_HIDE_KEY, '0'); } catch { /* Preference stays in memory. */ }
    applyVisibility();
    scheduleLayout(true);
  };
  window.closePetBubble = closePetBubble;
  window.openPetBubble = openPetBubble;

  const raf = typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame.bind(window) : cb => window.setTimeout(cb, 16);
  let layoutFrame = 0;
  let layoutPersist = false;

  function layout(persist) {
    applyVisibility();
    loadPosition();
    applyBubble();
    commit(persist);
  }

  function scheduleLayout(persist) {
    if (persist) layoutPersist = true;
    if (layoutFrame) return;
    layoutFrame = raf(() => {
      layoutFrame = 0;
      const nextPersist = layoutPersist;
      layoutPersist = false;
      layout(nextPersist);
    });
  }

  function clearHold() {
    clearTimeout(holdTimer);
    holdTimer = 0;
    press = null;
  }

  function startPress(event) {
    if (event.button !== 0) return;
    suppressClick = false;
    held = false;
    clearTimeout(holdTimer);
    holdTimer = 0;
    press = { id: event.pointerId, sx: event.clientX, sy: event.clientY, ox: pos.x, oy: pos.y, dragged: false };
    holdTimer = window.setTimeout(() => {
      if (press && !press.dragged) {
        held = true;
        press = null;
        openDiary();
      }
    }, 650);
  }

  function movePress(event) {
    if (!press || event.pointerId !== press.id) return;
    const dx = event.clientX - press.sx;
    const dy = event.clientY - press.sy;
    if (!press.dragged) {
      if (Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
      press.dragged = true;
      held = true;
      clearTimeout(holdTimer);
      holdTimer = 0;
      try { avatar.setPointerCapture(press.id); } catch { /* Capture is optional. */ }
    }
    pos = { x: press.ox + dx, y: press.oy + dy };
    commit(false);
  }

  function endPress(event, cancelled) {
    if (!press) return;
    if (event && event.pointerId !== undefined && event.pointerId !== press.id) return;
    const dragged = press.dragged;
    const id = press.id;
    press = null;
    clearTimeout(holdTimer);
    holdTimer = 0;
    if (dragged) {
      suppressClick = true;
      try {
        if (typeof avatar.hasPointerCapture !== 'function' || avatar.hasPointerCapture(id)) avatar.releasePointerCapture(id);
      } catch { /* Capture already released. */ }
      commit(true);
    }
    if (cancelled) held = false;
  }

  avatar.addEventListener('pointerdown', startPress);
  window.addEventListener('pointermove', movePress, { passive: true });
  window.addEventListener('pointerup', event => endPress(event, false));
  window.addEventListener('pointercancel', event => endPress(event, true));
  avatar.addEventListener('lostpointercapture', () => {
    if (press && press.dragged) {
      press = null;
      clearTimeout(holdTimer);
      holdTimer = 0;
      commit(true);
    }
  });
  avatar.addEventListener('click', event => {
    event.preventDefault();
    if (suppressClick) { suppressClick = false; held = false; return; }
    if (held) { held = false; return; }
    tap();
  });
  avatar.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { held = false; suppressClick = false; }
  });
  avatar.addEventListener('contextmenu', event => event.preventDefault());

  bubbleClose.addEventListener('click', event => { event.stopPropagation(); closePetBubble(); });
  diaryButton.addEventListener('click', event => { event.stopPropagation(); openDiary(); });
  diaryCloseBtn.addEventListener('click', () => diary.close());
  diaryRefresh.addEventListener('click', () => { status.textContent = '正在读取最新记录…'; void refresh(); });
  diary.addEventListener('close', () => { temporary = null; syncWithDock(); avatar.focus({ preventScroll: true }); });
  diary.addEventListener('click', event => {
    if (event.target === diary) {
      const rect = diary.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) diary.close();
    }
  });

  const rawSync = sync;
  function syncWithDock() {
    rawSync();
    scheduleLayout(false);
  }

  document.addEventListener('focusin', syncWithDock);
  document.addEventListener('focusout', () => window.setTimeout(syncWithDock, 0));
  document.addEventListener('visibilitychange', () => { syncWithDock(); if (!document.hidden) void refresh(); });
  window.addEventListener('resize', () => scheduleLayout(true));
  window.addEventListener('orientationchange', () => scheduleLayout(true));
  window.visualViewport?.addEventListener('resize', () => scheduleLayout(true));
  window.visualViewport?.addEventListener('scroll', () => scheduleLayout(false));
  window.setInterval(() => { void refresh(); }, 20000);
  window.PetWorldCompanion = Object.freeze({ sync: syncWithDock, tap, setCompanion, openDiary, closePetBubble, openPetBubble });

  watchClearance();

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', syncWithDock);
  else syncWithDock();
})();
