<<<<<<< HEAD
# La Rubis Scantrad — v2.3.37

Bot Discord Node.js pour la gestion des fiches de chapitres, des affectations et des notifications de La Rubis Scantrad.

## Installation / mise à jour

1. Utiliser Node.js 20.11.0 ou supérieur.
2. Conserver le fichier `.env`, le dossier `data/`, `credentials.json` et `data/google-token.json` lors d’une mise à jour.
3. Installer les dépendances avec `npm install`.
4. Enregistrer les commandes avec `npm run deploy-commands`.
5. Démarrer avec `npm start`.

## Accès privés aux salons de séries

Les salons et rôles de série doivent déjà exister sur le serveur Discord. Un administrateur ou le rôle indiqué dans `MANAGER_ROLE_ID` configure une association par série avec :

`/serie-acces configurer` → choisir la série, le rôle de série et le salon existant.

Le bot modifie uniquement la permission `Voir le salon` : il refuse la visibilité à `@everyone`, autorise le rôle de la série et autorise le rôle Manager configuré. Les autres permissions (écriture, historique, pièces jointes, etc.) des overwrites existants ne sont pas modifiées. Les administrateurs conservent l’accès grâce à leur permission Discord.

L’attribution ou le retrait du rôle fonctionne automatiquement côté Discord : aucun événement de membre supplémentaire n’est requis. Si un membre garde un autre rôle ou une permission individuelle qui lui permet de voir le salon, cette permission existante reste valable.

`/serie-acces statut` affiche les associations enregistrées.

**Attention :** si le salon est synchronisé avec une catégorie, la création d’overwrites propres à ce salon peut le désynchroniser de sa catégorie. Les autres permissions du salon sont préservées ; vérifiez les permissions après configuration.

Le bot doit avoir la permission Discord **Gérer les salons**. Pour que le rôle Manager voie tous les salons configurés, renseigner son ID dans `MANAGER_ROLE_ID`. Les administrateurs gardent toujours accès aux salons.

## Données et secrets

Les bases SQLite sont conservées dans `data/guilds/`. Les archives JSON des fiches sont dans `data/fiches/`, et les couvertures dans `data/couvertures-series/`. Ne partagez jamais `.env`, `credentials.json` ou `data/google-token.json`.

## Statistiques publiques

`/stats` affiche le classement général (Top 10, nom et nombre de validations). `/stats utilisateur:@membre` affiche les totaux et les détails par série du membre. Les réponses sont publiques et ne sont pas supprimées automatiquement.


## Rappels automatiques (v2.3.47)

Les administrateurs et le rôle Manager peuvent configurer les rappels avec `/rappels` :
- `/rappels statut` : voir l'état, le salon et le délai ;
- `/rappels salon` : choisir le salon de rappel ;
- `/rappels delai` : choisir le délai (1 à 168 heures) ;
- `/rappels activer` et `/rappels desactiver` : contrôler les rappels ;
- `/rappels tester` : envoyer un message de test.

Le bot vérifie les tâches toutes les 30 minutes et rappelle dans le salon configuré les postes attribués qui ne sont pas marqués comme terminés. Après remplacement des fichiers, exécuter `npm run deploy-commands` pour publier la nouvelle commande, puis redémarrer le bot. Conserver le fichier `.env` et le dossier `data/`.

## Génération 3.0 — première étape (alpha.1)

La commande `/panel ouvrir` ouvre un panneau privé de navigation. La commande `/panel publier` (administrateurs / rôle Manager) publie dans un salon un bouton public d'accès ; chaque personne qui clique reçoit ensuite son propre panneau éphémère, invisible aux autres.

Le panneau comprend les rubriques Projets, Équipe, Permissions, Validations, Statistiques et Paramètres. Cette première livraison pose la navigation et le point d'entrée central. Les anciennes commandes métier sont volontairement conservées comme mécanismes de secours pendant la migration progressive des fonctionnalités vers les rubriques du panneau ; elles ne doivent pas être supprimées avant que leurs remplacements aient été développés et testés.

Les droits des actions restent vérifiés côté bot. La rubrique Permissions est une entrée de navigation pour la prochaine étape ; la gestion combinée des rôles Discord et des exceptions individuelles n'est pas encore activée dans cette alpha.

## La Rubis Scantrad 3.0 — Alpha 2 (permissions)

Cette alpha ajoute une première interface de configuration des permissions depuis `/panel` > **Permissions**.

- Seuls les administrateurs Discord peuvent ouvrir et modifier cette rubrique.
- Sélection d'un rôle Discord via un menu de rôles.
- Attribution de permissions applicatives : `projects.manage`, `chapters.manage`, `team.manage`, `validations.manage`, `validations.remove`, `stats.view`.
- Les permissions de rôle sont persistées dans SQLite (`rubis_role_permissions`).
- Les exceptions individuelles sont prévues dans le schéma SQLite (`rubis_user_permissions`) ; leur interface de gestion sera ajoutée dans une prochaine alpha.
- Les changements sont inscrits dans `rubis_audit_log`.

Les commandes historiques sont conservées pendant la migration. Cette version reste une alpha : vérifier les droits sur un serveur de test avant le déploiement en production.


## Génération 3.0 — Alpha 11

Voir `README-ALPHA11.md` pour les statistiques intégrées au panneau `/panel`.
=======
# Noxis-Bot
>>>>>>> 2d78a3591983752e3d2f02473f99311264d78122
