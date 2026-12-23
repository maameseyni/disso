# Disso (prototype)

Parle à un inconnu, sans être jugé. Web app PWA : texte + vocaux, anonyme.

## Lancer en local

```powershell
npm install
copy .env.example .env
npm start
```

Sans `SUPABASE_URL`, les comptes restent en mémoire et disparaissent à l'arrêt. Ce mode est refusé si `NODE_ENV=production`.

Puis ouvre http://localhost:3000. Pour tester seul, ouvre deux fenêtres : l'une « Je veux écouter », l'autre « J'ai besoin de parler ».

Pour tester l'effacement automatique sans attendre 10 minutes :

```powershell
$env:INACTIVITY_MS = '20000'; npm start
```

## Ce qui est en place

- **Deux rôles** : « J'ai besoin de parler » est toujours relié à quelqu'un qui « veut écouter ».
- **Pseudos** : la liste est dans `pseudos.json` (`"noms": ["Nom 1", "Nom 2", …]`). Chacun reçoit un nom au hasard à chaque discussion, jamais le même que l'autre. Tant que la liste a moins de 2 noms, tout le monde s'appelle « Inconnu·e ». Le serveur relit le fichier tout seul, sans redémarrage.
- **Charte** : « On ne juge pas. On ne demande pas qui tu es. »
- **Changeur de voix** (`public/pitch-worklet.js`) : voix grave par défaut, ou aiguë. On peut choisir sa vraie voix, avec un avertissement. La voix est transformée *pendant* l'enregistrement : la vraie voix n'est jamais enregistrée.
- **Vocaux** : 60 s au maximum, réécoute possible avant l'envoi, **une seule écoute** chez l'autre puis effacement. L'envoyeur voit « écouté ». Environ 360 Ko par minute (Opus 48 kb/s), donc léger en 3G.
- **Anti-coordonnées** (`public/filter.js`) : numéros (dont +221, écrits en lettres en français, en wolof ou en anglais, ou coupés sur plusieurs messages), emails (même « gmail moussa »), liens (même « t.me/… » ou « moussa point com »), @pseudos, réseaux sociaux (même écrits « s n a p »), « sama nimero »… Le filtre tourne dans le navigateur et sur le serveur.
- **Effacement** : après 10 min sans message, la discussion est supprimée des deux côtés. Elle est aussi supprimée dès qu'elle se termine. Le serveur relaie les messages et ne les écrit jamais.
- **Notes des écouteurs** : la personne qui a parlé note de 1 à 5 étoiles et peut cocher « Je me suis senti·e jugé·e ». L'écouteur est exclu à partir de 3 « jugé·e » s'ils font au moins 15 % de ses notes, ou si sa moyenne est sous 2,5 après 5 notes. Les notes sont liées au compte anonyme.

## Compte anonyme

On crée un compte d'un geste : Disso donne un code `DISSO-XXXX-XXXX`, seul moyen de retrouver son compte. On peut aussi le protéger par le verrouillage du téléphone (clé d'accès). Ni numéro, ni nom, ni email.
Le serveur ne garde qu'une empreinte HMAC du code. La clé est `PHONE_HMAC_KEY` (nom historique ; en production) ou `data/secret.key` (en local).
**Sans cette clé, les comptes existants ne sont plus reconnus** : voir « Sauvegardes ». Les sessions durent 30 jours.

## Supabase

