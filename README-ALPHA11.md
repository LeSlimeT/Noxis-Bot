# La Rubis Scantrad 3.0 — Alpha 11

## Statistiques dans le panneau

Dans `/panel` → **Statistiques**, les administrateurs et les membres disposant de `stats.view` peuvent consulter :

- le volume de validations enregistrées ;
- le nombre de membres contributeurs ;
- les cinq principaux contributeurs ;
- les séries ayant un historique de validation ;
- des filtres sur les 7 derniers jours, le mois en cours ou toute la période.

Les statistiques utilisent les événements de `validation_events`. Elles ne reconstituent pas les événements historiques qui n'ont jamais été enregistrés. Les événements supprimés ne sont plus comptabilisés.

## Mise à jour

1. Sauvegarder le dossier `data/` et le fichier `.env`.
2. Remplacer le code du bot par celui de cette archive, sans écraser les données ni les secrets.
3. Exécuter `npm install` si nécessaire.
4. Redéployer les commandes si le déploiement des commandes a changé.
5. Redémarrer le bot et tester `/panel` avec un administrateur puis un compte disposant de `stats.view`.

Cette Alpha n'a pas été testée sur un serveur Discord réel.
