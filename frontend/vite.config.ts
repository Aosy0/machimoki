import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import cesium from 'vite-plugin-cesium'
import { resolve, sep } from 'path'

const codegraphPath = resolve(__dirname, '../.codegraph')

// vite-plugin-cesium は /cesium/Cesium.js を head の先頭に同期スクリプトとして注入する。
// 同期スクリプトは後ろにある manifest link の解析を止めるため、読み込み中の PWA インストール
// 確認では「Page has no manifest <link> URL」になる。defer を付けて解析を止めないようにする。
// ponytail: 生成タグの文字列置換。タグ形式が変わったら効かなくなるので、ビルド後の
// dist/index.html に defer が付いていることを確認する。
const deferCesiumScript: Plugin = {
  name: 'defer-cesium-script',
  enforce: 'post',
  generateBundle(_options, bundle) {
    const html = bundle['index.html']
    if (html?.type !== 'asset' || typeof html.source !== 'string') return
    html.source = html.source.replace(
      '<script src="/cesium/Cesium.js"></script>',
      '<script defer src="/cesium/Cesium.js"></script>',
    )
  },
}

export default defineConfig({
  envDir: '../',
  plugins: [
    react(),
    cesium({
      cesiumBuildRootPath: resolve(__dirname, '../node_modules/cesium/Build'),
      cesiumBuildPath: resolve(__dirname, '../node_modules/cesium/Build/Cesium/'),
    }),
    deferCesiumScript,
  ],
  define: {
    CESIUM_BASE_URL: JSON.stringify('/cesium'),
  },
  resolve: {
    alias: [
      { find: /^manifold-3d$/, replacement: 'manifold-3d/manifold.js' },
      { find: /^@machimoki\/core$/, replacement: resolve(__dirname, '../core/src/index.ts') },
    ],
  },
  optimizeDeps: {
    include: ['manifold-3d'],
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    watch: {
      // .env は envDir '../'（リポジトリルート）にあるため、監視すると
      // chokidar が親ディレクトリごと fs.watch し、ルート直下の .codegraph
      // ジャンクションの stat に失敗してプロセスが落ちる。.env は変更時に
      // 再起動が必要なため監視対象から外す（.codegraph は念のため併記）。
      // また、エディタのアトミック書き込みが作る一時ディレクトリ
      // （.foo.ts.1234.abcd.tmpdir/）を監視すると EBUSY でプロセスが落ちるため除外する。
      ignored: [
        '**/.env*',
        '**/.*.tmpdir/**',
        '**/.*.tmpdir',
        '**/*.tmp',
        (filePath: string) =>
          filePath === codegraphPath || filePath.startsWith(`${codegraphPath}${sep}`),
      ],
    },
    proxy: {
      // フィードバックは Worker が受ける。npm run dev は frontend と core だけを起動するため、
      // ローカルでフォームを試すときは npm run dev:worker（8787）も起動する。
      '/api/feedback': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
    // Tailscale IPや本番ドメインからのアクセスを許可
    allowedHosts: [
      'localhost',
      '127.0.0.1',
      'machimoki.aosy-minipc.theworkpc.com',
      'machimoki.aosy.f5.si',
      '100.86.253.43',
    ],
    fs: {
      allow: ['..'],
    },
  },
})
