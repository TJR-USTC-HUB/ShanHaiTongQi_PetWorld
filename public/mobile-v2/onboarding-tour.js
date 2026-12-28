/* 独立外挂式 6 步新手体验引导（纯前端 localStorage 跨页接力，零侵入业务与后端） */
(() => {
  'use strict';

  const STORAGE_KEY = 'shanhai_onboarding_tour_v1';
  const TRAIL_KEY = 'shanhai_onboarding_tour_trail_v1';
  const TRAIL_LIMIT = 12;
  const RETRY_WINDOW_MS = 15000;
  const FLIGHT_MS = 1200;
  const RING_PADDING = 6;
  const MSG_RETRY = '目标暂时未就绪，正在重试…';
  const TRANSIENT_STATUS = ['正在打开…', '正在处理…', '正在返回上一步…'];
  const COMPASS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5"/></svg>';
  const BOOK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z"/><path d="M4 5.5v16"/><path d="M9 8h6M9 12h4"/></svg>';
  const SPARK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/></svg>';

  let activeHighlight = null;
  let activeTagLabel = '';
  let lastScrollKey = '';
  let rafId = 0;
  let viewportRaf = 0;
  let liveStatus = '';
  let retryTimer = 0;
  let retrying = false;
  let inFlight = false;
  let flightToken = 0;
  let trackRaf = 0;
  let trackUntil = 0;
  let alignTimer = 0;
  let moveTimer = 0;
  let tourAnimDir = 'next';
  let lastRenderedStep = 0;

  function progressRatio(step) {
    return Math.min(1, Math.max(1, clampStep(step)) / 6);
  }

  function applyProgressFill(fill, ratio, animate) {
    if (!fill) return;
    if (!animate) {
      fill.style.transition = 'none';
      fill.style.setProperty('--p', String(ratio));
      fill.style.width = `${(ratio * 100).toFixed(4)}%`;
      void fill.offsetWidth;
      fill.style.transition = '';
      return;
    }
    fill.style.transition = '';
    fill.style.setProperty('--p', String(ratio));
    fill.style.width = `${(ratio * 100).toFixed(4)}%`;
  }

  function lockTourStep(step) {
    const st = getOrInitState();
    const next = clampStep(step);
    saveState({
      ...st,
      step: next,
      stepLock: { step: next, page: pageIdentity(currentSanitizedUrl() || location.pathname) },
    });
    return next;
  }

  function resolveDisplayedStep(st, pageStep) {
    const page = pageIdentity(currentSanitizedUrl() || location.pathname);
    const lock = st.stepLock;
    if (!lock || !Number.isFinite(Number(lock.step))) return pageStep;
    const locked = clampStep(lock.step);
    if (lock.page === page) return locked;
    if (pageStep > locked) {
      st.stepLock = null;
      return pageStep;
    }
    st.stepLock = { step: locked, page };
    return locked;
  }

  function syncTourProgress(card, step, animateFromStep) {
    if (!card) return;
    const dots = card.querySelector('.sh-tour-dots');
    const marks = card.querySelectorAll('.sh-tour-bars span');
    const badge = card.querySelector('.sh-tour-badge span:last-child');
    if (!dots || !marks.length) return;

    const next = clampStep(step);
    dots.setAttribute('aria-valuenow', String(next));
    dots.setAttribute('aria-label', `教程进度第 ${next} 步，共 6 步`);
    if (badge) badge.textContent = `新手教程 · 第 ${next}/6 步`;

    marks.forEach((mark, index) => {
      const n = index + 1;
      mark.classList.toggle('done', n < next);
      mark.classList.toggle('active', n === next);
    });

    card.dataset.progressStep = String(next);
    lastRenderedStep = next;
  }

  function clampStep(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 1;
    return Math.min(6, Math.max(1, Math.round(n)));
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function saveState(next) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 忽略无痕模式或存储受限
    }
  }

  function getOrInitState() {
    let st = loadState();
    if (!st) {
      const p = location.pathname;
      const isSitter = document.body.getAttribute('data-role') === 'sitter' || p.startsWith('/mobile/sitter');
      // 新浏览器首次进入首页或口袋页默认自动开启引导（宠托师视图不打扰）
      if (!isSitter && (p === '/mobile' || p === '/mobile/' || p === '/mobile/home')) {
        st = { active: true, dismissed: false, completed: false, step: 1, visitedScrapbook: false };
        saveState(st);
      } else {
        st = { active: false, dismissed: false, completed: false, step: 1, visitedScrapbook: false };
      }
    }
    return st;
  }

  function stopSpotlightTrack() {
    if (trackRaf) {
      cancelAnimationFrame(trackRaf);
      trackRaf = 0;
    }
    if (alignTimer) {
      clearInterval(alignTimer);
      alignTimer = 0;
    }
    if (moveTimer) {
      clearTimeout(moveTimer);
      moveTimer = 0;
    }
    trackUntil = 0;
  }

  function removeSpotlight() {
    stopSpotlightTrack();
    document.getElementById('sh-tour-spotlight')?.remove();
    document.getElementById('sh-tour-tag')?.remove();
    document.getElementById('sh-tour-backdrop-full')?.remove();
    for (const id of ['t', 'b', 'l', 'r']) {
      document.getElementById(`sh-tour-blur-${id}`)?.remove();
    }
  }

  /* 撤销所有遮挡层（ring / spotlight / tag / 模糊条 / 全屏暗罩），
     用于真实 modal 打开时必须完全让路，避免虚拟层压住真实弹层。 */
  function clearAllOverlays() {
    clearHighlight();
    clearRing();
    removeSpotlight();
    document.getElementById('sh-tour-ring')?.remove();
  }

  /* ---------------------------------------------------------------------
   * 路径净化：只允许同源 /mobile 路径进内存与持久化，防止跨站/越权跳转
   * ------------------------------------------------------------------- */
  function sanitizeMobileUrl(raw) {
    if (typeof raw !== 'string' || !raw) return null;
    let parsed;
    try {
      parsed = new URL(raw, location.origin);
    } catch {
      return null;
    }
    if (parsed.origin !== location.origin) return null;
    const path = parsed.pathname;
    if (!path.startsWith('/mobile')) return null;
    if (path.includes('..') || path.includes('//')) return null;
    const blocked = new Set(['confirm', 'reopen']);
    const params = new URLSearchParams();
    parsed.searchParams.forEach((value, key) => {
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key)) return;
      if (blocked.has(key)) return;
      if (typeof value !== 'string' || value.length > 128) return;
      if (!/^[\w\-.:]{0,128}$/.test(value)) return;
      params.append(key, value);
    });
    const qs = params.toString();
    return qs ? `${path}?${qs}` : path;
  }

  function currentSanitizedUrl() {
    return sanitizeMobileUrl(location.href);
  }

  /* 页面身份：只取路径，忽略 query 噪音。
     ?view=archive / ?petId=... 这类参数会在同一页里被路由反复改写，
     按整串 URL 比对会把「同一个页面」误判成两个位置，导致「上一步」原地打转。 */
  function pageIdentity(url) {
    if (!url) return '';
    return url.split('?')[0].replace(/\/+$/, '') || '/';
  }

  /* ---------------------------------------------------------------------
   * 有界同源足迹：URL + step + visitedScrapbook，只记录有意义的位置/步骤变化
   * ------------------------------------------------------------------- */
  function loadTrail() {
    try {
      const raw = localStorage.getItem(TRAIL_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const out = [];
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const url = sanitizeMobileUrl(typeof item.url === 'string' ? item.url : '');
        if (!url) continue;
        out.push({
          url,
          step: clampStep(item.step),
          visitedScrapbook: Boolean(item.visitedScrapbook),
          at: typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : 0,
        });
      }
      return out.slice(-TRAIL_LIMIT);
    } catch {
      return [];
    }
  }

  function saveTrail(trail) {
    try {
      localStorage.setItem(TRAIL_KEY, JSON.stringify(trail.slice(-TRAIL_LIMIT)));
    } catch {
      // 忽略无痕模式或存储受限
    }
  }

  function recordTrail(st) {
    const url = currentSanitizedUrl();
    if (!url) return;
    const step = clampStep(st.step);
    const trail = loadTrail();
    const last = trail[trail.length - 1];
    if (last && last.url === url && last.step === step) return;
    trail.push({ url, step, visitedScrapbook: Boolean(st.visitedScrapbook), at: Date.now() });
    saveTrail(trail);
  }

  function clearHighlight() {
    if (activeHighlight) {
      activeHighlight.classList.remove('sh-tour-highlight');
      activeHighlight = null;
    }
    activeTagLabel = '';
  }

  function getClippedTargetRect(el) {
    if (!el || !el.isConnected) return null;
    const raw = el.getBoundingClientRect();
    if (raw.width <= 0 || raw.height <= 0) return null;
    let left = raw.left;
    let top = raw.top;
    let right = raw.right;
    let bottom = raw.bottom;

    // 与最近的滚动/裁剪容器及视口求交集，避免高亮框超出容器裁切区
    let parent = el.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement) {
      const st = getComputedStyle(parent);
      const ov = `${st.overflow} ${st.overflowX} ${st.overflowY}`;
      if (/(auto|scroll|hidden|clip)/.test(ov)) {
        const pr = parent.getBoundingClientRect();
        if (pr.width > 0 && pr.height > 0) {
          left = Math.max(left, pr.left);
          top = Math.max(top, pr.top);
          right = Math.min(right, pr.right);
          bottom = Math.min(bottom, pr.bottom);
        }
      }
      parent = parent.parentElement;
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    left = Math.max(0, left);
    top = Math.max(0, top);
    right = Math.min(vw, right);
    bottom = Math.min(vh, bottom);
    if (right - left <= 4 || bottom - top <= 4) return null;

    const pad = 6;
    const pl = Math.max(4, left - pad);
    const pt = Math.max(4, top - pad);
    const pr = Math.min(vw - 4, right + pad);
    const pb = Math.min(vh - 4, bottom + pad);

    const parsedRadius = parseFloat(getComputedStyle(el).borderRadius) || 12;
    const radius = Math.max(10, Math.min(22, Math.round(parsedRadius + 3)));

    return {
      left: pl,
      top: pt,
      width: Math.max(16, pr - pl),
      height: Math.max(16, pb - pt),
      right: pr,
      bottom: pb,
      radius,
    };
  }

  function clearDimPanels() {
    for (const side of ['t', 'b', 'l', 'r']) {
      document.getElementById(`sh-tour-blur-${side}`)?.remove();
    }
  }

  function rectsOverlap(a, b, pad = 10) {
    return !(
      a.right + pad <= b.left
      || a.left - pad >= b.right
      || a.bottom + pad <= b.top
      || a.top - pad >= b.bottom
    );
  }

  function avoidRectForTarget(target) {
    const t = target.getBoundingClientRect();
    const tag = document.getElementById('sh-tour-tag');
    if (!tag) {
      return { top: t.top, left: t.left, right: t.right, bottom: t.bottom };
    }
    const g = tag.getBoundingClientRect();
    return {
      top: Math.min(t.top, g.top),
      left: Math.min(t.left, g.left),
      right: Math.max(t.right, g.right),
      bottom: Math.max(t.bottom, g.bottom),
    };
  }

  function estimatePosClass(preferPos, target) {
    const pocketTight = document.body.hasAttribute('data-pocket-standalone') && !document.querySelector('.bottom-nav');
    if (!target) {
      if (preferPos) return `pos-${preferPos}`;
      return pocketTight ? 'pos-bottom-tight' : 'pos-bottom';
    }

    const rect = target.getBoundingClientRect();
    const need = 200;
    const topSpace = rect.top - 8;
    const bottomSpace = window.innerHeight - rect.bottom - 8;
    let preferred = preferPos
      ? `pos-${preferPos}`
      : (topSpace > bottomSpace && rect.top > window.innerHeight * 0.42
        ? 'pos-top'
        : (pocketTight ? 'pos-bottom-tight' : 'pos-bottom'));

    if (preferred.startsWith('pos-bottom') && bottomSpace < need && topSpace >= bottomSpace) {
      preferred = preferred.includes('tight') ? 'pos-top-tight' : 'pos-top';
    } else if (preferred.startsWith('pos-top') && topSpace < need && bottomSpace > topSpace) {
      preferred = preferred.includes('tight') ? 'pos-bottom-tight' : 'pos-bottom';
    }
    return preferred;
  }

  function resolveSafePosClass(card, target, preferred) {
    if (!target || !card) return preferred;
    // Desktop dock keeps the card beside the phone frame; skip collision flip.
    if (window.matchMedia('(min-width: 940px)').matches) return preferred;

    const flip = {
      'pos-bottom': 'pos-top',
      'pos-top': 'pos-bottom',
      'pos-bottom-tight': 'pos-top-tight',
      'pos-top-tight': 'pos-bottom-tight',
    };
    const order = [preferred];
    if (flip[preferred]) order.push(flip[preferred]);
    for (const pos of ['pos-top', 'pos-bottom', 'pos-top-tight', 'pos-bottom-tight']) {
      if (!order.includes(pos)) order.push(pos);
    }

    const avoid = avoidRectForTarget(target);
    for (const pos of order) {
      card.className = `sh-tour-card ${pos}`;
      const c = card.getBoundingClientRect();
      if (!rectsOverlap(c, avoid, 12)) return pos;
    }
    return avoid.top > window.innerHeight * 0.45 ? 'pos-bottom-tight' : 'pos-top-tight';
  }

  function syncSpotlight(animate = false) {
    const st = loadState();
    if (!st?.active || !document.getElementById('sh-tour-card')) {
      removeSpotlight();
      return;
    }

    if (!activeHighlight || !isVisible(activeHighlight)) {
      document.getElementById('sh-tour-spotlight')?.remove();
      document.getElementById('sh-tour-tag')?.remove();
      clearDimPanels();
      if (!document.getElementById('sh-tour-backdrop-full')) {
        const bg = document.createElement('div');
        bg.id = 'sh-tour-backdrop-full';
        bg.className = 'sh-tour-backdrop-full';
        bg.setAttribute('aria-hidden', 'true');
        document.body.appendChild(bg);
      }
      return;
    }

    const rect = getClippedTargetRect(activeHighlight);
    if (!rect) return;

    document.getElementById('sh-tour-backdrop-full')?.remove();
    // Single gray veil via spotlight ring shadow — avoid stacking opaque panels on top.
    clearDimPanels();

    let spot = document.getElementById('sh-tour-spotlight');
    if (!spot) {
      spot = document.createElement('div');
      spot.id = 'sh-tour-spotlight';
      spot.className = 'sh-tour-spotlight';
      spot.setAttribute('aria-hidden', 'true');
      document.body.appendChild(spot);
    }

    if (animate) {
      spot.classList.add('is-moving');
      if (moveTimer) clearTimeout(moveTimer);
      moveTimer = setTimeout(() => {
        spot?.classList.remove('is-moving');
        moveTimer = 0;
      }, 260);
    } else {
      spot.classList.remove('is-moving');
    }

    spot.style.left = `${rect.left}px`;
    spot.style.top = `${rect.top}px`;
    spot.style.width = `${rect.width}px`;
    spot.style.height = `${rect.height}px`;
    spot.style.borderRadius = `${rect.radius}px`;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const guide = document.getElementById('sh-tour-card');
    const bounds = guide.getBoundingClientRect();
    const above = bounds.bottom < rect.top;
    const room = above ? rect.top - bounds.bottom : bounds.top - rect.bottom;
    const arrow = guide.dataset.intro === 'true' && room > 44 && vw < 940;
    spot.classList.toggle('point-up', arrow && !above);
    spot.classList.toggle('point-down', arrow && above);
    spot.style.setProperty('--arrow-space', Math.max(0, Math.min(88, room - 5)) + 'px');

    if (activeTagLabel) {
      let tag = document.getElementById('sh-tour-tag');
      if (!tag) {
        tag = document.createElement('div');
        tag.id = 'sh-tour-tag';
        tag.className = 'sh-tour-tag';
        tag.setAttribute('aria-hidden', 'true');
        document.body.appendChild(tag);
      }
      if (tag.dataset.label !== activeTagLabel) {
        tag.dataset.label = activeTagLabel;
        tag.innerHTML = `${SPARK_SVG}<span>${activeTagLabel}</span>`;
      }
      const tagRect = tag.getBoundingClientRect();
      const tagW = tagRect.width || 156;
      const tagH = tagRect.height || 26;
      const clampedLeft = Math.max(8, Math.min(vw - tagW - 8, rect.left));
      let tagTop = rect.top - tagH - 8;
      if (tagTop < 8) {
        tagTop = Math.min(vh - tagH - 8, rect.bottom + 8);
      }
      tag.style.left = `${clampedLeft}px`;
      tag.style.top = `${tagTop}px`;
    } else {
      document.getElementById('sh-tour-tag')?.remove();
    }
  }

  function startSpotlightTrack(ms = 750) {
    trackUntil = Math.max(trackUntil, Date.now() + ms);
    if (!trackRaf) {
      const tick = () => {
        trackRaf = 0;
        syncSpotlight(false);
        if (Date.now() < trackUntil && document.getElementById('sh-tour-card')) {
          trackRaf = requestAnimationFrame(tick);
        }
      };
      trackRaf = requestAnimationFrame(tick);
    }
    if (!alignTimer) {
      alignTimer = setInterval(() => {
        if (!document.getElementById('sh-tour-card')) {
          stopSpotlightTrack();
          return;
        }
        syncSpotlight(false);
      }, 250);
    }
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  }

  function currentPageKind() {
    const p = location.pathname;
    if (p.startsWith('/mobile/pocket/postcards/')) return 'postcard';
    if (p.startsWith('/mobile/pocket/scrapbook')) return 'scrapbook';
    if (p.startsWith('/mobile/pocket/keepsake')) return 'keepsake';
    if (p.startsWith('/mobile/pocket')) return 'pocket';
    if (p.startsWith('/mobile/archive')) return 'archive';
    if (p.startsWith('/mobile/me')) return 'me';
    if (p.startsWith('/mobile/home') || p === '/mobile' || p === '/mobile/') return 'home';
    return 'other';
  }

  function currentMobileView() {
    const appState = window.appState;
    if (appState && typeof appState.currentPage === 'string') return appState.currentPage;
    return currentPageKind();
  }

  function firstVisible(selectors) {
    for (const sel of selectors) {
      const list = document.querySelectorAll(sel);
      for (const el of list) {
        if (isVisible(el)) return el;
      }
    }
    return null;
  }

  function resolveStepConfig(st) {
    const page = currentPageKind();
    const view = currentMobileView();
    const isSitter = document.body.getAttribute('data-role') === 'sitter' || page === 'other';
    if (isSitter && !['home', 'pocket', 'postcard', 'scrapbook', 'archive', 'keepsake', 'me'].includes(page)) {
      return null;
    }

    // 检查是否正在打开星海时光馆二次确认弹窗或四维溯源弹窗
    const confirmDialog = firstVisible(['[role="dialog"][aria-label="点亮星海时光馆"]']);
    if (confirmDialog) {
      const errEl = confirmDialog.querySelector('.sheet-error');
      if (errEl && isVisible(errEl)) {
        return {
          step: 6,
          title: '提示：当前宠物暂不满足开启条件',
          desc: '系统检测到这只宠物仍有进行中的照护订单。为保护在途服务记录的真实性，订单结束前不会开启星海时光馆；本次操作不会丢失任何已留存的照片、明信片与原声。',
          hint: '点右上角关闭，待订单结束后再开启',
          tagLabel: '点这里关闭弹窗',
          preferPos: 'top-tight',
          target: confirmDialog.querySelector('[data-action="close"]'),
          primaryLabel: '我知道了',
          onPrimary: () => confirmDialog.querySelector('[data-action="close"]')?.click(),
        };
      }
      const confirmBtn = confirmDialog.querySelector('[data-action="enable-keepsake"]') || confirmDialog.querySelector('[data-action="confirm-next"]');
      return {
        step: 6,
        title: '确认点亮「星海时光馆」',
        desc: '星海时光馆采用温和的两步确认机制，开启后历史照片、明信片与原声都会完整保留，且随时可以暂切回日常口袋视图。',
        hint: '点击高亮的确认按钮进入深夜夜灯舞台',
        tagLabel: '点这里确认点亮',
        preferPos: 'top-tight',
        target: confirmBtn,
      };
    }

    const sourcesDialog = firstVisible(['[role="dialog"][aria-label="每一份记忆，都有来处"]']);
    if (sourcesDialog) {
      return {
        step: 6,
        title: '四维真实溯源，每份回忆都有来处',
        desc: '这里分外观照片、习惯动作、微表情互动与主人确认原声四个维度留存真实来源。体验完毕即可点击「完成教程」结束本次导览。',
        hint: '体验完毕后点击「完成教程」即可',
        tagLabel: '',
        preferPos: 'top-tight',
        target: null,
        primaryLabel: '完成教程',
        onPrimary: () => completeTour(),
      };
    }

    // 1) 首页（/mobile/home）
    if (page === 'home' && view === 'home') {
      const owner = window.petWorldOwner;
      if (owner && owner.loading) return null;
      const seedBtn = firstVisible(['.home-seed-sample[data-seed-sample]', '[data-seed-sample]']);
      if (seedBtn) {
        return {
          step: 1,
          title: '一键导入示例猫咪「奶牛」',
          desc: '点击下一步，导入奶牛的档案，看看它的明信片和原声。',
          hint: '点击高亮按钮导入并进入下一步',
          tagLabel: '',
          preferPos: 'bottom',
          target: seedBtn,
        };
      }
      const archiveCard = firstVisible(['[data-home-archive-card]']);
      if (archiveCard) {
        // Allow 上一步 to land on step 1 even after sample pet exists.
        if (clampStep(st.step) < 2) {
          return {
            step: 1,
            title: '先从首页开始新手体验',
            desc: '示例档案已经就绪。点击「下一步」继续，高亮「毛孩子档案」卡片，进入口袋陪伴路线。',
            hint: '点击「下一步」继续第 2 步',
            tagLabel: '',
            preferPos: 'bottom',
            target: null,
            primaryLabel: '下一步',
            onPrimary: () => {
              tourAnimDir = 'next';
              const from = clampStep(getOrInitState().step);
              const next = lockTourStep(2);
              const card = document.getElementById('sh-tour-card');
              if (card) syncTourProgress(card, next, from);
              scheduleRender();
            },
          };
        }
        return {
          step: 2,
          title: '打开「毛孩子档案」进入口袋陪伴',
          desc: '点击「毛孩子档案」卡片，随后即可切入奶牛的口袋陪伴空间，体验摸摸头、25 分钟专注陪伴与一键换场景。',
          hint: '点击高亮卡片继续第 2 步',
          tagLabel: '点这里打开毛孩子档案',
          preferPos: 'bottom',
          target: archiveCard,
        };
      }
      return null;
    }

    // 2) P4 星海时光馆主舞台（兼容 V5 .keepsake-immersive 与 main .night-page）
    if (page === 'keepsake' || firstVisible(['.keepsake-immersive', '.night-page'])) {
      const sourcePill = firstVisible([
        '.keepsake-immersive [data-action="sources"]',
        '.night-page .source-pill',
        '[data-action="sources"]',
        '.keepsake-immersive .ks-talk-btn',
        '.night-page .hold-talk',
      ]);
      return {
        step: 6,
        title: '沉浸式 1:1「星海时光馆」',
        desc: '由历次服务实拍重建的深夜夜灯舞台：点顶部高亮的「记忆溯源」查看形态、动作、表情、声音四维来源，还可点习惯动作、按住说话；右上角菜单可随时暂切回日常视图。',
        hint: '体验完毕后点击「完成教程」即可',
        tagLabel: '点这里查看四维溯源',
        preferPos: 'top',
        target: sourcePill,
        primaryLabel: '完成教程',
        onPrimary: () => completeTour(),
      };
    }

    // 3) P2 照护明信片
    if (page === 'postcard') {
      const collectBtn = firstVisible(['[data-action="collect"]']);
      return {
        step: 3,
        title: '拆看照护明信片，收入手账',
        desc: '上方是第一视角手账小剧场（点右下拍立得可回查实拍原图），下方可试听并勾选确认真实原声，再点底部高亮按钮前往名场面表情包与原声手账。',
        hint: '点击高亮主按钮前往表情包与原声手账',
        tagLabel: '点这里查看表情包与原声',
        preferPos: 'top-tight',
        target: collectBtn,
      };
    }

    // 4) P3 名场面表情包与原声手账
    if (page === 'scrapbook') {
      if (!st.visitedScrapbook || (st.step || 1) < 4) {
        st.visitedScrapbook = true;
        st.step = Math.max(st.step || 4, 4);
        saveState(st);
      }
      const backBtn = firstVisible(['.sub-top [data-action="back"]', '[data-action="back"]']);
      return {
        step: 4,
        title: '名场面表情包与原声手账',
        desc: '这里汇总了奶牛的专属贴纸（支持保存微信表情、设为口袋待机）与真实声音小盒，右上角还能一键生成故事分享卡。看完后点返回准备看档案页。',
        hint: '点击高亮的返回按钮回到口袋页',
        tagLabel: '点这里返回口袋页',
        preferPos: 'bottom-tight',
        target: backBtn,
      };
    }

    // 5) P1 口袋陪伴主页（兼容 V5 .pocket-immersive 与 main .archive-seg-tabs）
    if (page === 'pocket') {
      if (firstVisible(['.pocket-loading'])) return null;
      const currentStep = st.step || 1;
      // 只有真正走到过第 4 步（表情包页）才允许进入第 5 步，避免陈旧标记直接跳步
      const passedScrapbook = Boolean(st.visitedScrapbook) && currentStep >= 4;
      if (passedScrapbook || currentStep >= 5) {
        const recordsTab = firstVisible([
          '.archive-seg-tabs a[role="tab"]',
          '.imm-topbar a[href^="/mobile/archive"]:not(.imm-glass-icon)',
          '.imm-topbar a.imm-glass[href^="/mobile/archive"]',
          '.pocket-top a[href^="/mobile/archive"]',
          'a[href^="/mobile/archive"]',
        ]);
        if (!recordsTab) return null;
        return {
          step: 5,
          title: '切到「档案与记录」查看存折',
          desc: '点击顶部的「档案与记录」，查看宠物档案和已完成的照护记录。档案详情里还可以找到星海时光馆入口。',
          hint: '点击高亮的「档案与记录」入口',
          tagLabel: '点这里切到档案与记录',
          preferPos: 'bottom-tight',
          target: recordsTab,
        };
      }
      // 尚未看明信片：先介绍 P1 互动，高亮明信片入口
      const postcardTrigger = firstVisible([
        '.imm-unread-badge[data-action="latest"]',
        '.stage-badge[data-action="latest"]',
        '.imm-mini-card[data-action="latest"]',
        '.postcard-teaser[data-action="latest"]',
        '.imm-mini-card[data-action="upload"]',
        '.postcard-teaser[data-action="upload"]',
      ]);
      return {
        step: 2,
        title: '体验口袋陪伴，拆开照护明信片',
        desc: '可以先点舞台摸摸奶牛、试试下方「一起专注」或「换场景」；接着点击高亮的照护明信片，查看照护实拍生成的小剧场。',
        hint: '点击高亮的明信片入口进入第 3 步',
        tagLabel: '点这里拆照护明信片',
        preferPos: 'bottom-tight',
        target: postcardTrigger,
      };
    }

    // 6) 档案与记录（/mobile/archive）：兼容第 2 步中转、V5 档案详情弹窗与 main 底部折叠栏
    if (page === 'archive' || view === 'archive') {
      const owner = window.petWorldOwner;
      if (owner && owner.loading) return null;
      const currentStep = st.step || 1;
      const passedScrapbook = Boolean(st.visitedScrapbook) && currentStep >= 4;

      // 刚从首页点「毛孩子档案」进入且尚未体验 P1-P3：引导切去「口袋陪伴」
      if (!passedScrapbook && currentStep < 5) {
        const pocketTab = firstVisible([
          '.archive-journal [data-archive-pocket]',
          '.archive-seg-tabs a[href^="/mobile/pocket"]',
          '.archive-seg-tabs a[role="tab"]',
        ]);
        if (pocketTab) {
          return {
            step: 2,
            title: '进入「口袋陪伴」沉浸空间',
            desc: '点击宠物档案上的「口袋陪伴」，打开它的随身空间，体验互动并查看照护明信片。',
            hint: '点击高亮的「口袋陪伴」',
            tagLabel: '点这里进入口袋陪伴',
            preferPos: 'bottom',
            target: pocketTab,
          };
        }
      }

      // V5 档案详情弹窗已打开：直接高亮底部「星海时光馆 ›」
      const v5KeepsakeLink = firstVisible([
        '.v3-modal-card .v3-detail-links a[href*="confirm=1"]',
        '.v3-modal-card .v3-detail-links a[href*="reopen=1"]',
      ]);
      if (v5KeepsakeLink) {
        return {
          step: 6,
          title: '打开「星海时光馆」',
          desc: '点击下方高亮链接，经过温和的二次确认后，即可体验由历次真实影像重建的 1:1 高保真星海时光馆。',
          hint: '点击高亮入口前往星海时光馆',
          tagLabel: '点这里开启星海时光馆',
          preferPos: 'top-tight',
          target: v5KeepsakeLink,
        };
      }

      // 兼容 main 分支底部「档案管理」折叠栏
      const details = document.querySelector('details.pocket-archive-manage');
      if (details) {
        if (!details.open) {
          const summary = details.querySelector('summary');
          return {
            step: 5,
            title: '浏览档案，展开底部「档案管理」',
            desc: '这里保留了「小鱼干存折」档案卡与照护服务历史。星海时光馆平时深藏在页底不打扰，点击展开下方「档案管理」即可看到入口。',
            hint: '点击高亮的「档案管理」折叠栏',
            tagLabel: '点这里展开档案管理',
            preferPos: 'top',
            target: summary,
          };
        }
        const keepsakeLink = details.querySelector('a[href*="confirm=1"], a[href*="reopen=1"]');
        return {
          step: 6,
          title: '打开「星海时光馆」',
          desc: '点击下方高亮链接，经过温和的二次确认后，即可体验由历次真实影像重建的 1:1 高保真星海时光馆。',
          hint: '点击高亮入口前往星海时光馆',
          tagLabel: '点这里开启星海时光馆',
          preferPos: 'top',
          target: keepsakeLink,
        };
      }

      // V5 档案主卡：引导轻触打开「档案详情」弹窗以找到星海时光馆入口
      const v5Card = firstVisible(['.archive-journal [data-archive-details]', 'article.v2-pet-card', 'article.v3-id-card']);
      if (v5Card) {
        return {
          step: 5,
          title: '打开「奶牛」档案详情',
          desc: '打开完整档案，可以修改资料、导出档案或进入星海时光馆。',
          hint: '点击高亮入口查看档案详情',
          tagLabel: '点这里打开奶牛详情',
          preferPos: 'bottom',
          target: v5Card,
        };
      }
      return null;
    }

    // 在「我的」等其他页面，如果引导还在激活态，给一个直接回引导路径的提示
    if (page === 'me' || view === 'profile') {
      return {
        step: st.step || 1,
        title: '继续新手体验引导',
        desc: '你正在「我的」页面，随时可点击下方按钮回到引导路线继续体验，或直接跳过。',
        hint: '点击「继续引导」自动回到首页',
        tagLabel: '',
        target: null,
        primaryLabel: '继续引导',
        onPrimary: () => {
          location.assign('/mobile/home');
        },
      };
    }

    return null;
  }

  /* ---------------------------------------------------------------------
   * 装饰圆环（根样式负责 fixed / pointer-events:none，这里只更新盒模型）
   * ------------------------------------------------------------------- */
  function createRing() {
    const ring = document.createElement('div');
    ring.id = 'sh-tour-ring';
    ring.setAttribute('aria-hidden', 'true');
    ring.innerHTML = '<span class="sh-tour-ring-inner"></span><span class="sh-tour-ring-outer"></span>';
    document.body.appendChild(ring);
    return ring;
  }

  function updateRing(target) {
    const existing = document.getElementById('sh-tour-ring');
    if (!target) {
      if (existing) {
        existing.hidden = true;
        existing.style.width = '0px';
        existing.style.height = '0px';
      }
      return;
    }
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      if (existing) {
        existing.hidden = true;
        existing.style.width = '0px';
        existing.style.height = '0px';
      }
      return;
    }
    const ring = existing || createRing();
    ring.hidden = false;
    ring.style.width = `${Math.round(rect.width + RING_PADDING * 2)}px`;
    ring.style.height = `${Math.round(rect.height + RING_PADDING * 2)}px`;
    ring.style.left = `${Math.round(rect.left - RING_PADDING)}px`;
    ring.style.top = `${Math.round(rect.top - RING_PADDING)}px`;
  }

  function clearRing() {
    const ring = document.getElementById('sh-tour-ring');
    if (!ring) return;
    ring.hidden = true;
    ring.style.width = '0px';
    ring.style.height = '0px';
  }

  function onViewportChange() {
    if (viewportRaf) return;
    viewportRaf = requestAnimationFrame(() => {
      viewportRaf = 0;
      updateRing(activeHighlight && isVisible(activeHighlight) ? activeHighlight : null);
    });
  }

  /* ---------------------------------------------------------------------
   * 实时状态提示
   * ------------------------------------------------------------------- */
  function updateStatus(text) {
    liveStatus = text || '';
    const el = document.querySelector('#sh-tour-card [data-tour-status]');
    if (!el) return;
    el.textContent = liveStatus;
    if (liveStatus) {
      el.hidden = false;
      el.setAttribute('role', 'status');
    } else {
      el.hidden = true;
    }
  }

  function setBusy(busy) {
    const card = document.getElementById('sh-tour-card');
    if (!card) return;
    card.setAttribute('data-busy', busy ? '1' : '0');
    card.setAttribute('aria-busy', busy ? 'true' : 'false');
    card.querySelectorAll('[data-tour-next],[data-tour-prev]').forEach((btn) => {
      if (btn instanceof HTMLButtonElement) btn.disabled = busy;
    });
  }

  function stopRetry() {
    retrying = false;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = 0;
    }
  }

  function beginRetry() {
    retrying = true;
    updateStatus(MSG_RETRY);
    if (retryTimer) return;
    const deadline = Date.now() + RETRY_WINDOW_MS;
    const tick = () => {
      retryTimer = 0;
      if (!retrying) return;
      const st = loadState();
      if (!st || !st.active) {
        stopRetry();
        updateStatus('');
        return;
      }
      const cfg = resolveStepConfig(st);
      const ready = Boolean(cfg && (cfg.target ? isVisible(cfg.target) : false));
      if (ready) {
        stopRetry();
        updateStatus('目标已就绪，可以继续了');
        scheduleRender();
        return;
      }
      if (Date.now() > deadline) {
        stopRetry();
        updateStatus('目标暂时未就绪，请刷新页面后重试');
        scheduleRender();
        return;
      }
      updateStatus(MSG_RETRY);
      retryTimer = setTimeout(tick, 800);
    };
    retryTimer = setTimeout(tick, 400);
  }

  function endFlight(token, clearMessage) {
    if (token !== flightToken) return;
    inFlight = false;
    setBusy(false);
    if (clearMessage) updateStatus('');
    scheduleRender();
  }

  function startFlight(delay, clearMessage) {
    inFlight = true;
    flightToken += 1;
    const token = flightToken;
    setBusy(true);
    setTimeout(() => endFlight(token, clearMessage), delay);
  }

  /* ---------------------------------------------------------------------
   * 继续：点击时实时重解析目标，避免旧 cfg 闭包指向被替换的 DOM
   * ------------------------------------------------------------------- */
  function activateContinue() {
    if (inFlight) return;
    tourAnimDir = 'next';
    const st = getOrInitState();
    if (!st.active) {
      scheduleRender();
      return;
    }
    const cfg = resolveStepConfig(st);
    if (!cfg) {
      updateStatus('当前页面暂无可继续的引导目标，请稍候…');
      return;
    }
    const fromStep = clampStep(st.step);
    const importingSample = cfg.target?.matches('[data-seed-sample]');
    if (!importingSample && !(cfg.primaryLabel && typeof cfg.onPrimary === 'function') && fromStep < 6) {
      const nextStep = lockTourStep(fromStep + 1);
      const card = document.getElementById('sh-tour-card');
      if (card) syncTourProgress(card, nextStep, fromStep);
    }
    if (cfg.primaryLabel && typeof cfg.onPrimary === 'function') {
      stopRetry();
      updateStatus('正在处理…');
      startFlight(600, true);
      try {
        cfg.onPrimary();
      } catch {
        updateStatus('操作未完成，请重试');
      }
      return;
    }
    const target = cfg.target && isVisible(cfg.target) ? cfg.target : null;
    if (!target) {
      beginRetry();
      return;
    }
    stopRetry();
    updateStatus('正在打开…');
    startFlight(FLIGHT_MS, true);
    try {
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch {
      // 忽略旧环境不支持平滑滚动
    }
    try {
      target.click();
    } catch {
      updateStatus('目标暂时无法点击，请手动继续');
    }
  }

  /* ---------------------------------------------------------------------
   * 上一步：回到足印里的上一处快照（只做前向 location.assign，不回滚业务写入）
   * ------------------------------------------------------------------- */
  function goToPreviousSnapshot() {
    if (inFlight) return;
    tourAnimDir = 'prev';
    const st = getOrInitState();
    if (!st.active) return;
    const curUrl = currentSanitizedUrl();
    if (!curUrl) {
      updateStatus('当前页面不支持返回上一步');
      return;
    }
    const fromStep = clampStep(st.step);
    const trail = loadTrail();
    const curPage = pageIdentity(curUrl);
    let index = -1;
    // Prefer a different page first; otherwise an earlier step snapshot.
    for (let i = trail.length - 1; i >= 0; i -= 1) {
      if (pageIdentity(trail[i].url) !== curPage) {
        index = i;
        break;
      }
    }
    if (index < 0) {
      for (let i = trail.length - 1; i >= 0; i -= 1) {
        if (clampStep(trail[i].step) < fromStep) {
          index = i;
          break;
        }
      }
    }

    // Fallback: no trail entry — still move progress, and leave pages that force a higher step.
    if (index < 0) {
      if (fromStep <= 1) {
        updateStatus('已经是引导的起点，无法再返回上一步');
        return;
      }
      const prevStep = lockTourStep(fromStep - 1);
      const cur = getOrInitState();
      saveState({
        ...cur,
        visitedScrapbook: prevStep >= 4 ? Boolean(cur.visitedScrapbook) : false,
      });
      lastScrollKey = '';
      const card = document.getElementById('sh-tour-card');
      if (card) syncTourProgress(card, prevStep, fromStep);
      // Page-derived configs (e.g. pocket => step 2) would overwrite a lowered step;
      // jump home for step 1 so the progress bar can stay at the new value.
      if (prevStep <= 1 && currentPageKind() !== 'home') {
        stopRetry();
        updateStatus('正在返回上一步…');
        startFlight(FLIGHT_MS, false);
        location.assign('/mobile/home');
        return;
      }
      scheduleRender();
      return;
    }

    const snapshot = trail[index];
    // 截断到目标快照，避免来回点击产生 A→B→A 回环
    saveTrail(trail.slice(0, index + 1));
    lockTourStep(snapshot.step);
    const locked = getOrInitState();
    saveState({ ...locked, visitedScrapbook: snapshot.visitedScrapbook });
    lastScrollKey = '';
    const card = document.getElementById('sh-tour-card');
    if (card) syncTourProgress(card, snapshot.step, fromStep);
    if (snapshot.url === curUrl) {
      scheduleRender();
      return;
    }
    stopRetry();
    updateStatus('正在返回上一步…');
    startFlight(FLIGHT_MS, false);
    location.assign(snapshot.url);
  }

  function completeTour() {
    stopRetry();
    clearHighlight();
    clearRing();
    updateStatus('');
    saveTrail([]);
    removeSpotlight();
    saveState({ active: false, dismissed: false, completed: true, step: 6, visitedScrapbook: true, stepLock: null });
    removeCard();
    renderReopenTriggers();
  }

  function skipTour() {
    stopRetry();
    clearHighlight();
    clearRing();
    updateStatus('');
    saveTrail([]);
    removeSpotlight();
    const prev = loadState() || {};
    saveState({ ...prev, active: false, dismissed: true });
    removeCard();
    renderReopenTriggers();
  }

  function restartTour() {
    stopRetry();
    updateStatus('');
    saveTrail([]);
    lastScrollKey = '';
    saveState({ active: true, dismissed: false, completed: false, step: 1, visitedScrapbook: false, stepLock: null });
    if (currentPageKind() !== 'home') {
      location.assign('/mobile/home');
      return;
    }
    scheduleRender();
  }

  function removeCard() {
    document.getElementById('sh-tour-card')?.remove();
  }

  function ensureMePageCard() {
    const isMe = currentPageKind() === 'me' || currentMobileView() === 'profile';
    if (!isMe) return;
    const container = document.querySelector('#main-content > div');
    if (!container || container.querySelector('[data-tour-me-card]')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sh-tour-me-card';
    btn.setAttribute('data-tour-me-card', '1');
    btn.innerHTML = `<span class="sh-tour-me-ico">${BOOK_SVG}</span><span class="sh-tour-me-copy"><strong>重看新手体验教程</strong><small>6 步带逛：导入奶牛 → 口袋陪伴 → 明信片 → 表情包 → 档案 → 星海时光馆</small></span><span class="sh-tour-me-arrow" aria-hidden="true">›</span>`;
    btn.addEventListener('click', restartTour);
    container.appendChild(btn);
    if (!container.querySelector('[data-tour-me-spacer]')) {
      const spacer = document.createElement('div');
      spacer.className = 'sh-tour-me-spacer';
      spacer.setAttribute('data-tour-me-spacer', '1');
      spacer.setAttribute('aria-hidden', 'true');
      container.appendChild(spacer);
    }
  }

  function renderReopenTriggers() {
    ensureMePageCard();
    const st = getOrInitState();
    const existing = document.getElementById('sh-tour-reopen');
    const isSitter = document.body.getAttribute('data-role') === 'sitter' || location.pathname.startsWith('/mobile/sitter');
    const allowPill = !st.active && !st.completed && !isSitter && ['home', 'pocket', 'archive', 'keepsake', 'me'].includes(currentPageKind());
    if (!allowPill) {
      existing?.remove();
      return;
    }
    if (!existing) {
      const pill = document.createElement('button');
      pill.id = 'sh-tour-reopen';
      pill.type = 'button';
      pill.className = 'sh-tour-reopen';
      pill.setAttribute('aria-label', '重看新手教程');
      pill.setAttribute('data-float-draggable', 'true');
      pill.setAttribute('data-float-key', 'onboarding');
      pill.innerHTML = `${COMPASS_SVG}<span>重看教程</span>`;
      pill.addEventListener('click', restartTour);
      document.body.appendChild(pill);
    }
  }

  function renderTour() {
    ensureMePageCard();
    const st = getOrInitState();
    if (!st.active) {
      clearHighlight();
      clearRing();
      removeSpotlight();
      removeCard();
      renderReopenTriggers();
      return;
    }

    document.getElementById('sh-tour-reopen')?.remove();
    // 用户打开下拉菜单（如切换宠物）或弹层时，暂时避让，不遮挡用户的真实点击
    const blockingOverlayOpen = Boolean(
      document.querySelector('[data-pet-picker-toggle][aria-expanded="true"], .v2-switcher-menu.open, .v3-modal-backdrop, [role="dialog"][aria-modal="true"]')
    );
    if (blockingOverlayOpen) {
      removeCard();
      clearAllOverlays();
      return;
    }
    const cfg = resolveStepConfig(st);
    if (!cfg) {
      clearHighlight();
      clearRing();
      removeSpotlight();
      updateStatus('');
      removeCard();
      return;
    }

    // 上下一步写入的 stepLock 优先；只有进入更后面的页面才放开
    const pageStep = clampStep(cfg.step || st.step || 1);
    const hadLock = Boolean(st.stepLock);
    const step = resolveDisplayedStep(st, pageStep);
    if (step !== clampStep(st.step) || hadLock !== Boolean(st.stepLock)) {
      st.step = step;
      saveState(st);
    } else {
      st.step = step;
    }
    recordTrail(st);

    const target = cfg.target && isVisible(cfg.target) ? cfg.target : null;
    const hasPrimary = Boolean(cfg.primaryLabel && typeof cfg.onPrimary === 'function');
    const targetChanged = activeHighlight !== target;

    if (targetChanged) {
      clearHighlight();
      if (target) {
        activeHighlight = target;
        target.classList.add('sh-tour-highlight');
      }
    }
    updateRing(target);

    // 只在步骤/页面发生有意义变化时滚动一次，DOM 重渲染不重复滚动
    if (target) {
      const shortIntro = step === 1 && target.matches('[data-seed-sample]') && window.innerHeight <= 490;
      const scrollKey = `${step}|${location.pathname}|${shortIntro}`;
      if (lastScrollKey !== scrollKey) {
        lastScrollKey = scrollKey;
        try {
          target.scrollIntoView({ behavior: shortIntro ? 'instant' : 'smooth', block: shortIntro ? 'start' : 'center', inline: 'nearest' });
        } catch {
          // 忽略旧环境不支持平滑滚动
        }
      }
    }
    activeTagLabel = activeHighlight ? (cfg.tagLabel || '') : '';

    if (target || hasPrimary) {
      if (retrying) {
        stopRetry();
        updateStatus('');
      }
    } else if (!retrying && !inFlight) {
      beginRetry();
    }

    if (!inFlight && TRANSIENT_STATUS.includes(liveStatus)) {
      updateStatus('');
    }

    // Prefer space away from the highlight; never cover the framed target.
    let posClass = estimatePosClass(cfg.preferPos || '', target);

    let card = document.getElementById('sh-tour-card');
    const isNewCard = !card;
    if (!card) {
      card = document.createElement('aside');
      card.id = 'sh-tour-card';
      card.setAttribute('role', 'region');
      card.setAttribute('aria-label', '新手体验引导');
      document.body.appendChild(card);
    }
    card.dataset.intro = String(step === 1 && Boolean(target?.matches('[data-seed-sample]')));
    card.className = `sh-tour-card ${posClass}`;

    const primaryLabel = cfg.primaryLabel || (target ? '下一步' : '重试定位');
    const canLocate = Boolean(target && !hasPrimary);
    const contentKey = `${step}|${cfg.title}|${cfg.desc}|${cfg.hint || ''}|${primaryLabel}|${activeTagLabel}|${canLocate ? 1 : 0}`;
    // Keep early-return stable even after collision flips the pos class.
    if (!isNewCard && card.dataset.contentKey === contentKey) {
      const safePos = resolveSafePosClass(card, target, posClass);
      card.className = `sh-tour-card ${safePos}`;
      card.dataset.renderKey = `${contentKey}|${safePos}`;
      syncTourProgress(card, step, Number(card.dataset.progressStep || lastRenderedStep || step));
      syncSpotlight(targetChanged);
      if (targetChanged) startSpotlightTrack(750);
      return;
    }

    const shouldAnimate = !isNewCard && lastRenderedStep > 0 && lastRenderedStep !== step;
    const animClass = shouldAnimate
      ? (tourAnimDir === 'prev' ? 'is-enter-prev' : 'is-enter-next')
      : '';
    const marks = [1, 2, 3, 4, 5, 6]
      .map((n) => `<span class="${n < step ? 'done' : n === step ? 'active' : ''}"></span>`)
      .join('');

    card.innerHTML = `
      <div class="sh-tour-body">
        <div class="sh-tour-head">
          <span class="sh-tour-badge">${COMPASS_SVG}<span>新手教程 · 第 ${step}/6 步</span></span>
          <button type="button" class="sh-tour-skip" data-tour-skip>跳过引导</button>
        </div>
        <h3 class="sh-tour-title">${cfg.title}</h3>
        <p class="sh-tour-desc">${cfg.desc}</p>
        <div class="sh-tour-dots" role="progressbar" aria-valuemin="1" aria-valuemax="6" aria-valuenow="${step}" aria-label="教程进度第 ${step} 步，共 6 步">
          <div class="sh-tour-bars" aria-hidden="true">${marks}</div>
        </div>
        <div class="sh-tour-actions">
          <span class="sh-tour-hint">${cfg.hint || ''}</span>
          <div class="sh-tour-btns">
            <button type="button" class="sh-tour-btn" data-tour-prev aria-label="上一步">上一步</button>
            <button type="button" class="sh-tour-btn primary" data-tour-next data-tour-go data-tour-primary>${primaryLabel}</button>
          </div>
        </div>
        <p class="sh-tour-status" data-tour-status role="status" hidden></p>
      </div>
    `;

    posClass = resolveSafePosClass(card, target, posClass);
    card.className = `sh-tour-card ${posClass}${animClass ? ` ${animClass}` : ''}`;
    card.dataset.contentKey = contentKey;
    card.dataset.renderKey = `${contentKey}|${posClass}`;
    const fromStep = lastRenderedStep > 0 ? lastRenderedStep : step;
    card.dataset.progressStep = String(fromStep);
    requestAnimationFrame(() => syncTourProgress(card, step, fromStep));

    if (animClass) {
      window.setTimeout(() => {
        card?.classList.remove('is-enter-next', 'is-enter-prev');
      }, 320);
    }

    card.querySelector('[data-tour-skip]')?.addEventListener('click', skipTour);
    card.querySelector('[data-tour-prev]')?.addEventListener('click', goToPreviousSnapshot);
    card.querySelector('[data-tour-next]')?.addEventListener('click', activateContinue);

    updateStatus(liveStatus);
    setBusy(inFlight);

    syncSpotlight(targetChanged);
    startSpotlightTrack(750);
  }

  function scheduleRender() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      renderTour();
    });
  }

  // Both the target and Next trigger the same import. Advance only once it succeeds.
  document.addEventListener('petworld:sample-imported', () => {
    const state = loadState();
    if (state?.active && clampStep(state.step) === 1) lockTourStep(2);
  });

  // 监听点击与页面变动，实现零侵入实时跟进（不在点击时提前自增步骤）
  document.addEventListener('click', () => {
    setTimeout(scheduleRender, 120);
    setTimeout(scheduleRender, 450);
  }, true);

  document.addEventListener('toggle', () => {
    setTimeout(scheduleRender, 60);
  }, true);

  const origPush = history.pushState;
  history.pushState = function (...args) {
    const res = origPush.apply(this, args);
    setTimeout(scheduleRender, 80);
    return res;
  };
  const origReplace = history.replaceState;
  history.replaceState = function (...args) {
    const res = origReplace.apply(this, args);
    setTimeout(scheduleRender, 80);
    return res;
  };
  window.addEventListener('popstate', () => setTimeout(scheduleRender, 80));
  window.addEventListener('resize', () => {
    onViewportChange();
    scheduleRender();
    syncSpotlight(false);
  });
  window.addEventListener('scroll', () => {
    onViewportChange();
    syncSpotlight(false);
  }, { passive: true, capture: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('scroll', onViewportChange);
    window.visualViewport.addEventListener('resize', onViewportChange);
  }

  function boot() {
    const observer = new MutationObserver((mutations) => {
      const onlySelf = mutations.every((m) => {
        const el = m.target instanceof Element ? m.target : m.target?.parentElement;
        return Boolean(el && el.closest('#sh-tour-card, #sh-tour-reopen, #sh-tour-ring, [data-tour-me-card], [data-tour-me-spacer], #sh-tour-spotlight, #sh-tour-tag, #sh-tour-backdrop-full, .sh-tour-blur-panel'));
      });
      if (!onlySelf) scheduleRender();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-role', 'data-night', 'open', 'aria-expanded'] });
    scheduleRender();
    // 兜底等待异步接口渲染完成
    setTimeout(scheduleRender, 500);
    setTimeout(scheduleRender, 1400);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.ShanHaiOnboardingTour = {
    restart: restartTour,
    skip: skipTour,
    complete: completeTour,
    previous: goToPreviousSnapshot,
  };
})();
