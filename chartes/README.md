# Disso : kit de marque

Ouvre **charte.html** dans un navigateur : c'est la charte complète, avec le logo animé, toutes les versions, les couleurs, les polices et le ton.

## Les dossiers

| Dossier | Contenu | Quand l'utiliser |
|---|---|---|
| `1-symbole/` | Les deux personnes seules, en SVG et PNG transparents (256 à 2048 px) | Avatar, tampon, petit espace |
| `2-icone-app/` | L'icône de l'app : SVG, PNG de 16 à 1024 px, App Store, iPhone, Android adaptative, `favicon/` | Stores, écran d'accueil, site web |
| `3-nom/` | « DISSO » seul, SVG et PNG transparents (600 à 2400 px), plus deux PNG avec fond | En-tête, signature, bandeau |
| `4-logo-complet/` | Le symbole au-dessus du nom, SVG et PNG transparents (500 à 2000 px), plus deux PNG avec fond | Affiche, présentation, vidéo, écran d'ouverture |
| `5-reseaux-sociaux/` | Photo de profil, aperçu de lien, story, couverture Facebook, bannières X et LinkedIn | Prêts à publier |
| `6-animation/` | Le logo animé : MP4 (carré sombre, carré clair, vertical 1080 × 1920), MOV et WebM transparents, GIF, SVG animés | Vidéos, stories, site web, montage |
| `7-police/` | Fraunces 750, lettres D, I, S, O | Le nom seulement |
| `couleurs.css` | Les couleurs en variables CSS | Site web, développement |

## Les cinq versions de chaque logo

- **couleur-fond-sombre** : safran, bleu et crème, sur fond indigo ou foncé (la version principale)
- **couleur-fond-clair** : safran, bleu plus foncé et encre, sur fond blanc ou clair
- **blanc** : tout en blanc, sur une photo ou un fond foncé
- **indigo** : tout en indigo, sur fond clair quand une seule couleur est possible
- **noir** : tout en noir, pour l'impression en une couleur, le tampon, la gravure

## L'essentiel

- **Le nom** s'écrit DISSO en Fraunces 750 : le premier « S » en safran, le second retourné en bleu, les deux face à face. En texte simple, on écrit « Disso ».
- **Safran `#F0B44C`** = celui qui parle. **Bleu `#8E9BE6`** = celui qui écoute. **Indigo `#121733`** = le fond.
- **Le symbole n'est jamais sur la même ligne que le nom.** Quand il y a la place pour les deux, on utilise le logo complet.
- **La promesse :** On ne juge pas. On ne demande pas qui tu es.

## Bon à savoir

- Les lettres du nom sont des **contours vectoriels** : les fichiers s'ouvrent partout (Illustrator, Figma, Canva, Inkscape, Word) sans installer de police.
- Pour écrire d'autres mots en Fraunces, la police complète est gratuite sur Google Fonts (licence libre OFL), graisse 750.
- Les **MOV transparents** sont lourds (16 Mo) : ils servent au montage. Pour publier, utilise les MP4.

## Régénérer le kit

Tout le kit est produit par les scripts de `scripts/brand-kit/` à partir des formes du logo et de la police :

```
node scripts/brand-kit/build-svg.js        # tous les SVG
node scripts/brand-kit/serve.js <dossier>  # puis ouvrir http://localhost:3300 et cliquer sur les boutons d'export
bash scripts/brand-kit/encode.sh <dossier> # vidéos et GIF (demande ffmpeg)
```
