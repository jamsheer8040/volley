#!/usr/bin/env bash
# Puts the latest version from GitHub on the server. Run it as root:
#   bash /srv/finser/app/deploy/update.sh
# The site is offline for about 2 minutes, so never run it during gate hours or a busy sale.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run this as root.'; exit 1; }
app=/srv/finser/app

echo '== Copying the database first'
/usr/local/bin/finser-backup
echo '== Getting the latest version'
runuser -u finser -- git -C $app pull --ff-only
echo '== Building (the site is offline until this finishes)'
systemctl stop finser
if runuser -u finser -- bash -c "cd $app && npm ci --no-audit --no-fund && npm run db:migrate && npm run build"; then
  systemctl start finser
  echo 'Done.'
else
  echo 'The update failed. Starting the site again; see the messages above.'
  systemctl start finser
  exit 1
fi
