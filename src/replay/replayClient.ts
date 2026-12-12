/**
 * 回放资料客户端：
 * - 启动时取一次极小的 history-manifest.json（时点序 / 缺证声明 / 包清单）；
 * - 每个有据时点按需取一个自包含 rp1 紧凑包，解码为原生色槽；
 * - 已取过的时点在会话内内存缓存，返回旧时点（如 10 → 2）零网络、零重复整帧读取；
 * - 时点 6 在 manifest.missingTimes 中，直接返回 missing，绝不请求、绝不回退到 5。
 *
 * 所有资料获取都经 replayMeter 记账（实收字节 / 耗时 / 缓存命中）。
 */
import { decodeRp, type RpPacketInfo } from './replayCodec';
import { replayMeter } from './replayMeter';

export interface ReplayFrameMeta {
  url: string;
  time: number;
  rawBytes: number;
  packetBytes: number;
  payloadBytes: number;
  segments: number;
}

export interface ReplayManifest {
  format: string;
  container: string;
  panelLabel: string;
  width: number;
  height: number;
  area: number;
  times: number[];
  defaultTime: number;
  missingTimes: number[];
  frames: Record<string, ReplayFrameMeta>;
  sessionScenario?: {
    journey: number[];
    networkFrames: number[];
    estimatedSessionMaterialBytes: number;
    budgetBytes: number;
  };
}

export type LoadTimeResult =
  | { status: 'missing'; time: number }
  | {
      status: 'ready';
      time: number;
      slots: Uint8Array;
      info: RpPacketInfo;
      meta: ReplayFrameMeta;
      source: 'network' | 'cache';
      networkBytes: number;
      requestSeq: number;
    };

const REPLAY_BASE = new URL('replay/', document.baseURI).href;
const MANIFEST_URL = new URL('history-manifest.json', REPLAY_BASE).href;

let manifestPromise: Promise<ReplayManifest> | null = null;
const frameCache = new Map<number, { slots: Uint8Array; info: RpPacketInfo; meta: ReplayFrameMeta }>();

function basename(url: string): string {
  try {
    return new URL(url).pathname.split('/').pop() ?? url;
  } catch {
    return url;
  }
}

async function fetchReplayBytes(url: string, kind: 'manifest' | 'frame', time: number | null) {
  const startedAt = performance.now();
  const res = await fetch(url, { cache: 'default' });
  if (!res.ok) throw new Error(`回放资料请求失败 ${res.status}：${basename(url)}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const durationMs = performance.now() - startedAt;
  const record = replayMeter.recordRequest({
    kind,
    time,
    url,
    file: basename(url),
    networkBytes: bytes.byteLength,
    packetBytes: bytes.byteLength,
    cached: false,
    durationMs: Math.round(durationMs * 100) / 100,
    startedAt,
  });
  return { bytes, record };
}

export function loadManifest(): Promise<ReplayManifest> {
  if (!manifestPromise) {
    manifestPromise = fetchReplayBytes(MANIFEST_URL, 'manifest', null).then(({ bytes }) => {
      const manifest = JSON.parse(new TextDecoder().decode(bytes)) as ReplayManifest;
      if (!Array.isArray(manifest.times) || manifest.times.length !== 12) {
        throw new Error('回放索引缺少 0–11 时点序列');
      }
      return manifest;
    });
  }
  return manifestPromise;
}

export function isMissingTime(manifest: ReplayManifest, time: number): boolean {
  return manifest.missingTimes.includes(time) || !manifest.frames[String(time)];
}

export async function loadTimePoint(time: number): Promise<LoadTimeResult> {
  const manifest = await loadManifest();
  if (isMissingTime(manifest, time)) {
    return { status: 'missing', time };
  }

  const meta = manifest.frames[String(time)];
  const cached = frameCache.get(time);
  if (cached) {
    const record = replayMeter.recordRequest({
      kind: 'frame',
      time,
      url: new URL(meta.url, REPLAY_BASE).href,
      file: meta.url,
      networkBytes: 0,
      packetBytes: cached.info.packetBytes,
      cached: true,
      durationMs: 0,
      startedAt: performance.now(),
    });
    return {
      status: 'ready',
      time,
      slots: cached.slots,
      info: cached.info,
      meta: cached.meta,
      source: 'cache',
      networkBytes: 0,
      requestSeq: record.seq,
    };
  }

  const url = new URL(meta.url, REPLAY_BASE).href;
  const { bytes, record } = await fetchReplayBytes(url, 'frame', time);
  const { slots, info } = decodeRp(bytes);
  frameCache.set(time, { slots, info, meta });
  return {
    status: 'ready',
    time,
    slots,
    info,
    meta,
    source: 'network',
    networkBytes: record.networkBytes,
    requestSeq: record.seq,
  };
}

/** 仅供验收/调试：清空会话内帧缓存与资料账（普通用户流程不调用）。 */
export function resetReplaySession(): void {
  frameCache.clear();
  manifestPromise = null;
  replayMeter.reset();
}
