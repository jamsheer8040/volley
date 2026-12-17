#!/usr/bin/env bash
# Sets up a new DigitalOcean Ubuntu 26.04 server for Finser App. Run it as root:
#   bash setup-server.sh tickets.example.in
# Running it again is safe. It keeps the database, settings and secret key it made the first
# time, and only changes the website address when you give a new one.
set -euo pipefail

domain="${1:-}"
repository="${2:-https://github.com/jamsheer8040/volley.git}"
user=finser
home=/srv/finser
app=$home/app
settings=$app/.env.local

[[ $EUID -eq 0 ]] || { echo 'Run this as root.'; exit 1; }
[[ $domain =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$ ]] || { echo 'Usage: bash setup-server.sh your-domain.in'; exit 1; }
. /etc/os-release
[[ $VERSION_ID == 26.04 ]] || echo "Warning: this was written for Ubuntu 26.04, and this server runs $PRETTY_NAME."
step() { echo; echo "== $1"; }

step 'Installing system updates and programs'
export DEBIAN_FRONTEND=noninteractive
# A new server updates itself in the first minutes, so wait for that instead of failing.
apt_get() { apt-get -o DPkg::Lock::Timeout=900 "$@"; }
apt_get update
apt_get -y upgrade
apt_get install -y ca-certificates curl gnupg git openssl ufw mysql-server unattended-upgrades
timedatectl set-timezone Asia/Kolkata 2>/dev/null || ln -sf /usr/share/zoneinfo/Asia/Kolkata /etc/localtime

if ! node --version 2>/dev/null | grep -q '^v24\.'; then
  step 'Installing Node.js 24'
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt_get install -y nodejs
fi

if ! command -v caddy >/dev/null; then
  step 'Installing Caddy, which gives the site its secure https address'
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt_get update
  apt_get install -y caddy
fi

# The build needs more memory than the app itself. Extra swap keeps it from failing.
if [[ ! -f /swapfile ]] && [[ $(free -m | awk '/^Swap:/ {print $2}') -lt 1024 ]]; then
  step 'Adding 2 GB of swap'
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

step 'Opening only the ports for remote login and the website'
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

step 'Getting the app'
id $user >/dev/null 2>&1 || useradd --system --create-home --home-dir $home --shell /usr/sbin/nologin $user
[[ -d $app/.git ]] || runuser -u $user -- git -C $home clone "$repository" $app

if [[ ! -f $settings ]]; then
  step 'Creating the database and the settings file'
  password=$(openssl rand -hex 24)
  mysql <<SQL
CREATE DATABASE IF NOT EXISTS courtside;
CREATE USER IF NOT EXISTS 'courtside'@'localhost' IDENTIFIED BY '$password';
ALTER USER 'courtside'@'localhost' IDENTIFIED BY '$password';
GRANT ALL PRIVILEGES ON courtside.* TO 'courtside'@'localhost';
SQL
  cat > $settings <<SETTINGS
DATABASE_URL=mysql://courtside:$password@127.0.0.1:3306/courtside?allowPublicKeyRetrieval=true
APP_ORIGIN=https://$domain
# Never change or lose this. Every booking link and ticket QR code depends on it.
APP_SECRET=$(openssl rand -hex 32)
CHECKOUT_HOLDS_ENABLED=true
TEST_PAYMENTS_ENABLED=false
# Fill these in after Razorpay approves the account, then run: systemctl restart finser
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
SETTINGS
else
  sed -i "s|^APP_ORIGIN=.*|APP_ORIGIN=https://$domain|" $settings
fi
chown $user:$user $settings
chmod 600 $settings

step 'Installing the backup and website services'
install -d -m 700 /var/backups/finser
cat > /usr/local/bin/finser-backup <<'BACKUP'
#!/usr/bin/env bash
# Copies the whole database. Keeps 7 days of copies on this server.
set -euo pipefail
file=/var/backups/finser/courtside-$(date +%Y-%m-%d-%H%M).sql.gz
mysqldump --single-transaction --routines --triggers courtside | gzip > "$file.part"
mv "$file.part" "$file"
find /var/backups/finser -name 'courtside-*.sql.gz' -mtime +7 -delete
BACKUP
chmod 700 /usr/local/bin/finser-backup

cat > /etc/systemd/system/finser.service <<UNIT
[Unit]
Description=Finser App website
After=network.target mysql.service
Requires=mysql.service

[Service]
User=$user
WorkingDirectory=$app
Environment=NODE_ENV=production
ExecStart=/usr/bin/node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3000
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/finser-payments.service <<UNIT
[Unit]
Description=Finser App: ask Razorpay about payments whose notice never arrived

[Service]
Type=oneshot
User=$user
WorkingDirectory=$app
ExecStart=/usr/bin/npm run --silent payments:reconcile
UNIT
cat > /etc/systemd/system/finser-payments.timer <<'UNIT'
[Unit]
Description=Check unpaid bookings with Razorpay every 10 minutes

[Timer]
OnBootSec=5min
OnUnitActiveSec=10min

[Install]
WantedBy=timers.target
UNIT

cat > /etc/systemd/system/finser-backup.service <<'UNIT'
[Unit]
Description=Finser App: copy the database
After=mysql.service

[Service]
Type=oneshot
ExecStart=/usr/local/bin/finser-backup
UNIT
cat > /etc/systemd/system/finser-backup.timer <<'UNIT'
[Unit]
Description=Copy the database every 15 minutes

[Timer]
OnCalendar=*:0/15
Persistent=true

[Install]
WantedBy=timers.target
UNIT

# Caddy sets X-Forwarded-For to the visitor's own address, which the booking limits rely on.
cat > /etc/caddy/Caddyfile <<CADDY
$domain {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000
}
CADDY
# A main domain such as example.in also answers on www.example.in and sends visitors to the main address.
if [[ $domain =~ ^[^.]+\.[^.]+$ ]]; then
  printf '\nwww.%s {\n\tredir https://%s{uri} permanent\n}\n' "$domain" "$domain" >> /etc/caddy/Caddyfile
fi

step 'Building the app (takes a few minutes)'
runuser -u $user -- bash -c "cd $app && npm ci --no-audit --no-fund && npm run db:migrate && npm run build"

step 'Starting everything'
systemctl daemon-reload
systemctl enable --now finser finser-payments.timer finser-backup.timer
systemctl restart finser
systemctl reload caddy || systemctl restart caddy

for attempt in $(seq 1 30); do
  curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1 && break
  sleep 2
done
if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
  echo; echo "Done. Open https://$domain (the secure address can take a minute the first time)."
  echo 'Next: create your super admin account with  bash /srv/finser/app/deploy/create-admin.sh'
else
  echo; echo 'The app did not start. See what went wrong with:  journalctl -u finser -n 50'
  exit 1
fi
