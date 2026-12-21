# Disso (prototype)

Parle à un inconnu, sans être jugé. Web app PWA : texte + vocaux, anonyme.

## Lancer en local

```powershell
npm install
copy .env.example .env
npm start
```

Sans `SUPABASE_URL`, les comptes restent en mémoire et disparaissent à l'arrêt. Le code SMS s'affiche dans la console (`SMS_PROVIDER=console`). Ce mode est refusé si `NODE_ENV=production`.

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
- **Anti-coordonnées** (`public/filter.js`) : numéros (dont +221), emails, liens, @pseudos, réseaux sociaux (même écrits « s n a p »), « sama nimero »… Le filtre tourne dans le navigateur et sur le serveur.
- **Effacement** : après 10 min sans message, la discussion est supprimée des deux côtés. Elle est aussi supprimée dès qu'elle se termine. Le serveur relaie les messages et ne les écrit jamais.
- **Notes des écouteurs** : la personne qui a parlé note de 1 à 5 étoiles et peut cocher « Je me suis senti·e jugé·e ». L'écouteur est exclu au bout de 3 « jugé·e », ou si sa moyenne est sous 2,5 après 5 notes. Seule donnée gardée : `data/listeners.json`, liée au compte (pas au numéro).

## Compte par numéro de téléphone

À la première visite, on entre son numéro (Sénégal : 70, 71, 75, 76, 77, 78 ; ou un numéro étranger complet avec +), puis le code reçu par SMS.
Le serveur ne garde pas le numéro en clair, seulement une empreinte HMAC. La clé est `PHONE_HMAC_KEY` (en production) ou `data/secret.key` (en local).
**Sans cette clé, les comptes existants ne sont plus reconnus.** Les sessions durent 30 jours. On peut se déconnecter ou supprimer son compte depuis l'accueil.

## Supabase

1. Crée un projet sur [supabase.com](https://supabase.com).
2. Dans le SQL Editor, exécute `supabase/schema.sql`, puis `supabase/002_admin.sql` puis `supabase/003_moderation_attente.sql` puis `supabase/004_signalements_journal.sql`, `supabase/005_sans_numero.sql`, `supabase/006_cles_acces.sql` et `supabase/007_formation_notifications.sql` (statistiques, suspension, attente, signalements, journal, code Disso, clés d'accès, formation et notifications).
3. Renseigne `.env` : `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (clé secrète, jamais dans le navigateur), `PHONE_HMAC_KEY`, `ADMIN_PASSWORD`.
4. Pour reprendre les fichiers déjà là : `npm run migrate`.

Les messages et les vocaux ne sont pas dans Supabase. Le matching tient dans un seul processus : un seul serveur à la fois.

## Déployer

Le serveur doit rester allumé et accepter les WebSockets. Un push sur `main` déploie sur le VPS : GitHub Actions se connecte en SSH et lance `scripts/deploy-vps.sh` (npm ci, redémarrage de `disso`, contrôle de santé). Le `.env` de production reste sur le serveur, dans `/opt/disso`, et n'est pas écrasé. Les secrets du dépôt sont `VPS_HOST`, `VPS_USER` et `VPS_SSH_PRIVATE_KEY`. Vercel et Netlify ne conviennent pas : la mise en relation tient dans un seul processus.

`SMS_PROVIDER=none` est un mode temporaire : le numéro suffit pour entrer, sans code. Il sert à ouvrir l'app en attendant la validation de l'API SMS ; n'importe qui peut alors utiliser le numéro d'un autre. `SMS_PROVIDER` vaut sinon `orange` (conseillé au Sénégal, environ 10 à 20 FCFA par SMS : `ORANGE_CLIENT_ID`, `ORANGE_CLIENT_SECRET`, et `ORANGE_SENDER_NAME` une fois le nom validé par Orange), `twilio` ou `http` (POST JSON `{ "to", "body" }` vers `SMS_HTTP_URL`). Le mode console est refusé en production. Remplace la phrase de contact dans `public/confidentialite.html` avant l'ouverture. Déclare l'application à la CDP.

## Administration

Ouvre http://localhost:3000/admin.
Le mot de passe est dans `data/admin-password.txt` (créé au premier lancement), ou celui de la variable `ADMIN_PASSWORD` si tu la définis.

- **Tableau de bord** : personnes connectées, discussions en cours, files d'attente, activité du jour, 14 derniers jours, heures d'affluence, durée moyenne, tentatives de partage de contact bloquées. Rien que des compteurs : aucun message n'est gardé.
- **Pseudos** : ajouter (un par ligne ou séparés par des virgules) ou supprimer. Tu peux aussi modifier `pseudos.json` à la main : le serveur le relit tout seul.
- **Écouteurs** : notes, écouteurs exclus, et « Réintégrer » pour effacer les notes d'un écouteur.

## Données, base de données et abonnements

Ce qui est gardé (et ce qui ne l'est jamais), le passage des fichiers JSON à SQLite puis PostgreSQL, les abonnements Wave / Orange Money, les sauvegardes et l'hébergement : voir [docs/donnees-et-abonnements.md](docs/donnees-et-abonnements.md).

## Limites connues

- Un écouteur exclu peut revenir avec un autre numéro, si ce numéro reçoit bien le SMS.
- Une capture d'écran ou un enregistrement par un autre téléphone ne peut pas être bloqué depuis une web app.
- Le filtre ne peut pas entendre un numéro dicté dans un vocal.
- Les vocaux enregistrés sur iPhone (mp4) se lisent partout. Ceux enregistrés sur Android (webm) peuvent ne pas se lire sur de vieux iPhone.
- Le micro et l'installation PWA demandent du **HTTPS** en dehors de `localhost`. Pour tester sur un téléphone, il faut déployer l'app ou passer par un tunnel HTTPS.
