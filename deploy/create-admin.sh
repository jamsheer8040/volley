#!/usr/bin/env bash
# Creates a staff account on the server. Run it as root:
#   bash /srv/finser/app/deploy/create-admin.sh
# The password is not shown while you type it.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run this as root.'; exit 1; }

read -rp 'Email: ' email
read -rp 'Role (SUPER_ADMIN, ADMIN, ISSUER or SCANNER) [SUPER_ADMIN]: ' role
role=${role:-SUPER_ADMIN}
read -rsp 'Password (at least 12 characters): ' password; echo
read -rsp 'Type the password again: ' again; echo
[[ $password == "$again" ]] || { echo 'The passwords do not match.'; exit 1; }

printf '%s' "$password" | EMAIL="$email" ROLE="$role" runuser -u finser -- \
  bash -c 'cd /srv/finser/app && npm run --silent staff:create -- "$EMAIL" "$ROLE"'
