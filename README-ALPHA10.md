# La Rubis Scantrad 3.0 — Alpha 10

## Centre de validations

Depuis `/panel` → **Validations** :

1. Choisir une série qui possède des événements de validation.
2. Choisir un chapitre.
3. Consulter les 25 événements les plus récents.
4. Sélectionner un événement individuel et confirmer son annulation.

L'annulation supprime uniquement la ligne `validation_events` ciblée et décrémente de 1 le compteur du poste sur la fiche correspondante, dans une transaction SQLite. Si l'événement ou la fiche n'existe plus, ou si le compteur est déjà à zéro, aucune suppression n'est effectuée. La fiche Discord publiée est actualisée après succès.

## Permissions

- Consultation : administrateur ou permission personnalisée `validations.manage` / `validations.remove`.
- Annulation : administrateur ou permission personnalisée `validations.remove`.
- Les menus sont ouverts en éphémère par le panneau personnel.

## Limites connues

- Le schéma historique `validation_events` ne stocke pas le salon d'origine de chaque clic. Le centre ne prétend donc pas filtrer les événements par salon.
- Le menu présente jusqu'à 25 événements les plus récents par chapitre.
- Une vérification sur serveur Discord réel et une sauvegarde préalable du dossier `data/` restent nécessaires avant déploiement en production.
