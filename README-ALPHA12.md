# La Rubis Scantrad — v3.0 Alpha 12

## Automatisation des rappels récurrents

L'Alpha 12 complète la commande `/rappels` déjà présente :
- `/rappels delai heures:<1-168>` règle le délai avant le premier rappel ;
- `/rappels repetition heures:<1-168>` règle l'intervalle entre les rappels suivants ;
- `/rappels salon`, `/rappels activer`, `/rappels desactiver`, `/rappels statut` et `/rappels tester` restent disponibles.

Les rappels ne concernent que les postes attribués et non terminés. Le bot ne mentionne que le membre affecté. Un rappel est enregistré par chapitre et par poste, puis renvoyé uniquement lorsque l'intervalle configuré est écoulé. Les valeurs par défaut sont 24 h pour le premier rappel et 24 h entre les suivants.

## Mise à jour
1. Sauvegarder le dossier `data/`.
2. Remplacer les fichiers du bot par ceux de cette archive, sans écraser le `.env` personnel.
3. Installer les dépendances (`npm install`).
4. Redéployer les commandes (`npm run deploy-commands`).
5. Redémarrer le bot.

La configuration des rappels existante est conservée dans SQLite. La répétition utilise 24 h par défaut si aucun réglage n'est présent.

## Vérifications
La syntaxe des fichiers JavaScript est contrôlée et l'archive est testée. Aucun test réel Discord/SQLite avec le serveur de production n'a été effectué.
