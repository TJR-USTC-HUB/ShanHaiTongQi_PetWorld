// 用 macOS 自带的 CoreImage 生成二维码，写出 PNG，并用系统二维码识别器读回校验（不引入任何依赖）。
// 用法：osascript -l JavaScript scripts/qr.jxa.js "<文本>" "<输出.png>"
// 只用 CoreImage 取得二维码的格子矩阵，PNG 由本脚本自己编码（无压缩），避开 JXA 对绘图方法的限制。
ObjC.import('CoreImage');
ObjC.import('AppKit');
ObjC.import('Foundation');

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i++) { a = (a + bytes[i]) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}
function be32(value) { return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]; }
function chunk(type, data) {
  const typeBytes = Array.from(type, (c) => c.charCodeAt(0));
  return [].concat(be32(data.length), typeBytes, data, be32(crc32(typeBytes.concat(data))));
}
/** 灰度 PNG（0 黑 255 白），zlib 用“存储块”不压缩。 */
function encodeGrayPng(width, height, rows) {
  const raw = [];
  for (let y = 0; y < height; y++) { raw.push(0); for (let x = 0; x < width; x++) raw.push(rows[y][x]); }
  const blocks = [];
  for (let offset = 0; offset < raw.length; offset += 65535) {
    const part = raw.slice(offset, offset + 65535);
    blocks.push((offset + 65535 >= raw.length) ? 1 : 0, part.length & 255, part.length >> 8, (~part.length) & 255, ((~part.length) >> 8) & 255);
    for (let i = 0; i < part.length; i++) blocks.push(part[i]);
  }
  const zlib = [0x78, 0x01].concat(blocks, be32(adler32(raw)));
  const header = be32(width).concat(be32(height), [8, 0, 0, 0, 0]);
  return [137, 80, 78, 71, 13, 10, 26, 10].concat(chunk('IHDR', header), chunk('IDAT', zlib), chunk('IEND', []));
}

// osascript 以 run(argv) 为入口，所以它在文件内没有被引用
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function run(argv) {
  if (argv.length !== 2) return 'ERROR 用法：qr.jxa.js <文本> <输出.png>';
  const text = argv[0], out = argv[1];
  const filter = $.CIFilter.filterWithName('CIQRCodeGenerator');
  filter.setValueForKey($(text).dataUsingEncoding($.NSUTF8StringEncoding), 'inputMessage');
  filter.setValueForKey('M', 'inputCorrectionLevel');
  const matrix = filter.outputImage;
  const modules = matrix.extent.size.width;
  const cells = $.NSBitmapImageRep.alloc.initWithCIImage(matrix);
  const dark = [];
  for (let y = 0; y < modules; y++) {
    const row = [];
    for (let x = 0; x < modules; x++) row.push(cells.colorAtXY(x, y).colorUsingColorSpace($.NSColorSpace.genericRGBColorSpace).redComponent < 0.5);
    dark.push(row);
  }
  const scale = 12, quiet = 4, size = (modules + quiet * 2) * scale;
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = new Array(size).fill(255);
    const my = Math.floor(py / scale) - quiet;
    if (my >= 0 && my < modules) for (let px = 0; px < size; px++) {
      const mx = Math.floor(px / scale) - quiet;
      if (mx >= 0 && mx < modules && dark[my][mx]) row[px] = 0;
    }
    rows.push(row);
  }
  const bytes = encodeGrayPng(size, size, rows);
  const data = $.NSMutableData.dataWithLength(bytes.length);
  const pointer = data.mutableBytes;
  for (let i = 0; i < bytes.length; i++) pointer[i] = bytes[i];
  data.writeToFileAtomically($(out), true);

  // 读回校验：识别出的内容必须与输入完全一致
  const detector = $.CIDetector.detectorOfTypeContextOptions('CIDetectorTypeQRCode', $(), $({ CIDetectorAccuracy: 'CIDetectorAccuracyHigh' }));
  const features = detector.featuresInImage($.CIImage.imageWithData(data));
  const decoded = features.count > 0 ? ObjC.unwrap(features.objectAtIndex(0).messageString) : '';
  return (decoded === text ? 'OK ' : 'MISMATCH ') + decoded;
}
