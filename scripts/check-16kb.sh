#!/usr/bin/env bash
# Fails unless an APK is ready for 16 KB page-size devices (PHASE1_PLAN.md M0):
# zip entries aligned for 16 KB, and every 64-bit native library's LOAD segments
# aligned to at least 2**14.
set -euo pipefail
apk="$1"
build_tools="${ANDROID_HOME:?}/build-tools/$(ls "$ANDROID_HOME/build-tools" | sort -V | tail -1)"
"$build_tools/zipalign" -c -P 16 -v 4 "$apk" > /dev/null
echo "zipalign: ok"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
unzip -q "$apk" 'lib/*' -d "$work" || { echo "no native libraries"; exit 1; }
fail=0
for so in "$work"/lib/arm64-v8a/*.so "$work"/lib/x86_64/*.so; do
  [ -e "$so" ] || continue
  # objdump prints "align 2**N" per LOAD segment; N must be at least 14.
  while read -r n; do
    if [ "$n" -lt 14 ]; then echo "misaligned (2**$n): ${so#"$work"/}"; fail=1; fi
  done < <(objdump -p "$so" | awk '/LOAD/ { for (i = 1; i <= NF; i++) if ($i == "align") { sub(/2\*\*/, "", $(i+1)); print $(i+1) } }')
done
[ "$fail" -eq 0 ] && echo "ELF alignment: ok"
exit "$fail"
