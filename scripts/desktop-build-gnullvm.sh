#!/usr/bin/env bash
# Windows desktop build on a PC without MSVC (Rust host x86_64-pc-windows-gnullvm).
# The lib's cdylib (needed only for Android) exports every shared generic in a debug or
# opt-level "s" build and overflows the PE limit of 65535 exports; turning generic sharing
# off fixes it. -Z flags need RUSTC_BOOTSTRAP on stable, so this stays out of the normal
# build: MSVC builds (CI, release) do not need it.
set -euo pipefail
# Rust, llvm-mingw and the JDK live under E:/DevTools on this PC.
if [ -f /e/DevTools/env.sh ]; then source /e/DevTools/env.sh; fi
cd "$(dirname "$0")/../apps/desktop-mobile"
export RUSTC_BOOTSTRAP=1
export RUSTFLAGS="${RUSTFLAGS:-} -Zshare-generics=no"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/src-tauri/target-gnullvm}"
npx tauri build --no-bundle "$@"
