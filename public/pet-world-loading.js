/* 全局加载提示：请求超过 250ms 就显示顶部进度条和按钮转圈，页面不再整页闪烁。
 * 聊天流式请求（/stream）自带步骤进度，遛狗轨迹上报（/track）是后台定时请求，这两类不显示。 */
(function () {
  'use strict';
  const nativeFetch = window.fetch.bind(window);
  let inflight = 0; let timer = 0;
  const sync = () => {
    const on = inflight > 0;
    if (document.body) document.body.classList.toggle('pw-loading', on);
    const bar = document.getElementById('pw-progress');
    if (bar) bar.classList.toggle('on', on);
  };
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (/\/stream|\/track(?:\?|$)/.test(url)) return nativeFetch(input, init);
    inflight += 1; clearTimeout(timer); timer = setTimeout(sync, 250);
    return nativeFetch(input, init).finally(() => {
      inflight = Math.max(0, inflight - 1); clearTimeout(timer);
      if (inflight) timer = setTimeout(sync, 0); else sync();
    });
  };
})();
