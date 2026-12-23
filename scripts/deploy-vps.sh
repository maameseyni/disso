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

# Si une étape échoue avant le redémarrage, on remet les fichiers d'avant : sinon les nouvelles pages
# parleraient à un ancien serveur.
PREV_COMMIT="${PREV_COMMIT:-$(git rev-parse HEAD)}"
revenir() {
  echo "deploy-vps: ÉCHEC, retour à ${PREV_COMMIT}" >&2
  git reset --hard "${PREV_COMMIT}" || true
  npm ci --omit=dev || true
}
trap revenir ERR

echo "deploy-vps: fetch origin/${BRANCH}…"
git fetch origin "${BRANCH}"
git checkout "${BRANCH}"
git reset --hard "origin/${BRANCH}"

echo "deploy-vps: npm ci…"
npm ci --omit=dev

echo "deploy-vps: tests…"
# Si un test échoue sur le serveur, on s'arrête ici : la version en ligne reste en place.
npm test

# Phrase des sauvegardes : créée ici une seule fois si elle manque. Elle n'est jamais affichée
# dans le journal : l'admin la montre une seule fois, pour la garder ailleurs que sur le serveur.
if ! grep -q '^BACKUP_PASSPHRASE=.\{16,\}' .env; then
  echo "deploy-vps: création de la phrase des sauvegardes…"
  [ -n "$(tail -c1 .env)" ] && echo >> .env
  echo "BACKUP_PASSPHRASE=$(node -e "process.stdout.write(require('crypto').randomBytes(24).toString('base64url'))")" >> .env
  chmod 600 .env
fi

PORT="$(awk -F= '/^PORT=/{print $2}' .env | tr -d '[:space:]')"
PORT="${PORT:-3010}"

# Ne pas couper les confidences en cours : plus de nouvelles discussions,
# puis on attend que celles en cours se terminent (au plus DRAIN_MAX_MIN minutes).
DRAIN_MAX_MIN="${DRAIN_MAX_MIN:-15}"
# Seul un serveur qui connaît la maintenance (sa santé indique « draining ») reçoit le signal :
# un ancien serveur s'arrêterait net.
HEALTH="$(curl -fsS "http://127.0.0.1:${PORT}/api/health" || true)"
if [ "${DEPLOY_NOW:-0}" != "1" ] && systemctl is-active --quiet disso && printf "%s" "$HEALTH" | grep -q '"draining"'; then
  echo "deploy-vps: plus de nouvelles discussions, on laisse finir celles en cours…"
  systemctl kill -s SIGUSR2 disso || true
  end=$(( $(date +%s) + DRAIN_MAX_MIN * 60 ))
  while [ "$(date +%s)" -lt "$end" ]; do
    rooms="$(curl -fsS "http://127.0.0.1:${PORT}/api/health" | sed -n 's/.*"rooms":\([0-9]*\).*/\1/p' || true)"
    if [ "${rooms:-0}" = "0" ]; then
      echo "deploy-vps: aucune discussion en cours."
      break
    fi
    echo "deploy-vps: ${rooms} discussion(s) en cours, on attend…"
    sleep 15
  done
fi

trap - ERR
echo "deploy-vps: redémarrage…"
systemctl restart disso
sleep 2
systemctl is-active --quiet disso

curl -fsS "http://127.0.0.1:${PORT}/api/health"
echo

# Sauvegarde de nuit : installée toute seule dès que BACKUP_PASSPHRASE est dans .env.
if grep -q '^BACKUP_PASSPHRASE=.\{16,\}' .env; then
  if ! systemctl is-enabled --quiet disso-sauvegarde.timer 2>/dev/null; then
    echo "deploy-vps: installation de la sauvegarde de nuit…"
    bash scripts/vps-sauvegarde-quotidienne.sh || echo "deploy-vps: la sauvegarde n'a pas pu s'installer (voir ci-dessus)." >&2
  fi
fi
echo "deploy-vps: OK commit $(git rev-parse --short HEAD)"
