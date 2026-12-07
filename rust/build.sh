#!/usr/bin/env bash
set -euo pipefail

echo "==> Building SwiftTunnel Rust WASM Core (opt-level=z, LTO)"
wasm-pack build crates/swifttunnel-core \
  --target web \
  --release \
  --out-dir ../../../extension/wasm

echo "==> Building SwiftTunnel Rust Local Helper Binary"
cargo build --release -p swifttunnel-helper

echo "==> Done!"
echo "    WASM Core:    extension/wasm/swifttunnel_core_bg.wasm"
echo "    Helper Bin:   rust/target/release/swifttunnel-helper"
