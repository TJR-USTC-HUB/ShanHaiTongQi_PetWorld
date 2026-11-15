import sharp from "sharp";

const pad = (value: number) => String(value).padStart(2, "0");
/** EXIF 日期格式 YYYY:MM:DD HH:MM:SS（本机时区，与浏览器解析方式一致） */
export function exifDate(date: Date): string {
  return `${date.getFullYear()}:${pad(date.getMonth() + 1)}:${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 手工拼一个只含 DateTimeOriginal 的 EXIF APP1 段（小端 TIFF），插入 JPEG，模拟水印相机/系统相机拍出的照片。 */
export function jpegWithExifTime(jpeg: Buffer, date: Date): Buffer {
  const text = Buffer.from(`${exifDate(date)}\0`, "ascii"); // 20 字节
  const tiff = Buffer.alloc(8 + 2 + 12 + 4 + 2 + 12 + 4 + text.length);
  let o = 0;
  tiff.write("II", o, "ascii"); o += 2; tiff.writeUInt16LE(0x002a, o); o += 2; tiff.writeUInt32LE(8, o); o += 4;
  // IFD0：1 项 → ExifIFD 指针
  tiff.writeUInt16LE(1, o); o += 2;
  tiff.writeUInt16LE(0x8769, o); tiff.writeUInt16LE(4, o + 2); tiff.writeUInt32LE(1, o + 4); tiff.writeUInt32LE(8 + 2 + 12 + 4, o + 8); o += 12;
  tiff.writeUInt32LE(0, o); o += 4;
  // Exif IFD：1 项 → DateTimeOriginal（ASCII，数据紧跟在后面）
  tiff.writeUInt16LE(1, o); o += 2;
  const dataOffset = o + 12 + 4;
  tiff.writeUInt16LE(0x9003, o); tiff.writeUInt16LE(2, o + 2); tiff.writeUInt32LE(text.length, o + 4); tiff.writeUInt32LE(dataOffset, o + 8); o += 12;
  tiff.writeUInt32LE(0, o); o += 4;
  text.copy(tiff, o);
  const body = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
  const segment = Buffer.alloc(4); segment.writeUInt16BE(0xffe1, 0); segment.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), segment, body, jpeg.subarray(2)]);
}

export async function photoWithTime(date: Date, color: { r: number; g: number; b: number }): Promise<Buffer> {
  const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: color } }).jpeg().toBuffer();
  return jpegWithExifTime(jpeg, date);
}
