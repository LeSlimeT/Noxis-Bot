const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

const roles = [
  { key: 'trad', label: 'Trad', done: 'trad_done', user: 'trad_user', pay: 'trad_pay', style: ButtonStyle.Primary },
  { key: 'check', label: 'Check', done: 'check_done', user: 'check_user', pay: 'check_pay', style: ButtonStyle.Primary },
  { key: 'clean', label: 'Clean', done: 'clean_done', user: 'clean_user', pay: 'clean_pay', style: ButtonStyle.Secondary },
  { key: 'edit', label: 'Edit', done: 'edit_done', user: 'edit_user', pay: 'edit_pay', style: ButtonStyle.Secondary },
  { key: 'qc', label: 'QC', done: 'qc_done', user: 'qc_user', pay: 'qc_pay', style: ButtonStyle.Secondary }
];
const member = id => id ? `<@${id}>` : '*Non attribué*';
const euro = value => `${Number(value || 0).toFixed(2).replace('.', ',')} €`;
const payText = (chapter, role) => chapter[`${role}_user`] && chapter[`${role}_pay_set`] ? ` (${Number(chapter[`${role}_pay`] || 0).toFixed(2)}€)` : '';

function makeEmbed(chapter) {
  const embed = new EmbedBuilder()
    .setColor(0x8b5cf6)
    .setTitle(chapter.series_title)
    .setDescription(`**Dernier Chapitre VA :** ${chapter.chapter_no}\n**Lien VA :** ${chapter.va_url || 'Non renseigné'}\n**Lien Drive :** ${chapter.drive_url || 'Non renseigné'}`)
    .addFields(
      // Disposition en deux colonnes : Trad/Check, puis Clean/Edit, puis QC.
      { name: 'Trad', value: `${member(chapter.trad_user)}${payText(chapter, 'trad')}`, inline: true },
      { name: 'Check', value: `${member(chapter.check_user)}${payText(chapter, 'check')}`, inline: true },
      { name: '\u200b', value: '\u200b', inline: true },
      { name: 'Clean', value: `${member(chapter.clean_user)}${payText(chapter, 'clean')}`, inline: true },
      { name: 'Edit', value: `${member(chapter.edit_user)}${payText(chapter, 'edit')}`, inline: true },
      { name: '\u200b', value: '\u200b', inline: true },
      { name: 'QC', value: `${member(chapter.qc_user)}${payText(chapter, 'qc')}`, inline: true }
    );
  if (chapter.cover_url) embed.setImage(chapter.cover_url);
  return embed;
}
function makeNotificationEmbed(chapter, role, user) {
  const roleLabels = { trad: 'Trad', check: 'Check', clean: 'Clean', edit: 'Edit', qc: 'QC' };
  const progressNo = Number(chapter[`${role}_count`] ?? 0);
  const titleSuffix = role === 'qc' ? 'QC terminé' : (roleLabels[role] || role.toUpperCase());
  const embed = new EmbedBuilder()
    .setColor(0x58a6ff)
    .setTitle(`${chapter.series_title} - Chapitre ${progressNo} ${titleSuffix}`)
    .setTimestamp(new Date())
    .setFooter({
      text: `${user?.username || 'Membre du staff'} · Validation`,
      ...(user?.displayAvatarURL ? { iconURL: user.displayAvatarURL({ size: 64 }) } : {})
    });
  if (chapter.cover_url) embed.setThumbnail(chapter.cover_url);
  return embed;
}
function makeRows(chapter) {
  const row = new ActionRowBuilder();
  roles.forEach(role => {
    const button = new ButtonBuilder()
      .setCustomId(`validate:${role.key}:${chapter.id}`)
      .setLabel(`${role.label} (${Number(chapter[`${role.key}_count`] ?? (chapter[role.done] ? 1 : 0))})`)
      .setStyle(ButtonStyle.Secondary);
    row.addComponents(button);
  });
  // Les fiches sont publiques : aucun bouton de gestion n'y apparaît.
  // Les commandes de gestion ouvrent ces boutons dans un message éphémère réservé aux gestionnaires.
  return [row];
}
function makeManagementRows(chapter, adminOnly = false) {
  const buttons = [
    new ButtonBuilder().setCustomId(`staffedit:open:${chapter.id}`).setLabel('Modifier le staff').setEmoji('✏️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`chapteredit:open:${chapter.id}`).setLabel('Modifier la fiche').setStyle(ButtonStyle.Primary)
  ];
  // Le bouton de modification des tarifs n'est même pas envoyé aux Managers.
  if (adminOnly) buttons.push(new ButtonBuilder().setCustomId(`tariffedit:open:${chapter.id}`).setLabel('Modifier les tarifs').setStyle(ButtonStyle.Secondary));
  return [new ActionRowBuilder().addComponents(...buttons)];
}
module.exports = { roles, makeEmbed, makeNotificationEmbed, makeRows, makeManagementRows };
