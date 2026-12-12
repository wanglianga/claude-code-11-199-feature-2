#!/usr/bin/env node
/**
 * 时间回放紧凑资料生成器（零依赖）。
 *
 * 输入：public/panels/history-<t>.raw —— 东厅更换试样记录的 192×96 原生三色槽
 *       （每像素 1 字节，色号 0=纸白 / 1=黑墨 / 2=红墨，逐行排列）。
 *       时点 6 没有 history-6.raw（缺证），由 manifest.missingTimes 显式声明。
 *
 * 输出：public/replay/
 *   - history-manifest.json        回放索引（时点序、缺证、默认时点、每包字节数）
 *   - history-<t>.rp               每个有据时点一个自包含无损紧凑包（rp1 容器 +
 *                                  题面文档「编码 2」的长度/色号 RLE 连续段）
 *
 * rp1 容器布局（小端）：
 *   0..1   魔数 "RP" (0x52 0x50)
 *   2      容器格式版本 = 1
 *   3      时点 t (0..11)
 *   4..5   宽度 u16 = 192
 *   6..7   高度 u16 = 96
 *   8..11  载荷字节数 u32
 *   12..   RLE 段流：每段 [runLength:u8(1..255)][color:u8(0..2)]，
 *          同一色号的长游程按 255 切分；解码后逐像素恢复原生色槽，无损。
 *
 * 设计目标：题面规定的会话 打开2 → 3 → 5 → 6(缺证) → 7 → 10 → 回2
 * 实际实收回放资料（manifest + 2/3/5/7/10 五个包，回 2 走内存缓存）远低于 32 KiB。
 *
 * 用法：node scripts/build-replay-assets.mjs   （npm run replay:assets）
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = join(ROOT, 'public', 'panels');
const OUT_DIR = join(ROOT, 'public', 'replay');
const WIDTH = 192;
const HEIGHT = 96;
const AREA = WIDTH * HEIGHT;
const TIME_COUNT = 12;
const DEFAULT_TIME = 2;
const SESSION_TIMES = [2, 3, 5, 7, 10]; // 题面会话中需要实收帧包的时点（6 缺证、回2走缓存）

function encodeRle(slots) {
  if (slots.length !== AREA) throw new Error(`帧长度应为 ${AREA}，实际 ${slots.length}`);
  /** @type {number[]} */
  const segments = [];
  let i = 0;
  while (i < AREA) {
    const color = slots[i];
    if (color !== 0 && color !== 1 && color !== 2) {
      throw new Error(`时点帧出现非法色号 ${color}（偏移 ${i}）`);
    }
    let run = 0;
    while (i < AREA && slots[i] === color && run < 255) {
      run += 1;
      i += 1;
    }
    segments.push(run, color);
  }
  return new Uint8Array(segments);
}

function buildPacket(time, slots) {
  const payload = encodeRle(slots);
  const packet = new Uint8Array(12 + payload.length);
  const dv = new DataView(packet.buffer);
  packet[0] = 0x52; // 'R'
  packet[1] = 0x50; // 'P'
  packet[2] = 1; // rp1
  packet[3] = time;
  dv.setUint16(4, WIDTH, true);
  dv.setUint16(6, HEIGHT, true);
  dv.setUint32(8, payload.length, true);
  packet.set(payload, 12);
  return packet;
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const times = Array.from({ length: TIME_COUNT }, (_, i) => i);
  const frames = {};
  const summary = [];
  let sessionBytes = 0;

  for (const t of times) {
    const rawPath = join(SRC_DIR, `history-${t}.raw`);
    let raw;
    try {
      raw = readFileSync(rawPath);
    } catch {
      continue; // 该时点无原始记录（如 t=6）
    }
    if (raw.length !== AREA) {
      throw new Error(`history-${t}.raw 大小 ${raw.length} != ${AREA}`);
    }
    const slots = new Uint8Array(raw);
    const packet = buildPacket(t, slots);
    const file = `history-${t}.rp`;
    writeFileSync(join(OUT_DIR, file), packet);
    const segments = (packet.length - 12) / 2;
    frames[String(t)] = {
      url: file,
      time: t,
      container: 'rp1',
      encoding: 'rle-segments',
      rawBytes: AREA,
      packetBytes: packet.length,
      payloadBytes: packet.length - 12,
      segments,
    };
    summary.push({ t, rawBytes: AREA, packetBytes: packet.length, segments });
    if (SESSION_TIMES.includes(t)) sessionBytes += packet.length;
  }

  const missingTimes = times.filter((t) => !frames[String(t)]);
  const manifest = {
    format: 'e-paper-replay-manifest/1',
    container: 'rp1',
    panel: 'east-hall-sample-replacement',
    panelLabel: '东厅更换试样记录',
    width: WIDTH,
    height: HEIGHT,
    area: AREA,
    palette: [
      { slot: 0, rgb: [247, 244, 231], name: '纸白' },
      { slot: 1, rgb: [23, 29, 26], name: '黑墨' },
      { slot: 2, rgb: [164, 36, 46], name: '红墨' },
    ],
    encoding: 'rle-segments',
    segmentLayout: '[runLength:u8 LE 1..255][color:u8 0..2]，长游程按 255 切分',
    times,
    defaultTime: DEFAULT_TIME,
    missingTimes,
    sessionScenario: {
      journey: [2, 3, 5, 6, 7, 10, 2],
      networkFrames: SESSION_TIMES,
      note: '时点 6 缺证不产生帧包；返回时点 2 命中客户端内存缓存，不重复实收。',
      estimatedSessionMaterialBytes: sessionBytes,
      budgetBytes: 32 * 1024,
    },
    frames,
  };
  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest), 'utf8');
  writeFileSync(join(OUT_DIR, 'history-manifest.json'), JSON.stringify(manifest));

  console.log('[replay-assets] 生成 public/replay/：');
  console.log('  t  raw(B)   rp(B)  segments');
  for (const s of summary) {
    console.log(`  ${String(s.t).padStart(2)}  ${String(s.rawBytes).padStart(6)}  ${String(s.packetBytes).padStart(6)}  ${s.segments}`);
  }
  console.log(`  缺证时点：${missingTimes.join(', ') || '无'}`);
  console.log(`  manifest：history-manifest.json ${manifestBytes} B`);
  console.log(
    `  题面会话实收估计：manifest ${manifestBytes} + 帧包 ${sessionBytes} = ${manifestBytes + sessionBytes} B` +
      `（预算 32768 B，余量 ${32768 - manifestBytes - sessionBytes} B；回 2 走缓存）`,
  );
}

main();
