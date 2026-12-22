# Déclaration de Disso à la CDP

Ce dossier rassemble ce que la Commission de protection des données personnelles du Sénégal (CDP) demande pour déclarer un traitement de données. Il suit ce que fait l'application aujourd'hui.

Les formulaires et la marche à suivre sont sur le site de la CDP (cdp.sn). Vérifie-les avant d'envoyer : ce dossier ne remplace pas leur formulaire officiel, il t'aide à le remplir.

Texte de référence : loi n° 2008-12 du 25 janvier 2008 sur la protection des données à caractère personnel, et son décret d'application n° 2008-721 du 30 juin 2008.

## À compléter par toi

- **Responsable du traitement :** ton nom, ou celui de ta structure si tu en crées une (raison sociale, NINEA, adresse).
- **Contact pour les personnes :** l'adresse e-mail que tu vas créer. Il faudra aussi la mettre dans les pages Confidentialité et Conditions.
- **Hébergeur du serveur :** le nom de l'hébergeur et le pays du VPS (adresse IP 185.98.136.47).
- **Date de mise en service publique.**

## Le traitement

- **Nom :** Disso, application d'écoute anonyme.
- **Finalité :** mettre en relation deux adultes qui ne se connaissent pas, l'un pour parler, l'autre pour écouter, par écrit ou par vocal. Assurer la sécurité des discussions (filtre, signalements, exclusion) et mesurer l'usage du service de façon globale.
- **Personnes concernées :** les personnes de 18 ans ou plus qui créent un compte.
- **Base légale :** le consentement, donné en créant le compte et en acceptant les conditions d'utilisation.

## Les données gardées

Aucune donnée d'identité n'est demandée : ni nom, ni numéro de téléphone, ni e-mail.

| Donnée | Pourquoi | Durée |
| --- | --- | --- |
| Identifiant de compte et empreinte du code Disso | Reconnaître le compte | Jusqu'à la suppression du compte |
| Dates de création et de dernière visite | Fonctionnement, statistiques | Jusqu'à la suppression du compte |
| Empreinte du jeton de connexion | Rester connecté | 30 jours au plus |
| Clé publique d'accès (facultative) | Se connecter avec l'empreinte ou le visage, qui restent sur le téléphone | Jusqu'à la suppression du compte |
| Adresse de notification (facultative) | Envoyer les notifications | Jusqu'à la désactivation ou la déconnexion |
| Date de la formation d'écouteur | Autoriser l'écoute | Jusqu'à la suppression du compte |
| Notes reçues comme écouteur, signalements, tentatives d'envoi bloquées | Sécurité, exclusion de ceux qui jugent | Jusqu'à la suppression du compte |
| Compteurs de discussions et temps passé, par compte | Statistiques, modération | Jusqu'à la suppression du compte |
| Statistiques de discussions sans lien avec un compte (heure, durée, nombre de messages) | Mesure de l'usage | Sans limite, elles ne permettent pas d'identifier quelqu'un |
| Journal de l'administration | Contrôle des actions des administrateurs | Sans limite fixée pour l'instant |

**Ce qui n'est pas gardé :** le contenu des messages et des vocaux, qui passent en mémoire le temps de la discussion puis sont effacés ; le fait de savoir qui a parlé avec qui ; les adresses IP, que la base n'enregistre pas.

**Données sensibles :** les confidences peuvent toucher la santé, la vie sexuelle ou les croyances. Comme leur contenu n'est jamais enregistré, il faut le préciser dans la déclaration, et demander à la CDP si une autorisation est nécessaire plutôt qu'une simple déclaration.

## Destinataires

- L'administrateur de Disso, qui voit les comptes sous une référence courte, sans contenu de discussion.
- Les sous-traitants techniques : Supabase (base de données et sauvegardes) et l'hébergeur du serveur.

## Transferts hors du Sénégal

- **Supabase :** la base de données et les sauvegardes chiffrées sont hébergées en Irlande (Union européenne, région eu-west-1).
- **Le serveur :** à préciser selon le pays de ton hébergeur.
- **Les notifications** passent par les services d'Apple, de Google ou de Mozilla, selon le téléphone. Elles ne contiennent jamais le contenu d'un message.

La loi encadre les transferts vers un autre pays : il faut les déclarer, et la CDP vérifie que le pays protège suffisamment les données.

## Sécurité

- Le code Disso n'est jamais gardé en clair : seule une empreinte HMAC l'est, avec une clé secrète qui reste sur le serveur.
- Les connexions sont chiffrées (HTTPS).
- La base n'est accessible qu'au serveur : aucun accès public.
- Les sauvegardes sont chiffrées (AES-256-GCM) avant d'être envoyées.
- La voix est déguisée sur le téléphone, avant l'envoi, sauf si la personne choisit « Ma vraie voix ».
- Les numéros, liens et réseaux sociaux sont bloqués avant l'envoi.
- L'administration est protégée par un mot de passe, et chaque action est journalisée.

## Droits des personnes

- **Accès et rectification :** par e-mail, à l'adresse de contact. Comme le compte est anonyme, il faut le code Disso pour prouver que le compte est le sien.
- **Suppression :** directement dans l'application, avec « Supprimer mon compte ». Elle est immédiate.
- **Opposition :** arrêter d'utiliser l'application et supprimer son compte.

## Avant d'envoyer

1. Remplis la partie « À compléter par toi ».
2. Mets ta nouvelle adresse e-mail dans les pages Confidentialité et Conditions d'utilisation.
3. Télécharge le formulaire sur cdp.sn et reprends-y ces informations.
4. Garde une copie du récépissé de la CDP.
