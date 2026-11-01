#!/usr/bin/env bash
# Asks the deployed firmware-latest function what a device would be told, then
# checks the download the way the ESP32 needs it. Run after uploading a build
# to the `firmware` bucket, before power-cycling any device.
#
#   bash backend/scripts/check-firmware-latest.sh [system_type] [current_version]
#
# Reads DEVICE_SECRET from firmware/ClassAttendance_Current_RTC/secrets.h and
# sends it only to the Supabase function, as a device does. It prints neither
# the secret nor the signed download URL.
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
SECRETS="$HERE/../../firmware/ClassAttendance_Current_RTC/secrets.h"
URL="https://tvlbcknirasvtwkikkpf.supabase.co/functions/v1/firmware-latest"
SYSTEM_TYPE="${1:-OLAG}"
VERSION="${2:-0.0.0}"

SECRET=$(sed -nE 's/^#define DEVICE_SECRET "(.*)"/\1/p' "$SECRETS" 2>/dev/null)
[ -n "$SECRET" ] || { echo "No DEVICE_SECRET in $SECRETS"; exit 1; }

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

code=$(curl -s -o "$TMP/answer.json" -w '%{http_code}' -X POST \
  -H "x-device-secret: $SECRET" -H "Content-Type: application/json" \
  -d "{\"system_type\":\"$SYSTEM_TYPE\",\"version\":\"$VERSION\"}" "$URL")
echo "firmware-latest -> HTTP $code"
case "$code" in
  200) ;;
  401) echo "The server rejected this secrets.h. It must match DEVICE_SHARED_SECRET."; exit 1 ;;
  *)   cat "$TMP/answer.json"; echo; exit 1 ;;
esac

read -r tag size dl < <(python -c '
import json, sys
d = json.load(open(sys.argv[1]))
print(d.get("tag_name") or "-", d.get("size") or "-", d.get("url") or "-")' "$TMP/answer.json")

if [ "$tag" = "-" ]; then
  echo "No build named $SYSTEM_TYPE-v<major>.<minor>.<patch>.bin in the firmware bucket."
  exit 0
fi
echo "newest build: $tag ($size bytes announced)"

# The device sends HTTP/1.1 and needs a Content-Length: it flashes the raw
# stream, so a chunked response would corrupt the image (the flash is then
# refused, nothing is written).
curl --http1.1 -s -D "$TMP/headers" -o "$TMP/build.bin" "$dl"
status=$(head -1 "$TMP/headers" | tr -d '\r')
clen=$(grep -i '^content-length:' "$TMP/headers" | tr -d '\r' | awk '{print $2}')
chunked=$(grep -ci '^transfer-encoding:.*chunked' "$TMP/headers")
got=$(wc -c < "$TMP/build.bin" | tr -d ' ')
echo "download: $status, Content-Length=${clen:-none}, chunked=$([ "$chunked" -gt 0 ] && echo yes || echo no), received $got bytes"

# A real ESP32 app image starts with the magic byte 0xE9.
magic=$(head -c 1 "$TMP/build.bin" | od -An -tx1 | tr -d ' ')
echo "first byte: 0x$magic ($([ "$magic" = e9 ] && echo 'looks like an ESP32 app image' || echo 'NOT an ESP32 app image'))"

if [ -n "${clen:-}" ] && [ "$chunked" -eq 0 ] && [ "$clen" = "$got" ] && [ "$magic" = e9 ]; then
  echo "OK: a device can flash this."
else
  echo "PROBLEM: do not release this build; see the lines above."
  exit 1
fi
