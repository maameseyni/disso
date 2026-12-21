# Données, base de données et abonnements

Ce document explique où vont les données de Disso, comment on passera des fichiers JSON à une vraie base de données, et comment fonctionneront les abonnements payants (Wave, Orange Money).

La règle qui guide tout le reste : **on garde le moins possible, et rien qui permette de savoir qui a dit quoi.**

Les comptes, sessions, notes, statistiques, pseudos et codes SMS sont dans Supabase (`supabase/schema.sql`). Il n'y a toujours aucune table de messages. Le dossier `data/` ne sert plus qu'en développement, pour la clé locale et le mot de passe d'admin. Les abonnements Wave / Orange Money ne sont pas encore branchés.

---

## 1. Ce que l'app garde aujourd'hui

### Sur le serveur (dossier `data/`)

| Fichier | Contenu | Remarque |
|---|---|---|
| `users.json` | Les comptes : un identifiant, l'**empreinte** du numéro, la date de création, la dernière visite. Et les sessions (empreinte du jeton de connexion → compte). | Le numéro n'est **jamais** écrit en clair. |
| `listeners.json` | Pour chaque écouteur : nombre de notes, somme des notes, nombre de signalements « jugé·e ». | Sert à exclure ceux qui jugent. |
| `stats.json` | Les compteurs du tableau de bord : discussions, messages, vocaux, blocages, nouveaux comptes, par jour et par heure. | Des nombres seulement, aucun contenu. |
| `secret.key` | La clé qui fabrique les empreintes des numéros. | **Le fichier le plus précieux.** Perdu = plus personne ne retrouve son compte. |
| `admin-password.txt` | Le mot de passe de `/admin`, s'il n'est pas donné par `ADMIN_PASSWORD`. | |

La liste des pseudos est dans `pseudos.json`, à la racine du projet.

### Ce qui n'est jamais gardé

- **Les messages et les vocaux.** Le serveur les transmet d'une personne à l'autre, en mémoire, et les oublie aussitôt. Ils n'existent que sur les deux téléphones, et sont effacés à la fin de la discussion ou après 10 minutes sans message.
- **Qui a parlé avec qui.** Aucune trace des discussions n'est écrite, seulement le fait qu'une discussion a eu lieu (pour les statistiques).

### Dans le navigateur de chaque personne

Le jeton de connexion, le thème (clair ou sombre), le pays choisi pour le numéro et les emojis récents.

### L'empreinte du numéro, en clair

Quand quelqu'un se connecte avec `+221 77 123 45 67`, le serveur calcule :

```
empreinte = HMAC-SHA256(clé secrète, "+221771234567")
```

C'est un code de 64 caractères. Le même numéro donne toujours la même empreinte, ce qui permet de retrouver le compte. Mais on ne peut pas retrouver le numéro à partir de l'empreinte sans la clé secrète. Si quelqu'un vole `users.json` seul, il ne peut pas lire les numéros.

---

## 2. Passer à une vraie base de données

Les fichiers JSON suffisent pour tester et lancer avec peu d'utilisateurs. Ils deviennent un problème quand :

- il y a des milliers de comptes (tout est relu et réécrit en entier) ;
- on veut faire tourner plusieurs serveurs en même temps ;
- on ajoute des paiements, qui demandent de ne **jamais** perdre une écriture.

### Le plan, en deux étapes

1. **SQLite d'abord.** Une base dans un seul fichier (`data/disso.db`), sur le même serveur. Pas de service à installer, très rapide, et elle garantit que chaque écriture est complète ou n'a pas lieu. Elle tiendra largement les premiers milliers d'utilisateurs.
2. **PostgreSQL ensuite**, le jour où on aura besoin de plusieurs serveurs ou d'une base hébergée à part (Supabase, Neon, Railway…). Le schéma ci-dessous passe tel quel de l'un à l'autre.

Pour garder ce passage facile, tout l'accès aux données passera par un seul fichier (`db.js`) : le reste du serveur ne parlera jamais directement à la base.

### Le schéma prévu

