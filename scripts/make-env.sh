#!/usr/bin/env bash
# Creates .env with random passwords and a random 256-bit JWT secret.
# Refuses to overwrite an existing .env (that would lock you out of
# the existing database volumes).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -f .env ]; then
  echo ".env already exists - leaving it alone."
  echo "To start over: docker compose down -v && rm .env && $0"
  exit 0
fi

rand() { openssl rand -hex "$1"; }
ADMIN_PASSWORD="Admin-$(rand 6)"

sed \
  -e "s/^MYSQL_ROOT_PASSWORD=.*/MYSQL_ROOT_PASSWORD=$(rand 16)/" \
  -e "s/^MYSQL_PASSWORD=.*/MYSQL_PASSWORD=$(rand 16)/" \
  -e "s/^MONGO_PASSWORD=.*/MONGO_PASSWORD=$(rand 16)/" \
  -e "s/^JWT_SECRET=.*/JWT_SECRET=$(rand 32)/" \
  -e "s/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=${ADMIN_PASSWORD}/" \
  .env.example > .env
chmod 600 .env

echo "Created .env with random secrets."
echo "Admin login:  $(grep '^ADMIN_EMAIL=' .env | cut -d= -f2)  /  ${ADMIN_PASSWORD}"
echo "(also saved in .env)"
