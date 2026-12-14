#!/bin/bash
set -euo pipefail

if [ ! -f dist/current.txt ]; then
    echo "run the build first (gen\config.py, option 1)"
    exit 1
fi

uid=$(ls dist/d | head -n1)

WEBROOT=/var/www/vkbvsdfjl/html
rm -rf $WEBROOT/d/*
mkdir -p $WEBROOT/d/$uid
cp dist/d/$uid/index.html $WEBROOT/d/$uid/index.html
cp dist/u/updater.b64 $WEBROOT/u/updater.b64
chown -R www-data:www-data $WEBROOT

cat dist/current.txt
