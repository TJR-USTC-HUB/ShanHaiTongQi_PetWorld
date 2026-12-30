/* Independent P1–P4 application. Business facts remain in authenticated APIs. */
(() => {
  'use strict';
  const BASE = window.POCKET_BASE || '/mobile/pocket', ART = '/mobile-v2/assets/';
  const root = document.getElementById('pocket-main'), shell = document.getElementById('pocket-shell');
  const cache = new Map(), pending = new Map(), audio = new window.PocketAudio();
  const petModes = new Map(JSON.parse(document.getElementById('pocket-pet-modes')?.textContent || '[]').map((mode) => [mode.petId, mode]));
  const ui = { pets: [], user: null, petId: '', screen: '', cardId: '', sheet: '', busy: false, error: '', draft: '', note: '', source: 'upload', uploadId: '', orderId: '', extract: false, start: 0, mood: 'calm', speech: '', hidden: false, confirmStep: 0, newCard: '', voiceId: '', voiceLabel: '', voiceDelete: false, previewId: '', gsource: '', gkind: 'PORTRAIT', gstyle: 'POCKET', gemotion: 'calm', focusEnd: 0, focusPaused: 0 };
  let stage = null, poll = null, toastTimer = null, previousFocus = null, recognition = null, recording = false, longPress = null, interactionSeq = 0, lastTouchAt = 0, patInFlight = false;
  const h = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const pet = () => ui.pets.find((p) => p.id === ui.petId);
  const data = () => cache.get(ui.petId);
  const asset = (id) => data()?.assets.find((a) => a.id === id);
  const voices = () => (data()?.voices || []).filter((v) => v.isAccepted);
  const stickers = () => (data()?.stickers || []).filter((s) => s.isAccepted);
  const date = (d) => new Date(d).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
  const archive = (tab = '') => `/mobile/archive?petId=${encodeURIComponent(ui.petId)}${tab ? `&tab=${encodeURIComponent(tab)}` : ''}`;
  const endpoint = (path = '', id = ui.petId) => `/api/pets/${encodeURIComponent(id)}/pocket${path}`;
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${({back:'<path d="m14 6-6 6 6 6"/>', paw:'<ellipse cx="12" cy="16" rx="5" ry="4"/><ellipse cx="5" cy="9" rx="2" ry="2.5"/><ellipse cx="10" cy="5" rx="2" ry="2.5"/><ellipse cx="16" cy="6" rx="2" ry="2.5"/><ellipse cx="20" cy="11" rx="2" ry="2.5"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6h5"/>',sound:'<path d="m10 5-5 4H2v6h3l5 4zM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',chat:'<rect x="3" y="4" width="18" height="14" rx="5"/><path d="m8 18-2 4 7-4M8 10h.01M12 10h.01M16 10h.01"/>',image:'<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10" r="1.5"/><path d="m21 16-5-5-6 6"/>',mail:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 6 9 7 9-7"/>',fish:'<path d="M3 12c4-8 11-8 15 0-4 8-11 8-15 0m15 0 4-5v10zM9 10h.01"/>',home:'<path d="m3 10 9-7 9 7M5 9v12h14V9M10 21v-8h4v8"/>',play:'<path d="m9 5 10 7-10 7z"/>',mic:'<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M6 10v1a6 6 0 0 0 12 0v-1M12 17v5m-4 0h8"/>',book:'<path d="M12 6C9 3 3 4 3 4v16s6-1 9 2c3-3 9-2 9-2V4s-6-1-9 2zm0 0v16"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>',more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'})[name] || ''}</svg>`;
  const btn = (action, text, cls = '', extra = '') => `<button type="button" data-action="${action}" class="${cls}" ${extra}>${text}</button>`;
  const modeLabel = (m) => m === 'real' ? 'AI 根据真实记录整理' : '根据真实记录整理 · 规则模式';
  function toast(text) { const el = document.getElementById('pocket-toast'); el.textContent = text; el.classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('visible'), 3800); }
  async function api(url, options = {}) {
    const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    if (r.status === 401) { location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`); throw Error('请重新登录'); }
    const body = await r.json().catch(() => null);
    if (!r.ok) { const error = Error(body?.error?.message || '暂时没有完成，请稍后重试'); error.status = r.status; if (error.httpStatus === undefined) error.httpStatus = r.status; throw error; }
    return body?.data;
  }
  function write(path, body = {}, method = 'POST', petId = ui.petId) { return api(endpoint(path, petId), { method, headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify(body) }); }
  async function load(id = ui.petId, force = false) {
    if (pending.has(id)) { await pending.get(id); if (!force) return; }
    if (!force && cache.has(id)) return;
    const job = (async () => {
      let value = await api(endpoint('', id));
      if (!value.initialized) { await write('/init', {}, 'POST', id); value = await api(endpoint('', id)); }
      cache.set(id, value);
      petModes.set(id, value.twin);
    })(); pending.set(id, job);
    try { await job; } finally { if (pending.get(id) === job) pending.delete(id); }
  }
  const petErrorStatus = (error) => error && typeof error === 'object' ? (error.httpStatus ?? error.status) : undefined;
  const petGone = (error) => { const s = petErrorStatus(error); return s === 404 || s === 403; };
  function dropPetEverywhere() {
    const id = ui.petId;
    cache.delete(id); petModes.delete(id); pending.delete(id);
    try { audio.stop(); } catch {}
    try { stage?.destroy(); } catch {}
    try { recognition?.abort(); } catch {}
    recognition = null;
    if (poll) { clearTimeout(poll); poll = null; }
    try { clearTimeout(longPress); } catch {}
    stage = null; interactionSeq += 1;
    recording = false; patInFlight = false; longPress = null;
    ui.speech = ''; ui.mood = 'calm';
    ui.draft = ''; ui.note = ''; ui.uploadId = ''; ui.orderId = ''; ui.previewId = ''; ui.voiceId = ''; ui.gsource = '';
    ui.mood = 'calm'; ui.newCard = '';
    // 此处的 petId 仍是被删除的 id：先清掉它的专注计时并移除对应 localStorage。
    ui.focusEnd = 0; ui.focusPaused = 0;
    try { localStorage.removeItem(focusKey()); } catch {/* Storage may be unavailable. */}
    saveFocus();
    ui.pets = (ui.pets || []).filter((p) => p.id !== id);
    ui.petId = '';
  }
  function removedPanel() {
    return `<div class="page"><div class="empty"><img src="${ART}avatar-desk-idle.jpg" alt="暖色书桌场景示意"><h1>此档案已移除</h1><p>这只宠物的档案已不可用，相关的口袋空间已停止展示。</p><br><a class="primary" href="/mobile/archive">返回档案</a></div></div>`;
  }
  async function refreshPet(quiet = false) {
    const id = ui.petId;
    if (!id) return;
    if (ui.busy || recording) { if (!quiet) toast('正在处理，稍后自动刷新'); return; }
    try {
      const value = await api(endpoint('', id));
      if (ui.petId !== id) return;
      cache.set(id, value); if (value.twin) petModes.set(id, value.twin);
      render(); if (ui.sheet) renderSheet();
    } catch (e) {
      if (ui.petId !== id) return;
      // 只有 403/404 才说明档案已移除；其它网络错误保留现状，等下一次刷新。
      if (!petGone(e)) { if (!quiet) toast(e?.message || '刷新暂时失败，请稍后重试'); return; }
      dropPetEverywhere();
      try { const pets = await api('/api/pets'); ui.pets = pets.pets || []; } catch {}
      if (ui.petId) return;
      history.replaceState({}, '', BASE);
      ui.screen = ''; ui.cardId = '';
      render();
    }
  }
  function selectPet(id) {
    if (ui.petId === id) return;
    closeSheet();
    audio.stop();
    recognition?.abort();
    clearTimeout(toastTimer);
    document.getElementById('pocket-toast')?.classList.remove('visible');
    clearTimeout(poll);
    interactionSeq++;
    Object.assign(ui, {
      petId: id, mood: 'calm', speech: '', hidden: false, draft: '', note: '',
      source: 'upload', uploadId: '', orderId: '', extract: false, start: 0, newCard: '',
      previewId: '', voiceId: '', voiceLabel: '', voiceDelete: false, gsource: '',
      confirmStep: 0, focusEnd: 0, focusPaused: 0,
    });
    if (id) readFocus();
  }
  function readLocation() {
    const u = new URL(location.href), parts = u.pathname.slice(BASE.length).split('/').filter(Boolean);
    ui.screen = parts[0] === 'postcards' ? 'postcard' : ['scrapbook','keepsake'].includes(parts[0]) ? parts[0] : '';
    ui.cardId = parts[0] === 'postcards' ? decodeURIComponent(parts[1] || '') : '';
    const requested = u.searchParams.get('petId');
    selectPet((requested ? ui.pets.find(p => p.id === requested) : ui.pets[0])?.id || '');
  }
  function urlFor(screen = ui.screen, cardId = ui.cardId) { return `${BASE}${screen === 'postcard' ? `/postcards/${encodeURIComponent(cardId)}` : screen ? `/${screen}` : ''}?petId=${encodeURIComponent(ui.petId)}`; }
  function navigate(screen = '', cardId = '', replace = false) {
    closeSheet();
    const fromScrapbook = ui.screen === 'scrapbook' && screen === 'postcard';
    ui.screen = screen;
    ui.cardId = cardId;
    history[replace ? 'replaceState' : 'pushState']({fromScrapbook}, '', urlFor());
    render();
    window.scrollTo(0,0);
  }
  async function act(task, message = '') {
    if (ui.busy) return;
    const id = ui.petId; ui.busy = true; ui.error = ''; if (ui.sheet) renderSheet();
    try { const result = await task(id); await load(id, true); if (message && ui.petId === id) toast(message); return result; }
    catch (e) { if (ui.petId === id) { ui.error = e.message; toast(e.message); } }
    finally { ui.busy = false; render(); if (ui.sheet) renderSheet(); }
  }
  function top(title, right = '') { return `<header class="sub-top">${btn('back', icon('back'), 'icon-btn', ui.screen==='postcard' && history.state?.fromScrapbook ? 'aria-label="返回手账"' : data().twin.mode==='KEEPSAKE' ? 'aria-label="返回星海时光馆"' : 'aria-label="返回口袋空间"')}<h1>${h(title)}</h1>${right}</header>`; }
  function nav() { return `<nav class="bottom-nav" aria-label="手机端导航">${[['home','home','首页'],['service','mail','服务'],['publish','paw','发需求'],['archive','fish','档案'],['me','home','我的']].map(([section,i,label]) => `<a href="/mobile/${section}${ui.petId ? `?petId=${encodeURIComponent(ui.petId)}` : ''}" class="${section === 'archive' ? 'current' : section === 'publish' ? 'publish' : ''}">${icon(i)}<span>${label}</span></a>`).join('')}</nav>`; }
  function sourceText() {
    if (data()?.activeSceneUrl) return `当前场景 · ${data().activeSceneLabel || '自定义图片'}`;
    const s = stickers().find((s) => s.id === data()?.twin.activeStickerId); return s ? (asset(s.posterAssetId)?.sourceType === 'GENERATED' ? 'AI 专属形象 · 原影像可回查' : '来自已收藏的真实影像') : '陪伴场景示意 · 可设置自己的专属片刻'; }
  function stageSpec(night = false, motionId = '') {
    const customSceneUrl = data()?.activeSceneUrl;
    if (!night && !motionId && customSceneUrl) {
      return { url: customSceneUrl, kind: 'image', label: data()?.activeSceneLabel || '自定义陪伴场景', emotion: ui.mood };
    }
    const exact = stickers().find((s) => { const a = asset(s.motionAssetId || s.posterAssetId); return a?.emotion === ui.mood && a?.renderStyle === (night ? 'KEEPSAKE' : 'POCKET'); });
    const chosen = stickers().find(s => s.id === data()?.twin.activeStickerId && (!night || asset(s.motionAssetId || s.posterAssetId)?.renderStyle === 'KEEPSAKE'));
    const selected = ui.mood === 'calm' ? chosen || exact : exact || chosen;
    const framed = asset(selected?.posterAssetId), actual = asset(motionId) || asset(selected?.motionAssetId) || asset(framed?.stageAssetId) || framed;
    if (actual) return { url: actual.url, kind: ['VIDEO','MOTION'].includes(actual.kind) ? 'video' : 'image', label: selected?.title || pet().name, emotion:ui.mood };
    const file = night ? 'journal/night.webp' : ui.mood === 'sleepy' ? 'avatar-desk-sleep.jpg' : ui.mood === 'affectionate' ? 'avatar-desk-happy.jpg' : 'journal/window.webp';
    return { url:ART + file, kind:'image', label:night ? '夜灯场景示意' : '暖色书桌陪伴示意', emotion:ui.mood };
  }
  function mountStage(motionId) { const el = document.getElementById('stage-media'); if (!el) return; stage = new window.PocketStage(el); stage.show(stageSpec(ui.screen === 'keepsake', motionId)); }
  function jobRows() { return data().jobs.filter((j) => j.status !== 'SUCCEEDED').slice(0,3).map((j) => `<div class="job"><div class="between"><strong>${j.status === 'FAILED' ? '这次整理还没完成' : '正在为它整理新的片刻'}</strong>${j.status === 'FAILED' || j.status === 'QUEUED' ? btn('retry','继续处理','text-btn',`data-id="${h(j.id)}"`) : '<small>处理中</small>'}</div>${j.status === 'FAILED' ? '<p class="muted">原素材仍保留，可以稍后重试。</p>' : '<div class="progress"></div>'}</div>`).join(''); }
  function pocketPage() {
    const d = data(), card = d.postcards[0];
    const cardThumb = card
      ? (card.assetIds?.map(asset).find(a => a?.kind === 'IMAGE') || asset(d.stickers.find(s => s.postcardId === card.id)?.posterAssetId))
      : null;
    const scrapLabel = d.stats.voices
      ? `已收藏 ${d.stats.stickers} 名场面 · ${d.stats.voices} 原声 ›`
      : `已收藏 ${d.stats.stickers} 名场面 · 暂无原声 ›`;
    return `<div class="pocket-immersive" data-testid="pocket-stage">
      <section class="imm-stage-full" aria-label="${h(pet().name)}的口袋陪伴舞台" data-emotion="${ui.mood}">
        <div class="stage-media" id="stage-media"></div>
        ${btn('pat','','hotspot head','data-zone="head" aria-label="摸摸头"')}
        ${btn('pat','','hotspot paw','data-zone="paw" aria-label="摸摸前爪"')}
      </section>
      <div class="imm-top-grad" aria-hidden="true"></div>
      <div class="imm-bot-grad" aria-hidden="true"></div>
      <div class="imm-ui-layer">
        <header class="imm-topbar">
          <div class="imm-bar-group">
            <a href="${archive('records')}" class="imm-glass imm-glass-icon" aria-label="返回宠物档案">${icon('back')}</a>
            ${ui.pets.length ? `<label class="imm-glass imm-pet-select-wrap">
              <select data-pet aria-label="选择口袋空间的宠物">${ui.pets.map((p) => `<option value="${h(p.id)}" ${p.id === ui.petId ? 'selected' : ''}>${h(p.name)}${petModes.get(p.id)?.keepsakeEnabledAt ? ' ✦' : ''}</option>`).join('')}</select>
              <span aria-hidden="true">▾</span>
            </label>` : ''}
          </div>
          <div class="imm-bar-group">
            <a href="${archive('records')}" class="imm-glass">档案与记录</a>
            ${btn('upload', icon('mail'), 'imm-glass imm-glass-icon', 'aria-label="留一份真实记录"')}
          </div>
        </header>

        ${d.stats.unread ? btn('latest', `收到 ${d.stats.unread} 封明信片 ↗`, 'imm-unread-badge') : ''}
        <p class="imm-speech" id="stage-speech">${ui.speech ? h(ui.speech) : '忙完的时候，也来摸摸我的头呀～'}</p>

        <div class="imm-bottom">
          ${jobRows()}
          <div class="imm-meta-row">
            ${btn('scrapbook', scrapLabel, 'imm-dark-chip')}
            ${btn('focus', ui.focusEnd ? '专注中 <span data-timer></span>' : ui.focusPaused ? '继续专注 <span data-timer></span>' : '陪你专注 25:00 ▸', 'imm-dark-chip imm-focus-chip')}
          </div>
          <p class="imm-source-note" data-testid="pocket-source-note">${h(sourceText())}</p>
          <div class="imm-dock-5" data-testid="pocket-dock">${[['pat','paw','摸摸头'],['focus','clock','一起专注'],['sounds','sound','听它撒娇'],['chat','chat','跟它吐槽'],['scene','image','换场景']].map(([a,i,t]) => btn(a, icon(i)+`<span>${t}</span>`, 'imm-tool'+(a==='scene'?' accent':''))).join('')}</div>
          <button type="button" class="imm-mini-card" data-action="${card ? 'latest' : 'upload'}" data-testid="pocket-postcard-entry">
            ${cardThumb ? `<img class="imm-mini-thumb" src="${h(cardThumb.url)}" alt="">` : `<span class="imm-mini-placeholder" aria-hidden="true">${icon('mail')}</span>`}
            <span class="imm-mini-copy truncate">${card ? `最新明信片 · ${h(card.title)}` : '第一封小记，留给今天'}</span>
            <span class="imm-mini-cta">${card ? '拆信 ›' : '留一份 ›'}</span>
          </button>
        </div>
      </div>
    </div>`;
  }
  function voicePlayer(v) { return `<div class="voice-player">${btn('play-voice',icon('play'),'voice-play',`data-id="${h(v.id)}" aria-label="播放${h(v.label)}"`)}<canvas width="280" height="64" data-wave="${h(v.assetId)}" aria-label="${h(v.label)}的真实音轨波形"></canvas><small>${(v.durationMs/1000).toFixed(1)}s</small></div>`; }
  function voiceRows(list) { return list.map((v) => `<div class="voice-row" data-voice-long="${h(v.id)}"><div class="between"><div><strong style="font-size:13px">${h(v.label)}</strong><p class="muted">${date(v.createdAt)} · 来自原视频 ${v.startMs/1000}s 起</p></div>${btn('manage-voice','管理','text-btn',`data-id="${h(v.id)}" aria-label="管理${h(v.label)}"`)}</div>${voicePlayer(v)}</div>`).join(''); }
  function postcardPage() {
    const d = data(), card = d.postcards.find((p) => p.id === ui.cardId);
    if (!card) return `<div class="page pw-postcard-page">${top('照护明信片')}<div class="empty">这封明信片暂时不可用。<br>${btn('back','返回口袋空间','text-btn')}</div></div>`;
    const ss=d.stickers.filter((s)=>s.postcardId===card.id), vv=d.voices.filter((v)=>v.postcardId===card.id), original=asset(card.assetIds[0]), poster=asset(ss[0]?.posterAssetId), stageArt=asset(poster?.stageAssetId);
    return `<div class="page pw-postcard-page">${top(`${pet().name}的照护明信片`,`<span>${date(card.createdAt)} ${card.orderId?'照护':'日常'}</span>`)}<div class="stack"><article class="card pw-postcard-card"><div class="postcard-art"><img src="${h(stageArt?.url || (original?.kind === 'IMAGE' ? original.url : poster?.url) || ART+'avatar-postcard-box.jpg')}" alt="${h(card.title)}"><span class="postmark">相伴<br>小记</span>${original ? btn('preview',`<img src="${h(original.kind==='IMAGE' ? original.url : poster?.url || original.url)}" alt="原影像预览"><span>看原图 / 视频</span>`,'polaroid',`data-id="${h(original.id)}"`) : ''}</div><p class="story pw-postcard-story">${h(card.storyText)}</p><p class="story-meta">${modeLabel(card.modelMode)} · 原始影像可回查</p></article><div class="between"><h2 style="font-size:14px">叮！本次留下的名场面与原声</h2>${btn('scrapbook',`全部 ${d.stats.stickers} 表情 ›`,'text-btn')}</div>
    ${ss.map((s)=>`<div class="harvest"><img src="${h(asset(s.posterAssetId)?.url)}" alt="${h(s.title)}" loading="lazy"><div class="copy"><h3>${h(s.title)}</h3><small>${s.isAccepted?'已收入手账':'待你收藏'} · ${asset(s.posterAssetId)?.sourceType==='GENERATED'?'AI 生成':'实拍衍生贴纸'}</small></div>${s.isAccepted?`<a class="text-btn" href="${endpoint(`/stickers/${s.id}/export`)}" download>保存表情</a>`:btn('preview','预览 ›','text-btn',`data-id="${h(s.motionAssetId||s.posterAssetId)}"`)}</div>`).join('')}
    ${vv.length?vv.map((v)=>`<section class="card pw-postcard-voice"><h3>本次原声 · ${h(v.label)}</h3><p class="muted">从原视频截取，请试听后确认是它的声音。</p>${voicePlayer(v)}<label class="check"><input type="checkbox" data-confirm-voice value="${h(v.id)}" ${v.isAccepted?'checked':''}>我已试听，确认这是它的原声</label></section>`).join(''):'<p class="muted">本次没有收录可确认的原声，照片记忆同样会被好好留下。</p>'}</div><div class="page-actions">${btn('collect',card.status==='COLLECTED'?'查看已收藏表情与原声 →':'收入手账','primary wide',`data-id="${h(card.id)}"`)}${card.orderId?`<a class="return-link" href="/mobile/service?view=report&orderId=${encodeURIComponent(card.orderId)}&from=postcard&petId=${encodeURIComponent(ui.petId)}&cardId=${encodeURIComponent(card.id)}">查看本次实拍服务报告</a>`:''}</div></div>`;
  }
  function scrapbookPage() {
    return `<div class="page pw-scrapbook-page" data-testid="pocket-scrapbook">${top(`${pet().name}的名场面与原声`,btn('story','生成故事卡 ↗','text-btn'))}<div class="stack">${ui.newCard?`<div class="collected-banner"><strong>这次的片刻，已收入手账 ✓</strong><p class="muted">共 ${stickers().length} 个表情 · ${voices().length} 段原声</p></div>`:''}<div class="between pw-scrapbook-section-head"><h2>专属名场面与表情包</h2><small>${stickers().length} 份收藏</small></div>${stickers().length?`<div class="grid pw-scrapbook-grid">${stickers().map((s)=>`<article class="sticker ${s.postcardId===ui.newCard?'new':''}">${s.postcardId===ui.newCard?'<span class="new-badge">新</span>':''}${btn('preview',`<img src="${h(asset(s.posterAssetId)?.url)}" alt="${h(s.title)}">`,'art',`data-id="${h(s.motionAssetId||s.posterAssetId)}"`)}<h3>${h(s.title)}</h3><div class="sticker-actions"><a href="${endpoint(`/stickers/${s.id}/export`)}" download aria-label="保存${h(s.title)}">保存表情</a>${btn('active',data().twin.activeStickerId===s.id?'当前待机':'设为待机',data().twin.activeStickerId===s.id?'active':'',`data-id="${h(s.id)}"`)}</div></article>`).join('')}</div>`:'<div class="card empty">还没有收藏的名场面。<br>留下一段真实日常，制作第一封小记吧。</div>'}<section class="card pw-scrapbook-voices"><div class="between pw-scrapbook-section-head"><h2>它的声音小盒</h2><small>${voices().length} 段原声</small></div>${voices().length?voiceRows(voices()):'<p class="muted" style="margin-top:12px">上传带叫声或呼噜声的视频，试听确认后收录。</p>'}</section><div class="pw-scrapbook-actions">${btn('generate','生成它的专属形象与动态','secondary wide')}${btn('upload','＋ 传一段日常视频','secondary dashed wide')}</div>${btn('back',`返回${h(pet().name)}的口袋空间`,'return-link')}</div></div>`;
  }
  function keepsakePage() {
    const stats = data().stats;
    return `<div class="pocket-immersive keepsake-immersive ks-stage">
      <section class="imm-stage-full" aria-label="星海窗台互动舞台" data-emotion="${ui.mood}">
        <div class="stage-media" id="stage-media"></div>
        ${btn('pat','','hotspot head','data-zone="head" aria-label="轻轻摸摸头部"')}
        ${btn('pat','','hotspot chin','data-zone="chin" aria-label="轻轻挠挠下巴"')}
      </section>
      <div class="imm-top-grad ks-top-grad" aria-hidden="true"></div>
      <div class="ks-bot-grad" aria-hidden="true"></div>
      <div class="imm-ui-layer">
        <header class="imm-topbar ks-topbar">
          <div class="imm-bar-group ks-title-group">
            <a href="${archive('records')}" class="ks-glass imm-glass-icon ks-back" aria-label="返回宠物档案">${icon('back')}</a>
            <h1 class="ks-glass ks-title-plaque">${h(pet().name)} · 星海时光馆</h1>
          </div>
          <div class="imm-bar-group ks-actions">
            ${btn('sources', `记忆溯源 (${stats.photos + stats.videos + stats.voices})`, 'ks-glass ks-sources')}
            ${btn('menu', icon('more'), 'ks-glass imm-glass-icon ks-more', 'aria-label="时光馆设置"')}
          </div>
        </header>

        <div class="imm-bottom ks-bottom">
          <button type="button" class="ks-speech" id="stage-speech" data-action="hide" aria-label="隐藏心声" ${ui.hidden ? 'hidden' : ''}>${h(ui.speech || '想念的时候，来窗台坐一会儿。')}</button>
          ${ui.hidden ? btn('hide', '显示心声', 'ks-glass ks-show-speech', 'style="align-self:center"') : ''}
          <button type="button" class="ks-talk-btn" data-hold><span class="ks-mic-badge" aria-hidden="true">${icon('mic')}</span><span>${speechSupported() ? `按住和${h(pet().name)}说说话` : `和${h(pet().name)}说说话`}</span></button>
          <div class="ks-dock-3">
            ${btn('sounds', `<span class="ks-cloud-ico" aria-hidden="true">${icon('sound')}</span><span>听原声</span>`, 'ks-tool')}
            ${btn('timeline', `<span class="ks-cloud-ico" aria-hidden="true">${icon('book')}</span><span>时光手账</span>`, 'ks-tool')}
            ${btn('letters', `<span class="ks-cloud-ico" aria-hidden="true">${icon('mail')}</span><span>写封信</span>`, 'ks-tool')}
          </div>
          <p class="ks-caption">数字陪伴 · 影像与原声可在记忆溯源中查看</p>
        </div>
      </div>
    </div>`;
  }
  function render() {
    stage?.destroy();stage=null;
    const night=ui.screen==='keepsake'&&data()?.twin.keepsakeEnabledAt;
    shell.classList.toggle('night',Boolean(night)); document.body.toggleAttribute('data-night',Boolean(night));
    if (!pet()) { root.innerHTML=removedPanel(); return; }
    if (!data()) {root.innerHTML='<div class="pocket-loading" role="status">正在读取这只宠物的真实记录…</div>';return;}
    root.innerHTML=ui.screen==='postcard'?postcardPage():ui.screen==='scrapbook'?scrapbookPage():night?keepsakePage():pocketPage();
    mountStage(); drawWaves(); updateTimer(); schedulePoll();
  }
  function schedulePoll() {clearTimeout(poll);if(data()?.jobs.some((j)=>['QUEUED','RUNNING'].includes(j.status)))poll=setTimeout(async()=>{try{if(document.visibilityState==='visible'){await load(ui.petId,true);render();}}catch(e){toast(e.message);}schedulePoll();},2200);}
  function drawWaves(){document.querySelectorAll('[data-wave]').forEach((c)=>{const a=asset(c.dataset.wave);if(a)void audio.drawWaveform(c,a.url);});}
  let previewParent = '';
  function closeSheet(){previewParent='';ui.sheet='';ui.error='';document.getElementById('pocket-dialog-root').replaceChildren();root.inert=false;document.body.style.overflow='';if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true});}
  function openSheet(name){previousFocus=document.activeElement;ui.sheet=name;ui.error='';renderSheet();document.querySelector('[role=dialog]')?.focus({preventScroll:true});}
  function renderSheet(){
    if(!ui.sheet||!data())return;
    const titles={chat:`跟${pet().name}说说话`,scene:'切换陪伴场景图片',upload:'留一份真实记录',sounds:'它的声音小盒',focus:'一起安静专注',preview:'影像与素材',voice:'管理原声',letters:'给它写封信',confirm:'点亮星海时光馆',menu:'星海时光馆',sources:'每一份记忆，都有来处',timeline:'时光手账',generation:'生成它的专属分身'};
    document.getElementById('pocket-dialog-root').innerHTML=`<div class="sheet-backdrop" data-sheet="${h(ui.sheet)}"><section class="sheet" role="dialog" aria-modal="true" aria-label="${h(titles[ui.sheet])}" tabindex="-1"><div class="sheet-head"><h2>${h(titles[ui.sheet])}</h2>${btn('close',icon('close'),'icon-btn','aria-label="关闭"')}</div>${sheetBody()}${ui.error?`<p class="sheet-error" role="alert">${h(ui.error)}</p>`:''}</section></div>`;
    root.inert=true;document.body.style.overflow='hidden';
    if(ui.busy)document.querySelectorAll('.sheet button[type=submit]').forEach((b)=>{b.disabled=true;b.textContent='正在整理…';});
    drawWaves();updateTimer();const list=document.querySelector('.chat-list');if(list)list.scrollTop=list.scrollHeight;
  }
  function sheetBody(){
    const d=data();
    if(ui.sheet==='scene'){
      const presets = Array.isArray(d.presetScenes) && d.presetScenes.length ? d.presetScenes : [
        { url: ART + 'avatar-desk-idle.jpg', label: '书桌午后' },
        { url: ART + 'cat-keepsake-window.jpg', label: '星海窗台' },
        { url: ART + 'avatar-postcard-box.jpg', label: '手账庭院' },
        { url: ART + 'demo-nainiu/nainiu-pocket-idle.jpg', label: '暖光窗边' },
      ];
      const activeUrl = d.activeSceneUrl || '';
      return `<div class="stack sheet-scene" data-testid="pocket-sheet-scene"><p class="intro">为「${h(pet().name)}」挑选一张手账陪伴场景，或上传你手机里最喜欢的照片。</p><div class="scene-grid">${presets.map((item) => `<button type="button" data-action="pick-scene" data-url="${h(item.url)}" data-label="${h(item.label)}" class="scene-option${activeUrl === item.url ? ' active' : ''}" aria-pressed="${activeUrl === item.url ? 'true' : 'false'}"><img src="${h(item.url)}" alt="${h(item.label)}"><span>${h(item.label)}</span><span class="scene-check" aria-hidden="true">✓</span></button>`).join('')}</div><label class="secondary dashed wide file-pick scene-upload">＋ 上传自有场景图片（JPG / PNG / WebP，≤ 5MB）<input type="file" data-scene-file aria-label="上传自定义场景图片" accept="image/jpeg,image/png,image/webp" ${ui.busy?'disabled':''}></label>${activeUrl ? btn('reset-scene','恢复默认动态形象','text-btn wide') : ''}</div>`;
    }
    if(ui.sheet==='chat'){
      const petName = pet().name;
      const rows = d.messages.length
        ? d.messages.map((m) => `<div class="chat-turn"><div class="bubble mine"><span class="chat-who">我</span><p>${h(m.userContent)}</p></div><div class="bubble pet"><span class="chat-who">${h(petName)}</span><p>${h(m.answer)}</p><small class="muted">${modeLabel(m.modelMode)}</small></div></div>`).join('')
        : `<div class="bubble pet"><span class="chat-who">${h(petName)}</span><p>今天过得怎么样？可以慢慢说给我听。</p></div>`;
      return `<div class="sheet-chat" data-testid="pocket-sheet-chat"><p class="intro">${d.capabilities.text==='real'?'已连接项目现有 AI':'当前为规则模式'} · 只使用这只宠物的档案与已收藏记忆</p><div class="chat-list">${rows}${ui.busy?'<p class="muted" data-stream>正在想一想怎么回应你…</p>':''}</div><form class="chat-form" data-form="chat"><textarea class="field" data-draft aria-label="想对它说的话" rows="2" maxlength="1500" required placeholder="慢慢告诉我…">${h(ui.draft)}</textarea><button type="submit" class="primary">发送</button></form></div>`;
    }
    if(ui.sheet==='upload'){
      const uploads=d.assets.filter((a)=>a.sourceType==='OWNER_UPLOAD'&&['IMAGE','VIDEO'].includes(a.kind)),selected=asset(ui.uploadId);
      const mediaPreview=selected
        ? `<div class="pw-record-media">${selected.kind==='VIDEO'?`<video src="${h(selected.url)}" muted playsinline></video><span class="pw-record-media-badge">${selected.durationMs?`${String(Math.floor(selected.durationMs/1000)).padStart(2,'0')}s`:'视频'}</span>`:`<img src="${h(selected.url)}" alt="已选影像预览">`}</div>`
        : `<div class="pw-record-media"><div class="pw-record-media-empty">${icon('image')}<span>照片或短视频预览</span></div></div>`;
      return `<div class="stack pw-record-sheet" data-testid="pocket-sheet-upload"><p class="intro">留一张照片或一段 3–15 秒的视频。实拍与原视频始终可以回看。</p><div class="tabs pw-record-tabs">${btn('source-upload',`${icon('image')}<span>日常上传</span>`,ui.source==='upload'?'active':'')}${btn('source-order',`${icon('book')}<span>已完成照护</span>`,ui.source==='order'?'active':'')}</div>${ui.source==='upload'?`${mediaPreview}<label class="file-pick pw-record-pick">${icon('image')}<span>选择照片或视频</span><input type="file" data-file aria-label="上传日常照片或视频" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm" ${ui.busy?'disabled':''}></label><p class="pw-record-hint">支持照片或 3–15 秒视频</p>${uploads.length?`<label class="label">已保存素材<select class="field" data-upload><option value="">请选择一份素材</option>${uploads.map((a)=>`<option value="${h(a.id)}" ${ui.uploadId===a.id?'selected':''}>${date(a.createdAt)} · ${a.kind==='VIDEO'?'日常视频':'日常照片'}</option>`).join('')}</select></label>`:''}${selected?`<div class="note">已选择${selected.kind==='VIDEO'?'视频':'照片'} ✓ ${btn('preview','查看原影像 ›','text-btn',`data-id="${h(selected.id)}"`)}</div>`:''}`:`<label class="label">选择已验收完成的订单<select class="field" data-order><option value="">请选择一次照护</option>${d.orders.map((o)=>`<option value="${h(o.id)}" ${ui.orderId===o.id?'selected':''}>${date(o.updatedAt)} · ${o._count.evidencesV13} 份实拍</option>`).join('')}</select></label>${d.orders.length?'':'<div class="note">还没有已验收的照护订单，可以先上传日常影像。</div>'}`}<form class="stack" data-form="capture"><label class="label">你想记下什么（可选）<textarea class="field" data-note maxlength="600" rows="3" placeholder="第一次在我的书桌上踩奶">${h(ui.note)}</textarea></label>${ui.source==='upload'&&selected?.kind==='VIDEO'?`<label class="pw-record-extract"><span>${icon('mic')}提取原声</span><input type="checkbox" data-extract ${ui.extract?'checked':''} aria-label="提取一段原视频声音，供我试听确认"></label>${ui.extract?`<label class="label">从第几秒开始截取<input class="field" data-start type="number" min="0" max="${Math.max(0,selected.durationMs/1000-1)}" step="0.1" value="${ui.start}"></label>`:''}`:''}<p class="muted">制作时将使用所选影像和必要档案</p><button type="submit" class="primary wide" ${!(ui.source==='order'?ui.orderId:ui.uploadId)?'disabled':''}>制作明信片与名场面</button></form></div>`;
    }
    if(ui.sheet==='sounds')return voices().length?`<div class="stack" data-testid="pocket-sheet-sounds">${voiceRows(voices())}</div>`:`<div class="empty sheet-sounds-empty" data-testid="pocket-sheet-sounds"><p>还没有已确认的原声。</p><p class="muted">无授权原声时不会播放示意音频。上传带叫声或呼噜声的视频，试听确认后再收录。</p></div>${btn('upload','上传一段真实视频','secondary wide')}`;
    if(ui.sheet==='focus'){
      const totalMs = 1500000;
      const remainMs = ui.focusEnd ? Math.max(0, ui.focusEnd - Date.now()) : (ui.focusPaused || totalMs);
      const progress = Math.max(0, Math.min(1, 1 - remainMs / totalMs));
      const toggleLabel = ui.focusEnd ? '暂停专注' : ui.focusPaused ? '继续专注' : '开始 25 分钟';
      return `<div class="sheet-focus" data-testid="pocket-sheet-focus"><p class="intro">给手边的事留一段安静时间。${voices().some((v)=>/呼噜|purr/i.test(v.label))?'可以播放已收录的真实呼噜声。':'尚未收录呼噜声，先安静陪伴。'}</p><div class="focus-dial" data-focus-dial style="--focus-p:${progress.toFixed(4)}"><div class="focus-dial-face"><span class="focus-leaf" aria-hidden="true"></span><div class="timer" data-timer>25:00</div></div></div><div class="focus-actions">${btn('focus-toggle',toggleLabel,'primary wide')}${btn('focus-stop','结束本次专注','secondary wide')}</div><p class="muted">关闭弹窗、切页或刷新不会重复开始；声音由你主动开启。</p></div>`;
    }
    if(ui.sheet==='preview'){const a=asset(ui.previewId);return a?`${['VIDEO','MOTION'].includes(a.kind)?`<video class="preview-media" controls playsinline src="${h(a.url)}"></video>`:a.kind==='AUDIO'?`<audio controls src="${h(a.url)}"></audio>`:`<img class="preview-media" src="${h(a.url)}" alt="${h(a.label)}">`}<p class="muted">${h(a.label)} · ${date(a.createdAt)} · ${a.sourceType==='GENERATED'?'AI 生成':a.sourceType==='DERIVED'?'由原片提取':'真实原影像'}</p>${a.sourceAssetId?btn('preview','回看原影像','secondary wide',`data-id="${h(a.sourceAssetId)}"`):''}`:'<p class="empty">素材不存在，请重新加载。</p>';}
    if(ui.sheet==='voice')return `<form class="stack" data-form="voice"><label class="label">原声名称<input class="field" data-voice-label maxlength="50" required value="${h(ui.voiceLabel)}"></label><button class="primary wide" type="submit">保存名称</button></form><p class="muted" style="margin-top:20px">移除声音不会删除原视频或服务证据。</p>${btn(ui.voiceDelete?'delete-voice':'ask-delete',ui.voiceDelete?'确认移除这段原声':'移除原声','text-btn wide')}`;
    if(ui.sheet==='letters')return `<div class="ks-letter-panel"><p class="intro ks-letter-intro">把今天的生活和想念写下来。回信会依据它的档案与已收藏记忆整理。</p><form class="stack ks-letter-form" data-form="letter"><div class="ks-letter-paper"><textarea class="field ks-letter-field" data-draft maxlength="3000" rows="5" aria-label="写给它的信" required placeholder="今天我想告诉你…">${h(ui.draft)}</textarea></div><button class="primary wide ks-letter-submit" type="submit">把这封信收入时光馆</button></form><div class="stack ks-letter-history">${d.letters.map((l)=>`<article class="card ks-letter-card"><small class="ks-letter-date">${date(l.createdAt)}</small><p class="letter ks-letter-owner">${h(l.ownerContent)}</p><div class="ks-letter-reply-row"><span class="ks-letter-mode">${modeLabel(l.modelMode)}</span><p class="letter reply ks-letter-reply">${h(l.replyContent)}</p></div></article>`).join('')}</div></div>`;
    if(ui.sheet==='confirm')return `<div class="stack ks-confirm-panel"><div class="ks-confirm-hero" aria-hidden="true"></div><span class="ks-confirm-badge">为${h(pet().name)}点亮一盏小夜灯</span><p class="intro">${ui.confirmStep?`再次确认后，将开启${h(pet().name)}的星海时光馆，整理已有真实影像，并暂停这只宠物尚未完成的照护提醒。${d.capabilities.mediaGeneration?'已配置的形象与动作生成会消耗媒体服务额度。':''}`:`如果${h(pet().name)}已经离开，我们会为它点亮一盏星海里的小夜灯。过去的照片、视频、小记和原声都会保留。`}</p><div class="note">已有订单和服务原件继续保留。你可以随时回看档案，也可以暂切日常视图。关闭本窗不会更改模式。</div><div class="ks-confirm-actions">${btn(ui.confirmStep?'enable-keepsake':'confirm-next',ui.confirmStep?'我确认，为它点亮星海时光馆':'继续了解并确认','primary wide')}${btn('close','先留在日常空间','secondary wide')}</div></div>`;
    if(ui.sheet==='menu')return `<div class="stack">${btn('generate','完善它的形象与动作','secondary wide')}<a class="secondary wide" href="${archive()}">回看档案与服务历史</a>${btn('day','暂切回日常口袋视图','secondary wide')}<p class="muted">时光馆内容会保留，不自动恢复已暂停的照护提醒。</p></div>`;
    if(ui.sheet==='timeline')return d.postcards.length?d.postcards.map((p)=>`<article class="timeline-item"><small>${new Date(p.createdAt).toLocaleDateString('zh-CN')}</small><strong style="display:block">${h(p.title)}</strong><p class="muted">${h(p.storyText)}</p>${btn('open-card','看明信片 ›','text-btn',`data-id="${h(p.id)}"`)}</article>`).join(''):'<div class="empty">还没有时光小记，原始档案和服务记录仍然保留。</div>';
    if(ui.sheet==='sources')return sourcesPanel();
    if(ui.sheet==='generation'){
      const originals=d.assets.filter((a)=>a.kind==='IMAGE'&&['OWNER_UPLOAD','SERVICE_EVIDENCE'].includes(a.sourceType)&&d.postcards.some((c)=>c.assetIds.includes(a.id))),enabled=Boolean(d.capabilities.media?.[ui.gkind==='PORTRAIT'?'image':'video']);
      const select=(name,label,items)=>`<label class="label pw-gen-field">${label}<select class="field" data-gfield="${name}">${items.map(([v,t])=>`<option value="${v}" ${ui[name]===v?'selected':''}>${h(t)}</option>`).join('')}</select></label>`;
      const preview=originals.find((a)=>a.id===ui.gsource);
      return `<form class="stack pw-generation-sheet" data-form="generation" data-testid="pocket-sheet-generation"><p class="intro">以原图锁定外观，生成日常绘本或星海夜灯形象；生成后先由你预览、收藏。</p>${preview?`<div class="pw-gen-preview" aria-hidden="true"><img src="${h(preview.url)}" alt=""></div>`:''}${!enabled?'<div class="note">媒体服务尚未配置，可先收藏原片。</div>':'<div class="note">生成将调用媒体服务并消耗供应商额度。</div>'}${select('gsource','参考照片',[['','请选择已做过小记的照片'],...originals.map((a)=>[a.id,`${date(a.createdAt)} · ${a.label}`])])}${select('gstyle','空间风格',[['POCKET','暖色手账绘本'],['KEEPSAKE','星夜窗台写实']])}${select('gkind','生成内容',[['PORTRAIT','专属形象'],['MOTION','循环动作']])}${select('gemotion','动作与表情',[['calm','呼吸与注视'],['curious','歪头看碗'],['affectionate','慢热蹭手'],['shy','轻轻转耳'],['sleepy','趴灯打盹']])}<label class="check pw-gen-consent"><input type="checkbox" checked disabled aria-hidden="true"><span>生成后由我预览确认</span></label><button type="submit" class="primary wide" ${!enabled||!ui.gsource?'disabled':''}>生成</button>${originals.length?'':btn('upload','先上传一张它的照片','secondary wide')}</form>`;
    }
    return '';
  }
  function sourcesPanel(){
    const d=data(),moving=stickers().filter((s)=>s.motionAssetId),originals=d.assets.filter((a)=>['IMAGE','VIDEO'].includes(a.kind)&&['OWNER_UPLOAD','SERVICE_EVIDENCE'].includes(a.sourceType));
    const faceThumbs = originals.filter((a)=>a.kind==='IMAGE').slice(0,6);
    const microThumbs = stickers().slice(0,4).map((s)=>asset(s.posterAssetId)).filter(Boolean);
    const rows = [
      { ico: 'paw', title: '01 · 形态与外观', text: `${d.stats.photos} 张真实照片。${d.twin.appearancePrompt||'可补充正脸、侧身和全身照片，记录可见的外观特点。'}`, media: faceThumbs.length ? `<div class="ks-source-thumbs">${faceThumbs.map((a)=>btn('preview',`<img src="${h(a.url)}" alt="外观来源原图">`,'',`data-id="${h(a.id)}"`)).join('')}</div>` : '<p class="muted">暂无外观原片，可补充旧照片。</p>' },
      { ico: 'image', title: '02 · 习惯动作', text: `${moving.length} 份已收藏的视频片刻。每份动作均保留原视频来源；待生成的动作不计入。`, media: moving.length ? `<div class="ks-source-motion">${moving.slice(0,6).map((s)=>btn('preview',`${h(s.title)} ›`,'text-btn',`data-id="${h(s.motionAssetId)}"`)).join('')}</div>` : '<p class="muted">暂无已收藏动作视频。</p>' },
      { ico: 'fish', title: '03 · 微表情互动', text: '平静、亲昵、好奇、慢热、困倦五种状态。专属片段尚未就绪时，展示原片或示意场景并明确标注。', media: microThumbs.length ? `<div class="ks-source-thumbs">${microThumbs.map((a)=>btn('preview',`<img src="${h(a.url)}" alt="微表情来源">`,'',`data-id="${h(a.id)}"`)).join('')}</div>` : '<p class="muted">暂无微表情素材，原片就绪后可回看。</p>' },
      { ico: 'mic', title: '04 · 它的真实声音', text: `${d.stats.voices} 段主人确认的原声。从原视频提取，随时可以回查、试听或移除。`, media: voices().length ? voiceRows(voices()) : '<p class="muted">暂无已确认原声。</p>' },
    ];
    return `<div class="stack ks-sources-panel"><p class="intro">外观、动作、表情、声音分别留存来源。下面的数量来自本宠物真实数据。</p>${rows.map((row)=>`<section class="source-dimension ks-source-row"><span class="ks-source-ico" aria-hidden="true">${icon(row.ico)}</span><div class="ks-source-body"><h3>${row.title}</h3><p class="muted">${h(row.text)}</p>${row.media}</div></section>`).join('')}<div class="ks-source-actions">${btn('upload','＋ 补充它的旧照片或视频','secondary dashed wide')}${btn('rebuild','重新整理四维来源','secondary wide')}</div><p class="muted">整理保留原件和已有收藏；生成专属形象需另行预览确认。</p></div>`;
  }
  async function interact(action, extra={}){
    if(action==='pat'&&Date.now()-lastTouchAt<450)return;
    if(action==='pat')lastTouchAt=Date.now();
    void audio.unlock(); const id=ui.petId;
    const mood=action==='pat'?'affectionate':action==='focus_start'?'sleepy':action==='motion'?extra.motion:ui.mood;
    ui.mood=mood;stage?.show(stageSpec(ui.screen==='keepsake'));document.querySelector('.stage')?.setAttribute('data-emotion',mood);
    if(action==='pat'&&patInFlight)return;
    if(action==='pat')patInFlight=true;
    const seq=++interactionSeq;
    try{const body={action,...extra};const result=ui.screen==='keepsake'?await api(`/api/pets/${encodeURIComponent(id)}/keepsake/voice-interact`,{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify(body)}):await write('/interact',body,'POST',id);if(ui.petId!==id||seq!==interactionSeq)return;ui.mood=result.emotionCode;ui.speech=result.subtitleText;const bubble=document.getElementById('stage-speech');if(bubble)bubble.textContent=ui.speech;stage?.show(stageSpec(ui.screen==='keepsake',result.motionAssetId));document.querySelectorAll('[data-action=motion]').forEach((b)=>b.classList.toggle('active',b.dataset.id===ui.mood));if(result.voiceClipId){const v=voices().find((v)=>v.id===result.voiceClipId),a=asset(v?.assetId);if(a)void audio.play(a.url);}}
    catch(e){toast(e.message);}
    finally{if(action==='pat')patInFlight=false;}
  }
  async function sendChat(message){
    const id=ui.petId,result=await act(async()=>{
      const response=await fetch(endpoint('/chat',id),{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json','accept':'text/event-stream','idempotency-key':crypto.randomUUID()},body:JSON.stringify({message,action:'chat'})});
      if(!response.ok){const body=await response.json().catch(()=>null);throw Error(body?.error?.message||'这次回应暂时没能送达');}
      if(!(response.headers.get('content-type')||'').includes('text/event-stream'))return(await response.json()).data;
      const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',answer=null;
      while(true){const {done,value}=await reader.read();buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});let end;while((end=buffer.indexOf('\n\n'))>=0){const block=buffer.slice(0,end);buffer=buffer.slice(end+2);const type=block.match(/^event: (.+)$/m)?.[1],raw=block.match(/^data: (.+)$/m)?.[1];if(!raw)continue;const item=JSON.parse(raw);if(type==='result')answer=item.data;if(type==='error')throw Error(item.message||'回应未完成');if(type==='delta'){const live=document.querySelector('[data-stream]');if(live)live.textContent=item.text;}}if(done)break;}
      if(!answer)throw Error('回应尚未完成，可以重试');return answer;
    });
    if(result&&ui.petId===id){ui.draft='';ui.speech=result.answer;ui.mood=result.emotionCode||'calm';render();if(ui.sheet)renderSheet();}
  }
  const focusKey=()=>`petworld:pocket:focus:${ui.user?.id||''}:${ui.petId}`;
  function readFocus(){try{const s=JSON.parse(localStorage.getItem(focusKey())||'{}');ui.focusEnd=s.end||0;ui.focusPaused=s.paused||0;}catch{ui.focusEnd=0;ui.focusPaused=0;}}
  function saveFocus(){try{localStorage.setItem(focusKey(),JSON.stringify({end:ui.focusEnd,paused:ui.focusPaused}));}catch{/* Storage may be unavailable. */}}
  function updateTimer(){
    const totalMs=1500000;
    const remainMs=ui.focusEnd?Math.max(0,ui.focusEnd-Date.now()):(ui.focusPaused||totalMs);
    const sec=Math.ceil(remainMs/1000);
    const label=`${String(Math.floor(sec/60)).padStart(2,'0')}:${String(sec%60).padStart(2,'0')}`;
    const progress=Math.max(0,Math.min(1,1-remainMs/totalMs));
    document.querySelectorAll('[data-timer]').forEach((el)=>el.textContent=label);
    document.querySelectorAll('[data-focus-dial]').forEach((el)=>{el.style.setProperty('--focus-p',String(progress));});
  }
  function speechSupported(){return Boolean(window.SpeechRecognition||window.webkitSpeechRecognition);}
  function startSpeech(e){if(!speechSupported()){openSheet('chat');return;}e.preventDefault();const id=ui.petId;const R=window.SpeechRecognition||window.webkitSpeechRecognition;recognition=new R();recognition.lang='zh-CN';recognition.interimResults=false;recording=true;document.querySelector('[data-hold]')?.classList.add('recording');void audio.unlock();recognition.onresult=(r)=>{const message=r.results?.[0]?.[0]?.transcript;if(message&&ui.petId===id)void interact('voice',{message});};recognition.onerror=()=>{toast('语音暂时不可用，可以改用文字');openSheet('chat');};recognition.onend=()=>{recording=false;document.querySelector('[data-hold]')?.classList.remove('recording');};try{recognition.start();}catch{recording=false;openSheet('chat');}}
  async function storyCard(){const card=data().postcards.find((c)=>c.status==='COLLECTED');if(!card){toast('先收藏一封明信片，再生成故事卡');return;}const c=document.createElement('canvas');c.width=900;c.height=1250;const ctx=c.getContext('2d');if(!ctx)throw Error('当前浏览器不支持故事卡导出');ctx.fillStyle='#FAF6EF';ctx.fillRect(0,0,900,1250);ctx.fillStyle='#2E6F62';ctx.font='24px sans-serif';ctx.fillText('山海同栖 · 真实相伴手账',65,75);const picture=asset(data().stickers.find((s)=>s.postcardId===card.id)?.posterAssetId);if(picture){const img=new Image();img.src=picture.url;await img.decode();ctx.drawImage(img,155,125,590,625);}ctx.fillStyle='#2A2420';ctx.font='bold 38px sans-serif';ctx.fillText(`${pet().name}的相伴小记`,65,825);ctx.font='27px sans-serif';let line='',y=890;for(const ch of card.storyText){if(ctx.measureText(line+ch).width>760){ctx.fillText(line,65,y);y+=43;line='';if(y>1130)break;}line+=ch;}if(line&&y<=1130)ctx.fillText(line,65,y);ctx.font='21px sans-serif';ctx.fillStyle='#7A6F66';ctx.fillText(`${date(card.createdAt)} · 根据真实记录整理`,65,1190);const blob=await new Promise((resolve)=>c.toBlob(resolve,'image/png'));if(!blob)throw Error('故事卡未能导出，请重试');const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`${pet().name}-相伴故事卡.png`;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),20000);toast('故事卡已生成，可以保存分享');}
  document.addEventListener('click',(event)=>{
    const control=event.target.closest('[data-action]');if(!control)return;event.preventDefault();const a=control.dataset.action,id=control.dataset.id;
    if(a==='close'){
      if(ui.sheet==='preview' && previewParent){const parent=previewParent;previewParent='';return openSheet(parent);}
      if(ui.sheet==='confirm' && data()?.twin.mode!=='KEEPSAKE')return navigate('', '', true);
      return closeSheet();
    }
    if(a==='back')return navigate(ui.screen==='postcard' && history.state?.fromScrapbook ? 'scrapbook' : data().twin.mode==='KEEPSAKE'?'keepsake':'', '', true);
    if(a==='scrapbook')return navigate('scrapbook');if(a==='latest'||a==='open-card')return navigate('postcard',id||data().postcards[0]?.id||'');
    if(['chat','scene','upload','sounds','focus','menu','sources','timeline','letters'].includes(a)){if(a==='letters')ui.draft='';return openSheet(a);}
    if(a==='pick-scene'){const presetUrl=control.dataset.url,label=control.dataset.label||'预设场景';return void act(async()=>{await write('/scene',{presetUrl,label});closeSheet();},`已切换为「${label}」场景`);}
    if(a==='reset-scene'){return void act(async()=>{await write('/scene',{presetUrl:'',label:''});closeSheet();},'已恢复默认陪伴形象');}
    if(a==='pat'){if(navigator.vibrate)navigator.vibrate(15);return void interact('pat',{zone:control.dataset.zone||'head'});}
    if(a==='motion')return void interact('motion',{motion:id});
    if(a==='hide'){
      ui.hidden=!ui.hidden;
      render();
      document.querySelector(ui.hidden ? '.ks-show-speech' : '#stage-speech')?.focus({preventScroll:true});
      return;
    }
    if(a==='preview'){previewParent=ui.sheet;ui.previewId=id;return openSheet('preview');}
    if(a==='play-voice'){const v=data().voices.find((v)=>v.id===id),clip=asset(v?.assetId);if(clip){void audio.unlock();void audio.play(clip.url);}return;}
    if(a==='manage-voice'){const v=data().voices.find((v)=>v.id===id);if(!v)return;ui.voiceId=id;ui.voiceLabel=v.label;ui.voiceDelete=false;return openSheet('voice');}
    if(a==='ask-delete'){ui.voiceDelete=true;return renderSheet();}
    if(a==='delete-voice')return void act(async()=>{await write(`/voices/${ui.voiceId}`,{},'DELETE');closeSheet();},'已移除这段原声，原视频仍保留');
    if(a==='active')return void act(async()=>{
      await write(`/stickers/${id}/set-active`,{},'PATCH');
      ui.mood='calm';
    },data().activeSceneUrl?'已设为待机片刻，恢复默认场景后显示':'已设为这只宠物的待机片刻');
    if(a==='collect' && data().postcards.some(card=>card.id===id && card.status==='COLLECTED')){
      const confirmed = [...document.querySelectorAll('[data-confirm-voice]:checked')];
      if(!confirmed.some(input=>data().voices.some(v=>v.id===input.value&&!v.isAccepted)))return navigate('scrapbook');
    }
    if(a==='collect'){const card=data().postcards.find((c)=>c.id===id),allowed=new Set(data().voices.filter((v)=>v.postcardId===id).map((v)=>v.id));if(!card)return;const ids=[...document.querySelectorAll('[data-confirm-voice]:checked')].map((v)=>v.value).filter((v)=>allowed.has(v));return void act(async()=>{await write(`/postcards/${id}/collect`,{confirmedVoiceIds:ids});ui.newCard=id;ui.screen='scrapbook';history.pushState({},'',urlFor());},'已收入这只宠物的手账');}
    if(a==='source-upload'||a==='source-order'){ui.source=a==='source-order'?'order':'upload';return renderSheet();}
    if(a==='confirm-next'){ui.confirmStep=1;return renderSheet();}
    if(a==='enable-keepsake')return void act(async()=>{await write('/mode',{mode:'KEEPSAKE',confirmed:true},'PATCH');closeSheet();ui.screen='keepsake';history.replaceState({},'',urlFor());try{await api(`/api/pets/${encodeURIComponent(ui.petId)}/keepsake/rebuild`,{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify({consent:true})});}catch{toast('时光馆已开启，来源整理可以稍后继续');}},'星海窗台的小夜灯，已为它点亮');
    if(a==='day')return void act(async()=>{await write('/mode',{mode:'POCKET'},'PATCH');closeSheet();ui.screen='';history.replaceState({},'',urlFor());},'已暂切日常视图，回忆继续保留');
    if(a==='generate'){ui.gstyle=ui.screen==='keepsake'?'KEEPSAKE':'POCKET';ui.gsource=data().assets.find((s)=>s.kind==='IMAGE'&&['OWNER_UPLOAD','SERVICE_EVIDENCE'].includes(s.sourceType)&&data().postcards.some((c)=>c.assetIds.includes(s.id)))?.id||'';return openSheet('generation');}
    if(a==='retry')return void act(()=>write(`/jobs/${id}/retry`),'已继续处理原素材');
    if(a==='story')return void act(storyCard);
    if(a==='rebuild')return void act(()=>api(`/api/pets/${encodeURIComponent(ui.petId)}/keepsake/rebuild`,{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify({consent:true})}),'已重新整理本宠物的来源，原件和收藏继续保留');
    if(a==='focus-toggle'){void audio.unlock();if(ui.focusEnd){ui.focusPaused=Math.max(0,ui.focusEnd-Date.now());ui.focusEnd=0;audio.pause();}else{ui.focusEnd=Date.now()+(ui.focusPaused||1500000);ui.focusPaused=0;const v=voices().find((v)=>/呼噜|purr/i.test(v.label));if(v&&asset(v.assetId))void audio.play(asset(v.assetId).url,{loop:true});void interact('focus_start');}saveFocus();render();renderSheet();return;}
    if(a==='focus-stop'){interactionSeq++;ui.mood='calm';ui.focusEnd=0;ui.focusPaused=0;saveFocus();audio.pause();render();renderSheet();}
  });
  document.addEventListener('input',(e)=>{if(e.target.matches('[data-draft]'))ui.draft=e.target.value;if(e.target.matches('[data-note]'))ui.note=e.target.value;if(e.target.matches('[data-start]'))ui.start=Number(e.target.value)||0;if(e.target.matches('[data-voice-label]'))ui.voiceLabel=e.target.value;});
  document.addEventListener('change',(e)=>{
    const t=e.target;
    if(t.matches('[data-pet]')){
      if(ui.busy){t.value=ui.petId;toast('请等当前操作完成再切换宠物');return;}
      selectPet(t.value);
      navigate('', '', true);
      const id=ui.petId;
      void load(id).then(()=>{
        if(ui.petId!==id)return;
        if(data().twin.mode==='KEEPSAKE')ui.screen='keepsake';
        history.replaceState({},'',urlFor());
        render();
      }).catch(e=>{if(ui.petId===id)toast(e.message);});
    }
    if(t.matches('[data-upload]')){ui.uploadId=t.value;ui.extract=false;ui.start=0;renderSheet();}
    if(t.matches('[data-order]')){
      ui.orderId=t.value;
      const submit=document.querySelector('[data-form=capture] button[type=submit]');
      if(submit)submit.disabled=ui.busy||!ui.orderId;
    }
    if(t.matches('[data-extract]')){ui.extract=t.checked;renderSheet();}
    if(t.matches('[data-gfield]')){ui[t.dataset.gfield]=t.value;renderSheet();}
    if(t.matches('[data-file]')&&t.files?.[0]){const file=t.files[0];void act(async(id)=>{const form=new FormData();form.append('file',file);const result=await api(endpoint('/upload',id),{method:'POST',headers:{'idempotency-key':crypto.randomUUID()},body:form});if(ui.petId===id){ui.uploadId=result.asset.id;ui.extract=false;ui.start=0;}},'原素材已私有保存，可以制作小记');}
    if(t.matches('[data-scene-file]')&&t.files?.[0]){const file=t.files[0];void act(async(id)=>{const form=new FormData();form.append('file',file);form.append('label','我的场景');await api(endpoint('/scene',id),{method:'POST',headers:{'idempotency-key':crypto.randomUUID()},body:form});closeSheet();},'专属场景图片已更新');}
  });
  document.addEventListener('submit',(e)=>{const form=e.target.closest('[data-form]');if(!form)return;e.preventDefault();const name=form.dataset.form;
    if(name==='chat')return void sendChat(ui.draft);
    if(name==='capture'){
      const fromOrder=ui.source==='order';
      const selected=fromOrder ? data().orders.find(o=>o.id===ui.orderId) : asset(ui.uploadId);
      if(!selected){toast('请先选择本次记录的来源');return;}
      const extractVoice=!fromOrder && selected.kind==='VIDEO' && ui.extract;
      return void act(async(id)=>{
        await write('/capture',{...(fromOrder?{orderId:selected.id}:{assetId:selected.id}),note:ui.note,consent:true,extractVoice,voiceStartMs:extractVoice?Math.round(ui.start*1000):0});
        if(ui.petId===id){ui.note='';ui.extract=false;ui.start=0;closeSheet();}
      },'正在整理，完成后可以拆开明信片');
    }
    if(name==='letter')return void act(async()=>{await write('/letters',{content:ui.draft});ui.draft='';},'信和回信已收入私有信箱');
    if(name==='voice')return void act(async()=>{await write(`/voices/${ui.voiceId}`,{label:ui.voiceLabel},'PATCH');closeSheet();},'已保存原声名称');
    if(name==='generation')return void act(async()=>{await write('/generation',{sourceAssetId:ui.gsource,kind:ui.gkind,style:ui.gstyle,emotion:ui.gemotion,consent:true});closeSheet();},'生成任务已开始，完成后请预览收藏');
  });
  document.addEventListener('pointerdown',(e)=>{if(e.target.closest('[data-hold]'))startSpeech(e);const row=e.target.closest('[data-voice-long]');if(row)longPress=setTimeout(()=>{const v=data().voices.find((v)=>v.id===row.dataset.voiceLong);if(v){ui.voiceId=v.id;ui.voiceLabel=v.label;ui.voiceDelete=false;openSheet('voice');}},650);});
  const release=()=>{clearTimeout(longPress);if(recording)recognition?.stop();};document.addEventListener('pointerup',release);document.addEventListener('pointercancel',release);document.addEventListener('pointermove',()=>clearTimeout(longPress));
  document.addEventListener('keydown',(e)=>{const dialog=document.querySelector('[role=dialog]');if(!dialog)return;if(e.key==='Escape'){e.preventDefault();closeSheet();}if(e.key==='Tab'){const items=[...dialog.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled)')];if(!items.length){e.preventDefault();dialog.focus();}else if(!items.includes(document.activeElement)){e.preventDefault();(e.shiftKey?items.at(-1):items[0]).focus();}else if(e.shiftKey&&document.activeElement===items[0]){e.preventDefault();items.at(-1).focus();}else if(!e.shiftKey&&document.activeElement===items.at(-1)){e.preventDefault();items[0].focus();}}});
  document.addEventListener('click',(e)=>{if(e.target.classList.contains('sheet-backdrop'))closeSheet();});
  let petRefreshInFlight = false; let lastPetRefresh = 0;
  const maybeFocusRefresh = async () => {
    if (document.visibilityState !== 'visible') return;
    if (petRefreshInFlight || ui.busy || ui.sheet) return;
    const now = Date.now(); if (now - lastPetRefresh < 10000) return; lastPetRefresh = now;
    petRefreshInFlight = true;
    try { await refreshPet(true); } catch {} finally { petRefreshInFlight = false; }
  };
  window.addEventListener('focus', () => { void maybeFocusRefresh(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void maybeFocusRefresh(); });
  window.addEventListener('pocket-audio-error',()=>toast('声音暂时无法播放，请稍后在声音小盒重试'));window.addEventListener('pocket-stage-error',()=>toast('这份影像暂时无法加载，原始记录仍可回查'));
  window.addEventListener('popstate',async()=>{closeSheet();audio.stop();readLocation();render();if(!ui.petId)return;try{await load();readFocus();render();}catch(e){toast(e.message);}});
  setInterval(()=>{if(ui.focusEnd&&Date.now()>=ui.focusEnd){ui.focusEnd=0;ui.focusPaused=0;saveFocus();audio.pause();ui.speech='这一段专注结束啦，起来喝口水、休息一下。';toast(ui.speech);void interact('focus_done');render();if(ui.sheet)renderSheet();}updateTimer();},1000);
  window.addEventListener('pagehide',()=>{audio.destroy();stage?.destroy();clearTimeout(poll);recognition?.abort();});
  (async()=>{try{const [me,pets]=await Promise.all([api('/api/auth/me'),api('/api/pets')]);ui.user=me.user;ui.pets=pets.pets;readLocation();if(!ui.petId){render();return;}await load();readFocus();const query=new URL(location.href).searchParams;if(!ui.screen&&data()?.twin.mode==='KEEPSAKE')ui.screen='keepsake';history.replaceState({},'',urlFor());render();if(query.has('confirm')||(ui.screen==='keepsake'&&data().twin.mode!=='KEEPSAKE')){ui.confirmStep=0;openSheet('confirm');}if(query.has('reopen')&&data()?.twin.keepsakeEnabledAt){ui.confirmStep=1;openSheet('confirm');}if(query.get('orderId')){ui.source='order';ui.orderId=query.get('orderId');openSheet('upload');}}catch(e){root.innerHTML=`<div class="page empty"><h1>口袋空间暂时没能打开</h1><p>${h(e.message)}</p><br><a href="${h(location.pathname+location.search)}" class="primary">重新打开</a></div>`;}})();
})();
