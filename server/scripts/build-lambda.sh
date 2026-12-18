#!/bin/sh
# Builds server/lambda.zip for AWS Lambda (Node.js 22, arm64, with the Lambda
# Web Adapter layer). Run with: npm run build:lambda
#
# The zip holds only what the server needs at runtime:
#   src/, run.sh, package.json, production dependencies, and the generated
#   Prisma client.
# Never included: .env, scripts/, tests, prisma/ (schema and migrations), the
# Prisma CLI, dev dependencies, public/uploads, or anything git ignores.
#
# --omit=optional: @prisma/client lists the Prisma CLI as an optional peer,
# so npm marks the CLI and its ~90 helper packages "devOptional" and installs
# them unless optional packages are left out too. They're only needed to
# generate the client. (The only other optional package, pg-cloudflare, is for
# Cloudflare Workers.)
#
# Prisma 7 runs its query engine as WebAssembly through the pg driver adapter,
# so there is no native engine binary and building on a Mac works for Linux
# arm64. The build stops if any native (.node) file slips in.
set -eu

SERVER_DIR="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$SERVER_DIR/.lambda-build"
ZIP="$SERVER_DIR/lambda.zip"
MAX_ZIP_BYTES=$((50 * 1024 * 1024))

cd "$SERVER_DIR"
echo "==> Generating the Prisma client"
npx prisma generate >/dev/null

echo "==> Staging files in $STAGE"
rm -rf "$STAGE" "$ZIP"
mkdir -p "$STAGE"
cp -R src "$STAGE/src"
cp run.sh package.json package-lock.json "$STAGE/"
chmod +x "$STAGE/run.sh"

# Nothing secret or local may come along with src/.
find "$STAGE/src" \( -name '.env*' -o -name '*.test.*' -o -name '__tests__' -o -name '.DS_Store' \) -prune -exec rm -rf {} +

echo "==> Installing production dependencies only"
(cd "$STAGE" && npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund --loglevel=error)

echo "==> Copying the generated Prisma client"
rm -rf "$STAGE/node_modules/.prisma"
cp -R node_modules/.prisma "$STAGE/node_modules/.prisma"

echo "==> Removing files not needed at runtime"
(cd "$STAGE/node_modules" && find . -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.md' -o -name '*.markdown' \) ! -iname 'LICENSE*' -delete)
(cd "$STAGE/node_modules" && find . -type d \( -name 'test' -o -name 'tests' -o -name '__tests__' -o -name 'docs' -o -name 'example' -o -name 'examples' \) -prune -exec rm -rf {} +)
rm -f "$STAGE/package-lock.json"
rm -rf "$STAGE/node_modules/.bin"

# Safety checks: no secrets, no CLI, no native binaries built for macOS.
if find "$STAGE" -name '.env' | grep -q .; then echo "ERROR: a .env file was staged" >&2; exit 1; fi
if [ -d "$STAGE/node_modules/prisma" ]; then echo "ERROR: the Prisma CLI was staged" >&2; exit 1; fi
NATIVE="$(find "$STAGE/node_modules" -name '*.node' -type f)"
if [ -n "$NATIVE" ]; then echo "ERROR: native binaries found (would not run on Linux arm64):" >&2; echo "$NATIVE" >&2; exit 1; fi
if [ ! -f "$STAGE/node_modules/.prisma/client/index.js" ]; then echo "ERROR: generated Prisma client missing" >&2; exit 1; fi

echo "==> Zipping"
(cd "$STAGE" && zip -qr -X "$ZIP" .)

ZIP_BYTES=$(wc -c < "$ZIP" | tr -d ' ')
UNZIPPED_KB=$(du -sk "$STAGE" | cut -f1)
rm -rf "$STAGE"
if [ "$ZIP_BYTES" -gt "$MAX_ZIP_BYTES" ]; then
  echo "ERROR: lambda.zip is $((ZIP_BYTES / 1024 / 1024)) MB, over the 50 MB limit for direct upload" >&2
  exit 1
fi
echo "==> Built $ZIP"
echo "    zipped:   $(awk "BEGIN { printf \"%.1f\", $ZIP_BYTES / 1048576 }") MB (limit 50 MB for direct upload)"
echo "    unzipped: $(awk "BEGIN { printf \"%.1f\", $UNZIPPED_KB / 1024 }") MB (Lambda limit 250 MB)"
