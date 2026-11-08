# La Rubis Scantrad 3.0 — Alpha 8

## Gestion des projets depuis le panneau

Depuis `/panel` → **Projets** → sélection d'une série → sélection d'un chapitre :

- **Modifier la série** ouvre le formulaire existant de modification du nom et des liens VA/Drive/couverture. Le renommage est propagé aux chapitres et aux paramètres de série par la méthode transactionnelle `renameSeries`.
- **Créer le chapitre suivant** crée le numéro suivant à partir du chapitre sélectionné. Les affectations et tarifs sont repris ; les compteurs de validation repartent à zéro. La fiche créée n'est pas publiée automatiquement.
- La création du chapitre suivant exige `chapters.manage` ou `projects.manage` (ou les droits administrateur Discord).

## Installation

Remplacer le code du bot par le contenu de cette archive, en conservant le `.env` et le dossier `data/` existants. Installer les dépendances si nécessaire puis redémarrer le bot. Aucune migration de base n'est ajoutée dans cette Alpha.

## Limites de cette Alpha

L'archivage et la suppression sécurisée des séries/chapitres ne sont pas inclus : ils nécessitent une stratégie de conservation des validations, affectations et liens Drive. Les interactions doivent être testées sur un serveur Discord de test avant déploiement en production.
