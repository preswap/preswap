#!/usr/bin/env bash
# Build a clean public copy of the repo with fresh history.
# Only allowlisted paths go out: private notes, research images and the dev history never leave this machine.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$SRC/../preswap-public}"
[ -e "$OUT" ] && { echo "refusing: $OUT already exists"; exit 1; }
mkdir -p "$OUT"
for p in server web test tools cli package.json .gitattributes package-lock.json README.md LICENSE SECURITY.md .env.example .gitignore; do
  cp -r "$SRC/$p" "$OUT/"
done
# never public, even if they end up inside an allowlisted folder
rm -f "$OUT/tools/export-public.sh"
# scan for private data before anything is committed
# SVG path data ("11.385.6.113") looks like an IP, so SVGs are only checked for names and emails
if { grep -rInE "egi02|gmail\.com" "$OUT" --exclude-dir=node_modules --exclude=package-lock.json;
     grep -rInE "[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}" "$OUT" --exclude-dir=node_modules --exclude=package-lock.json --exclude=*.svg | grep -vE "127\.0\.0\.1|0\.0\.0\.0|1\.1\.1\.1"; }; then
  echo "private-looking data found above: fix before pushing"; exit 1
fi
cd "$OUT" && git init -q && git add -A && echo "ready: $OUT ($(git ls-files | wc -l) files, nothing committed yet)"
