# La Rubis Scantrad 3.0 — Alpha 6

## Gestion avancée de l'équipe

Cette version complète la fiche membre introduite en Alpha 5.

Dans `/panel` → `Équipe` → sélection d'un membre :
- **Historique par série** : affiche les validations de la personne, regroupées par série et par poste.
- **Retirer des affectations** : permet de sélectionner une série et de retirer uniquement les affectations de cette personne dans cette série.
- **Retirer toutes ses affectations** : retire ses affectations de tous les chapitres, après confirmation.
- Les validations déjà enregistrées ne sont pas supprimées.
- Les fiches de chapitres publiées sont actualisées après le retrait, lorsqu'elles sont accessibles.
- Les retraits sont inscrits dans le journal administratif.

## Installation

Remplacer le code par celui de cette archive en conservant le `.env` et le dossier `data/` existants. Installer les dépendances si nécessaire avec `npm install`, puis redémarrer le bot.

## À vérifier sur un serveur de test

Tester les permissions, les menus Discord, le retrait sur une seule série, le retrait global, l'actualisation des fiches publiées et la conservation de l'historique. Cette livraison n'a pas été exécutée contre un serveur Discord réel.