```sql
-- Les comptes
CREATE TABLE users (
  id            TEXT PRIMARY KEY,      -- identifiant interne, aléatoire
  phone_hash    TEXT NOT NULL UNIQUE,  -- empreinte HMAC du numéro (jamais le numéro)
  phone_enc     TEXT,                  -- numéro chiffré, seulement si on envoie un jour des SMS (voir § 4)
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER
);

-- Les connexions (un compte peut être ouvert sur plusieurs téléphones)
CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,        -- empreinte SHA-256 du jeton, jamais le jeton
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL
);

-- Les notes des écouteurs (une ligne par écouteur, pas une par note)
CREATE TABLE listener_ratings (
  user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  count       INTEGER NOT NULL DEFAULT 0,
  sum         INTEGER NOT NULL DEFAULT 0,
  judged      INTEGER NOT NULL DEFAULT 0,
  cleared_at  INTEGER                  -- date de la dernière réintégration par l'admin
);

-- Les abonnements (voir § 3)
CREATE TABLE subscriptions (
  user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  plan        TEXT NOT NULL,           -- 'semaine' ou 'mois'
  paid_until  INTEGER NOT NULL         -- l'abonnement est actif tant que maintenant < paid_until
);

-- Les paiements : le strict nécessaire, jamais le nom ni le numéro du payeur
CREATE TABLE payments (
  id           TEXT PRIMARY KEY,       -- notre référence, envoyée au fournisseur
  user_id      TEXT NOT NULL REFERENCES users(id),
  provider     TEXT NOT NULL,          -- 'wave' ou 'orange_money'
  provider_ref TEXT UNIQUE,            -- l'identifiant du paiement chez le fournisseur
  plan         TEXT NOT NULL,
  amount       INTEGER NOT NULL,       -- en francs CFA
  status       TEXT NOT NULL,          -- 'en_attente', 'paye', 'echoue', 'rembourse'
  created_at   INTEGER NOT NULL,
  paid_at      INTEGER
);

-- Les statistiques du tableau de bord : des compteurs par jour, aucun contenu
CREATE TABLE stats_days (
  day            TEXT PRIMARY KEY,     -- '2026-12-15'
  conversations  INTEGER NOT NULL DEFAULT 0,
  messages       INTEGER NOT NULL DEFAULT 0,
  voices         INTEGER NOT NULL DEFAULT 0,
  blocked        INTEGER NOT NULL DEFAULT 0,
  new_users      INTEGER NOT NULL DEFAULT 0,
  active         INTEGER NOT NULL DEFAULT 0,
  ended          INTEGER NOT NULL DEFAULT 0,
  inactive       INTEGER NOT NULL DEFAULT 0,
  duration       INTEGER NOT NULL DEFAULT 0
);

-- Les pseudos proposés à chaque discussion
CREATE TABLE pseudos (
  name  TEXT PRIMARY KEY
);
```

Il n'y a volontairement **aucune table de messages ni de discussions**. C'est ce qui garantit que, même avec un accès complet à la base, personne ne peut lire une confidence.

### La migration depuis les fichiers JSON

Un script `scripts/migrer-vers-sqlite.js` fera, une seule fois :

1. Arrêter le serveur et **sauvegarder** le dossier `data/` en entier.
2. Créer `data/disso.db` avec le schéma ci-dessus.
3. Recopier `users.json`, `listeners.json`, `stats.json` et `pseudos.json` dans les tables.
4. Vérifier que les nombres correspondent (comptes, notes, jours).
5. Redémarrer le serveur sur la base.

La clé `secret.key` ne change pas : les empreintes restent valables et chacun retrouve son compte.

---

## 3. Les abonnements (Wave, Orange Money)

### Le principe : l'abonnement est attaché au compte, pas au numéro

On n'a **pas besoin du numéro en clair** pour savoir qui est abonné. Le paiement part de l'app, où la personne est déjà connectée :

1. Elle appuie sur « S'abonner » et choisit **semaine** ou **mois**.
2. Le serveur crée une ligne dans `payments`, avec **notre propre référence** (par exemple `pay_8f3k2…`), statut `en_attente`.
3. Il demande au fournisseur (Wave ou Orange Money) un lien de paiement en lui donnant cette référence.
4. La personne paie dans son app Wave ou Orange Money.
5. Le fournisseur prévient notre serveur (une « notification de paiement », appelée webhook) avec la référence.
6. Le serveur vérifie la notification, retrouve le paiement grâce à la référence, le passe à `paye`, et prolonge `subscriptions.paid_until`.

C'est plus fiable que de passer par le numéro : beaucoup de gens paient avec le compte Wave d'un frère, d'une sœur ou d'un ami. Avec la référence, l'abonnement va toujours au bon compte.

Si un paiement arrive un jour sans référence mais avec le numéro du payeur, on peut quand même retrouver le compte : on calcule l'empreinte de ce numéro et on la cherche dans `users.phone_hash`.

### Les règles à respecter

