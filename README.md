# 电子纸展牌 · 东厅时间回放与现场回读校样（React 19 + TypeScript + Vite）

布展员持**东厅更换试样记录**追查闪屏：样本时点 **0–11** 按原序可查；**时点 6 缺证**
（没有经过核实的可见记录），**时点 7 是缺证之后的独立画面**。本工程在既有
「电子纸展牌现场回读校样台」（六步核对 / 色槽签认）基础上，按题面修订了时间回放，
并以双页方式交付：

| 入口 | 页面 | 验收脚本 |
| --- | --- | --- |
| `/`（`index.html`，根路由，默认打开） | **东厅更换试样 · 时间回放**（本题修订） | `scripts/acceptance-replay.mjs`（60 项断言） |
| `/proof.html`（`proof.html`） | 六步现场回读核对台（同工程保留的主任务工作台） | `scripts/acceptance.mjs`（120 项断言） |

合成展牌为 **192×96 原生像素**，色槽 0/1/2 对应模拟屏实际 RGB
纸白 `(247,244,231)`、黑墨 `(23,29,26)`、红墨 `(164,36,46)`。
`public/panels/history-<t>.raw`（t=0–5、7–11，共 11 个；**无 history-6**）是东厅各时点
逐行排列、每像素一字节的无损色槽；`A.raw`/`B.raw` 各 55 296 B = 3 个展位切片
（0 东厅、1 弧廊、2 北门），供 `/proof.html` 核对台使用。

> 与复现附件的关系：`/task-input/fixture.zip` 根目录是本题的旧版复现工程
> （六 case 一体应用，`.env` 设 `VITE_PANEL_CASE=2` 即旧回放；其
> `src/strategy.ts` 的 `loadHistory` 正是缺陷所在）。附件中的 `frozen-parent`
> 是同组固定主任务快照。本工程沿用工作区已有的 1.1.0 校样台交付作为起点，
> 新增根路由回放页并把原校样台平移到 `/proof.html`，未合入其他迭代产物。

---

## 一、旧回放的两个缺陷与本次修订

附件旧回放（fixture 根工程 `src/strategy.ts`）：

```ts
export async function loadHistory(frame: number) {
  return fetchBytes('history-' + (frame === 6 ? 5 : frame) + '.raw'); // 缺陷 1
}
```

1. **缺证处挂上前一帧**：时点 6 被偷偷映射成 `history-5.raw`，于是选 6 仍画出时点 5
   的画面，闪屏追查会被旧帧误导；
2. **远跳反复读取整帧**：每个时点都拉取 18 432 B 的未压缩整帧、无会话缓存。
   题面会话 `打开2 → 3 → 5 → 6 → 7 → 10 → 回2` 旧链路实际请求 7 次整帧
   （其中 6 还重复取了一次 5、回 2 又取一次），合计约 **129 024 B**，远超 32 KiB。

本次修订（全部在本工程内落地）：

- **显式缺证模型**：构建期生成的 `public/replay/history-manifest.json` 声明
  `times: 0..11`、`missingTimes: [6]`、`defaultTime: 2` 与每帧包清单。
  选中时点 6 时：立即 `clearRect` 清空 `#screen`（透明，CSS 纸白底 + 红色斜纹空框），
  显示 `#missing-notice`（大字「缺证 · 时点 6」）与 `#status` 缺证文案，
  `<main data-ready="frame-6" data-state="missing" data-missing="true">`；
  **不发起任何 history-6 请求，也绝不回退到时点 5**。
- **按所选时点的原生色槽出画**：每个有据时点一个自包含 **rp1 紧凑包**
  （`history-<t>.rp`）：12 字节容器头（魔数 `RP`、版本、时点、宽高、载荷长度）
  + 题面文档「编码 2」同款 **长度/色号 RLE 段流**（每段 `[runLength 1..255][color 0..2]`，
  长游程按 255 切分）。客户端 `src/replay/replayCodec.ts` 无损解码回 18 432 色槽，
  再用题面调色板 `putImageData` 以 1:1 写入 backing store 恰为 192×96 的 `#screen`
  （CSS 仅放大观察，`image-rendering: pixelated`，不改像素）。
