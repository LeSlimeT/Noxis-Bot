# La Rubis Scantrad 3.0 — Alpha 5

## Nouveau module : fiche individuelle d'un membre

Dans `/panel` → `Équipe`, un gestionnaire autorisé peut désormais sélectionner un membre Discord pour consulter sa fiche privée :
- identifiant Discord et nom du membre ;
- nombre d'affectations actives ;
- nombre total de validations, sur les 7 derniers jours et sur le mois ;
- détail des affectations par série, chapitre et poste.

Les données sont calculées depuis les affectations des chapitres et l'historique `validation_events`. Aucune donnée historique n'est supprimée ou réécrite.

## Installation

Remplacer le code par celui de cette archive en conservant le `.env` et le dossier `data/` de l'installation existante. Installer les dépendances si nécessaire (`npm install`), puis redémarrer le bot.

## Limites de cette alpha

La fiche membre est en lecture seule. Les outils d'édition du profil, le retrait global d'un membre et les filtres avancés seront ajoutés dans une prochaine étape. Tester les interactions sur un serveur Discord de test avant déploiement général.
