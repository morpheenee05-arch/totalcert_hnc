#!/bin/bash
set -euo pipefail

DOMAIN=vkbvsdfjl.com
WEBROOT=/var/www/vkbvsdfjl/html

apt update
apt install -y nginx

mkdir -p $WEBROOT/d
mkdir -p $WEBROOT/u

rm -f /etc/nginx/sites-enabled/default
cp nginx/vkbvsdfjl.com.conf /etc/nginx/sites-available/vkbvsdfjl.com
ln -sf /etc/nginx/sites-available/vkbvsdfjl.com /etc/nginx/sites-enabled/vkbvsdfjl.com

nginx -t
systemctl enable --now nginx
systemctl reload nginx

adduser --system --no-create-home --group wwwpayload 2>/dev/null || true
chown -R www-data:www-data $WEBROOT
chmod -R 755 /var/www/vkbvsdfjl

echo
echo "webroot : $WEBROOT"
echo "config  : /etc/nginx/sites-available/vkbvsdfjl.com"
echo "http://$DOMAIN ready — point the A record here, then run certbot:"
echo "  apt install -y certbot python3-certbot-nginx"
echo "  certbot --nginx -d $DOMAIN"
