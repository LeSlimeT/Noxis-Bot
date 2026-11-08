# La Rubis Scantrad 3.0 — Alpha 9

## Archivage réversible des séries et chapitres

Depuis `/panel` → **Projets** :

- Archiver une série entière après confirmation.
- Archiver un chapitre individuel après confirmation.
- Consulter les archives.
- Restaurer une série ou un chapitre depuis le menu d'archives.

## Conservation des données

L'archivage est logique (soft archive) : aucune ligne n'est supprimée. Les validations, affectations, compteurs, liens VA/Drive, références de publication et journaux restent dans SQLite. Les éléments archivés sont masqués des listes de projets actives. Une série restaurée retrouve ses chapitres, sauf ceux qui avaient été archivés individuellement auparavant.

La migration ajoute `archived_at` et `archived_by` à `chapters`, ainsi que la table `archived_series`. Elle est exécutée automatiquement et de manière compatible avec les bases existantes.

## Installation

Remplacer les fichiers du bot par ceux de l'archive en conservant le `.env` et le dossier `data/`. Installer les dépendances si nécessaire puis redémarrer le bot. Faire une sauvegarde du dossier `data/` avant la mise à jour.

## Vérification

Les fichiers JavaScript doivent passer `node --check`. Les interactions et migrations doivent ensuite être testées sur un serveur Discord de test avant le déploiement en production. L'archivage n'est pas une suppression définitive.
