import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

// frontendのテストはDOMを使わないためnode環境で実行する。
// cesium等のViteプラグインは不要なのでvite.config.tsは継承しない。
// ただし @machimoki/core の解決だけは vite.config.ts と同じく src へ向ける。
// 向けないと core の package main (dist/index.js) を探し、core 未ビルドの環境
// （CI・クローン直後）でテストが失敗する。
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@machimoki\/core$/, replacement: resolve(__dirname, '../core/src/index.ts') },
    ],
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    globals: false,
  },
})
