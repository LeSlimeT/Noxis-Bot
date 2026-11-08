const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');

const sections = {
  projets: { title: '📚 Gestion des projets', description: 'Gestion des séries, chapitres, couvertures, salons et dossiers Drive. Les opérations de création/modification seront migrées ici progressivement.' },
  equipe: { title: '👥 Gestion de l’équipe', description: 'Membres, affectations par poste, retraits et consultation des contributions.' },
  permissions: { title: '🛡️ Permissions', description: 'Rôles Discord + exceptions individuelles. Les droits sensibles restent réservés aux administrateurs.' },
  validations: { title: '✅ Centre de validations', description: 'Suivi des validations, historique individuel et annulation ciblée d’un événement.' },
  statistiques: { title: '📊 Statistiques', description: 'Progression des séries, chapitres et contributions de l’équipe.' },
  parametres: { title: '⚙️ Paramètres', description: 'Notifications, rappels, salons, intégration Google Drive et préférences du serveur.' },
};

function makePanel(db, guildName, section = null) {
  const series = db.listSeriesNames();
  const chapters = db.listChapters();
  const selected = section && sections[section] ? sections[section] : null;
  const embed = new EmbedBuilder()
    .setColor(0xD9468F)
    .setTitle(selected ? `💎 LA RUBIS SCANTRAD — ${selected.title}` : '💎 LA RUBIS SCANTRAD')
    .setDescription(selected ? selected.description : `**Centre de gestion — ${guildName}**\n\nBienvenue dans le panneau de gestion. Choisis une rubrique ci-dessous. Chaque interface est privée : les autres membres ne voient pas tes actions.`)
    .setFooter({ text: 'La Rubis Scantrad 3.0 • Panneau privé' });
  if (!selected) embed.addFields(
    { name: '📚 Séries enregistrées', value: `**${series.length}**`, inline: true },
    { name: '📄 Chapitres récents', value: `**${chapters.length}**`, inline: true },
    { name: '🔐 Confidentialité', value: 'Tes menus et tes réponses sont visibles uniquement par toi.', inline: false },
  );
  const menu = new StringSelectMenuBuilder().setCustomId('rubis30:section').setPlaceholder('Choisir une rubrique…').addOptions(
    { label: 'Accueil', value: 'accueil', emoji: '🏠', default: !section },
    ...Object.entries(sections).map(([value, item]) => ({ label: item.title.replace(/^\S+\s/, ''), value, description: item.description.slice(0, 90), default: section === value }))
  );
  const rows = [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('rubis30:refresh').setLabel('Actualiser').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('rubis30:close').setLabel('Fermer').setEmoji('✖️').setStyle(ButtonStyle.Danger)
  )];
  return { embeds: [embed], components: rows };
}

function makeLauncher() {
  const embed = new EmbedBuilder().setColor(0xD9468F).setTitle('💎 LA RUBIS SCANTRAD')
    .setDescription('Bienvenue dans le centre de gestion. Clique sur le bouton ci-dessous pour ouvrir ton panneau personnel. Les menus et les actions seront visibles uniquement par toi.')
    .setFooter({ text: 'La Rubis Scantrad 3.0' });
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('rubis30:open').setLabel('Ouvrir mon panneau').setEmoji('💎').setStyle(ButtonStyle.Primary)
  )] };
}

module.exports = { makePanel, makeLauncher };
