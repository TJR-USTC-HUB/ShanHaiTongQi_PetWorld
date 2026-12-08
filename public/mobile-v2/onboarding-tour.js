/* 独立外挂式 6 步新手体验引导（纯前端 localStorage 跨页接力，零侵入业务与后端） */
(() => {
  'use strict';

  const STORAGE_KEY = 'shanhai_onboarding_tour_v1';
  const COMPASS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5"/></svg>';
  const BOOK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z"/><path d="M4 5.5v16"/><path d="M9 8h6M9 12h4"/></svg>';

  let activeHighlight = null;
  let lastScrolledEl = null;
  let rafId = 0;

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

  function clearHighlight() {
    if (activeHighlight) {
      activeHighlight.classList.remove('sh-tour-highlight');
      activeHighlight = null;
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

    // 检查是否正在打开星海时光馆二次确认弹窗
    const confirmDialog = firstVisible(['[role="dialog"][aria-label="点亮星海时光馆"]']);
    if (confirmDialog) {
      const errEl = confirmDialog.querySelector('.sheet-error');
      if (errEl && isVisible(errEl)) {
        return {
          step: 6,
          title: '提示：请切换至「奶牛」体验星海时光馆',
          desc: '当前宠物有进行中的照护订单，系统按规范暂不允许开启。可关闭弹窗，在顶部宠物下拉栏切换至无未完成订单的「奶牛」再开启。',
          hint: '点右上角关闭后切换宠物即可',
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
        target: confirmBtn,
      };
    }

    // 1) 首页（/mobile/home）
    if (page === 'home' && view === 'home') {
      const owner = window.petWorldOwner;
      if (owner && owner.loading) return null;
      const seedBtn = firstVisible(['[data-seed-sample]']);
      if (seedBtn) {
        return {
          step: 1,
          title: '一键导入示例猫咪「奶牛」',
          desc: '点击高亮按钮，系统会自动为「奶牛」创建宠物档案、照护明信片、名场面表情包与真实原声，让你 60 秒体验全部亮点。',
          hint: '点击按钮自动导入并进入下一步',
          target: seedBtn,
        };
      }
      const archiveCard = firstVisible(['[data-home-archive-card]']);
      if (archiveCard) {
        return {
          step: 2,
          title: '进入「口袋陪伴」空间',
          desc: '点击「毛孩子档案」卡片，立即打开奶牛的随身口袋空间，体验摸摸头、25 分钟专注陪伴与一键换场景。',
          hint: '点击高亮卡片进入口袋陪伴',
          target: archiveCard,
        };
      }
      return null;
    }

    // 2) P4 星海时光馆主舞台
    if (page === 'keepsake' || firstVisible(['.night-page'])) {
      const sourcePill = firstVisible(['.night-page .source-pill', '.night-page .hold-talk']);
      return {
        step: 6,
        title: '沉浸式 1:1「星海时光馆」',
        desc: '由历次服务实拍重建的深夜夜灯舞台：点顶部「溯源」查看形态、动作、表情、声音四维来源，还可点习惯动作、按住说话；右上角菜单可随时暂切回日常视图。',
        hint: '体验完毕后点击「完成教程」即可',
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
        desc: '上方是第一视角手账小剧场（点右下拍立得可回查实拍原图），下方可试听并勾选确认真实原声，再点底部按钮一键收入表情包手账。',
        hint: '点击高亮主按钮前往表情包与原声手账',
        target: collectBtn,
      };
    }

    // 4) P3 名场面表情包与原声手账
    if (page === 'scrapbook') {
      if (!st.visitedScrapbook) {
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
        target: backBtn,
      };
    }

    // 5) P1 口袋陪伴主页
    if (page === 'pocket') {
      if (firstVisible(['.pocket-loading'])) return null;
      // 如果已经逛完 P3 表情包，引导切换到顶部「档案与记录」Tab
      if (st.visitedScrapbook || st.step >= 5) {
        const recordsTab = firstVisible(['.archive-seg-tabs a[role="tab"]']);
        if (recordsTab) {
          return {
            step: 5,
            title: '切到「档案与记录」查看存折',
            desc: '点击顶部分段 Tab 中的「档案与记录」，浏览完整的「小鱼干存折」、已完成照护历史，并在底部解锁星海时光馆入口。',
            hint: '点击高亮的「档案与记录」Tab',
            target: recordsTab,
          };
        }
      }
      // 尚未看明信片：先介绍 P1 互动，高亮明信片入口
      const postcardTrigger = firstVisible([
        '.stage-badge[data-action="latest"]',
        '.postcard-teaser[data-action="latest"]',
        '.postcard-teaser[data-action="upload"]',
      ]);
      return {
        step: 2,
        title: '体验口袋陪伴，拆开照护明信片',
        desc: '可以先点舞台摸摸奶牛、试试下方「一起专注」或「换场景」；接着点击高亮的照护明信片，查看照护实拍生成的小剧场。',
        hint: '点击高亮的明信片入口进入第 3 步',
        target: postcardTrigger,
      };
    }

    // 6) 档案与记录（/mobile/archive）
    if (page === 'archive' || view === 'archive') {
      const owner = window.petWorldOwner;
      if (owner && owner.loading) return null;
      const details = document.querySelector('details.pocket-archive-manage');
      if (details) {
        if (!details.open) {
          const summary = details.querySelector('summary');
          return {
            step: 5,
            title: '浏览档案，展开底部「档案管理」',
            desc: '这里保留了「小鱼干存折」档案卡与照护服务历史。星海时光馆平时深藏在页底不打扰，点击展开下方「档案管理」即可看到入口。',
            hint: '点击高亮的「档案管理」折叠栏',
            target: summary,
          };
        }
        const keepsakeLink = details.querySelector('a[href*="confirm=1"], a[href*="reopen=1"]');
        return {
          step: 6,
          title: '打开「星海时光馆」',
          desc: '点击下方高亮链接，经过温和的二次确认后，即可体验由历次真实影像重建的 1:1 高保真星海时光馆。',
          hint: '点击高亮入口前往星海时光馆',
          target: keepsakeLink,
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
        target: null,
        primaryLabel: '继续引导',
        onPrimary: () => {
          location.assign('/mobile/home');
        },
      };
    }

    return null;
  }

  function completeTour() {
    clearHighlight();
    saveState({ active: false, dismissed: false, completed: true, step: 6, visitedScrapbook: true });
    removeCard();
    renderReopenTriggers();
  }

  function skipTour() {
    clearHighlight();
    const prev = loadState() || {};
    saveState({ ...prev, active: false, dismissed: true });
    removeCard();
    renderReopenTriggers();
  }

  function restartTour() {
    saveState({ active: true, dismissed: false, completed: false, step: 1, visitedScrapbook: false });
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
  }

  function renderReopenTriggers() {
    ensureMePageCard();
    const st = getOrInitState();
    const existing = document.getElementById('sh-tour-reopen');
    const isSitter = document.body.getAttribute('data-role') === 'sitter' || location.pathname.startsWith('/mobile/sitter');
    const allowPill = !st.active && !isSitter && ['home', 'pocket', 'archive', 'keepsake', 'me'].includes(currentPageKind());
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
      removeCard();
      renderReopenTriggers();
      return;
    }

    document.getElementById('sh-tour-reopen')?.remove();
    const cfg = resolveStepConfig(st);
    if (!cfg) {
      clearHighlight();
      removeCard();
      return;
    }

    // 同步当前步骤进度
    if (cfg.step && cfg.step !== st.step) {
      st.step = cfg.step;
      saveState(st);
    }

    // 更新目标高亮与自动滚动
    if (activeHighlight !== cfg.target) {
      clearHighlight();
      if (cfg.target && isVisible(cfg.target)) {
        activeHighlight = cfg.target;
        activeHighlight.classList.add('sh-tour-highlight');
        if (lastScrolledEl !== activeHighlight) {
          lastScrolledEl = activeHighlight;
          try {
            activeHighlight.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
          } catch {
            // 忽略旧环境不支持平滑滚动
          }
        }
      }
    }

    // 智能决定浮卡放顶部还是底部，永不遮挡目标按钮
    let posClass = 'pos-bottom';
    if (cfg.target && isVisible(cfg.target)) {
      const rect = cfg.target.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.46) {
        posClass = 'pos-top';
      }
    }

    let card = document.getElementById('sh-tour-card');
    if (!card) {
      card = document.createElement('aside');
      card.id = 'sh-tour-card';
      card.setAttribute('role', 'region');
      card.setAttribute('aria-label', '新手体验引导');
      document.body.appendChild(card);
    }
    card.className = `sh-tour-card ${posClass}`;

    const dots = [1, 2, 3, 4, 5, 6]
      .map((n) => `<span class="${n < cfg.step ? 'done' : n === cfg.step ? 'active' : ''}"></span>`)
      .join('');

    const hasPrimary = Boolean(cfg.primaryLabel && typeof cfg.onPrimary === 'function');
    const canLocate = Boolean(cfg.target && isVisible(cfg.target) && !hasPrimary);
    const renderKey = `${cfg.step}|${cfg.title}|${cfg.desc}|${cfg.hint || ''}|${cfg.primaryLabel || ''}|${posClass}|${canLocate ? 1 : 0}`;
    if (card.dataset.renderKey === renderKey) {
      return;
    }
    card.dataset.renderKey = renderKey;

    card.innerHTML = `
      <div class="sh-tour-head">
        <span class="sh-tour-badge">${COMPASS_SVG}<span>新手教程 · 第 ${cfg.step}/6 步</span></span>
        <button type="button" class="sh-tour-skip" data-tour-skip>跳过引导</button>
      </div>
      <h3 class="sh-tour-title">${cfg.title}</h3>
      <p class="sh-tour-desc">${cfg.desc}</p>
      <div class="sh-tour-dots" aria-hidden="true">${dots}</div>
      <div class="sh-tour-actions">
        <span class="sh-tour-hint">${cfg.hint || ''}</span>
        <div class="sh-tour-btns">
          ${canLocate ? '<button type="button" class="sh-tour-btn primary" data-tour-go>点这里继续</button>' : ''}
          ${hasPrimary ? `<button type="button" class="sh-tour-btn primary" data-tour-primary>${cfg.primaryLabel}</button>` : ''}
        </div>
      </div>
    `;

    card.querySelector('[data-tour-skip]')?.addEventListener('click', skipTour);
    card.querySelector('[data-tour-go]')?.addEventListener('click', () => {
      if (cfg.target && isVisible(cfg.target)) {
        cfg.target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        cfg.target.click();
      }
    });
    if (hasPrimary) {
      card.querySelector('[data-tour-primary]')?.addEventListener('click', cfg.onPrimary);
    }
  }

  function scheduleRender() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      renderTour();
    });
  }

  // 监听点击与页面变动，实现零侵入实时跟进
  document.addEventListener('click', (event) => {
    const el = event.target instanceof Element ? event.target : null;
    if (!el) return;
    if (el.closest('[data-seed-sample]')) {
      const st = loadState();
      if (st?.active) {
        st.step = 2;
        saveState(st);
      }
    }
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
  window.addEventListener('resize', scheduleRender);

  function boot() {
    const observer = new MutationObserver((mutations) => {
      const onlySelf = mutations.every((m) => {
        const el = m.target instanceof Element ? m.target : m.target?.parentElement;
        return Boolean(el && el.closest('#sh-tour-card, #sh-tour-reopen, [data-tour-me-card]'));
      });
      if (!onlySelf) scheduleRender();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-role', 'data-night', 'open'] });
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

  window.ShanHaiOnboardingTour = { restart: restartTour, skip: skipTour, complete: completeTour };
})();
