#!/usr/bin/env bash
# Makes a throwaway Android signing key for local release builds and points the Gradle
# project at it. NOT the Play upload key: replace keystore.properties with the real key
# before the first upload. The key and its password stay outside git.
set -euo pipefail
dir="${AZU_KEY_DIR:-$HOME/.azu-keys}"
store="$dir/azu-placeholder.jks"
props="$(dirname "$0")/../apps/desktop-mobile/src-tauri/gen/android/keystore.properties"
mkdir -p "$dir"
if [ ! -f "$store" ]; then
  pass="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)"
  keytool -genkeypair -keystore "$store" -storetype PKCS12 -alias azu -keyalg RSA -keysize 4096 \
    -validity 10000 -storepass "$pass" -keypass "$pass" \
    -dname "CN=Azu Manager placeholder, O=Placeholder" > /dev/null
  printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=azu\nkeyPassword=%s\n' \
    "$(cygpath -m "$store" 2>/dev/null || echo "$store")" "$pass" "$pass" > "$props"
  echo "placeholder key made: $store"
else
  echo "placeholder key exists: $store"
fi
