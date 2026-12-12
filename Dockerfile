# 电子纸展牌校样 + 东厅更换试样时间回放 —— 多阶段构建
# 阶段 1：安装依赖、生成紧凑回放资料、tsc 严格检查并产出静态发布版 dist/
# 阶段 2：nginx 托管静态文件
#   根路径 /        = 本题修订的「东厅时间回放」（默认时点 2，时点 6 缺证）
#   /proof.html     = 同工程保留的「六步现场回读核对台」
#   /panels/*.raw   = 随题 192×96 原生色槽数据（A/B 三展位 + history 0–11）
#   /replay/*       = 由 history-*.raw 生成的 rp1 紧凑回放包与索引（32 KiB 会话预算）

FROM node:22-alpine AS build

WORKDIR /app

# 容器内构建使用题目约定的国内镜像；验收脚本的浏览器不参与镜像构建，跳过其下载。
ENV npm_config_registry=https://registry.npmmirror.com \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    CI=true

# 先拷依赖清单以利用层缓存
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# 拷贝构建输入：两个 HTML 入口、Vite/TS 配置、回放资产生成脚本、源码与随题数据。
# npm run build 的第一步是 node scripts/build-replay-assets.mjs（生成 public/replay/）。
COPY tsconfig.json vite.config.ts index.html proof.html ./
COPY scripts ./scripts
COPY src ./src
COPY public ./public
RUN npm run build

# —— 静态发布阶段 ——
FROM nginx:alpine AS serve

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

# 容器健康检查：首页（时间回放）可访问即视为就绪
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
