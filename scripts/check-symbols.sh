#!/usr/bin/env bash
# Checks that an .aab carries the symbols of the app's native library for Play Console, and that
# the library which phones download is stripped of them.
# Usage: scripts/check-symbols.sh path/to/app.aab
set -euo pipefail
aab="${1:?usage: check-symbols.sh <aab>}"
lib=libazu_manager_lib.so
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
unzip -qo "$aab" "base/lib/*/$lib" -d "$tmp"
# Not in the archive at all when Gradle found nothing to extract.
unzip -qo "$aab" 'BUNDLE-METADATA/com.android.tools.build.debugsymbols/*' -d "$tmp" ||
  { echo "::error::the bundle has no native debug symbols"; exit 1; }
fail=0
for so in "$tmp"/base/lib/*/"$lib"; do
  abi="$(basename "$(dirname "$so")")"
  if ! compgen -G "$tmp/BUNDLE-METADATA/com.android.tools.build.debugsymbols/$abi/$lib.*" >/dev/null; then
    echo "::error::no symbols for $abi"
    fail=1
  fi
  if readelf -SW "$so" | grep -qE '\.(symtab|debug_)'; then
    echo "::error::the $abi library still has its symbols"
    fail=1
  fi
  echo "$abi: $(stat -c %s "$so") bytes"
done
exit "$fail"
