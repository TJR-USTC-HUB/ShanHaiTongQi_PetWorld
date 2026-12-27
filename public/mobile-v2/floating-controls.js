/* Pointer-only floating controls; no model calls or business writes. */
(() => {
  'use strict';
  const bindings = new Map();
  const currentScope = () => `${window.petWorldOwner?.user?.id || 'guest'}:${document.body.dataset.role || 'owner'}`;
  function limits(el) {
    const frame = document.getElementById('app-frame')?.getBoundingClientRect();
    const vv = window.visualViewport;
    const left = Math.max(frame?.left || 0, vv?.offsetLeft || 0) + 8;
    const top = Math.max(frame?.top || 0, vv?.offsetTop || 0) + 12;
    const right = Math.min(frame?.right || innerWidth, (vv?.offsetLeft || 0) + (vv?.width || innerWidth)) - el.offsetWidth - 8;
    const nav = document.getElementById('app-nav')?.getBoundingClientRect();
    const bottom = Math.min(frame?.bottom || innerHeight, (vv?.offsetTop || 0) + (vv?.height || innerHeight), nav && nav.height > 0 ? nav.top : Infinity) - el.offsetHeight - 12;
    return { left, right: Math.max(left, right), top, bottom: Math.max(top, bottom) };
  }
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  function bind(el) {
    if (bindings.has(el)) return;
    let drag = null, moved = false, suppressUntil = 0, scope = '';
    let position = { side: 'right', fraction: .48 };
    let customPosition = false;
    const key = () => `pw-floating:${currentScope()}:${el.dataset.floatKey || el.id}`;
    function place() {
      if (!el.isConnected) { bindings.delete(el); return; }
      if (el.offsetWidth === 0) return;
      if (scope !== currentScope()) {
        scope = currentScope();
        const homeTour = el.id === 'sh-tour-reopen' && location.pathname === '/mobile/home';
        position = { side: 'right', fraction: homeTour ? .59 : .48 };
        customPosition = false;
        try {
          const saved = JSON.parse(localStorage.getItem(key()) || 'null');
          if (saved && ['left', 'right'].includes(saved.side) && Number.isFinite(saved.fraction)) {
            position = saved;
            customPosition = true;
          }
        } catch {}
      }
      const b = limits(el);
      const archiveHeader = !customPosition && el.id === 'sh-tour-reopen'
        ? document.querySelector('#app-frame[data-page="owner:archive"] > .status-shell')?.getBoundingClientRect()
        : null;
      const top = archiveHeader
        ? Math.max(archiveHeader.top, archiveHeader.bottom - el.offsetHeight)
        : b.top + clamp(position.fraction, 0, 1) * (b.bottom - b.top);
      el.style.position = 'fixed'; el.style.right = 'auto'; el.style.bottom = 'auto'; el.style.transform = 'none';
      el.style.left = `${position.side === 'left' ? b.left : b.right}px`;
      el.style.top = `${top}px`;
    }
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const r = el.getBoundingClientRect(); drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: r.left, top: r.top }; moved = false;
    });
    el.addEventListener('pointermove', event => {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX-drag.x, dy=event.clientY-drag.y;
      if (!moved && Math.hypot(dx,dy) < 7) return;
      if (!moved) { moved=true; el.setPointerCapture(event.pointerId); }
      event.preventDefault(); const b=limits(el);
      el.style.left=`${clamp(drag.left+dx,b.left,b.right)}px`; el.style.top=`${clamp(drag.top+dy,b.top,b.bottom)}px`;
    });
    function finish(event) {
      if (!drag || (event && drag.id !== event.pointerId)) return;
      if (moved) {
        const b=limits(el),r=el.getBoundingClientRect();
        position={side:r.left<(b.left+b.right)/2?'left':'right',fraction:(r.top-b.top)/Math.max(1,b.bottom-b.top)};
        customPosition = true;
        try { localStorage.setItem(key(),JSON.stringify(position)); } catch {}
        suppressUntil=Date.now()+500;
      }
      try { if (el.hasPointerCapture(drag.id)) el.releasePointerCapture(drag.id); } catch {}
      drag=null; place();
    }
    el.addEventListener('pointerup',finish); el.addEventListener('pointercancel',finish);
    el.addEventListener('click',event=>{ if(event.detail!==0 && Date.now()<suppressUntil){event.preventDefault();event.stopImmediatePropagation();} },true);
    bindings.set(el,place); place();
  }
  function update() { document.querySelectorAll('[data-float-draggable]').forEach(bind); bindings.forEach(place=>place()); }
  let frame=0;
  function schedule() { if(!frame)frame=requestAnimationFrame(()=>{frame=0;update();}); }
  function boot() { update(); new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true}); addEventListener('resize',schedule); window.visualViewport?.addEventListener('resize',schedule); window.visualViewport?.addEventListener('scroll',schedule); }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();
