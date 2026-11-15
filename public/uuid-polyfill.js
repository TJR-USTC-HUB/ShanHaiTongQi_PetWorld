/* 手机用 http://局域网IP 打开演示时不是安全上下文，浏览器没有 crypto.randomUUID；
 * 这里补一个基于 getRandomValues 的实现（getRandomValues 在非安全上下文可用）。 */
(function () {
  'use strict';
  if (typeof crypto === 'undefined' || typeof crypto.randomUUID === 'function') return;
  crypto.randomUUID = function () {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, function (value) { return value.toString(16).padStart(2, '0'); });
    return hex.slice(0, 4).join('') + '-' + hex.slice(4, 6).join('') + '-' + hex.slice(6, 8).join('') + '-' + hex.slice(8, 10).join('') + '-' + hex.slice(10).join('');
  };
})();
