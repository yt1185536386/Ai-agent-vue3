import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'

export default defineConfig({
  plugins: [
    vue(),
    // Element Plus 按需引入:模板组件与 ElMessage 等 API 自动注入对应样式
    AutoImport({ resolvers: [ElementPlusResolver()] }),
    Components({ resolvers: [ElementPlusResolver()] }),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 26013,
    proxy: {
      // 管理端统一入口:所有请求经 NestJS(26011)中转,不再直连 26015/26010
      // —— /api/** 由 NestJS 代理到 model-gateway(渠道/策略/告警/统计/调试台)
      // —— /v1/pe /v1/cx 由 NestJS 代理到 ai-service(Prompt/Context 工程)
      '/api': 'http://localhost:26011',
      '/v1/pe': 'http://localhost:26011',
      '/v1/cx': 'http://localhost:26011',
      // NestJS 自身业务接口(组织/权限/登录,历史路径保留 /nestjs 前缀)
      '/nestjs': {
        target: 'http://localhost:26011',
        rewrite: (p) => p.replace(/^\/nestjs/, ''),
      },
    },
  },
})