- **紧凑资料 + 按需取包 + 会话缓存**：帧包仅 1 446–1 638 B（约为 raw 的 8–13%）。
  题面会话冷开只实收 `manifest` + 时点 {2,3,5,7,10} 五个包；返回时点 2 命中
  模块内 `Map` 缓存，**零网络、零重复整帧读取**。
- **可计量、可验收**：`src/replay/replayMeter.ts` 记录每次资料请求（URL/字节/耗时/
  缓存命中）与每次选点的出画等待，暴露 `window.__replayMeter.snapshot()`；
  另有 `window.__replay.goto(t)` 编程选点接口（验收仍走真实 `#history` 控件）。

---

## 二、题面会话的验收结果（本容器内已真实运行）

验收脚本 `scripts/acceptance-replay.mjs` 用 Playwright 1.65.1 启动缓存的 Chromium
（实际版本 159.0.8154.6），**视口 800×640、deviceScaleFactor=1、全新 BrowserContext**
（独立缓存/Cookie/存储 = 空缓存冷开），先挂网络监听再打开根路径，严格执行
`2 → 3 → 5 → 6 → 7 → 10 → 2`，每步等到 `main[data-ready="frame-<t>"]` 后再核对，
最后顺序巡检 0–11 全时点。最近一次 `npm run verify`（生产构建 + `vite preview:4180`）结果：

**断言 60 项，失败 0 项，退出码 0；`REPLAY SCENARIO + PIXELS + MISSING-6 + 32KiB BUDGET PASSED`。**
机器可读报告：`scripts/replay-report.json`；截图：`scripts/shots-replay/`
（`open-t2.png`、`t3.png`、`t5.png`、`t6-missing.png`、`t7.png`、`t10.png`、`back-t2.png`、`sweep-t11.png`，均 800×640）。

### 三类环节各自取得的资料与出画等待（代表值，毫秒为本机实测，随机器波动）

| 分类 | 环节 | 取得的回放资料 | 实收字节 | 外部等待 / 应用出画 | 验收核对 |
| --- | --- | --- | --- | --- | --- |
| 打开单点 | 空缓存冷开 → 默认 **2**（参照帧） | `history-manifest.json` + `history-2.rp` | **3 896**（2418+1478） | 626 ms（含页面加载）/ 40 ms | `#screen` 与 `history-2.raw` 期望 RGBA **73 728 字节逐字节一致**；`#history` 初值=`2` |
| 临近时点 | 2 → 3 | `history-3.rp` | 1 478 | 103 / 85 ms | 像素逐字节一致（两帧仅 66 槽小改） |
| 临近时点 | 3 → 5 | `history-5.rp` | 1 478 | 33 / 15 ms | 像素逐字节一致 |
| **跨缺证跳转** | 5 → **6** | 无资料请求（缺证由 manifest 声明） | **0** | 12 / 0 ms | `#screen` 73 728 个 RGBA 全 0（已清空）；`#status`/`#missing-notice` 含「缺证」；`main[data-state=missing]`；与 history-5 比较 **73 728 字节全异**（不再挂前帧） |
| **跨缺证跳转** | 6 → **7** | `history-7.rp` | 1 534 | 35 / 15 ms | 画布与 `history-7.raw` **逐字节一致**（缺证后的新一帧）；与 history-5 有 399 色槽 / 1 197 个 RGBA 字节差异，证明是独立新画面 |
| 远跳 | 7 → 10 | `history-10.rp` | 1 634 | 25 / 10 ms | 像素逐字节一致 |
| 返回默认 | 10 → **2** | `history-2.rp` **会话缓存命中** | **0** | 6 / 0 ms | 像素再次与 history-2 逐字节一致；`history-2.rp` 全程**仅 1 次网络请求**，meter 记 1 次缓存命中 |

### 字节上限（三口径交叉，全部 ≤ 32 KiB）

| 口径 | 会话累计 | 说明 |
| --- | --- | --- |
| Playwright `response.body()` 合计（资料本体） | **10 020 B** | 与页面 `window.__replayMeter.totalNetworkBytes`、Resource Timing `decodedBodySize` 三者完全相等 |
| Resource Timing `encodedBodySize`（preview 对浏览器 gzip 后的线上体） | 2 035 B | 静态服务器按 `Accept-Encoding` 压缩；`vite dev` 不压缩时该值=10 020 B |
| Resource Timing `transferSize`（压缩体 + 响应头） | 3 835 B（preview）/ 11 820 B（dev） | 即使按最保守的线上传输口径也远低于 32 768 B |

