#!/usr/bin/env bash
# Déploiement sur le VPS après git fetch (GitHub Actions ou manuel).
# Le fichier .env reste sur le serveur : il n'est pas dans git.
set -euo pipefail

export PATH="/usr/local/bin:${PATH}"

ROOT="${DISSO_ROOT:-/opt/disso}"
BRANCH="${DEPLOY_BRANCH:-main}"

cd "${ROOT}"

if [ ! -d .git ]; then
  echo "deploy-vps: pas un dépôt git : ${ROOT}" >&2
  exit 1
fi

if [ ! -f .env ]; then
  echo "deploy-vps: .env introuvable. Il reste uniquement sur le serveur." >&2
  exit 1
fi

echo "deploy-vps: fetch origin/${BRANCH}…"
git fetch origin "${BRANCH}"
git checkout "${BRANCH}"
git reset --hard "origin/${BRANCH}"

echo "deploy-vps: npm ci…"
npm ci --omit=dev

echo "deploy-vps: redémarrage…"
systemctl restart disso
sleep 2
systemctl is-active --quiet disso

PORT="$(awk -F= '/^PORT=/{print $2}' .env | tr -d '[:space:]')"
PORT="${PORT:-3010}"
curl -fsS "http://127.0.0.1:${PORT}/api/health"
echo
echo "deploy-vps: OK commit $(git rev-parse --short HEAD)"
