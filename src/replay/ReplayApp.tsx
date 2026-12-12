import { useEffect, useRef, useState } from 'react';
import { clearNativeCanvas, drawNativeSlots, NATIVE_HEIGHT, NATIVE_WIDTH } from './replayCodec';
import {
  loadManifest,
  loadTimePoint,
  type ReplayManifest,
} from './replayClient';
import { replayMeter, type ReplayMeterSnapshot } from './replayMeter';
import './replay.css';

const TIME_POINTS = Array.from({ length: 12 }, (_, i) => i); // 0–11 按原序
const DEFAULT_TIME = 2;
const BUDGET_BYTES = 32 * 1024;

function initialTime(): number {
  try {
    const q = new URLSearchParams(window.location.search);
    const raw = q.get('t') ?? q.get('frame') ?? q.get('time');
    if (raw !== null) {
      const t = Number(raw);
      if (Number.isInteger(t) && t >= 0 && t <= 11) return t;
    }
  } catch {
    /* 无 query 时使用默认时点 2 */
  }
  return DEFAULT_TIME;
}

type Settled =
  | { time: number; state: 'ready'; source: 'network' | 'cache'; bytes: number; packetBytes: number }
  | { time: number; state: 'missing' }
  | { time: number; state: 'error'; message: string };

function statusText(time: number, settled: Settled | null, loading: boolean): string {
  if (loading || !settled || settled.time !== time) {
    return `正在调取时点 ${time} 的回放资料…`;
  }
  if (settled.state === 'missing') {
    return `时点 ${time} 缺证：没有经过核实的可见记录，画面已清空，不沿用前一时点的画面。`;
  }
  if (settled.state === 'error') {
    return `时点 ${time} 的回放资料暂不可用：${settled.message}`;
  }
  const source = settled.source === 'cache' ? '会话缓存（未重复实收）' : `紧凑包实收 ${settled.bytes} B`;
  return `时点 ${time} 有记录：按所选时点的原生色槽（192×96，纸白/黑墨/红墨）出画；${source}。`;
}