**结论：题面会话累计实收回放资料 10 020 B ≈ 9.8 KiB ≤ 32 KiB，余量 22 748 B。**
另断言：缺证时点 6 零资料请求；预算核对之后的 0–11 全序巡检中，
`0,1,2,3,4,5,7,8,9,10,11` 十一帧画布全部逐字节一致、`6` 为缺证清空态。

> 复现方式（生产预览，与 Docker/nginx 托管同一 `dist/`）：
> `npm run verify:replay`（自动 `npm run build` 并自起 `vite preview` 于 127.0.0.1:4180）。
> 对已运行服务：`BASE_URL=http://127.0.0.1:8080 npm run acceptance:replay`
> （Docker 起在 8080 时）。本会话另在 `npm run dev`（5173）下以 `BASE_URL` 外部模式
> 跑过同一脚本，同样 **60 项全过**；dev 下根页、`/proof.html`、`/replay/*` 均 200。

---

## 三、本地开发与构建（Node 22）

容器内已预装 Node 22.14.0 / npm 10.9.2（`/opt/node-22/bin`，默认 PATH 已指向），
npm 源已配置为 `https://registry.npmmirror.com`。

```bash
# 1. 安装依赖（验收用环境已缓存的 Chromium，跳过 Playwright 浏览器下载）
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --registry=https://registry.npmmirror.com
#    若在干净环境运行验收，先：npx playwright install chromium

# 2. 生成紧凑回放资料 public/replay/（npm run build 会自动先执行；也可单独跑）
npm run replay:assets

# 3. 本地开发：http://127.0.0.1:5173/ （根 = 时间回放；/proof.html = 校样台）
npm run dev

# 4. 严格类型检查 + 生产构建（先重建 replay 资产，再 tsc --noEmit，再 vite 多页构建）
npm run build        # 产物 dist/index.html、dist/proof.html、dist/replay/、dist/panels/、dist/assets/

# 5. 本地预览生产产物：http://127.0.0.1:4173
npm run preview
```

### 一键验收命令

```bash
npm run verify:replay   # 本题回放：build + 800×640 Chromium 六步会话验收（60 断言）
npm run acceptance:replay
                        # 不构建、自起 preview:4180 跑回放验收（需先 npm run build）
npm run acceptance      # 原六步校样台验收（自起 preview:4173，入口已改为 /proof.html，120 断言）
npm run verify          # 全量：build → 回放验收 → 六步校样验收（本会话实测退出码 0）
```

回放验收支持环境变量：`BASE_URL`（外部服务，设置后不再自起服务）、`REPLAY_PORT`（自起端口，默认 4180）。
六步验收支持 `BASE_URL` / `ACCEPT_PATH`（默认 `/proof.html`）/ `ACCEPT_URL` / `ACCEPT_PORT`。

## 测试账号

**本项目为纯前端工程，没有登录/账号体系，不需要测试账号。** 回放页不使用任何存储；
校样台的签认记录保存在浏览器 `localStorage["verified-panels"]`，可用页面「清空记录」
按钮或清理站点数据复位。验收浏览器均为全新上下文，无预置数据。

## Docker 一键启动（交付的静态发布版）

```bash
docker compose up --build        # 构建并启动，宿主机 http://127.0.0.1:8080
# 根 / 即时间回放；http://127.0.0.1:8080/proof.html 为六步校样台
PORT=9000 docker compose up --build
```

或不用 Compose：

```bash
docker build -t e-paper-proof-desk:1.2.0 .
docker run --rm -p 8080:80 e-paper-proof-desk:1.2.0
```

`Dockerfile` 为多阶段构建：`node:22-alpine` 内 `npm ci` → 拷贝双入口/`scripts`/`src`/
`public` → `npm run build`（含回放资产生成与严格 tsc）；最终 `nginx:alpine` 托管 `dist`，
`docker/nginx.conf` 为 `/assets/`（哈希长缓存）、`/panels/`（原始色槽）、`/replay/`
（紧凑回放资料）分别配置，其余路径回退 `index.html`，并带健康检查。镜像内不依赖
PostgreSQL/Redis（纯前端）。

