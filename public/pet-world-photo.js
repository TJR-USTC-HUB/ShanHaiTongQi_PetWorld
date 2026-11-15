/* 手机端拍照辅助：读取照片拍摄时间（EXIF / 文件修改时间）、给照片加时间水印。
 * 兼容水印相机：系统相机（含水印相机 App）拍出的照片带 EXIF 时间，这里读出来作为拍摄时间上报；
 * 站内相机拍的照片则用手机当前系统时间。服务器会另外记录接收时间，两者对不上会被标出来。 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PetWorldPhoto = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MAX_FUTURE_MS = 2 * 60 * 1000;

  /** 读 JPEG 的 EXIF 拍摄时间（DateTimeOriginal → DateTimeDigitized → DateTime），解析为本机时区时间。读不到返回 null。 */
  function readExifDate(buffer) {
    try {
      const view = new DataView(buffer);
      if (view.byteLength < 12 || view.getUint16(0) !== 0xffd8) return null;
      let offset = 2;
      while (offset + 4 < view.byteLength) {
        if (view.getUint8(offset) !== 0xff) return null;
        const marker = view.getUint8(offset + 1);
        const length = view.getUint16(offset + 2);
        if (marker === 0xe1 && view.getUint32(offset + 4) === 0x45786966 /* Exif */) return parseTiff(view, offset + 10);
        if (marker === 0xda) return null; // 图像数据开始，不会再有 EXIF
        offset += 2 + length;
      }
    } catch (error) { return null; }
    return null;
  }
  function parseTiff(view, start) {
    const little = view.getUint16(start) === 0x4949;
    const u16 = (position) => view.getUint16(position, little);
    const u32 = (position) => view.getUint32(position, little);
    if (u16(start + 2) !== 0x002a) return null;
    function ascii(position, count) {
      let out = '';
      for (let i = 0; i < count - 1; i++) out += String.fromCharCode(view.getUint8(position + i));
      return out;
    }
    function readIfd(ifdOffset, wanted) {
      const found = {};
      const base = start + ifdOffset;
      const entries = u16(base);
      for (let i = 0; i < entries; i++) {
        const entry = base + 2 + i * 12;
        const tag = u16(entry), type = u16(entry + 2), count = u32(entry + 4);
        if (tag === 0x8769) found.exifIfd = u32(entry + 8);
        if (wanted.includes(tag) && type === 2 && count >= 20) {
          const valueOffset = count > 4 ? start + u32(entry + 8) : entry + 8;
          found[tag] = ascii(valueOffset, count);
        }
      }
      return found;
    }
    const ifd0 = readIfd(u32(start + 4), [0x0132]);
    const exif = ifd0.exifIfd ? readIfd(ifd0.exifIfd, [0x9003, 0x9004]) : {};
    return parseExifDate(exif[0x9003] || exif[0x9004] || ifd0[0x0132]);
  }
  function parseExifDate(text) {
    const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(text || '');
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
    return Number.isNaN(date.getTime()) || Number(match[1]) < 2000 ? null : date;
  }

  /** 照片的拍摄时间：优先 EXIF，其次文件修改时间；都不可信（晚于现在）就返回 null。 */
  function captureTimeOf(file, buffer, now) {
    const current = (now || new Date()).getTime();
    const exif = buffer ? readExifDate(buffer) : null;
    if (exif && exif.getTime() <= current + MAX_FUTURE_MS) return { at: exif, source: 'EXIF' };
    if (file && file.lastModified > 0 && file.lastModified <= current + MAX_FUTURE_MS) return { at: new Date(file.lastModified), source: 'FILE_MODIFIED' };
    return null;
  }

  /** 北京时间 yyyy-MM-dd HH:mm:ss */
  function formatTime(date) {
    const parts = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(date);
    const get = (type) => (parts.find((part) => part.type === type) || {}).value || '';
    return get('year') + '-' + get('month') + '-' + get('day') + ' ' + get('hour') + ':' + get('minute') + ':' + get('second');
  }

  /** 在画布底部加一条时间水印（拍摄时间 + 说明），直接改画布。 */
  function stampCanvas(canvas, lines) {
    const context = canvas.getContext('2d');
    const fontSize = Math.max(18, Math.round(canvas.width / 30));
    const pad = Math.round(fontSize * 0.6);
    const barHeight = lines.length * Math.round(fontSize * 1.35) + pad;
    context.fillStyle = 'rgba(17,17,17,0.72)';
    context.fillRect(0, canvas.height - barHeight, canvas.width, barHeight);
    context.fillStyle = '#ffffff';
    context.font = fontSize + 'px sans-serif';
    context.textBaseline = 'top';
    lines.forEach(function (line, index) { context.fillText(line, pad, canvas.height - barHeight + pad / 2 + index * Math.round(fontSize * 1.35)); });
    return canvas;
  }

  /** 把一张照片（File/Blob）画到画布、加时间水印，返回 JPEG Blob。最长边限制 1600 像素。 */
  async function stampPhoto(file, lines) {
    const bitmap = await createImageBitmap(file);
    const ratio = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * ratio); canvas.height = Math.round(bitmap.height * ratio);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    stampCanvas(canvas, lines);
    return new Promise(function (resolve, reject) { canvas.toBlob(function (blob) { blob ? resolve(blob) : reject(new Error('照片生成失败')); }, 'image/jpeg', 0.9); });
  }
  return { readExifDate, captureTimeOf, formatTime, stampCanvas, stampPhoto };
});
