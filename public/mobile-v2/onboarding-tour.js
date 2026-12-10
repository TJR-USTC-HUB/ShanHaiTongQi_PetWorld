/* 独立外挂式 6 步新手体验引导（纯前端 localStorage 跨页接力，零侵入业务与后端） */
(() => {
  'use strict';

  const STORAGE_KEY = 'shanhai_onboarding_tour_v1';
  const COMPASS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5"/></svg>';
  const BOOK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z"/><path d="M4 5.5v16"/><path d="M9 8h6M9 12h4"/></svg>';
  const SPARK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"/></svg>';

  let activeHighlight = null;
  let activeTagLabel = '';
  let lastScrolledEl = null;
  let rafId = 0;
  let trackRaf = 0;
  let trackUntil = 0;
  let alignTimer = 0;
  let moveTimer = 0;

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

  function ensureBlurPanels() {
    const panels = {};
    for (const side of ['t', 'b', 'l', 'r']) {
      const id = `sh-tour-blur-${side}`;
      let el = document.getElementById(id);
      if (!el) {
        el = document.createElement('div');
        el.id = id;
        el.className = 'sh-tour-blur-panel';
        el.setAttribute('aria-hidden', 'true');
        document.body.appendChild(el);
      }
      panels[side] = el;
    }
    return panels;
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
      for (const side of ['t', 'b', 'l', 'r']) {
        document.getElementById(`sh-tour-blur-${side}`)?.remove();
      }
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
    const panels = ensureBlurPanels();
    // 顶部虚化条
    panels.t.style.left = '0px';
    panels.t.style.top = '0px';
    panels.t.style.width = `${vw}px`;
    panels.t.style.height = `${Math.max(0, rect.top)}px`;
    // 底部虚化条
    panels.b.style.left = '0px';
    panels.b.style.top = `${rect.bottom}px`;
    panels.b.style.width = `${vw}px`;
    panels.b.style.height = `${Math.max(0, vh - rect.bottom)}px`;
    // 左侧虚化条
    panels.l.style.left = '0px';
    panels.l.style.top = `${rect.top}px`;
    panels.l.style.width = `${Math.max(0, rect.left)}px`;
    panels.l.style.height = `${rect.height}px`;
    // 右侧虚化条
    panels.r.style.left = `${rect.right}px`;
    panels.r.style.top = `${rect.top}px`;
    panels.r.style.width = `${Math.max(0, vw - rect.right)}px`;
    panels.r.style.height = `${rect.height}px`;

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
          title: '提示：请切换至「奶牛」体验星海时光馆',
          desc: '当前宠物有进行中的照护订单，系统按规范暂不允许开启。可关闭弹窗，在顶部宠物下拉栏切换至无未完成订单的「奶牛」再开启。',
          hint: '点右上角关闭后切换宠物即可',
          tagLabel: '点这里关闭后切换奶牛',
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
      const seedBtn = firstVisible(['[data-seed-sample]']);
      if (seedBtn) {
        return {
          step: 1,
          title: '一键导入示例猫咪「奶牛」',
          desc: '点击高亮按钮，系统会自动为「奶牛」创建宠物档案、照护明信片、名场面表情包与真实原声，让你 60 秒体验全部亮点。',
          hint: '点击按钮自动导入并进入下一步',
          tagLabel: '点这里一键导入奶牛',
          preferPos: 'bottom',
          target: seedBtn,
        };
      }
      const archiveCard = firstVisible(['[data-home-archive-card]']);
      if (archiveCard) {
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
      // 已经逛完 P3 表情包，绝不回退第 2 步：引导切换到顶部「档案与记录」
      if (st.visitedScrapbook || (st.step || 1) >= 5) {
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
          desc: '点击顶部的「档案与记录」，浏览完整的「小鱼干存折」、已完成照护历史，并在档案详情底部解锁星海时光馆入口。',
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

      // 刚从首页点「毛孩子档案」进入且尚未体验 P1-P3：引导切去「口袋陪伴」
      if (!st.visitedScrapbook && (st.step || 1) < 5) {
        const pocketTab = firstVisible([
          '.archive-seg-tabs a[href^="/mobile/pocket"]',
          '.archive-seg-tabs a[role="tab"]',
        ]);
        if (pocketTab) {
          return {
            step: 2,
            title: '进入「口袋陪伴」沉浸空间',
            desc: '点击顶部分段 Tab 中的「口袋陪伴」，立即打开奶牛的随身口袋空间，体验互动并拆看第一封照护明信片。',
            hint: '点击高亮的「口袋陪伴」Tab',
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
      const v5Card = firstVisible(['article.v3-id-card']);
      if (v5Card) {
        return {
          step: 5,
          title: '打开「奶牛」档案详情',
          desc: '这里保留了「小鱼干存折」完整档案与照护历史。导出档案与「星海时光馆」入口平时温和收纳在详情底部，轻触这张档案卡即可看到。',
          hint: '点击高亮档案卡打开详情弹窗',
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

  function completeTour() {
    clearHighlight();
    removeSpotlight();
    saveState({ active: false, dismissed: false, completed: true, step: 6, visitedScrapbook: true });
    removeCard();
    renderReopenTriggers();
  }

  function skipTour() {
    clearHighlight();
    removeSpotlight();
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
      removeSpotlight();
      removeCard();
      renderReopenTriggers();
      return;
    }

    document.getElementById('sh-tour-reopen')?.remove();
    const cfg = resolveStepConfig(st);
    if (!cfg) {
      clearHighlight();
      removeSpotlight();
      removeCard();
      return;
    }

    // 同步当前步骤进度
    if (cfg.step && cfg.step !== st.step) {
      st.step = cfg.step;
      saveState(st);
    }

    // 更新目标高亮、指示胶囊文案与自动滚动
    const targetChanged = activeHighlight !== cfg.target;
    if (targetChanged) {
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
    activeTagLabel = activeHighlight ? (cfg.tagLabel || '') : '';

    // 智能决定浮卡放顶部还是底部，永不遮挡目标按钮
    let posClass = 'pos-bottom';
    if (cfg.preferPos) {
      posClass = `pos-${cfg.preferPos}`;
    } else if (cfg.target && isVisible(cfg.target)) {
      const rect = cfg.target.getBoundingClientRect();
      const topSpace = rect.top;
      const bottomSpace = window.innerHeight - rect.bottom;
      if (topSpace > bottomSpace && rect.top > window.innerHeight * 0.42) {
        posClass = 'pos-top';
      } else if (document.body.hasAttribute('data-pocket-standalone') && !document.querySelector('.bottom-nav')) {
        posClass = 'pos-bottom-tight';
      }
    } else if (document.body.hasAttribute('data-pocket-standalone') && !document.querySelector('.bottom-nav')) {
      posClass = 'pos-bottom-tight';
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
    const renderKey = `${cfg.step}|${cfg.title}|${cfg.desc}|${cfg.hint || ''}|${cfg.primaryLabel || ''}|${activeTagLabel}|${posClass}|${canLocate ? 1 : 0}`;
    if (card.dataset.renderKey === renderKey) {
      syncSpotlight(targetChanged);
      if (targetChanged) startSpotlightTrack(750);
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
    if (currentPageKind() === 'scrapbook' && el.closest('[data-action="back"]')) {
      const st = loadState();
      if (st?.active) {
        st.visitedScrapbook = true;
        st.step = Math.max(st.step || 5, 5);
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
  window.addEventListener('scroll', () => syncSpotlight(false), true);
  window.addEventListener('resize', () => {
    scheduleRender();
    syncSpotlight(false);
  });

  function boot() {
    const observer = new MutationObserver((mutations) => {
      const onlySelf = mutations.every((m) => {
        const el = m.target instanceof Element ? m.target : m.target?.parentElement;
        return Boolean(el && el.closest('#sh-tour-card, #sh-tour-reopen, [data-tour-me-card], [data-tour-me-spacer], #sh-tour-spotlight, #sh-tour-tag, #sh-tour-backdrop-full, .sh-tour-blur-panel'));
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
