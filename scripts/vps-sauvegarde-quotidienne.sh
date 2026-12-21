#!/usr/bin/env bash
# Installe une sauvegarde chiffrée chaque nuit à 3 h 30 (heure du serveur).
# À lancer une fois sur le VPS, en root :  bash scripts/vps-sauvegarde-quotidienne.sh
# Il faut d'abord ajouter BACKUP_PASSPHRASE=... (au moins 16 caractères) dans /opt/disso/.env
# et garder cette phrase AILLEURS que sur le serveur (gestionnaire de mots de passe).
set -euo pipefail

ROOT="${DISSO_ROOT:-/opt/disso}"
NODE="$(command -v node)"

if ! grep -q '^BACKUP_PASSPHRASE=.\{16,\}' "${ROOT}/.env"; then
  echo "Ajoute d'abord BACKUP_PASSPHRASE (16 caractères ou plus) dans ${ROOT}/.env" >&2
  exit 1
fi

cat > /etc/systemd/system/disso-sauvegarde.service <<EOF
[Unit]
Description=Sauvegarde chiffrée de Disso
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=${ROOT}
ExecStart=${NODE} ${ROOT}/scripts/sauvegarde.js --local /var/backups/disso
EOF

cat > /etc/systemd/system/disso-sauvegarde.timer <<'EOF'
[Unit]
Description=Sauvegarde chiffrée de Disso chaque nuit

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true

[Install]
WantedBy=timers.target
EOF

mkdir -p /var/backups/disso
chmod 700 /var/backups/disso
systemctl daemon-reload
systemctl enable --now disso-sauvegarde.timer
systemctl start disso-sauvegarde.service
journalctl -u disso-sauvegarde.service -n 5 --no-pager
echo "Sauvegarde quotidienne installée."
