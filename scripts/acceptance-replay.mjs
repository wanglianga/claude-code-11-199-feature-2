/**
 * 本题「东厅更换试样 · 时间回放」验收（800×640 全新空缓存 Chromium）。
 *
 * 严格按题面会话：
 *   冷开根路径 → 默认时点 2（参照帧，逐像素核对 history-2.raw）
 *   → 3（临近）→ 5（临近）→ 6（缺证：清空画布 + 缺证态）
 *   → 7（缺证后独立新一帧，逐像素核对 history-7.raw，并证明不是 5）
 *   → 10（远跳）→ 2（返回：命中会话缓存，不重复实收）
 *
 * 三项核心验收：
 *   1) 实际图样：#screen 真实画布 getImageData 与 public/panels/history-N.raw
 *      按题面调色板独立计算的期望 RGBA 逐字节比对；
 *   2) 缺证后的新一帧：时点 7 必须等于 history-7.raw 且不同于 history-5.raw；
 *      时点 6 画布必须全清空、#status/#missing-notice 明示「缺证」；
 *   3) 字节上限：从冷开到返回 2，会话阶段所有 /replay/history-* 资料响应的
 *      实际响应体字节累计 ≤ 32 KiB（同时用页面内 window.__replayMeter 账交叉核对）。
 *
 * 另记录三类资料与出画等待：打开单点（OPEN）、临近时点（2→3、3→5）、
 * 跨缺证跳转（5→6、6→7），以及远跳 7→10 与返回 10→2。
 * 预算核对完成后，再顺序巡检 0–11 全部时点（流量单独记为 sweep，不计入会话预算）。
 *
 * 用法：
 *   npm run verify:replay          # 先 build（含资产生成）再跑本脚本（自起 preview:4180）
 *   BASE_URL=http://127.0.0.1:8080 npm run acceptance:replay   # 对已运行服务（如 Docker）验收
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = 192;
const H = 96;
const AREA = W * H;
const RGBA_BYTES = AREA * 4;
const BUDGET = 32 * 1024;
const PORT = process.env.REPLAY_PORT || '4180';
const BASE_URL = process.env.BASE_URL || `http://127.0.0.1:${PORT}/`;
const SHOT_DIR = join(ROOT, 'scripts', 'shots-replay');
const REPORT_PATH = join(ROOT, 'scripts', 'replay-report.json');

const PALETTE = [
  [247, 244, 231, 255], // 纸白
  [23, 29, 26, 255], // 黑墨
  [164, 36, 46, 255], // 红墨
];

const rawCache = new Map();
function historySlots(t) {
  if (!rawCache.has(t)) {
    rawCache.set(t, readFileSync(join(ROOT, 'public', 'panels', `history-${t}.raw`)));
  }
  const buf = rawCache.get(t);
  if (buf.length !== AREA) throw new Error(`history-${t}.raw 大小 ${buf.length} != ${AREA}`);
  return new Uint8Array(buf);
}
function rgbaOf(slots) {
  const out = Buffer.alloc(RGBA_BYTES);
  for (let i = 0; i < AREA; i += 1) {
    const [r, g, b, a] = PALETTE[slots[i]] ?? PALETTE[0];
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return out;
}

const failures = [];
const checks = [];
function assert(cond, message, details = null) {
  checks.push({ ok: Boolean(cond), message, details });
  if (!cond) failures.push(`${message}${details ? ` :: ${JSON.stringify(details)}` : ''}`);
}

async function waitForServer() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE_URL, { signal: AbortSignal.timeout(1500) });
      if (res.ok || res.status === 404) return;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error(`回放预览服务未在 ${BASE_URL} 就绪`);
}

async function compareScreen(page, expectedBuffer, label, stepId, options = {}) {
  const { assertMatch = true } = options;
  const b64 = expectedBuffer.toString('base64');
  return page.evaluate(
    async ({ b64 }) => {
      const bin = atob(b64);
      const expected = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) expected[i] = bin.charCodeAt(i);
      const canvas = document.getElementById('screen');
      if (!canvas) return { ok: false, reason: 'canvas-missing' };
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const got = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let mismatchedBytes = 0;
      let firstIndex = -1;
      let firstExpected = null;
      let firstActual = null;
      for (let i = 0; i < expected.length; i += 1) {
        if (got[i] !== expected[i]) {
          mismatchedBytes += 1;
          if (firstIndex < 0) {
            firstIndex = i;
            firstExpected = expected[i];
            firstActual = got[i];
          }
        }
      }
      return {
        ok: mismatchedBytes === 0 && got.length === expected.length && canvas.width === 192 && canvas.height === 96,
        mismatchedBytes,
        firstIndex,
        firstExpected,
        firstActual,
        canvasW: canvas.width,
        canvasH: canvas.height,
      };
    },
    { b64 },
  ).then((result) => {
    // 阴性对照（如缺证画布 vs 旧帧、新帧 vs 缺证前帧）只取比对结果，不做逐字节一致断言。
    if (assertMatch) {
      assert(result.ok, `${stepId} ${label}：#screen 真实画布与 history 期望 RGBA 逐字节一致`, result.ok ? null : result);
    }
    return result;
  });
}

async function readScreenBlank(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('screen');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const got = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let nonZero = 0;
    for (let i = 0; i < got.length; i += 1) if (got[i] !== 0) nonZero += 1;
    return { allZero: nonZero === 0, nonZeroBytes: nonZero, length: got.length };
  });
}

async function meterSnapshot(page) {
  return page.evaluate(() => window.__replayMeter?.snapshot?.() ?? null);
}

async function waitReady(page, t, timeout = 8000) {
  await page.waitForFunction(
    (t) => document.querySelector('main')?.getAttribute('data-ready') === `frame-${t}`,
    t,
    { timeout },
  );
}

function isReplayMaterialPath(pathname) {
  return pathname.startsWith('/replay/') && pathname.split('/').pop().startsWith('history-');
}

const JOURNEY = [
  { to: 3, bucket: 'adjacent', title: '临近时点 2→3' },
  { to: 5, bucket: 'adjacent', title: '临近时点 3→5' },
  { to: 6, bucket: 'cross-missing', title: '跨缺证跳转 5→6（清空+缺证）', missing: true },
  { to: 7, bucket: 'cross-missing', title: '跨缺证跳转 6→7（缺证后新一帧）' },
  { to: 10, bucket: 'far-jump', title: '远跳 7→10' },
  { to: 2, bucket: 'return-default', title: '返回默认时点 10→2（缓存）' },
];

async function main() {
  mkdirSync(SHOT_DIR, { recursive: true });

  let server = null;
  if (!process.env.BASE_URL) {
    const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    server = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', PORT], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let serverLog = '';
    server.stdout.on('data', (d) => { serverLog += d.toString(); });
    server.stderr.on('data', (d) => { serverLog += d.toString(); });
    await waitForServer();
    await new Promise((r) => setTimeout(r, 400));
    console.log(`[replay-accept] preview server up at ${BASE_URL}`);
  } else {
    await waitForServer();
    console.log(`[replay-accept] using external BASE_URL=${BASE_URL}`);
  }

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  let browserVersion = 'unknown';
  try {
    browserVersion = await browser.version();
  } catch {
    /* 版本号仅作报告元数据 */
  }
  // 全新 BrowserContext：独立 Cookie/缓存/存储，等价于「空缓存 Chromium」冷开。
  const context = await browser.newContext({ viewport: { width: 800, height: 640 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  // —— 网络实收记账（独立于页面内 meter，交叉核对字节上限）——
  const replayEvents = [];
  const bodyJobs = [];
  const otherTraffic = [];
  const phase = { current: 'session' };
  page.on('response', (res) => {
    let u;
    try { u = new URL(res.url()); } catch { return; }
    if (isReplayMaterialPath(u.pathname)) {
      const ev = {
        phase: phase.current,
        url: u.pathname + u.search,
        file: u.pathname.split('/').pop(),
        status: res.status(),
        resourceType: res.request().resourceType(),
        contentLength: Number(res.headers()['content-length'] || 0) || null,
        bodyBytes: null,
      };
      replayEvents.push(ev);
      bodyJobs.push(
        res.body()
          .then((body) => { ev.bodyBytes = body.length; })
          .catch((err) => { ev.bodyBytes = -1; ev.bodyError = String(err); }),
      );
    } else if (u.pathname !== '/' && !u.pathname.startsWith('/assets/') && !u.pathname.startsWith('/@')) {
      otherTraffic.push({ url: u.pathname, status: res.status(), contentType: res.headers()['content-type'] || '' });
    }
  });

  const stepReports = [];
  const bucketAgg = {
    'open-single': { label: '打开单点（冷开默认 2）', steps: [], bytes: 0, waits: [] },
    adjacent: { label: '临近时点（2→3、3→5）', steps: [], bytes: 0, waits: [] },
    'cross-missing': { label: '跨缺证跳转（5→6、6→7）', steps: [], bytes: 0, waits: [] },
    'far-jump': { label: '远跳（7→10）', steps: [], bytes: 0, waits: [] },
    'return-default': { label: '返回 2（10→2，缓存）', steps: [], bytes: 0, waits: [] },
  };

  function materialsFromMeterNav(meter, nav) {
    if (!meter || !nav) return [];
    return nav.requestSeqs.map((seq) => meter.requests.find((r) => r.seq === seq)).filter(Boolean).map((r) => ({
      seq: r.seq,
      kind: r.kind,
      time: r.time,
      file: r.file,
      networkBytes: r.networkBytes,
      packetBytes: r.packetBytes,
      cached: r.cached,
      durationMs: r.durationMs,
    }));
  }

  try {
    // —— OPEN：空缓存冷开根路径，默认时点必须是 2 ——
    const gotoStart = Date.now();
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__replayMeter), { timeout: 10_000 });
    await waitReady(page, 2);
    const openWaitMs = Date.now() - gotoStart;
    await Promise.allSettled(bodyJobs);
    await page.waitForTimeout(120);

    const defaultTime = await page.inputValue('#history');
    assert(defaultTime === '2', `冷开后 #history 默认选中时点 2（实际 ${defaultTime}）`, { defaultTime });
    const mainAttrsOpen = await page.locator('main').evaluate((el) => ({
      ready: el.getAttribute('data-ready'),
      frame: el.getAttribute('data-frame'),
      state: el.getAttribute('data-state'),
      missing: el.getAttribute('data-missing'),
    }));
    assert(mainAttrsOpen.ready === 'frame-2' && mainAttrsOpen.frame === '2', '冷开 main[data-ready=frame-2][data-frame=2]', mainAttrsOpen);

    const cmpOpen = await compareScreen(page, rgbaOf(historySlots(2)), '冷开默认参照帧', 'OPEN');
    await page.screenshot({ path: join(SHOT_DIR, 'open-t2.png') });

    let meter = await meterSnapshot(page);
    const openNav = meter?.navigations?.find((n) => n.to === 2 && n.from === null) ?? meter?.navigations?.[0] ?? null;
    const openMaterials = materialsFromMeterNav(meter, openNav);
    const openNetEvents = replayEvents.filter((e) => e.phase === 'session');
    const openWireBytes = openNetEvents.reduce((s, e) => s + (e.bodyBytes ?? 0), 0);
    assert(openWireBytes === (meter?.totalNetworkBytes ?? -1), 'OPEN 网络实收字节与页面 meter 一致', {
      openWireBytes,
      meterBytes: meter?.totalNetworkBytes,
    });
    assert(openMaterials.some((m) => m.file === 'history-manifest.json'), 'OPEN 取得回放索引 manifest', openMaterials);
    assert(openMaterials.some((m) => m.file === 'history-2.rp' && !m.cached && m.networkBytes > 0), 'OPEN 取得时点 2 紧凑包', openMaterials);

    const openReport = {
      id: 'OPEN',
      bucket: 'open-single',
      to: 2,
      title: '800×640 空缓存 Chromium 冷开根路径 → 默认时点 2',
      externalWaitMs: openWaitMs,
      appPaintWaitMs: openNav?.waitMs ?? null,
      state: openNav?.state ?? null,
      pixel: { ok: cmpOpen.ok, mismatchedBytes: cmpOpen.mismatchedBytes },
      materials: openMaterials,
      wireEvents: openNetEvents.map((e) => ({ file: e.file, bytes: e.bodyBytes, status: e.status })),
      bytes: openMaterials.reduce((s, m) => s + m.networkBytes, 0),
      mainAttrs: mainAttrsOpen,
    };
    stepReports.push(openReport);
    bucketAgg['open-single'].steps.push(openReport);
    bucketAgg['open-single'].bytes += openReport.bytes;
    bucketAgg['open-single'].waits.push(openWaitMs);
    console.log(
      `\n[OPEN] 冷开默认 2：外部出画等待 ${openWaitMs} ms（应用取料+解码+绘制 ${openNav?.waitMs ?? '?'} ms）` +
        ` | 像素 ${cmpOpen.ok ? '✓ 逐字节一致' : `✗ ${cmpOpen.mismatchedBytes} 字节不符`}`,
    );
    console.log(`       取得资料：${openMaterials.map((m) => `${m.file}(${m.cached ? '缓存' : `${m.networkBytes}B`})`).join(' + ')} = ${openReport.bytes} B`);

    // —— 题面六步导航 ——
    for (const step of JOURNEY) {
      const netIndexBefore = replayEvents.length;
      const t0 = Date.now();
      await page.selectOption('#history', String(step.to));
      await waitReady(page, step.to);
      const externalWaitMs = Date.now() - t0;
      await Promise.allSettled(bodyJobs);
      await page.waitForTimeout(80);

      const selectValue = await page.inputValue('#history');
      const statusText = ((await page.locator('#status').textContent()) ?? '').trim();
      const mainAttrs = await page.locator('main').evaluate((el) => ({
        ready: el.getAttribute('data-ready'),
        frame: el.getAttribute('data-frame'),
        state: el.getAttribute('data-state'),
        missing: el.getAttribute('data-missing'),
      }));

      let pixel = null;
      let blank = null;
      let missingUi = null;

      if (step.missing) {
        assert(selectValue === '6', `${step.title}：select 值为 6`, { selectValue });
        assert(statusText.includes('缺证'), `${step.title}：#status 文案明示「缺证」`, { statusText });
        assert(mainAttrs.ready === 'frame-6' && mainAttrs.state === 'missing' && mainAttrs.missing === 'true',
          `${step.title}：main data-ready=frame-6 / data-state=missing`, mainAttrs);
        const notice = page.locator('#missing-notice');
        const noticeVisible = await notice.isVisible().catch(() => false);
        const noticeText = ((await notice.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
        missingUi = { visible: noticeVisible, text: noticeText };
        assert(noticeVisible && noticeText.includes('缺证'), `${step.title}：#missing-notice 可见且含「缺证」`, missingUi);
        blank = await readScreenBlank(page);
        assert(blank.allZero, `${step.title}：#screen 已清空（73728 个 RGBA 字节全 0）`, blank);
        const cmpStale = await compareScreen(page, rgbaOf(historySlots(5)), '缺证点不得仍为时点 5 旧帧', step.title, { assertMatch: false });
        assert(!cmpStale.ok && cmpStale.mismatchedBytes > 0, `${step.title}：画布不等于时点 5 的上一帧（旧回放缺陷已修）`, {
          mismatchedBytes: cmpStale.mismatchedBytes,
        });
        await page.screenshot({ path: join(SHOT_DIR, 't6-missing.png') });
      } else {
        const cmp = await compareScreen(page, rgbaOf(historySlots(step.to)), `时点 ${step.to} 原生图样`, step.title);
        pixel = { ok: cmp.ok, mismatchedBytes: cmp.mismatchedBytes };
        assert(selectValue === String(step.to), `${step.title}：select 值为 ${step.to}`, { selectValue });
        assert(mainAttrs.ready === `frame-${step.to}` && mainAttrs.state === 'ready',
          `${step.title}：main data-ready=frame-${step.to} / data-state=ready`, mainAttrs);
        if (step.to === 7) {
          // 缺证之后的新一帧：必须是独立的 history-7，且与旧帧 history-5 不同。
          const cmp5 = await compareScreen(page, rgbaOf(historySlots(5)), '时点 7 区别于缺证前时点 5', `${step.title}`, { assertMatch: false });
          assert(cmp5.ok === false && cmp5.mismatchedBytes > 0, '时点 7 是缺证后的独立新画面（≠ history-5）', {
            mismatchedBytesVs5: cmp5.mismatchedBytes,
          });
          const ref7vs5 = (() => {
            const a = historySlots(7);
            const b = historySlots(5);
            let n = 0;
            for (let i = 0; i < AREA; i += 1) if (a[i] !== b[i]) n += 1;
            return n;
          })();
          assert(ref7vs5 > 0, `Node 参考：history-7 与 history-5 确有 ${ref7vs5} 个色槽不同`, { ref7vs5 });
        }
        const shotName = step.to === 2 ? 'back-t2.png' : `t${step.to}.png`;
        await page.screenshot({ path: join(SHOT_DIR, shotName) });
      }

      meter = await meterSnapshot(page);
      const nav = meter?.navigations?.filter((n) => n.to === step.to).slice(-1)[0] ?? null;
      const materials = materialsFromMeterNav(meter, nav);
      const newWireEvents = replayEvents.slice(netIndexBefore).filter((e) => e.phase === 'session');
      const bytesAdded = materials.reduce((s, m) => s + m.networkBytes, 0);

      const report = {
        id: `T${step.to}`,
        bucket: step.bucket,
        title: step.title,
        from: nav?.from ?? null,
        to: step.to,
        externalWaitMs: externalWaitMs,
        appPaintWaitMs: nav?.waitMs ?? null,
        meterCategory: nav?.category ?? null,
        state: nav?.state ?? (step.missing ? 'missing' : 'ready'),
        statusText,
        mainAttrs,
        pixel,
        blank,
        missingUi,
        materials,
        wireEvents: newWireEvents.map((e) => ({ file: e.file, bytes: e.bodyBytes, status: e.status })),
        bytesAdded,
      };
      stepReports.push(report);
      bucketAgg[step.bucket].steps.push(report);
      bucketAgg[step.bucket].bytes += bytesAdded;
      bucketAgg[step.bucket].waits.push(externalWaitMs);

      const matDesc = materials.length
        ? materials.map((m) => `${m.file}(${m.cached ? '缓存' : `${m.networkBytes}B`}/${m.durationMs}ms)`).join(' + ')
        : '无资料请求（缺证由索引声明 / 无新取料）';
      console.log(
        `\n[${step.bucket}] ${step.title}：等待 ${externalWaitMs} ms（应用 ${nav?.waitMs ?? '?'} ms，${nav?.category ?? '?'}）` +
          ` | ${step.missing ? `缺证清空 ${blank?.allZero ? '✓' : '✗'}` : `像素 ${pixel?.ok ? '✓' : `✗(${pixel?.mismatchedBytes})`}`}`,
      );
      console.log(`       取得资料：${matDesc}；本步实收 ${bytesAdded} B`);
    }

    // —— 字节上限总核对（会话阶段到此为止；巡检在其后，不计入）——
    await Promise.allSettled(bodyJobs);
    const sessionEvents = replayEvents.filter((e) => e.phase === 'session');
    const sessionWireBytes = sessionEvents.reduce((s, e) => s + (e.bodyBytes ?? 0), 0);
    const finalMeter = await meterSnapshot(page);
    const meterBytes = finalMeter?.totalNetworkBytes ?? -1;

    const timingEntries = await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .filter((e) => e.name.includes('/replay/history'))
        .map((e) => ({
          file: e.name.split('/').pop(),
          transferSize: e.transferSize,
          encodedBodySize: e.encodedBodySize,
          decodedBodySize: e.decodedBodySize,
        })),
    );
    // 浏览器可能对静态资料做 gzip：encodedBodySize 是压缩后线上体，decodedBodySize 才是资料本体。
    const timingEncodedBytes = timingEntries.reduce((s, e) => s + (e.encodedBodySize || 0), 0);
    const timingDecodedBytes = timingEntries.reduce((s, e) => s + (e.decodedBodySize || 0), 0);
    const timingTransferBytes = timingEntries.reduce((s, e) => s + (e.transferSize || 0), 0);

    assert(sessionWireBytes <= BUDGET, `会话累计实收回放资料 ${sessionWireBytes} B ≤ 32768 B（32 KiB）`, {
      sessionWireBytes,
      budget: BUDGET,
      events: sessionEvents.map((e) => ({ file: e.file, bytes: e.bodyBytes })),
    });
    assert(meterBytes <= BUDGET, `页面 meter 累计实收 ${meterBytes} B ≤ 32768 B`, { meterBytes });
    assert(sessionWireBytes === meterBytes, 'Playwright 网络响应体（解压后）合计与页面 meter 实收一致', { sessionWireBytes, meterBytes });
    assert(timingDecodedBytes === meterBytes, 'Resource Timing decodedBodySize 合计（资料本体）与 meter 一致', {
      timingDecodedBytes,
      meterBytes,
      timingEncodedBytes,
    });
    // 即便按压缩后线上传输（含响应头的 transferSize）口径，也必须在预算内。
    assert(timingTransferBytes <= BUDGET, `按 Resource Timing transferSize（含头/压缩）计 ${timingTransferBytes} B ≤ 32768 B`, {
      timingTransferBytes,
      timingEncodedBytes,
    });

    const t2Wire = sessionEvents.filter((e) => e.file === 'history-2.rp');
    assert(t2Wire.length === 1, `history-2.rp 会话内仅 1 次网络实收（返回 2 走缓存），实际 ${t2Wire.length} 次`, t2Wire.map((e) => e.bodyBytes));
    const t2Meter = finalMeter.requests.filter((r) => r.file === 'history-2.rp');
    assert(t2Meter.some((r) => !r.cached && r.networkBytes > 0) && t2Meter.some((r) => r.cached),
      'meter 中时点 2 恰有一次网络取包 + 一次缓存命中', t2Meter);
    const t6Requests = replayEvents.filter((e) => e.file.includes('history-6'));
    assert(t6Requests.length === 0, '缺证时点 6 不发起任何 history-6 资料请求', t6Requests);

    console.log(`\n[budget] 会话实收回放资料：资料本体 ${sessionWireBytes} B（meter ${meterBytes} / RT decoded ${timingDecodedBytes}）；` +
      `压缩线上体 ${timingEncodedBytes} B，transferSize(含头) ${timingTransferBytes} B / 上限 ${BUDGET} B（本体余量 ${BUDGET - sessionWireBytes} B）`);
    console.log('[budget] 会话资料清单：');
    for (const e of sessionEvents) console.log(`  ${e.file.padEnd(24)} ${String(e.bodyBytes).padStart(6)} B  status=${e.status}`);
    console.log(`[budget] history-2.rp 网络次数=${t2Wire.length}；meter 缓存命中=${finalMeter.cacheHitCount} 次`);

    // —— 全 12 时点原序巡检（预算核对之后；新流量标记 sweep，不计入会话账）——
    phase.current = 'sweep';
    const sweep = [];
    for (const t of TIME_POINTS) {
      await page.selectOption('#history', String(t));
      await waitReady(page, t);
      if (t === 6) {
        const b = await readScreenBlank(page);
        const txt = ((await page.locator('#status').textContent()) ?? '').trim();
        sweep.push({ t, kind: 'missing', blankAllZero: b.allZero, statusHasMissing: txt.includes('缺证') });
        assert(b.allZero && txt.includes('缺证'), `巡检 时点 ${t}：缺证清空与文案正确`, b);
      } else {
        const cmp = await compareScreen(page, rgbaOf(historySlots(t)), `全序巡检 时点 ${t}`, `SWEEP-T${t}`);
        sweep.push({ t, kind: 'frame', ok: cmp.ok, mismatchedBytes: cmp.mismatchedBytes });
        assert(cmp.ok, `全序巡检 时点 ${t} 像素逐字节一致`, cmp.ok ? null : cmp);
      }
    }
    await page.screenshot({ path: join(SHOT_DIR, 'sweep-t11.png') });
    console.log(`\n[sweep] 0–11 全时点原序巡检完成：${sweep.length} 个时点全部可查（6 缺证态，其余像素一致）`);

    const report = {
      generatedAt: new Date().toISOString(),
      scenario: 'cold-800x640-chromium: open(2) -> 3 -> 5 -> 6(missing) -> 7 -> 10 -> 2',
      viewport: { width: 800, height: 640, deviceScaleFactor: 1 },
      cache: 'playwright fresh BrowserContext (empty cache/cookies/storage)',
      browser: browserVersion,
      baseUrl: BASE_URL,
      budget: {
        limitBytes: BUDGET,
        sessionWireBytes,
        meterBytes,
        resourceTimingDecodedBytes: timingDecodedBytes,
        resourceTimingEncodedBytes: timingEncodedBytes,
        resourceTimingTransferBytes: timingTransferBytes,
        passed: sessionWireBytes <= BUDGET && meterBytes <= BUDGET,
        sessionEvents: sessionEvents.map((e) => ({ file: e.file, url: e.url, status: e.status, bodyBytes: e.bodyBytes, contentLength: e.contentLength })),
        history2NetworkFetchCount: t2Wire.length,
        history6Requests: t6Requests.length,
      },
      buckets: bucketAgg,
      steps: stepReports,
      fullOrderSweep: sweep,
      otherTraffic: otherTraffic.slice(0, 40),
      allPassed: failures.length === 0,
      assertionCount: checks.length,
      failures,
    };
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');

    console.log(`\n[replay-accept] 断言 ${checks.length} 项，失败 ${failures.length} 项；报告 ${REPORT_PATH}`);
    if (failures.length) {
      console.error('[replay-accept] FAILURES:\n - ' + failures.join('\n - '));
      process.exitCode = 1;
    } else {
      console.log('[replay-accept] REPLAY SCENARIO + PIXELS + MISSING-6 + 32KiB BUDGET PASSED');
    }
  } finally {
    await browser.close();
    if (server) {
      server.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      try { process.kill(server.pid, 'SIGKILL'); } catch { /* already exited */ }
    }
  }
}

const TIME_POINTS = Array.from({ length: 12 }, (_, i) => i);

main().catch((err) => {
  console.error('[replay-accept] 运行异常：', err);
  process.exit(2);
});
