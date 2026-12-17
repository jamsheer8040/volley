#!/usr/bin/env bash
# Creates a staff account on the server. Run it as root:
#   bash /srv/finser/app/deploy/create-admin.sh
# The password is not shown while you type it.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run this as root.'; exit 1; }

read -rp 'Email: ' email
read -rp 'Role (SUPER_ADMIN, ADMIN, ISSUER or SCANNER) [SUPER_ADMIN]: ' role
role=$(echo "${role:-SUPER_ADMIN}" | tr '[:lower:] -' '[:upper:]__')
[[ $role =~ ^(SUPER_ADMIN|ADMIN|ISSUER|SCANNER)$ ]] || { echo "Unknown role: $role. Run it again and press Enter for SUPER_ADMIN."; exit 1; }
read -rsp 'Password (at least 12 characters): ' password; echo
read -rsp 'Type the password again: ' again; echo
[[ $password == "$again" ]] || { echo 'The passwords do not match.'; exit 1; }

printf '%s' "$password" | EMAIL="$email" ROLE="$role" runuser -u finser -- \
  bash -c 'cd /srv/finser/app && npm run --silent staff:create -- "$EMAIL" "$ROLE"'