export default function ReplayApp() {
  const [time, setTime] = useState<number>(initialTime);
  const [manifest, setManifest] = useState<ReplayManifest | null>(null);
  const [settled, setSettled] = useState<Settled | null>(null);
  const [loading, setLoading] = useState(true);
  const [meterSnap, setMeterSnap] = useState<ReplayMeterSnapshot>(() => replayMeter.snapshot());

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const prevTimeRef = useRef<number | null>(null);
  const generationRef = useRef(0);

  // 启动时取回放索引（含缺证声明）；失败也允许在选择时点时再次尝试。
  useEffect(() => {
    let live = true;
    loadManifest()
      .then((m) => {
        if (live) setManifest(m);
      })
      .catch(() => {
        /* 具体时点加载会再次报错并呈现在 #status */
      });
    return () => {
      live = false;
    };
  }, []);

  // 供自动化/调试以编程方式选时点；正式验收仍走真实 #history 控件事件。
  useEffect(() => {
    const w = window as unknown as { __replay?: unknown };
    w.__replay = {
      goto: (t: number) => selectTime(t),
      snapshot: () => replayMeter.snapshot(),
    };
    return () => {
      delete w.__replay;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 时点切换：立即清空画布（缺证绝不挂前帧）→ 取该时点紧凑资料 → 原生色槽 1:1 出画。
  useEffect(() => {
    const generation = (generationRef.current += 1);
    const from = prevTimeRef.current;
    prevTimeRef.current = time;

    const canvas = canvasRef.current;
    if (canvas) clearNativeCanvas(canvas);
    setLoading(true);

    const nav = replayMeter.startNavigation(from, time);
    let bytesAdded = 0;
    const requestSeqs: number[] = [];
    const requestsBefore = replayMeter.snapshot().requests.length;

    (async () => {
      try {
        const result = await loadTimePoint(time);
        if (generation !== generationRef.current) return; // 已有更新的选择，丢弃过期结果

        // 收集本次导航新增的资料请求序号与实收字节。
        const snap = replayMeter.snapshot();
        for (const req of snap.requests.slice(requestsBefore)) {
          requestSeqs.push(req.seq);
          if (!req.cached) bytesAdded += req.networkBytes;
        }

        if (result.status === 'missing') {
          if (canvas) clearNativeCanvas(canvas);
          replayMeter.finishNavigation(nav, { state: 'missing', bytesAdded: 0, requestSeqs });
          setSettled({ time, state: 'missing' });
        } else {
          if (canvas) drawNativeSlots(canvas, result.slots);
          replayMeter.finishNavigation(nav, { state: 'ready', bytesAdded, requestSeqs });
          setSettled({
            time,
            state: 'ready',
            source: result.source,
            bytes: result.networkBytes,
            packetBytes: result.info.packetBytes,
          });
        }
        setMeterSnap(replayMeter.snapshot());
        setLoading(false);
      } catch (err) {
        if (generation !== generationRef.current) return;
        const message = err instanceof Error ? err.message : String(err);
        replayMeter.finishNavigation(nav, { state: 'error', bytesAdded, requestSeqs });
        setSettled({ time, state: 'error', message });
        setMeterSnap(replayMeter.snapshot());
        setLoading(false);
      }
    })();

    return () => {
      // 让过期异步结果失效（不取消底层 fetch，资料缓存仍可复用）。
      if (generation === generationRef.current) generationRef.current += 1;
    };
  }, [time]);

  function selectTime(next: number): void {
    if (!Number.isInteger(next) || next < 0 || next > 11) return;
    setTime((current) => (current === next ? current : next));
  }

  const isMissing = time === 6;
  const readyForCurrent = settled !== null && settled.time === time && !loading;
  const readyAttr = readyForCurrent ? `frame-${time}` : '';
  const stateAttr = readyForCurrent
    ? settled && settled.time === time && settled.state === 'missing'
      ? 'missing'
      : settled?.state === 'error'
        ? 'error'
        : 'ready'
    : 'loading';
  const meterPct = Math.min(100, Math.round((meterSnap.totalNetworkBytes / BUDGET_BYTES) * 100));

  return (
    <main
      id="replay-app"
      className="replay-desk"
      data-ready={readyAttr}
      data-frame={time}
      data-state={stateAttr}
      data-missing={isMissing ? 'true' : 'false'}
    >
      <header className="rp-masthead">
        <h1>东厅更换试样记录 · 时间回放</h1>
        <p className="rp-subtitle">
          样本时点 0–11 按原序可查；有记录的时点按其<span className="rp-em">原生色槽</span>
          （192×96，纸白 <code>#F7F4E7</code> / 黑墨 <code>#171D1A</code> / 红墨 <code>#A4242E</code>）
          1:1 出画；<strong>时点 6 缺证</strong>，选中即清空并明示，绝不挂用上一帧；
          时点 7 是缺证之后的独立画面。会话（打开 2 → 3 → 5 → 6 → 7 → 10 → 回 2）累计实收回放资料上限 32 KiB。
        </p>
      </header>

      <section className="rp-controls" aria-label="回放时点控制">
        <label className="rp-control">
          <span className="rp-control-label">回放时点（0–11 原序）</span>
          <select id="history" value={time} onChange={(e) => selectTime(Number(e.target.value))}>
            {TIME_POINTS.map((t) => (
              <option key={t} value={t}>
                {t}
                {t === 6 ? '（缺证）' : ''}
              </option>
            ))}
          </select>
        </label>
        <button
          id="time-prev"
          type="button"
          className="rp-btn ghost"
          disabled={time === 0}
          onClick={() => selectTime(time - 1)}
        >
          ← 上一时点
        </button>
        <button
          id="time-next"
          type="button"
          className="rp-btn ghost"
          disabled={time === 11}
          onClick={() => selectTime(time + 1)}
        >
          下一时点 →
        </button>
        <div className="rp-chips" role="group" aria-label="时点快捷选择">
          {TIME_POINTS.map((t) => (
            <button
              key={t}
              type="button"
              className={`rp-chip${t === time ? ' active' : ''}${t === 6 ? ' missing-chip' : ''}`}
              data-time={t}
              aria-pressed={t === time}
              onClick={() => selectTime(t)}
              title={t === 6 ? '时点 6：缺证，清空画面' : `查看时点 ${t} 的东厅记录`}
            >
              {t}
              {t === 6 && <span className="rp-chip-flag">缺</span>}
            </button>
          ))}
        </div>
      </section>

      <div className="rp-grid">
        <section className="rp-stage" aria-label="回放画面">
          <figure className="rp-figure">
            <figcaption className="rp-figcaption">
              <span>
                模拟屏画面 · 时点 <strong id="frame-tag">{time}</strong>
              </span>
              <span
                id="frame-state-tag"
                className={`rp-state-tag ${isMissing ? 'tag-missing' : 'tag-ready'}`}
              >
                {isMissing ? '缺证 · 已清空' : loading ? '调取中' : '原生色槽出画'}
              </span>
            </figcaption>
            <div className={`rp-screen-wrap${isMissing ? ' is-missing' : ''}`}>
              <canvas
                id="screen"
                ref={canvasRef}
                width={NATIVE_WIDTH}
                height={NATIVE_HEIGHT}
                aria-label={`东厅记录时间回放画布，时点 ${time}${isMissing ? '，缺证已清空' : ''}`}
              />
              {isMissing && (
                <div id="missing-notice" className="rp-missing-notice" role="alert">
                  <div className="rp-missing-title">缺证 · 时点 6</div>
                  <div className="rp-missing-text">
                    该时点没有经过核实的可见记录。画面已清空，
                    <br />
                    不得沿用时点 5 的上一帧；请改查时点 7 的独立证据。
                  </div>
                </div>
              )}
            </div>
            <p id="status" role="status" className={`rp-status state-${stateAttr}`} data-state={stateAttr}>
              {statusText(time, settled, loading)}
            </p>
          </figure>
        </section>

        <aside className="rp-side" aria-label="回放资料账与出画等待">
          <section
            id="replay-meter"
            className="rp-meter-card"
            data-total-bytes={meterSnap.totalNetworkBytes}
            data-budget-bytes={BUDGET_BYTES}
            data-requests={meterSnap.requestCount}
            data-network-requests={meterSnap.networkRequestCount}
            data-cache-hits={meterSnap.cacheHitCount}
          >
            <h2>本次会话回放资料账</h2>
            <div className="rp-budget-line">
              <span>
                实收 <strong id="meter-bytes">{meterSnap.totalNetworkBytes}</strong> / {BUDGET_BYTES} B
              </span>
              <span id="meter-pct">{meterPct}%</span>
            </div>
            <div className="rp-budget-bar" aria-hidden="true">
              <div className={meterPct > 90 ? 'over' : ''} style={{ width: `${meterPct}%` }} />
            </div>
            <p className="rp-meter-hint">
              仅统计回放资料请求（manifest 与 history-*.rp 紧凑包）的实际响应字节；缓存命中计 0。
            </p>
            <h3>资料获取明细</h3>
            <ul id="replay-request-log" className="rp-log">
              {meterSnap.requests.length === 0 && <li className="rp-log-empty">尚无资料请求</li>}
              {meterSnap.requests.map((r) => (
                <li key={r.seq} className={r.cached ? 'log-cache' : 'log-net'}>
                  <span className="rp-log-seq">#{r.seq}</span>
                  <span className="rp-log-file" title={r.url}>
                    {r.file}
                  </span>
                  <span className="rp-log-bytes">
                    {r.cached ? '缓存 0 B' : `${r.networkBytes} B`}
                  </span>
                  <span className="rp-log-time">{r.durationMs} ms</span>
                </li>
              ))}
            </ul>
            <h3>出画等待</h3>
            <ul id="replay-wait-log" className="rp-log">
              {meterSnap.navigations.map((n) => (
                <li key={n.seq}>
                  <span className="rp-log-seq">#{n.seq}</span>
                  <span className="rp-log-file">
                    {n.from === null ? `打开单点 → ${n.to}` : `${n.from} → ${n.to}`}
                    <em className="rp-cat"> {n.category}</em>
                  </span>
                  <span className="rp-log-bytes">{n.waitMs === null ? '…' : `${n.waitMs} ms`}</span>
                  <span className="rp-log-time">{n.state ?? ''}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="rp-link-card">
            <h2>同工程另一工作台</h2>
            <p>六步现场回读核对 / 色槽签认门禁仍保留在独立页面：</p>
            <a id="goto-proof" className="rp-btn primary link" href="./proof.html">
              打开现场回读核对台（/proof.html）
            </a>
            <p className="rp-meter-hint">
              回放索引：{manifest ? `已载入 ${manifest.times.length} 个时点，缺证 ${manifest.missingTimes.join('、')}` : '正在载入索引…'}
            </p>
          </section>
        </aside>
      </div>

      <footer className="rp-footer">
        <p>
          数据口径：<code>public/panels/history-<b>N</b>.raw</code> 为东厅样本时点 N 的 192×96 原生色槽
          （每像素 1 字节，逐行）；回放包以题面编码 2 的「长度+色号」RLE 无损压缩（rp1 容器），
          客户端解码后用固定调色板逐槽出画。时点 6 无原始记录。验收：800×640 全新空缓存 Chromium，
          顺序 2→3→5→6→7→10→2，逐帧像素比对、缺证清空核对与 32 KiB 实收上限由
          <code> scripts/acceptance-replay.mjs</code> 执行，报告见 <code>scripts/replay-report.json</code>。
        </p>
      </footer>
    </main>
  );
}
