# mesh-preprocess (WASM)

`core/src/buildingCapper.ts` の `weldVertices` / `splitConnectedComponents` を
Rust に置き換えたもの。`core/src/wasm/preprocess.ts` から読み込み、
読み込めない環境では JS 実装へフォールバックする。

## ビルド

Rust 1.80 以降と `wasm32-unknown-unknown` ターゲット、`wasm-bindgen-cli` が必要。
`Cargo.toml` の `wasm-bindgen` と CLI のバージョンは一致させる（現在 0.2.130）。

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked

cd core/rust/mesh-preprocess
cargo test --release
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir ../../src/wasm/pkg \
  --out-name machimoki_mesh_preprocess \
  target/wasm32-unknown-unknown/release/machimoki_mesh_preprocess.wasm
```

生成物 (`core/src/wasm/pkg/*`) はリポジトリに含める。Windows など Rust を
入れていない環境でも、`npm run build` が `scripts/copy-wasm.mjs` で
`core/dist/wasm/pkg` へコピーするだけで動く。

## 切り替え

- 既定: 読み込めれば WASM、失敗すれば JS
- `MACHIMOKI_PREPROCESS=js`: JS を強制
- `MACHIMOKI_PREPROCESS=rust`: 読み込み失敗を例外にする

`core/tests/wasmPreprocess.test.ts` が JS と WASM の出力一致を検証する。
