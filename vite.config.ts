import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 相对基础路径，便于静态托管到任意子路径 / 容器 nginx 根路径。
// 多页入口：
//   index.html  = 本题修订的「东厅时间回放」（根路由，默认时点 2）
//   proof.html  = 同工程保留的「六步现场回读核对台」（scripts/acceptance.mjs 回归）
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  build: {
    target: 'esnext',
    sourcemap: false,
    rollupOptions: {
      input: {
        main: 'index.html',
        proof: 'proof.html',
      },
    },
  },
});