1. Crée un projet sur [supabase.com](https://supabase.com).
2. Dans le SQL Editor, exécute `supabase/schema.sql`, puis `supabase/002_admin.sql` puis `supabase/003_moderation_attente.sql` puis `supabase/004_signalements_journal.sql`, `supabase/005_sans_numero.sql`, `supabase/006_cles_acces.sql`, `supabase/007_formation_notifications.sql` et `supabase/008_menage_sms.sql` (statistiques, suspension, attente, signalements, journal, code Disso, clés d'accès, formation et notifications, retrait des tables SMS).
3. Renseigne `.env` : `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (clé secrète, jamais dans le navigateur), `PHONE_HMAC_KEY`, `ADMIN_PASSWORD`.

Les messages et les vocaux ne sont pas dans Supabase. Le matching tient dans un seul processus : un seul serveur à la fois.

## Déployer

Le serveur doit rester allumé et accepter les WebSockets. Un push sur `main` déploie sur le VPS : GitHub Actions lance d'abord les tests (`npm test`) ; s'ils passent, il se connecte en SSH et lance `scripts/deploy-vps.sh` (npm ci, tests, redémarrage de `disso`, contrôle de santé). Si un test échoue, la version en ligne reste en place.

**Sans couper les discussions** : avant de redémarrer, le script passe le serveur en maintenance. Plus personne n'entre dans une nouvelle discussion (« Disso se met à jour, réessaie dans quelques minutes »), celles en cours continuent, et le redémarrage attend qu'elles soient finies (15 minutes au plus, réglable avec `DRAIN_MAX_MIN`). `DEPLOY_NOW=1` redémarre tout de suite. Le `.env` de production reste sur le serveur, dans `/opt/disso`, et n'est pas écrasé. Les secrets du dépôt sont `VPS_HOST`, `VPS_USER` et `VPS_SSH_PRIVATE_KEY`. Vercel et Netlify ne conviennent pas : la mise en relation tient dans un seul processus.

Remplace la phrase de contact dans `public/confidentialite.html` avant l'ouverture. Déclare l'application à la CDP.

## Sauvegardes

`.env` et `data/` (clé des codes, clés des notifications, mot de passe admin) ne sont pas sur GitHub : sans eux, plus aucun compte n'est reconnu. Ils sont sauvegardés **chiffrés** chaque nuit :

1. Ajoute `BACKUP_PASSPHRASE=` (16 caractères ou plus) dans `/opt/disso/.env`, et garde cette phrase **ailleurs** (gestionnaire de mots de passe) : sans elle, les sauvegardes sont illisibles.
2. Une seule fois, sur le serveur : `bash scripts/vps-sauvegarde-quotidienne.sh`.

Chaque nuit à 3 h 30, une copie chiffrée (AES-256) part dans le seau privé `sauvegardes` de Supabase et une autre reste dans `/var/backups/disso` ; les 14 dernières sont gardées. Pour restaurer : `BACKUP_PASSPHRASE=… node scripts/restaurer-sauvegarde.js` écrit les fichiers dans `./restauration/`, sans rien écraser.

## Administration

Ouvre http://localhost:3000/admin.
Le mot de passe est dans `data/admin-password.txt` (créé au premier lancement), ou celui de la variable `ADMIN_PASSWORD` si tu la définis.

- **Tableau de bord** : personnes connectées, discussions en cours, files d'attente, activité du jour, 14 derniers jours, heures d'affluence, durée moyenne, tentatives de partage de contact bloquées. Rien que des compteurs : aucun message n'est gardé.
- **Pseudos** : ajouter (un par ligne ou séparés par des virgules) ou supprimer. Tu peux aussi modifier `pseudos.json` à la main : le serveur le relit tout seul.
- **Écouteurs** : notes, écouteurs exclus, et « Réintégrer » pour effacer les notes d'un écouteur.
- **Erreurs de l'app** (vue d'ensemble) : les plantages chez les gens et sur le serveur, regroupés, avec le navigateur, sans rien sur la personne. Remis à zéro à chaque mise en ligne.

## Données, base de données et abonnements

Ce qui est gardé (et ce qui ne l'est jamais), le passage des fichiers JSON à SQLite puis PostgreSQL, les abonnements Wave / Orange Money, les sauvegardes et l'hébergement : voir [docs/donnees-et-abonnements.md](docs/donnees-et-abonnements.md).

## Limites connues

- Un écouteur exclu peut créer un autre compte. La formation, les notes et les signalements limitent les dégâts.
- Une capture d'écran ou un enregistrement par un autre téléphone ne peut pas être bloqué depuis une web app.
- Le filtre ne peut pas entendre un numéro dicté dans un vocal.
- Les vocaux enregistrés sur iPhone (mp4) se lisent partout. Ceux enregistrés sur Android (webm) peuvent ne pas se lire sur de vieux iPhone.
- Le micro et l'installation PWA demandent du **HTTPS** en dehors de `localhost`. Pour tester sur un téléphone, il faut déployer l'app ou passer par un tunnel HTTPS.
