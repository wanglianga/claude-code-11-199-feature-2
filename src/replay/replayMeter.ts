/**
 * 时间回放资料账与出画等待计量（会话内单例）。
 *
 * - requests：每次回放资料获取（manifest / 时点包）。命中客户端内存缓存时
 *   记 cached=true、networkBytes=0 —— 返回已看时点不再重复实收整帧/整包。
 * - navigations：每次选择时点的出画等待（从选择生效的效果启动到画布就绪）。
 *
 * 同时挂到 window.__replayMeter，供 800×640 Chromium 验收脚本独立读取核对。
 */

export interface ReplayRequestRecord {
  seq: number;
  kind: 'manifest' | 'frame';
  time: number | null;
  url: string;
  file: string;
  /** 实际从网络实收的响应体字节数（缓存命中为 0）。 */
  networkBytes: number;
  /** 资料包自身字节数（缓存命中时仍记录，便于审计）。 */
  packetBytes: number;
  cached: boolean;
  durationMs: number;
  startedAt: number;
}

export type ReplayState = 'ready' | 'missing' | 'error';

export interface ReplayNavigationRecord {
  seq: number;
  from: number | null;
  to: number;
  category: 'open-single' | 'adjacent' | 'cross-missing' | 'far-jump' | 'return-default';
  startedAt: number;
  readyAt: number | null;
  waitMs: number | null;
  state: ReplayState | null;
  /** 本次导航新实收的资料字节（不含缓存）。 */
  bytesAdded: number;
  requestSeqs: number[];
}

export interface ReplayMeterSnapshot {
  totalNetworkBytes: number;
  requestCount: number;
  networkRequestCount: number;
  cacheHitCount: number;
  budgetBytes: number;
  remainingBytes: number;
  requests: ReplayRequestRecord[];
  navigations: ReplayNavigationRecord[];
}

const REPLAY_BUDGET_BYTES = 32 * 1024;

export function categorizeNavigation(from: number | null, to: number): ReplayNavigationRecord['category'] {
  if (from === null) return 'open-single';
  if (to === 6 || from === 6) return 'cross-missing';
  if (to === 2) return 'return-default';
  if (Math.abs(to - from) >= 3) return 'far-jump';
  return 'adjacent';
}

class ReplayMeter {
  private requests: ReplayRequestRecord[] = [];
  private navigations: ReplayNavigationRecord[] = [];
  private requestSeq = 0;
  private navigationSeq = 0;
  private totalNetworkBytes = 0;

  recordRequest(entry: Omit<ReplayRequestRecord, 'seq'>): ReplayRequestRecord {
    const record: ReplayRequestRecord = { seq: (this.requestSeq += 1), ...entry };
    this.requests.push(record);
    if (!record.cached) this.totalNetworkBytes += record.networkBytes;
    return record;
  }

  startNavigation(from: number | null, to: number): ReplayNavigationRecord {
    const record: ReplayNavigationRecord = {
      seq: (this.navigationSeq += 1),
      from,
      to,
      category: categorizeNavigation(from, to),
      startedAt: performance.now(),
      readyAt: null,
      waitMs: null,
      state: null,
      bytesAdded: 0,
      requestSeqs: [],
    };
    this.navigations.push(record);
    return record;
  }

  finishNavigation(
    nav: ReplayNavigationRecord,
    outcome: { state: ReplayState; bytesAdded: number; requestSeqs: number[] },
  ): void {
    nav.readyAt = performance.now();
    nav.waitMs = Math.max(0, Math.round(nav.readyAt - nav.startedAt));
    nav.state = outcome.state;
    nav.bytesAdded = outcome.bytesAdded;
    nav.requestSeqs = outcome.requestSeqs;
  }

  snapshot(): ReplayMeterSnapshot {
    const networkRequests = this.requests.filter((r) => !r.cached);
    const cacheHits = this.requests.filter((r) => r.cached);
    return {
      totalNetworkBytes: this.totalNetworkBytes,
      requestCount: this.requests.length,
      networkRequestCount: networkRequests.length,
      cacheHitCount: cacheHits.length,
      budgetBytes: REPLAY_BUDGET_BYTES,
      remainingBytes: REPLAY_BUDGET_BYTES - this.totalNetworkBytes,
      requests: this.requests.map((r) => ({ ...r })),
      navigations: this.navigations.map((n) => ({ ...n, requestSeqs: [...n.requestSeqs] })),
    };
  }

  reset(): void {
    this.requests = [];
    this.navigations = [];
    this.requestSeq = 0;
    this.navigationSeq = 0;
    this.totalNetworkBytes = 0;
  }
}

export const replayMeter = new ReplayMeter();

export function installReplayMeterHook(): void {
  const w = window as unknown as { __replayMeter?: unknown };
  w.__replayMeter = {
    snapshot: () => replayMeter.snapshot(),
    reset: () => replayMeter.reset(),
  };
}
