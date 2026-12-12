/**
 * 时间回放紧凑包 rp1 的解码（与 scripts/build-replay-assets.mjs 对应）。
 *
 * rp1 = 12 字节容器头 + 题面文档「编码 2」风格的长度/色号 RLE 段流：
 *   魔数 "RP"；format=1；time；width/height(u16LE)；payloadLength(u32LE)；
 *   其后每段两个字节 [runLength 1..255][color 0..2]。
 * 解码结果是 192×96 的原生色槽（每像素一个色号），与 public/panels/history-*.raw
 * 逐字节等价，因此画布可用固定三色调色板 1:1 出画，不做任何插值或重采样。
 */

export const REPLAY_MAGIC = [0x52, 0x50] as const; // "RP"
export const REPLAY_FORMAT = 1;
export const NATIVE_WIDTH = 192;
export const NATIVE_HEIGHT = 96;
export const NATIVE_AREA = NATIVE_WIDTH * NATIVE_HEIGHT;

export interface RpPacketInfo {
  time: number;
  width: number;
  height: number;
  payloadLength: number;
  packetBytes: number;
}

export function readRpHeader(bytes: Uint8Array): RpPacketInfo {
  if (bytes.length < 12) throw new Error('回放包过短，缺少 rp1 头');
  if (bytes[0] !== REPLAY_MAGIC[0] || bytes[1] !== REPLAY_MAGIC[1]) {
    throw new Error('不是 rp1 回放包（魔数不符）');
  }
  if (bytes[2] !== REPLAY_FORMAT) throw new Error(`不支持的 rp1 格式版本：${bytes[2]}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const time = bytes[3];
  const width = dv.getUint16(4, true);
  const height = dv.getUint16(6, true);
  const payloadLength = dv.getUint32(8, true);
  if (width !== NATIVE_WIDTH || height !== NATIVE_HEIGHT) {
    throw new Error(`回放包尺寸 ${width}×${height} 与原生 ${NATIVE_WIDTH}×${NATIVE_HEIGHT} 不符`);
  }
  if (12 + payloadLength > bytes.length) throw new Error('回放包载荷被截断');
  return { time, width, height, payloadLength, packetBytes: bytes.length };
}

/** 解码 rp1 包为原生色槽数组（无损；长度恰为 192*96）。 */
export function decodeRp(bytes: Uint8Array): { slots: Uint8Array; info: RpPacketInfo } {
  const info = readRpHeader(bytes);
  const slots = new Uint8Array(NATIVE_AREA);
  let offset = 12;
  let written = 0;
  const end = 12 + info.payloadLength;
  while (offset < end) {
    if (offset + 2 > end) throw new Error('RLE 段不完整');
    const runLength = bytes[offset];
    const color = bytes[offset + 1];
    offset += 2;
    if (runLength === 0) throw new Error('RLE 游程长度不能为 0');
    if (color > 2) throw new Error(`非法色号 ${color}`);
    if (written + runLength > NATIVE_AREA) throw new Error('RLE 展开超过 192×96 像素');
    slots.fill(color, written, written + runLength);
    written += runLength;
  }
  if (written !== NATIVE_AREA) {
    throw new Error(`RLE 展开像素数 ${written} != ${NATIVE_AREA}（回放资料不完整）`);
  }
  if (offset !== end) throw new Error('rp1 载荷存在额外字节');
  return { slots, info };
}

/** 固定模拟屏 RGB 调色板（题面给定）：纸白 / 黑墨 / 红墨，alpha 恒 255。 */
export const NATIVE_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [247, 244, 231],
  [23, 29, 26],
  [164, 36, 46],
];

/** 把原生色槽按 1:1 写入 192×96 画布（画布 backing store 即原生尺寸）。 */
export function drawNativeSlots(canvas: HTMLCanvasElement, slots: Uint8Array): void {
  if (canvas.width !== NATIVE_WIDTH || canvas.height !== NATIVE_HEIGHT) {
    canvas.width = NATIVE_WIDTH;
    canvas.height = NATIVE_HEIGHT;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法获取 2D 画布上下文');
  const image = ctx.createImageData(NATIVE_WIDTH, NATIVE_HEIGHT);
  for (let i = 0; i < NATIVE_AREA; i += 1) {
    const rgb = NATIVE_PALETTE[slots[i]] ?? NATIVE_PALETTE[0];
    const p = i * 4;
    image.data[p] = rgb[0];
    image.data[p + 1] = rgb[1];
    image.data[p + 2] = rgb[2];
    image.data[p + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}

/** 清空画布（透明黑），用于缺证时点：绝不保留上一帧。 */
export function clearNativeCanvas(canvas: HTMLCanvasElement): void {
  if (canvas.width !== NATIVE_WIDTH) canvas.width = NATIVE_WIDTH;
  if (canvas.height !== NATIVE_HEIGHT) canvas.height = NATIVE_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法获取 2D 画布上下文');
  ctx.clearRect(0, 0, NATIVE_WIDTH, NATIVE_HEIGHT);
}