- **Vérifier chaque notification.** Elle doit être signée par le fournisseur (sa signature est vérifiée avec la clé qu'il nous donne). Sinon, n'importe qui pourrait s'offrir un abonnement en envoyant une fausse notification.
- **Ne jamais compter un paiement deux fois.** Les fournisseurs renvoient parfois la même notification. `provider_ref` est unique : un second envoi ne change rien.
- **Prolonger, ne pas écraser.** Si quelqu'un repaie avant la fin, on ajoute la durée à la date de fin actuelle, pas à aujourd'hui.
- **Le serveur décide.** Le téléphone ne dit jamais « je suis abonné » : c'est le serveur qui vérifie `paid_until` à chaque fois.

### Ce qu'on ne garde jamais du paiement

Wave et Orange Money montrent le **vrai nom** de la personne qui paie, et son numéro. Si on les gardait, on pourrait relier une identité réelle à un compte de confidences. Donc :

- on garde **uniquement** : la référence, le fournisseur, le montant, la formule, le statut et les dates ;
- on ne garde **jamais** le nom ni le numéro du payeur, même s'ils sont dans la notification ;
- les journaux du serveur ne doivent pas non plus les enregistrer.

### À vérifier avant de coder

Les détails techniques (adresses de l'API, format des notifications, façon de les signer, frais) sont propres à chaque fournisseur et changent. Ils seront à lire dans la documentation officielle de Wave Business et d'Orange Money au moment de l'intégration, avec un compte marchand.

---

## 4. Et si on veut envoyer des SMS ?

Le code de connexion par SMS et les rappels (« Ton abonnement se termine dans 3 jours ») demandent de pouvoir **relire** le numéro. L'empreinte ne le permet pas.

- **Pour le code de connexion :** pas besoin de stocker le numéro. La personne le tape, on envoie le code, on l'oublie.
- **Pour les rappels :** de préférence, on les affiche **dans l'app**, sans SMS.
- **Si les rappels par SMS deviennent nécessaires :** on gardera le numéro **chiffré** dans `users.phone_enc`, avec une **clé différente** de `secret.key`, rangée ailleurs (variable d'environnement de l'hébergeur). L'empreinte reste utilisée pour retrouver les comptes ; le numéro chiffré ne sert qu'à envoyer le SMS.

Dans tous les cas, le fournisseur de SMS voit passer les numéros. Il faut le dire dans la politique de confidentialité.

---

## 5. Sauvegardes

- **Quoi :** le fichier de la base (`data/disso.db`) et `secret.key`.
- **Quand :** une fois par jour au minimum, et avant chaque mise à jour du serveur.
- **Où :** ailleurs que sur le serveur (un stockage en ligne séparé), **chiffré**.
- **Tester :** de temps en temps, restaurer une sauvegarde sur une machine de test pour vérifier qu'elle marche vraiment.
- `secret.key` à part : en garder aussi une copie hors ligne. Sans elle, une sauvegarde de la base ne sert à rien.

---

## 6. Hébergement

- **Un serveur qui garde ses fichiers et accepte les connexions en direct** (le chat en a besoin). Les hébergeurs « sans serveur » comme Vercel ou Netlify ne conviennent pas. Un petit VPS (OVH, Hetzner…) ou un service avec disque permanent (Railway, Render, Fly.io) convient.
- **En Europe** (Paris ou Francfort) : proche et rapide depuis Dakar.
- **HTTPS obligatoire**, sinon le micro ne marche pas sur téléphone.
- **Les secrets** (`ADMIN_PASSWORD`, clés des fournisseurs de paiement, clé de chiffrement des numéros) se donnent par variables d'environnement, jamais dans le code ni sur GitHub.
- Le dossier `data/` ne doit **jamais** être envoyé sur GitHub ni sur un site public.

---

## 7. Côté loi

Les numéros de téléphone et les paiements sont des données personnelles. Au Sénégal, leur traitement relève de la loi sur la protection des données personnelles et de la **CDP** (Commission de Protection des Données Personnelles). Avant le lancement, il faudra très probablement :

- déclarer l'app à la CDP ;
- publier une politique de confidentialité claire (ce qu'on garde, pourquoi, combien de temps, qui le voit : hébergeur, fournisseur de SMS, Wave, Orange Money) ;
- permettre à chacun de supprimer son compte.

Ces points sont à faire confirmer par une personne qui connaît le droit sénégalais.

---

## En résumé

| Donnée | Gardée ? | Comment |
|---|---|---|
| Messages et vocaux | Non | Transmis puis oubliés |
| Qui a parlé avec qui | Non | Aucune trace |
| Numéro de téléphone | Non, seulement son empreinte | HMAC avec `secret.key` |
| Numéro lisible (pour SMS) | Seulement si on en a besoin | Chiffré, avec une clé séparée |
| Notes des écouteurs | Oui | Totaux par écouteur |
| Abonnement | Oui | Date de fin, sur le compte |
| Paiements | Oui, le minimum | Référence, montant, statut, dates |
| Nom et numéro du payeur | Non, jamais | |
| Statistiques | Oui | Des compteurs, aucun contenu |
