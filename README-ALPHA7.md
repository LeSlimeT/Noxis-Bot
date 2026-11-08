# La Rubis Scantrad 3.0 — Alpha 7

## Module Projets : première interface de consultation

Cette version ajoute au panneau privé `/panel` une première interface Projets :
- consultation de la liste des séries enregistrées ;
- sélection d'une série et consultation de ses chapitres ;
- sélection d'un chapitre pour afficher sa fiche et ses compteurs ;
- ouverture du formulaire existant de création de fiche depuis le panneau ;
- contrôle de l'autorisation `projects.manage` (les administrateurs Discord conservent l'accès).

Les anciennes commandes et les données SQLite sont conservées. Cette alpha n'ajoute pas encore les opérations de renommage, archivage ou suppression de série/chapitre. Ces actions nécessitent des règles de migration et de conservation de l'historique avant leur activation.

## Installation

Conserver le fichier `.env` et le dossier `data/` de l'installation existante. Remplacer le code du bot par celui de cette archive, installer les dépendances si nécessaire, puis redémarrer le bot. Les commandes slash ne changent pas dans cette alpha ; aucun redéploiement n'est requis pour les menus du panneau.

## Vérifications

La syntaxe JavaScript est vérifiée avec `node --check`. Le parcours Discord réel doit encore être testé sur un serveur de test.