> 诚实说明：本执行沙箱内**没有 docker/podman 守护进程、也没有 nginx 可执行文件**
> （`which docker nginx` 均无），因此 Docker 镜像未在本会话实际构建。
> 交付的 `dist/` 已由 `npm run build`（tsc 严格模式 0 错误）产出，并经
> `vite preview`（与 nginx 托管同一份静态产物）下两套 Playwright 验收与
> `npm run dev` 路由冒烟实证；Dockerfile/Compose/nginx 配置按运行时约定编写并随
> 构建输入同步更新（新增 `proof.html` 与 `scripts/build-replay-assets.mjs` 拷贝）。

---

## 四、目录结构

```
.
├── Dockerfile / docker-compose.yml / docker/nginx.conf   # 一键容器交付
├── index.html                 # 根入口 → src/replay/main.tsx（时间回放，本题）
├── proof.html                 # 校样台入口 → src/main.tsx（六步核对，保留）
├── vite.config.ts             # base './' + 多页 input（index/proof）
├── package.json               # build 先跑 replay:assets；verify 串两套验收
├── public/
│   ├── panels/                # 随题原始色槽：A.raw/B.raw（各3展位）+ history-0..11(缺6)
│   └── replay/                # 生成产物：history-manifest.json + history-<t>.rp（rp1/RLE）
├── scripts/
│   ├── build-replay-assets.mjs# 从 history-*.raw 零依赖生成 public/replay/
│   ├── acceptance-replay.mjs  # 本题 800×640 回放验收（像素/缺证/32KiB/分桶等待）
│   ├── replay-report.json     # 最近一次回放验收机器报告（运行产物）
│   ├── shots-replay/          # 回放各步截图（运行产物）
│   ├── acceptance.mjs        # 六步校样台验收（入口 /proof.html）
│   ├── acceptance-report.json # 六步验收报告（运行产物）
│   └── shots/                 # 六步+重开截图（运行产物）
└── src/
    ├── replay/                # 本次新增：时间回放
    │   ├── main.tsx           # 入口 + 安装 window.__replayMeter
    │   ├── ReplayApp.tsx      # 时点选择/时间轴/画布/缺证通知/资料账与等待日志
    │   ├── replayCodec.ts     # rp1 解码、RLE 段、调色板 1:1 出画与清空
    │   ├── replayClient.ts    # manifest + 按需帧包 + 会话缓存 + 计量记账
    │   ├── replayMeter.ts     # 请求/导航计量、32KiB 预算、分类与快照钩子
    │   └── replay.css
    ├── main.tsx               # 校样台入口（安装 window.__proofReadback）
    ├── App.tsx                # 六步核对/签认流程（保留基线控件契约 id）
    ├── components/SidePanels.tsx
    ├── proof/                 # 校样台领域模块（imaging/panels/orientation/diff/check/...）
    └── styles.css
```

## 五、数据与判定口径

- `history-<t>.raw`：东厅更换试样记录时点 t 的原生色槽，192×96=18 432 字节，
  从上到下逐行、每像素一字节；色号仅 0/1/2（生成器会校验）。时点 6 无文件、
  manifest 显式缺证；时点 7 为后段独立画面（与 5 有 399 色槽不同、与 2 也不同）。
- rp1 包为**无损**压缩：RLE 段即附件 README 描述的编码 2「长度、色号」连续段
  （长度 1–255，先写游程再写色号；此处为字节流而非两位打包），外加 12 字节小端头。
  验收不依赖本格式：脚本直接读 `.raw` 独立计算期望 RGBA，再对浏览器真实画布逐字节比对。
- 字节预算口径：题目所指「回放资料」为回放数据请求（`/replay/history-*` 的
  manifest 与帧包），不含 HTML/JS/CSS 应用外壳；验收同时给出响应体、页面 meter、
  Resource Timing 三种计数。本会话所有口径均 ≤ 32 KiB。
- 校样台（`/proof.html`）口径不变：`#target/#device-view/#difference` 三画布逐字节
  比对、差异计数、位置门禁与签认、`window.__proofReadback` 110 592 像素读回账；
  其验收最近一次结果为 **120 项断言 0 失败**（`scripts/acceptance-report.json`），
  含重开后两条 localStorage 签认 `B-0/east-new`（倒装）、`B-2/north-new`（正装）。
