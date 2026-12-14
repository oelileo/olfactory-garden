#!/bin/sh
# Run after changing app.js, styles.css or config.js, before pushing.
# Stamps a new version so phones fetch the new files and installed apps reload themselves.
set -e
cd "$(dirname "$0")"
V=$(date +%Y%m%d%H%M)
sed -i '' -E "s#\?v=[0-9]+#?v=$V#g; s#APP_VERSION='[0-9]*'#APP_VERSION='$V'#" index.html
printf '{"v":"%s"}\n' "$V" > version.json
echo "version $V"
