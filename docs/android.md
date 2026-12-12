# Publier « On vote ? » sur Google Play

L'application Android est une **TWA** (Trusted Web Activity) : une coquille Android
qui ouvre le site `https://onvote.latanieregeek.com` en plein écran, sans barre
d'adresse. **Le site reste la seule version** : chaque `./deploy.sh` met à jour le
site ET l'appli Android en même temps, sans repasser par le Play Store.

Identifiant de l'appli (définitif, ne plus jamais le changer) :
**`com.latanieregeek.onvote`**

## Ce qui est déjà prêt dans le projet

| Élément | Où |
|---|---|
| Manifest de l'appli web (nom, couleurs, icônes 192/512/maskable) | `public/manifest.json`, `public/icons/` |
| Service worker (exigé par PWABuilder) | `public/sw.js` |
| Politique de confidentialité (exigée par Google) | `https://onvote.latanieregeek.com/confidentialite.php` |
| Suppression complète des données par l'admin (exigée par Google) | Réglages → « Supprimer l'espace de la famille » |
| Fichier de liaison site ↔ appli | `public/.well-known/assetlinks.json` (empreinte à compléter, étape 4) |
| Images pour la fiche Play Store | `docs/play-store/` |

## 1. Avant tout : compléter le `.env` du serveur

Sur alwaysdata, dans `~/onvote/.env`, ajouter :

```
CONTACT_EMAIL=ton-adresse@exemple.fr
HOSTING_NAME=alwaysdata (France)
```

Ces deux valeurs s'affichent dans la politique de confidentialité. Puis `./deploy.sh`.

## 2. Générer l'appli Android avec PWABuilder

1. Aller sur https://www.pwabuilder.com, entrer `https://onvote.latanieregeek.com`.
2. **Package For Stores → Android → Generate Package** (options) :
   - Package ID : `com.latanieregeek.onvote`
   - App name : `On vote ?` — Launcher name : `On vote ?`
   - Version : `1.0.0`, version code `1` (à augmenter de 1 à chaque nouvelle version envoyée)
   - Signing key : **Create new**
3. Télécharger le zip. Il contient :
   - le fichier `.aab` (à envoyer sur Google Play),
   - `signing.keystore` + `signing-key-info.txt` (mots de passe).

⚠️ **Garder `signing.keystore` et `signing-key-info.txt` en lieu sûr** (gestionnaire
de mots de passe, sauvegarde). Sans eux, impossible de publier une mise à jour de l'appli.
Ne pas les mettre dans le dépôt git.

## 3. Créer l'appli dans la Google Play Console

1. Compte développeur : https://play.google.com/console (frais unique, environ 25 $).
2. **Créer une application** : nom « On vote ? », langue français, application, gratuite.
3. Fiche Play Store — textes proposés :
   - Description courte : *Film, jeu ou sortie : proposez, votez, c'est décidé !*
   - Description longue : *On vote ? aide une famille à choisir ensemble. Chacun propose
     une idée (ou pioche dans la réserve d'idées), puis tout le monde vote : Carrément,
     Pourquoi pas ou Pas ce soir. Le résultat tombe tout seul. Espace privé par famille,
     sans publicité, sans compte e-mail : on rejoint sa famille avec un lien ou un QR code.*
   - Icône 512×512 : `public/icons/icon-512.png`
   - Image de présentation 1024×500 : `docs/play-store/feature-graphic.png`
   - Captures téléphone : `docs/play-store/screenshot-*.png`
4. **Contenu de l'appli** :
   - Politique de confidentialité : `https://onvote.latanieregeek.com/confidentialite.php`
   - Publicités : non.
   - Accès : l'appli demande de créer ou rejoindre une famille → indiquer qu'on peut
     créer une famille librement depuis l'écran d'accueil (aucun identifiant nécessaire).
   - Sécurité des données (réponses correspondant au code actuel) :
     - Données collectées : *Nom* (prénom/surnom du profil) et *Autre contenu généré
       par l'utilisateur* (propositions, votes). Le site garde aussi un jeton de
       session aléatoire et, si les notifications sont activées, l'adresse d'envoi
       fournie par le navigateur : à toi de voir s'il faut les déclarer comme
       *Identifiants de l'appareil* (relis la définition de Google au moment de remplir).
     - Finalité : fonctionnement de l'appli. Pas de partage avec des tiers, pas de pub.
     - Chiffrées en transit : oui (HTTPS).
     - Suppression possible : oui (Réglages → Supprimer l'espace de la famille).
   - Public cible : l'appli est utilisée par des familles, enfants compris. Si tu
     coches des tranches d'âge de moins de 13 ans, Google applique le programme
     « Familles » (règles plus strictes). Le plus simple : public cible 13 ans et plus,
     l'admin parent ajoutant lui-même les enfants. À toi de trancher.
5. **Tests** : pour un compte personnel créé récemment, Google impose un test fermé
   (à la date où j'écris : au moins 12 testeurs pendant 14 jours) avant la mise en
   production. Vérifie la règle en vigueur dans la Console.
6. Envoyer le `.aab` dans la piste de test, puis en production.

## 4. Lier le site à l'appli (sinon une barre d'adresse s'affiche en haut)

Google Play re-signe l'appli avec sa propre clé. Il faut donc son empreinte :

1. Play Console → l'appli → **Tester et publier → Configuration → Intégrité de
   l'appli → Signature de l'appli** (*App signing*).
2. Copier **l'empreinte du certificat SHA-256** de la *clé de signature d'application*.
3. La coller dans `public/.well-known/assetlinks.json` à la place de
   `A_REMPLACER_PAR_L_EMPREINTE_SHA256_DE_LA_CLE_DE_SIGNATURE`
   (format `AB:CD:...`, entre guillemets). Si tu veux tester aussi l'apk installé
   directement depuis PWABuilder, ajoute une 2ᵉ empreinte (celle de
   `signing-key-info.txt`) dans la même liste, séparée par une virgule.
4. `./deploy.sh`, puis vérifier :
   https://onvote.latanieregeek.com/.well-known/assetlinks.json

## 5. Mettre à jour

- Changement du site (99 % des cas) : `./deploy.sh`, rien à faire côté Play Store.
- Changement de nom, d'icône ou de couleurs : régénérer un `.aab` sur PWABuilder
  **avec le même keystore** (Signing key → *Use mine*) et un *version code* + 1.

## Notifications

Dans l'appli Android, les notifications passent par Chrome (le Web Push actuel) :
rien à changer côté serveur. Au premier lancement, Android 13+ demande l'autorisation
d'afficher les notifications.
