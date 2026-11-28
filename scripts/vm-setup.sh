#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════
# One-shot setup for a fresh Ubuntu Server 22.04/24.04 VM (Lab 1.1).
# Installs Docker Engine + Compose from Docker's official repository,
# gets the CloudShelf code, creates .env and starts the stack.
#
#   curl -fsSL <raw github url>/scripts/vm-setup.sh | bash -s -- <repo-url>
#   or, from inside a copy of the repo:   ./scripts/vm-setup.sh
# ════════════════════════════════════════════════════════════════
set -euo pipefail

REPO_URL="${1:-}"
APP_DIR="${APP_DIR:-$HOME/cloudshelf}"

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$1"; }

say "1/5 Installing Docker Engine (official repository)"
# Check for the Linux engine itself, not just any "docker" on the PATH
# (on WSL the PATH can contain the Windows docker.exe).
if [ ! -x /usr/bin/docker ] || ! /usr/bin/docker compose version >/dev/null 2>&1; then
  sudo apt-get update -y
  sudo apt-get install -y ca-certificates curl git python3 openssl
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  sudo usermod -aG docker "$USER"
else
  echo "Docker already installed: $(/usr/bin/docker --version)"
fi

# Until the next login the new docker group is not active, so use sudo for now
DOCKER="/usr/bin/docker"
/usr/bin/docker info >/dev/null 2>&1 || DOCKER="sudo /usr/bin/docker"

say "2/5 Getting the code"
if [ -f docker-compose.yml ] && [ -d services ]; then
  APP_DIR="$(pwd)"
elif [ -n "$REPO_URL" ]; then
  [ -d "$APP_DIR/.git" ] || git clone "$REPO_URL" "$APP_DIR"
  cd "$APP_DIR" && git pull --ff-only
else
  echo "Run this from the repo folder, or pass the GitHub URL: $0 https://github.com/<you>/cloudshelf.git"
  exit 1
fi
cd "$APP_DIR"
chmod +x scripts/*.sh

say "3/5 Creating .env with random secrets"
./scripts/make-env.sh

say "4/5 Building and starting the 7 containers (first run takes a few minutes)"
$DOCKER compose up -d --build --wait --wait-timeout 300
$DOCKER compose ps

say "5/5 Running the smoke test"
./scripts/smoke-test.sh

IP="$(hostname -I | tr ' ' '\n' | grep -E '^192\.168\.56\.' | head -1 || true)"
say "Done"
echo "On this VM:        http://localhost:8000"
[ -n "$IP" ] && echo "From Windows host: http://$IP:8000   (Host-only adapter)"
echo "Admin login is in $APP_DIR/.env (ADMIN_EMAIL / ADMIN_PASSWORD)."
echo "Log out and back in once so you can run docker without sudo."
