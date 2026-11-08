require('dotenv').config();
const { REST, Routes, SlashCommandBuilder, ChannelType } = require('discord.js');
const seriesOption = (option, description = 'Choisir une série existante') => option.setName('serie').setDescription(description).setAutocomplete(true).setRequired(true);
const chapterOption = (option, description = 'Choisir un chapitre enregistré') => option.setName('chapitre').setDescription(description).setAutocomplete(true).setRequired(true).setMinValue(1);
const roles = () => [{ name: 'Trad', value: 'trad' }, { name: 'Check', value: 'check' }, { name: 'Clean', value: 'clean' }, { name: 'Edit', value: 'edit' }, { name: 'QC', value: 'qc' }];
const commands = [
  new SlashCommandBuilder().setName('panel').setDescription('Ouvrir ou publier le panneau de gestion La Rubis Scantrad')
    .addSubcommand(s => s.setName('ouvrir').setDescription('Ouvrir ton panneau de gestion privé'))
    .addSubcommand(s => s.setName('publier').setDescription('Publier le bouton d’accès au panneau dans un salon')
      .addChannelOption(o => o.setName('salon').setDescription('Salon où publier le panneau').addChannelTypes(ChannelType.GuildText).setRequired(true))),
  new SlashCommandBuilder().setName('fiche').setDescription('Publier la dernière fiche associée à ce salon'),
  new SlashCommandBuilder().setName('fiche-admin').setDescription('Créer ou modifier les fiches de chapitre')
    .addSubcommand(s => s.setName('creer').setDescription('Ouvrir le formulaire de création d’une fiche'))
    .addSubcommand(s => s.setName('modifier').setDescription('Modifier une fiche existante')
      .addStringOption(o => seriesOption(o, 'Série à modifier'))
      .addIntegerOption(o => chapterOption(o, 'Chapitre à modifier')))
    .addSubcommand(s => s.setName('gestion').setDescription('Ouvrir le panneau privé de gestion staff/tarifs/fiche pour la dernière fiche de la série')
      .addStringOption(o => seriesOption(o, 'Série à gérer'))),
  new SlashCommandBuilder().setName('staff').setDescription('Gérer les attributions et rémunérations')
    .addSubcommand(s => s.setName('attribuer').setDescription('Attribuer un poste ou changer sa rémunération')
      .addStringOption(o => seriesOption(o))
      .addIntegerOption(o => chapterOption(o))
      .addStringOption(o => o.setName('poste').setDescription('Poste à attribuer').setRequired(true).addChoices(...roles()))
      .addUserOption(o => o.setName('membre').setDescription('Membre à attribuer').setRequired(false))
      .addNumberOption(o => o.setName('tarif').setDescription('Tarif en euros, par exemple 1.2').setMinValue(0).setRequired(false)))
    .addSubcommand(s => s.setName('retirer').setDescription('Retirer le membre attribué à un poste')
      .addStringOption(o => seriesOption(o)).addIntegerOption(o => chapterOption(o))
      .addStringOption(o => o.setName('poste').setDescription('Poste à retirer').setRequired(true).addChoices(...roles())))
    .addSubcommand(s => s.setName('tarif').setDescription('Modifier uniquement le tarif d’un poste')
      .addStringOption(o => seriesOption(o)).addIntegerOption(o => chapterOption(o))
      .addStringOption(o => o.setName('poste').setDescription('Poste concerné').setRequired(true).addChoices(...roles()))
      .addNumberOption(o => o.setName('montant').setDescription('Nouveau tarif en euros').setRequired(true).setMinValue(0))),
  new SlashCommandBuilder().setName('serie').setDescription('Gérer les informations d’une série')
    .addSubcommand(s => s.setName('salon').setDescription('Associer une série à un salon Discord')
      .addStringOption(o => seriesOption(o, 'Série à associer'))
      .addChannelOption(o => o.setName('salon').setDescription('Salon dédié à cette série').addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName('couverture').setDescription('Envoyer une image depuis ton PC pour la couverture de la série')
      .addStringOption(o => seriesOption(o, 'Série à modifier'))
      .addAttachmentOption(o => o.setName('image').setDescription('Image de couverture à téléverser').setRequired(true))),
  new SlashCommandBuilder().setName('serie-acces').setDescription('Gérer la visibilité des salons privés des séries')
    .addSubcommand(s => s.setName('configurer').setDescription('Associer le rôle existant et le salon privé d’une série')
      .addStringOption(o => seriesOption(o, 'Série concernée'))
      .addRoleOption(o => o.setName('role').setDescription('Rôle Discord existant qui donne accès à cette série').setRequired(true))
      .addChannelOption(o => o.setName('salon').setDescription('Salon existant de cette série').addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName('statut').setDescription('Afficher les associations rôle/salon configurées')),
  new SlashCommandBuilder().setName('setdrive').setDescription('Gérer les accès au dossier Google Drive de la série')
    .addSubcommand(s => s.setName('email').setDescription('Associer ton adresse Google au compte Discord (à faire une fois)')
      .addStringOption(o => o.setName('adresse').setDescription('Ton adresse e-mail Google').setRequired(true).setMaxLength(254)))
    .addSubcommand(s => s.setName('partager').setDescription('Donner l’accès Drive aux membres affectés à la dernière fiche')
      .addStringOption(o => seriesOption(o, 'Série concernée'))),
  new SlashCommandBuilder().setName('notifications').setDescription('Configurer les salons des notifications de validation')
    .addSubcommand(s => s.setName('trad-check').setDescription('Définir le salon des annonces Trad + Check')
      .addChannelOption(o => o.setName('salon').setDescription('Salon des notifications Trad + Check').addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName('clean-edit').setDescription('Définir le salon des annonces Clean + Edit')
      .addChannelOption(o => o.setName('salon').setDescription('Salon des notifications Clean + Edit').addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName('statut').setDescription('Afficher les salons de notification configurés'))
    .addSubcommand(s => s.setName('retirer').setDescription('Désactiver les notifications d’un groupe')
      .addStringOption(o => o.setName('groupe').setDescription('Groupe à désactiver').setRequired(true)
        .addChoices({ name: 'Trad + Check', value: 'trad_check' }, { name: 'Clean + Edit', value: 'clean_edit' }, { name: 'Les deux', value: 'all' }))),
  new SlashCommandBuilder().setName('rappels').setDescription('Configurer les rappels automatiques des tâches')
    .addSubcommand(s => s.setName('statut').setDescription('Afficher la configuration des rappels'))
    .addSubcommand(s => s.setName('activer').setDescription('Activer les rappels automatiques'))
    .addSubcommand(s => s.setName('desactiver').setDescription('Désactiver les rappels automatiques'))
    .addSubcommand(s => s.setName('salon').setDescription('Choisir le salon des rappels')
      .addChannelOption(o => o.setName('salon').setDescription('Salon où publier les rappels').addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName('delai').setDescription('Définir le délai avant le premier rappel')
      .addIntegerOption(o => o.setName('heures').setDescription('Nombre d’heures (1 à 168)').setMinValue(1).setMaxValue(168).setRequired(true)))
    .addSubcommand(s => s.setName('repetition').setDescription('Définir l’intervalle entre les rappels suivants')
      .addIntegerOption(o => o.setName('heures').setDescription('Nombre d’heures (1 à 168)').setMinValue(1).setMaxValue(168).setRequired(true)))
    .addSubcommand(s => s.setName('tester').setDescription('Envoyer un rappel de test dans le salon configuré')),
  new SlashCommandBuilder().setName('validation-supprimer').setDescription('Administrateur ou modérateur : annuler une validation d’un poste')
    .addStringOption(o => seriesOption(o, 'Série concernée'))
    .addIntegerOption(o => chapterOption(o, 'Chapitre concerné'))
    .addStringOption(o => o.setName('poste').setDescription('Validation à annuler').setRequired(true).addChoices(...roles())),
  new SlashCommandBuilder().setName('stats').setDescription('Afficher le classement ou les statistiques d’un membre')
    .addUserOption(o => o.setName('utilisateur').setDescription('Membre à consulter (sans choix : classement)').setRequired(false)),
  new SlashCommandBuilder().setName('fiches').setDescription('Afficher les dernières fiches enregistrées')
];
async function main() {
  const { DISCORD_TOKEN, CLIENT_ID } = process.env;
  if (!DISCORD_TOKEN || !CLIENT_ID) throw new Error('Remplis DISCORD_TOKEN et CLIENT_ID dans le fichier .env');

  const { Client, GatewayIntentBits } = require('discord.js');
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);

  try {
    await client.login(DISCORD_TOKEN);
    await client.guilds.fetch();

    // Nettoie les anciennes commandes propres à chaque serveur, qui doublonnent les commandes globales.
    for (const [guildId, guild] of client.guilds.cache) {
      try {
        await rest.put(Routes.applicationGuildCommands(CLIENT_ID, guildId), { body: [] });
        console.log(`Anciennes commandes locales supprimées : ${guild.name} (${guildId})`);
      } catch (error) {
        console.warn(`Impossible de nettoyer les commandes locales de ${guild.name}: ${error.message}`);
      }
    }

    // Une seule version globale pour tous les serveurs.
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands.map(c => c.toJSON()) });
    console.log('Commandes globales enregistrées. Les anciennes commandes locales ont été nettoyées.');
    console.log('Discord peut prendre jusqu’à environ une heure pour actualiser l’affichage global.');
  } finally {
    client.destroy();
  }
}
main().catch(error => { console.error(error); process.exit(1); });
