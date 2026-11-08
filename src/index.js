require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const {
  Client, GatewayIntentBits, Events, ModalBuilder, TextInputBuilder, TextInputStyle,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, MessageFlags, StringSelectMenuBuilder, UserSelectMenuBuilder, RoleSelectMenuBuilder, ChannelSelectMenuBuilder
} = require('discord.js');
const getDb = require('./database');
const { getDriveClient, CREDENTIALS_PATH, TOKEN_PATH } = require('./google-drive');
const { makeEmbed, makeNotificationEmbed, makeRows, makeManagementRows, roles } = require('./ui');
const { makePanel, makeLauncher } = require('./panel');

const DATA_DIR = path.join(__dirname, '..', 'data');
const COVERS_DIR = path.join(DATA_DIR, 'couvertures-series');
fs.mkdirSync(path.join(DATA_DIR, 'fiches'), { recursive: true });
fs.mkdirSync(COVERS_DIR, { recursive: true });

function safeFolderName(value) {
  return String(value || 'serie').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'serie';
}

async function saveSeriesCoverLocally(guildId, title, attachment) {
  // Copie locale de la couverture pour l'archivage ; Discord reste la source d'affichage.
  const response = await fetch(attachment.url);
  if (!response.ok) throw new Error(`Téléchargement de couverture impossible (HTTP ${response.status}).`);
  const contentType = response.headers.get('content-type') || attachment.contentType || 'image/png';
  const ext = contentType.includes('webp') ? '.webp' : contentType.includes('jpeg') ? '.jpg' : contentType.includes('gif') ? '.gif' : '.png';
  const guildFolder = path.join(COVERS_DIR, safeFolderName(guildId));
  fs.mkdirSync(guildFolder, { recursive: true });
  const destination = path.join(guildFolder, `${safeFolderName(title)}${ext}`);
  fs.writeFileSync(destination, Buffer.from(await response.arrayBuffer()));
  return destination;
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const roleKeys = new Set(roles.map(r => r.key));
const managerRoleId = process.env.MANAGER_ROLE_ID;
const teamRemovalTargets = new Map();

// Accepte les identifiants Discord enregistrés comme ID brut, mention (<@...>),
// objet utilisateur { id }, ou chaîne contenant une mention. Les anciennes fiches
// peuvent avoir un format légèrement différent ; on extrait le snowflake plutôt
// que de rejeter toute la valeur avec un filtre trop strict.
function normalizeDiscordUserId(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') value = value.id ?? value.user_id ?? value.userId ?? '';
  const raw = String(value).trim();
  const match = raw.match(/\d{15,22}/);
  return match ? match[0] : null;
}

function isAdmin(interaction) {
  // memberPermissions est la source normale pour une interaction de serveur.
  // Fallback sur les permissions du membre si nécessaire.
  try {
    if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return true;
    if (interaction.member?.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  } catch (_) {}
  return false;
}
function hasConfiguredPermission(interaction, permissionKey) {
  try {
    const db = getDb(interaction.guildId);
    const userOverride = db.listUserPermissions(interaction.user.id).find(item => item.permission_key === permissionKey);
    if (userOverride) return userOverride.effect === 'allow';
    const roleIds = interaction.member?.roles?.cache?.keys ? [...interaction.member.roles.cache.keys()] : [];
    return roleIds.some(roleId => db.listRolePermissions(roleId).some(item => item.permission_key === permissionKey && item.allowed));
  } catch (_) { return false; }
}
function canManage(interaction) {
  if (isAdmin(interaction)) return true;
  return Boolean((managerRoleId && interaction.member?.roles?.cache?.has(managerRoleId)) || hasConfiguredPermission(interaction, 'projects.manage') || hasConfiguredPermission(interaction, 'chapters.manage') || hasConfiguredPermission(interaction, 'team.manage'));
}
function isModerator(interaction) {
  // Les modérateurs disposant de permissions de modération peuvent annuler une validation.
  try {
    const permissions = interaction.memberPermissions || interaction.member?.permissions;
    return Boolean(permissions?.has?.(PermissionFlagsBits.ManageMessages) || permissions?.has?.(PermissionFlagsBits.ModerateMembers));
  } catch (_) { return false; }
}
function canRemoveValidation(interaction) {
  return isAdmin(interaction) || isModerator(interaction) || hasConfiguredPermission(interaction, 'validations.remove') || hasConfiguredPermission(interaction, 'validations.manage');
}
function denyAdmin(interaction) {
  return interaction.reply({ content: '🔒 **Action réservée à la modération**\nPour effectuer cette action, tu dois être administrateur ou disposer de la permission **Gérer les messages** ou **Exclure temporairement des membres**. Si tu penses devoir y avoir accès, contacte un administrateur du serveur.', flags: MessageFlags.Ephemeral });
}
function denyManager(interaction) {
  return interaction.reply({ content: '🔒 **Accès refusé — gestion des fiches**\nCette action est réservée aux administrateurs et aux membres possédant le rôle Manager configuré pour le bot. Contacte un administrateur si tu as besoin d’effectuer cette opération.', flags: MessageFlags.Ephemeral });
}
function roleLabel(role) {
  return ({ trad: 'Traduction', check: 'Check', clean: 'Clean', edit: 'Edit', qc: 'QC' })[role] || String(role).toUpperCase();
}
function pluralValidation(count) { return `${count} validation${count === 1 ? '' : 's'}`; }
function textInput(id, label, value = '', required = false, style = TextInputStyle.Short, maxLength = 400) {
  const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(maxLength);
  if (value !== undefined && value !== null && String(value).length) input.setValue(String(value).slice(0, maxLength));
  return new ActionRowBuilder().addComponents(input);
}
function validHttpUrl(value) {
  if (!value) return true;
  try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:'; } catch { return false; }
}
async function refreshPostedMessage(chapter, guildId) {
  if (!chapter.posted_channel || !chapter.posted_message) return;
  try {
    const channel = await client.channels.fetch(chapter.posted_channel);
    const message = await channel.messages.fetch(chapter.posted_message);
    await message.edit({ embeds: [makeEmbed(chapter)], components: makeRows(chapter) });
  } catch (e) { console.warn('Impossible de mettre à jour l’ancienne fiche publiée :', e.message); }
}
async function findChapter(interaction) {
  const db = getDb(interaction.guildId);
  const title = interaction.options.getString('serie');
  const no = interaction.options.getInteger('chapitre');
  const chapter = db.getChapter.get(title, no);
  if (!chapter) await interaction.reply({ content: `Fiche introuvable pour **${title}**, chapitre **${no}**.`, flags: MessageFlags.Ephemeral });
  return chapter;
}

function extractDriveFileId(value) {
  try {
    const url = new URL(value);
    if (!['drive.google.com', 'docs.google.com'].includes(url.hostname)) return null;
    const folder = url.pathname.match(/\/folders\/([\w-]+)/);
    const file = url.pathname.match(/\/file\/d\/([\w-]+)/);
    const docs = url.pathname.match(/\/(?:document|spreadsheets|presentation)\/d\/([\w-]+)/);
    return folder?.[1] || file?.[1] || docs?.[1] || url.searchParams.get('id') || null;
  } catch { return null; }
}
function validGoogleEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function showStatsRanking(interaction, db, page = 0, edit = false) {
  const all = db.getStatsRanking('all', 1000);
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(all.length / pageSize));
  page = Math.min(Math.max(0, page), pageCount - 1);
  const entries = all.slice(page * pageSize, (page + 1) * pageSize);
  const lines = await Promise.all(entries.map(async (r, i) => {
    let displayName = `<@${r.discord_user_id}>`;
    try { const member = await interaction.guild.members.fetch(r.discord_user_id); displayName = member.displayName; } catch (_) {
      try { displayName = (await client.users.fetch(r.discord_user_id)).username; } catch (_) {}
    }
    const rank = page * pageSize + i + 1;
    const prefix = ['🥇', '🥈', '🥉'][rank - 1] || `**${rank}.**`;
    return `${prefix} <@${r.discord_user_id}> — **${r.total}** validations`;
  }));
  const embed = makeEmbed({ series_title: 'Classement', chapter_no: 0, cover_url: '' });
  embed.setFields([]);
  embed.setTitle(`📊 Statistiques globales\n🏆 Classement global (${all.length} membre(s))`)
    .setDescription(lines.join('\n') || 'Aucune validation enregistrée pour le classement.')
    .setColor(0x8e44ad)
    .setFooter({ text: `Page ${page + 1}/${pageCount} • Boutons : détails et navigation • ${new Date().toLocaleString('fr-FR')}` });
  const rows = [];
  for (let i = 0; i < entries.length; i += 5) {
    rows.push(new ActionRowBuilder().addComponents(entries.slice(i, i + 5).map((r, j) => {
      const rank = page * pageSize + i + j + 1;
      let name = `${rank}. ${r.discord_user_id}`;
      try { name = `${rank}. ${interaction.guild.members.cache.get(r.discord_user_id)?.displayName || r.discord_user_id}`; } catch (_) {}
      return new ButtonBuilder().setCustomId(`stats:user:${r.discord_user_id}`).setLabel(name.slice(0, 80)).setStyle(ButtonStyle.Secondary);
    })));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`stats:prev:${page}`).setLabel('◀️ Précédent').setStyle(ButtonStyle.Primary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId(`stats:next:${page}`).setLabel('Suivant ▶️').setStyle(ButtonStyle.Primary).setDisabled(page >= pageCount - 1)
  ));
  const payload = { embeds: [embed], components: rows };
  if (edit) return interaction.editReply(payload);
  return interaction.reply(payload);
}

async function showMemberStats(interaction, db, user, edit = false) {
  const rows = db.getMemberStats(user.id);
  let month = 0, week = 0, total = 0;
  for (const row of rows) { total += Number(row.total || 0); month += Number(row.month_total || 0); week += Number(row.week_total || 0); }
  const roleNames = { trad: 'Trad', check: 'Check', clean: 'Clean', edit: 'Edit', qc: 'Qedit' };
  const roleSummary = ['trad', 'check', 'clean', 'edit', 'qc'].map(role => `${roleNames[role]}: ${rows.filter(r => r.role === role).reduce((n, r) => n + Number(r.total || 0), 0)}`).join(' • ');
  const seriesRows = db.getMemberSeriesStats(user.id);
  const bySeries = new Map();
  for (const row of seriesRows) { if (!bySeries.has(row.series_title)) bySeries.set(row.series_title, {}); bySeries.get(row.series_title)[row.role] = Number(row.total || 0); }
  let targetMember = null;
  try { targetMember = await interaction.guild.members.fetch(user.id); } catch (_) {}
  const seriesLines = [];
  for (const item of db.listSeriesNames()) {
    const title = item.series_title;
    const counts = bySeries.get(title) || {};
    const access = db.getSeriesAccess(title);
    const channel = access?.channel_id ? await interaction.guild.channels.fetch(access.channel_id).catch(() => null) : null;
    const hasRole = Boolean(targetMember && access?.role_id && targetMember.roles.cache.has(access.role_id));
    const canView = Boolean(targetMember && channel?.permissionsFor(targetMember)?.has(PermissionFlagsBits.ViewChannel));
    const allowed = Boolean(targetMember && (hasRole || canView || targetMember.permissions?.has(PermissionFlagsBits.Administrator) || (managerRoleId && targetMember.roles.cache.has(managerRoleId))));
    // N'afficher que les séries auxquelles ce membre a réellement accès.
    // Les séries sans accès ne sont plus listées dans les statistiques membre.
    if (!allowed) continue;
    const detail = Object.entries(counts).map(([role, n]) => `${roleNames[role] || role}: ${n}`).join(', ');
    // Pour une série accessible et associée à un salon, rendre son nom cliquable
    // vers le salon Discord. Les séries inaccessibles restent sans lien.
    const safeTitle = String(title).replace(/\\/g, '\\\\').replace(/\]/g, '\\]').replace(/\[/g, '\\[').replace(/\)/g, '\\)').replace(/\(/g, '\\(');
    // Le filtre ci-dessus porte sur le membre dont on consulte la fiche.
    // Le libellé du lien, lui, dépend des droits du lecteur actuel.
    const viewerMember = interaction.member;
    const viewerCanView = Boolean(viewerMember && channel?.permissionsFor(viewerMember)?.has(PermissionFlagsBits.ViewChannel));
    const viewerIsAdmin = Boolean(viewerMember?.permissions?.has(PermissionFlagsBits.Administrator));
    const viewerIsManager = Boolean(managerRoleId && viewerMember?.roles?.cache?.has(managerRoleId));
    const label = (!viewerCanView && !viewerIsAdmin && !viewerIsManager) ? 'Aucun accès' : safeTitle;
    const seriesLabel = channel
      ? `[**${label}**](https://discord.com/channels/${interaction.guildId}/${channel.id})`
      : `**${label}**`;
    seriesLines.push(`📚 • ${seriesLabel} — ${detail || 'Aucune validation'}`);
  }
  const embed = makeEmbed({ series_title: `Statistiques pour ${user.username}`, chapter_no: 0, cover_url: '' });
  embed.setFields([]);
  embed.setTitle(`📊 Statistiques pour ${user.username}`).setDescription(null).setColor(0x8e44ad).addFields(
    { name: '👤 Utilisateur', value: `<@${user.id}>`, inline: true },
    { name: '📈 Total', value: `**${total}** validations`, inline: true },
    { name: '📅 Ce mois-ci', value: `**${month}** validations`, inline: true },
    { name: '📆 Semaine dernière', value: `**${week}** validations`, inline: true },
    { name: '🛠️ Répartition par rôle', value: roleSummary || 'Aucune validation enregistrée', inline: false },
    { name: '📚 Détails par série', value: (seriesLines.join('\n').slice(0, 3900) || 'Aucune série enregistrée.') }
  ).setFooter({ text: 'Appuyez sur un bouton pour revenir au classement ou actualiser ces statistiques.' });
  const components = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('stats:back:0').setLabel('🏆 Retour au classement').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`stats:refresh:${user.id}`).setLabel('🔄 Actualiser').setStyle(ButtonStyle.Primary)
  )];
  const payload = { embeds: [embed], components };
  if (edit) return interaction.editReply(payload);
  return interaction.reply(payload);
}

function getGuildSetting(db, key, fallback = null) {
  const row = db.db.prepare('SELECT setting_value FROM guild_settings WHERE setting_key = ?').get(key);
  return row ? row.setting_value : fallback;
}
function setGuildSetting(db, key, value) {
  if (value === null || value === undefined) db.db.prepare('DELETE FROM guild_settings WHERE setting_key = ?').run(key);
  else db.db.prepare(`INSERT INTO guild_settings(setting_key, setting_value, updated_at) VALUES(?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = CURRENT_TIMESTAMP`).run(key, String(value));
}
function makeSettingsPayload(db) {
  const enabled = getGuildSetting(db, 'reminders_enabled', '0') === '1';
  const channelId = getGuildSetting(db, 'reminders_channel');
  const delay = getGuildSetting(db, 'reminders_delay_hours', '24');
  const repeat = getGuildSetting(db, 'reminders_repeat_hours', '24');
  const credentialsReady = fs.existsSync(CREDENTIALS_PATH);
  const tokenReady = fs.existsSync(TOKEN_PATH);
  const driveStatus = credentialsReady && tokenReady ? '🟢 Fichiers OAuth présents' : credentialsReady ? '🟠 Identifiants présents, autorisation Google à effectuer' : '🔴 Identifiants OAuth absents';
  const notificationRoles = [['trad_check', 'Trad + Check'], ['clean_edit', 'Clean + Edit + QC']];
  const notificationLines = notificationRoles.map(([key, label]) => { const id = db.getNotificationChannel(key); return `• **${label} :** ${id ? `<#${id}>` : 'Non configuré'}`; });
  const roleMenu = new StringSelectMenuBuilder().setCustomId('rubis30:settings-notif-role').setPlaceholder('Choisir un groupe de notification').addOptions(notificationRoles.map(([key, label]) => ({ label, value: key, description: `Définir le salon commun pour ${label}` })));
  const rows = [
    new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId('rubis30:settings-channel').setPlaceholder('Choisir le salon des rappels').setMinValues(1).setMaxValues(1).setChannelTypes(0)),
    new ActionRowBuilder().addComponents(roleMenu),
    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:settings-enable').setLabel('Activer les rappels').setStyle(ButtonStyle.Success).setDisabled(enabled || !channelId), new ButtonBuilder().setCustomId('rubis30:settings-disable').setLabel('Désactiver les rappels').setStyle(ButtonStyle.Danger).setDisabled(!enabled), new ButtonBuilder().setCustomId('rubis30:settings-refresh').setLabel('Actualiser').setStyle(ButtonStyle.Secondary)),
    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:settings-drive-check').setLabel('Vérifier la connexion Drive').setStyle(ButtonStyle.Primary), new ButtonBuilder().setCustomId('rubis30:settings-back').setLabel('Retour au panneau').setStyle(ButtonStyle.Secondary))
  ];
  const content = `⚙️ **Paramètres du serveur**\n\n**🔔 Rappels automatiques**\nÉtat : **${enabled ? 'Activés' : 'Désactivés'}**\nSalon : ${channelId ? `<#${channelId}>` : '**Non configuré**'}\nPremier rappel : **${delay} h** • Répétition : **${repeat} h**\nLes délais se règlent avec les commandes \`/rappels delai\` et \`/rappels repetition\`.\n\n**📣 Salons de notification par poste**\n${notificationLines.join('\n')}\nSélectionne un groupe pour lui attribuer un salon commun.\n\n**📁 Google Drive**\nÉtat local : **${driveStatus}**\n• Ajoute le fichier OAuth \`credentials.json\` à la racine du bot.\n• Lance \`npm run drive-auth\` une fois pour autoriser le compte Google propriétaire des dossiers.\n• Chaque série conserve son lien Drive dans sa fiche.\n• Les membres associent leur adresse avec \`/setdrive email\`, puis un gestionnaire lance \`/setdrive partager\` pour accorder les accès.`;
  return { content, embeds: [], components: rows };
}
async function scanReminders() {
  for (const guild of client.guilds.cache.values()) {
    try {
      const db = getDb(guild.id);
      if (getGuildSetting(db, 'reminders_enabled', '0') !== '1') continue;
      const channelId = getGuildSetting(db, 'reminders_channel');
      if (!channelId) continue;
      const delayHours = Math.max(1, Math.min(168, Number(getGuildSetting(db, 'reminders_delay_hours', '24')) || 24));
      const repeatHours = Math.max(1, Math.min(168, Number(getGuildSetting(db, 'reminders_repeat_hours', '24')) || 24));
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased() || !channel.send) continue;
      const rows = db.db.prepare(`SELECT * FROM chapters WHERE updated_at <= datetime('now', ?)
        ORDER BY updated_at ASC LIMIT 100`).all(`-${delayHours} hours`);
      for (const chapter of rows) {
        for (const role of ['trad', 'check', 'clean', 'edit', 'qc']) {
          const assigned = normalizeDiscordUserId(chapter[`${role}_user`]);
          if (!assigned || Number(chapter[`${role}_done`] || 0) === 1) continue;
          const sent = db.db.prepare('SELECT last_sent_at FROM reminder_events WHERE chapter_id = ? AND role = ?').get(chapter.id, role);
          // Premier rappel après delayHours, puis rappels espacés de repeatHours tant que le poste reste en attente.
          if (sent && sent.last_sent_at > new Date(Date.now() - repeatHours * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19)) continue;
          await channel.send({ content: `⏰ <@${assigned}> — **${chapter.series_title}**, chapitre **${chapter.chapter_no}** : étape **${roleLabel(role)}** toujours en attente. ${sent ? `Nouveau rappel (toutes les ${repeatHours} h).` : `Premier rappel après ${delayHours} h.`}`, allowedMentions: { users: [assigned] } });
          db.db.prepare('INSERT OR REPLACE INTO reminder_events(chapter_id, role, last_sent_at) VALUES(?, ?, CURRENT_TIMESTAMP)').run(chapter.id, role);
        }
      }
    } catch (error) { console.error(`Erreur rappels (${guild.id}) :`, error.message); }
  }
}
client.once(Events.ClientReady, ready => console.log(`Connecté en tant que ${ready.user.tag}`));
client.once(Events.ClientReady, () => { scanReminders().catch(console.error); setInterval(() => scanReminders().catch(console.error), 30 * 60 * 1000); });
client.on('error', error => console.error('Erreur du client Discord (le bot reste actif) :', error));
process.on('unhandledRejection', reason => console.error('Promesse rejetée non gérée (bot protégé) :', reason));
client.on(Events.InteractionCreate, async interaction => {
  // Les réponses éphémères ordinaires disparaissent après le délai configuré.
  // Le panneau /fiche-admin gestion et les étapes de modification restent visibles
  // pendant le travail ; seul le message final (sans composants) est supprimé après le délai.
  const noticeSeconds = Math.max(3, Math.min(60, Number.parseInt(process.env.BOT_NOTICE_DELETE_SECONDS || '10', 10) || 10));
  const isManagementFlow = () => {
    const id = String(interaction.customId || '');
    return ['staffedit:', 'chapteredit:', 'tariffedit:', 'rubis30:'].some(prefix => id.startsWith(prefix));
  };
  const isManagementCommand = () => {
    try { return (interaction.commandName === 'fiche-admin' && interaction.options.getSubcommand(false) === 'gestion') || interaction.commandName === 'panel'; }
    catch (_) { return false; }
  };
  const hasComponents = options => Array.isArray(options?.components) && options.components.length > 0;
  // Certaines interactions (notamment l'autocomplétion) n'exposent pas reply().
  // Les réponses éphémères créées avec deferReply/editReply doivent elles aussi
  // disparaître après le délai configuré (reply seul ne couvre pas ce parcours).
  let deferredEphemeral = false;
  if (typeof interaction.deferReply === 'function') {
    const originalDeferReply = interaction.deferReply.bind(interaction);
    interaction.deferReply = async options => {
      const flags = options && typeof options === 'object' ? options.flags : undefined;
      deferredEphemeral = flags === MessageFlags.Ephemeral || (typeof flags === 'number' && (flags & MessageFlags.Ephemeral) === MessageFlags.Ephemeral);
      return originalDeferReply(options);
    };
  }
  if (typeof interaction.editReply === 'function') {
    const originalEditReply = interaction.editReply.bind(interaction);
    interaction.editReply = async options => {
      const result = await originalEditReply(options);
      if (deferredEphemeral && !hasComponents(options)) {
        setTimeout(() => interaction.deleteReply().catch(() => {}), noticeSeconds * 1000).unref?.();
      }
      return result;
    };
  }
  // Ne remplacer reply que lorsqu'elle existe, afin d'éviter un crash sur .bind.
  if (typeof interaction.reply === 'function') {
    const originalReply = interaction.reply.bind(interaction);
    interaction.reply = async options => {
      try {
        // Long-running button handlers acknowledge with deferReply first; their
        // later reply() calls are transparently converted to editReply().
        const result = interaction.deferred
          ? await interaction.editReply(options)
          : interaction.replied
            ? await interaction.followUp(options)
            : await originalReply(options);
        const flags = typeof options === 'object' && options ? options.flags : undefined;
        const ephemeral = flags === MessageFlags.Ephemeral || (typeof flags === 'number' && (flags & MessageFlags.Ephemeral) === MessageFlags.Ephemeral);
        const keepManagementPanel = isManagementCommand() || (isManagementFlow() && hasComponents(options)) || (String(interaction.customId || '').startsWith('rubis30:') && hasComponents(options));
        if (ephemeral && !keepManagementPanel) {
          setTimeout(() => interaction.deleteReply().catch(() => {}), noticeSeconds * 1000).unref?.();
        }
        return result;
      } catch (error) {
        if (error?.code === 10062 || error?.rawError?.code === 10062) {
          console.warn('Interaction Discord expirée (10062) : réponse ignorée sans arrêter le bot.');
          return null;
        }
        throw error;
      }
    };
  }
  const originalUpdate = interaction.update?.bind(interaction);
  if (originalUpdate) interaction.update = async options => {
    const wasEphemeral = Boolean(interaction.message?.flags?.has?.(MessageFlags.Ephemeral));
    try {
      const result = await originalUpdate(options);
      // Garder les menus de gestion tant qu'il reste des choix à effectuer.
      // Quand l'action est terminée (components: []), supprimer le résultat après le délai.
      if (wasEphemeral && !(isManagementFlow() && hasComponents(options))) {
        setTimeout(() => interaction.deleteReply().catch(() => {}), noticeSeconds * 1000).unref?.();
      }
      return result;
    } catch (error) {
      // Les menus/boutons peuvent survivre à la suppression du message d'origine.
      // Discord renvoie alors 10008 (Unknown Message). On ne laisse pas cette
      // situation faire planter le processus : on répond en privé si possible.
      if (error?.code === 10008 || error?.rawError?.code === 10008 || error?.status === 404) {
        console.warn('Interaction ignorée : le message du menu a été supprimé ou a expiré (Discord 10008).');
        if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
          await interaction.reply({ content: '⌛ Ce menu a expiré ou son message a été supprimé. Relance la commande ou rouvre le panneau de gestion.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        return null;
      }
      throw error;
    }
  };
  try {
    if (!interaction.guildId) {
      if (interaction.isRepliable()) return interaction.reply({ content: 'Ce bot fonctionne dans un serveur Discord, pas en message privé.', flags: MessageFlags.Ephemeral });
      return;
    }
    const db = getDb(interaction.guildId);
    if (interaction.isAutocomplete()) {
      const focused = interaction.options.getFocused(true);
      if (focused.name === 'serie' || focused.name === 'nom') {
        const query = String(focused.value || '');
        const series = db.listSeries(query).map(s => ({ name: `${s.series_title} (dernier chap. ${s.latest_chapter})`.slice(0, 100), value: s.series_title.slice(0, 100) }));
        return interaction.respond(series.slice(0, 25));
      }
      return interaction.respond([]);
    }
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'panel') {
        const sub = interaction.options.getSubcommand();
        if (sub === 'ouvrir') return interaction.reply({ ...makePanel(db, interaction.guild.name), flags: MessageFlags.Ephemeral });
        if (sub === 'publier') {
          if (!canManage(interaction)) return denyManager(interaction);
          const channel = interaction.options.getChannel('salon');
          const message = await channel.send(makeLauncher());
          db.logAdminAction(interaction.user.id, 'panel.publish', channel.id, `message:${message.id}`);
          return interaction.reply({ content: `✅ Panneau d’accès publié dans ${channel}. Les utilisateurs ouvriront chacun leur interface privée.`, flags: MessageFlags.Ephemeral });
        }
      }
      if (interaction.commandName === 'stats') {
        const user = interaction.options.getUser('utilisateur');
        if (!user) return showStatsRanking(interaction, db, 0, false);
        return showMemberStats(interaction, db, user, false);
      }
      if (interaction.commandName === 'rappels') {
        if (!canManage(interaction)) return denyManager(interaction);
        const sub = interaction.options.getSubcommand();
        if (sub === 'activer') {
          if (!getGuildSetting(db, 'reminders_channel')) return interaction.reply({ content: '⚠️ Configure d’abord un salon avec `/rappels salon`.', flags: MessageFlags.Ephemeral });
          setGuildSetting(db, 'reminders_enabled', '1');
          return interaction.reply({ content: '✅ Les rappels automatiques sont activés.', flags: MessageFlags.Ephemeral });
        }
        if (sub === 'desactiver') {
          setGuildSetting(db, 'reminders_enabled', '0');
          return interaction.reply({ content: '🔕 Les rappels automatiques sont désactivés.', flags: MessageFlags.Ephemeral });
        }
        if (sub === 'salon') {
          const channel = interaction.options.getChannel('salon');
          setGuildSetting(db, 'reminders_channel', channel.id);
          return interaction.reply({ content: `✅ Salon des rappels défini sur ${channel}.`, flags: MessageFlags.Ephemeral });
        }
        if (sub === 'delai') {
          const hours = interaction.options.getInteger('heures');
          setGuildSetting(db, 'reminders_delay_hours', String(hours));
          return interaction.reply({ content: `✅ Premier rappel après **${hours} heure(s)** d’attente.`, flags: MessageFlags.Ephemeral });
        }
        if (sub === 'repetition') {
          const hours = interaction.options.getInteger('heures');
          setGuildSetting(db, 'reminders_repeat_hours', String(hours));
          return interaction.reply({ content: `✅ Les rappels suivants seront espacés de **${hours} heure(s)** tant que le poste reste en attente.`, flags: MessageFlags.Ephemeral });
        }
        if (sub === 'statut') {
          const enabled = getGuildSetting(db, 'reminders_enabled', '0') === '1';
          const channelId = getGuildSetting(db, 'reminders_channel');
          const hours = getGuildSetting(db, 'reminders_delay_hours', '24');
          const repeat = getGuildSetting(db, 'reminders_repeat_hours', '24');
          return interaction.reply({ content: `🔔 **Configuration des rappels**\n• État : ${enabled ? 'activés' : 'désactivés'}\n• Salon : ${channelId ? `<#${channelId}>` : 'non configuré'}\n• Premier rappel : ${hours} heure(s)\n• Répétition : toutes les ${repeat} heure(s)\n\nCommandes : \/rappels salon, \/rappels delai, \/rappels repetition, \/rappels activer, \/rappels desactiver.`, flags: MessageFlags.Ephemeral });
        }
        if (sub === 'tester') {
          const channelId = getGuildSetting(db, 'reminders_channel');
          if (!channelId) return interaction.reply({ content: '⚠️ Configure d’abord un salon avec `/rappels salon`.', flags: MessageFlags.Ephemeral });
          const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
          if (!channel?.isTextBased()) return interaction.reply({ content: '❌ Le salon configuré est introuvable ou inaccessible.', flags: MessageFlags.Ephemeral });
          await channel.send(`✅ Test des rappels de La Rubis Scantrad lancé par <@${interaction.user.id}>.`);
          return interaction.reply({ content: `✅ Message de test envoyé dans ${channel}.`, flags: MessageFlags.Ephemeral });
        }
      }
      if (interaction.commandName === 'notifications') {
        if (!canManage(interaction)) return denyManager(interaction);
        const sub = interaction.options.getSubcommand();
        if (sub === 'trad-check' || sub === 'clean-edit') {
          const channel = interaction.options.getChannel('salon');
          const group = sub === 'trad-check' ? 'trad_check' : 'clean_edit';
          const label = group === 'trad_check' ? 'Trad + Check' : 'Clean + Edit';
          db.setNotificationChannel(group, channel.id);
          return interaction.reply({ content: `✅ Les annonces **${label}** seront envoyées dans ${channel} pour **toutes les séries de ce serveur**.`, flags: MessageFlags.Ephemeral });
        }
        if (sub === 'statut') {
          const tradCheckChannel = db.getNotificationChannel('trad_check');
          const cleanEditChannel = db.getNotificationChannel('clean_edit');
          return interaction.reply({ content: `🔔 **Salons de notification**\n• Trad + Check : ${tradCheckChannel ? `<#${tradCheckChannel}>` : 'non configuré'}\n• Clean + Edit : ${cleanEditChannel ? `<#${cleanEditChannel}>` : 'non configuré'}\n\nConfigure avec \`/notifications trad-check\` et \`/notifications clean-edit\`.`, flags: MessageFlags.Ephemeral });
        }
        if (sub === 'retirer') {
          const group = interaction.options.getString('groupe');
          if (group === 'all') {
            db.setNotificationChannel('trad_check', null);
            db.setNotificationChannel('clean_edit', null);
            return interaction.reply({ content: '🔕 Les deux salons de notification ont été désactivés.', flags: MessageFlags.Ephemeral });
          }
          db.setNotificationChannel(group, null);
          const label = group === 'trad_check' ? 'Trad + Check' : 'Clean + Edit';
          return interaction.reply({ content: `🔕 Les notifications **${label}** sont désactivées.`, flags: MessageFlags.Ephemeral });
        }
      }
      if (interaction.commandName === 'validation-supprimer') {
        if (!canRemoveValidation(interaction)) return denyAdmin(interaction);
        const chapter = await findChapter(interaction);
        if (!chapter) return;
        const role = interaction.options.getString('poste');
        const current = Number(chapter[`${role}_count`] ?? 0);
        if (current <= 0) {
          return interaction.reply({ content: `ℹ️ Aucune validation supplémentaire à annuler pour **${role.toUpperCase()}** sur **${chapter.series_title} — chapitre ${chapter.chapter_no}**.`, flags: MessageFlags.Ephemeral });
        }
        const updated = db.decrementRoleCount(chapter.id, role);
        await refreshPostedMessage(updated, interaction.guildId);
        return interaction.reply({ content: `🗑️ Validation **${role.toUpperCase()}** annulée pour **${updated.series_title} — chapitre ${updated.chapter_no}**. Compteur : **${updated[`${role}_count`]}**. La fiche publiée a été actualisée.`, flags: MessageFlags.Ephemeral });
      }
      if (interaction.commandName === 'fiche') {
        const mapped = db.getSeriesByChannel(interaction.channelId);
        if (!mapped) return interaction.reply({ content: '⛔ Ce salon n’est associé à aucune série. Un gestionnaire doit d’abord utiliser `/serie salon`.', flags: MessageFlags.Ephemeral });
        const title = mapped.series_title;
        const channel = interaction.channel;
        const chapter = db.getLatestChapter(title);
        if (!chapter) return interaction.reply({ content: `Aucune fiche trouvée pour **${title}**.`, flags: MessageFlags.Ephemeral });
        if (!channel?.isTextBased()) return interaction.reply({ content: 'La commande doit être utilisée dans un salon textuel associé à une série.', flags: MessageFlags.Ephemeral });
        // Autoriser les administrateurs/gestionnaires ainsi que les membres du staff
        // effectivement affectés à la dernière fiche de cette série.
        const isAssignedStaff = ['trad_user', 'check_user', 'clean_user', 'edit_user', 'qc_user']
          .some(field => chapter[field] && String(chapter[field]) === interaction.user.id);
        if (!canManage(interaction) && !isAssignedStaff) {
          return interaction.reply({ content: '⛔ La commande /fiche est réservée aux administrateurs, gestionnaires et membres du staff affectés à la dernière fiche de cette série.', flags: MessageFlags.Ephemeral });
        }
        const message = await channel.send({ embeds: [makeEmbed(chapter)], components: makeRows(chapter) });
        db.setPostedMessage(chapter.id, channel.id, message.id);
        return interaction.reply({ content: `✅ Fiche de **${chapter.series_title} — chapitre ${chapter.chapter_no}** publiée dans ${channel}.`, flags: MessageFlags.Ephemeral });
      }
      if (interaction.commandName === 'fiche-admin') {
        const sub = interaction.options.getSubcommand();
        if (!canManage(interaction)) return denyManager(interaction);
        if (sub === 'creer') {
          const modal = new ModalBuilder().setCustomId('chapter:create').setTitle('Créer une fiche de chapitre')
            .addComponents(
              textInput('series_title', 'Titre de la série', '', true),
              textInput('chapter_no', 'Numéro du chapitre VA', '', true),
              textInput('va_url', 'Lien VA (http/https)', '', false),
              textInput('drive_url', 'Lien du dossier Drive (http/https)', '', false),
              textInput('cover_url', 'URL directe de la couverture (http/https)', '', false)
            );
          return interaction.showModal(modal);
        }
        if (sub === 'modifier') {
          const chapter = await findChapter(interaction); if (!chapter) return;
          const modal = new ModalBuilder().setCustomId(`chapter:edit:${chapter.id}`).setTitle('Modifier la fiche')
            .addComponents(
              textInput('series_title', 'Titre de la série', chapter.series_title, true),
              textInput('chapter_no', 'Numéro du chapitre', String(chapter.chapter_no), true),
              textInput('va_url', 'Lien VA', chapter.va_url, false),
              textInput('drive_url', 'Lien Drive', chapter.drive_url, false),
              textInput('cover_url', 'URL directe de la couverture', chapter.cover_url, false)
            );
          return interaction.showModal(modal);
        }
        if (sub === 'gestion') {
          const title = interaction.options.getString('serie');
          const db = getDb(interaction.guildId);
          const chapter = db.getLatestChapter(title);
          if (!chapter) return interaction.reply({ content: `Aucune fiche trouvée pour la série **${title}**.`, flags: MessageFlags.Ephemeral });
          return interaction.reply({ content: `🔐 **Gestion réservée — ${chapter.series_title} · dernière fiche (chapitre ${chapter.chapter_no})**
Le panneau gère la dernière fiche enregistrée de cette série. Ces commandes sont privées.`, components: makeManagementRows(chapter, isAdmin(interaction)), flags: MessageFlags.Ephemeral });
        }
      }
      if (interaction.commandName === 'staff' && interaction.options.getSubcommand() === 'attribuer') {
        if (!canManage(interaction)) return denyManager(interaction);
        const chapter = await findChapter(interaction); if (!chapter) return;
        const role = interaction.options.getString('poste');
        const user = interaction.options.getUser('membre');
        const pay = interaction.options.getNumber('tarif');
        if (pay !== null && !isAdmin(interaction)) return denyAdmin(interaction);
        const updated = db.assignStaff(chapter.id, role, user ? user.id : undefined, pay ?? undefined);
        await refreshPostedMessage(updated, interaction.guildId);
        const assignmentText = user ? `Membre : <@${user.id}>.` : 'Attribution conservée.';
        const payText = pay !== null ? ` Tarif : ${Number(pay).toFixed(2).replace('.', ',')} €.` : '';
        return interaction.reply({ content: `✅ Poste **${role.toUpperCase()}** mis à jour pour **${updated.series_title} ${updated.chapter_no}**. ${assignmentText}${payText}`, flags: MessageFlags.Ephemeral });
      }
      if (interaction.commandName === 'staff' && interaction.options.getSubcommand() === 'tarif') {
        if (!isAdmin(interaction)) return denyAdmin(interaction);
        const chapter = await findChapter(interaction); if (!chapter) return;
        const role = interaction.options.getString('poste');
        const pay = interaction.options.getNumber('montant');
        const updated = db.assignStaff(chapter.id, role, undefined, pay);
        await refreshPostedMessage(updated, interaction.guildId);
        return interaction.reply({ content: `Tarif **${role.toUpperCase()}** mis à jour pour **${updated.series_title} ${updated.chapter_no}** : **${Number(pay).toFixed(2).replace('.', ',')} €**.`, flags: MessageFlags.Ephemeral });
      }
      if (interaction.commandName === 'staff' && interaction.options.getSubcommand() === 'retirer') {
        if (!canManage(interaction)) return denyManager(interaction);
        const chapter = await findChapter(interaction); if (!chapter) return;
        const role = interaction.options.getString('poste');
        const updated = db.removeStaff(chapter.id, role);
        await refreshPostedMessage(updated, interaction.guildId);
        return interaction.reply({ content: `✅ Attribution du poste **${role.toUpperCase()}** retirée pour **${updated.series_title} ${updated.chapter_no}**.`, flags: MessageFlags.Ephemeral });
      }
      if (interaction.commandName === 'serie-acces') {
        if (!canManage(interaction)) return denyManager(interaction);
        const sub = interaction.options.getSubcommand();
        if (sub === 'statut') {
          const accessRows = db.listSeriesAccess();
          const managerLine = managerRoleId ? `• Rôle Manager : <@&${managerRoleId}> (accès visibilité activé)` : '• Rôle Manager : non configuré dans MANAGER_ROLE_ID';
          const body = accessRows.length
            ? accessRows.map(item => `• **${item.series_title}** — rôle <@&${item.role_id}> — salon <#${item.channel_id}>`).join('\n')
            : 'Aucune association rôle/salon configurée pour le moment.';
          return interaction.reply({ content: `🔐 **Accès aux salons des séries**\n${body}\n\n${managerLine}\n\nSeule la permission **Voir le salon** est gérée par cette fonctionnalité ; les autres permissions existantes sont conservées.`, flags: MessageFlags.Ephemeral });
        }
        if (sub === 'configurer') {
          const title = interaction.options.getString('serie').trim();
          const role = interaction.options.getRole('role');
          const channel = interaction.options.getChannel('salon');
          const exists = db.listSeriesNames().some(item => item.series_title.toLowerCase() === title.toLowerCase());
          if (!exists) return interaction.reply({ content: `⛔ Série **${title}** introuvable. Crée d’abord une fiche pour cette série.`, flags: MessageFlags.Ephemeral });
          if (!role || role.id === interaction.guild.roles.everyone.id || role.managed) {
            return interaction.reply({ content: '⛔ Choisis un rôle Discord existant et non géré par une intégration. Le rôle @everyone ne peut pas être utilisé comme rôle de série.', flags: MessageFlags.Ephemeral });
          }
          if (!channel || channel.guildId !== interaction.guildId || !channel.isTextBased() || !channel.permissionOverwrites) {
            return interaction.reply({ content: '⛔ Choisis un salon textuel existant de ce serveur.', flags: MessageFlags.Ephemeral });
          }
          const botMember = interaction.guild.members.me || await interaction.guild.members.fetchMe();
          if (!botMember.permissions?.has(PermissionFlagsBits.ManageChannels)) {
            return interaction.reply({ content: `⛔ Le bot doit avoir la permission **Gérer les salons** dans ${channel}.`, flags: MessageFlags.Ephemeral });
          }
          const managerRole = managerRoleId ? await interaction.guild.roles.fetch(managerRoleId).catch(() => null) : null;
          const wasSynced = Boolean(channel.permissionsLocked);
          try {
            // Ne toucher qu'au bit ViewChannel : les permissions d'écriture, pièces jointes,
            // historique, etc. déjà définies sur chaque overwrite sont laissées intactes.
            await channel.permissionOverwrites.edit(role, { ViewChannel: true }, { reason: `Accès à la série ${title} — rôle de série` });
            if (managerRole) {
              await channel.permissionOverwrites.edit(managerRole, { ViewChannel: true }, { reason: 'Accès global du rôle Manager La Rubis Scantrad' });
            }
            // Appliquer le refus @everyone en dernier afin de réduire le risque de verrouiller
            // temporairement le salon si l'une des autorisations de rôle échoue.
            await channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { ViewChannel: false }, { reason: `Salon privé de la série ${title} — configuration La Rubis Scantrad` });
            db.setSeriesChannel(title, channel.id);
            db.setSeriesAccess(title, role.id, channel.id);
          } catch (error) {
            console.error(`[SERIE-ACCES] Impossible de configurer ${title}:`, error.message);
            return interaction.reply({ content: `⛔ Impossible de configurer les accès de ${channel}. Vérifie que le bot possède **Gérer les salons** et que ses permissions lui permettent de modifier ce salon. Détail : ${error.message.slice(0, 250)}`, flags: MessageFlags.Ephemeral });
          }
          const managerNotice = managerRoleId
            ? (managerRole ? `Le rôle Manager <@&${managerRole.id}> conserve l’accès.` : '⚠️ Le rôle indiqué dans `MANAGER_ROLE_ID` est introuvable sur ce serveur ; vérifie le `.env`.')
            : '⚠️ Aucun `MANAGER_ROLE_ID` n’est configuré : les administrateurs gardent l’accès, mais configure ce paramètre pour que les Managers voient tous les salons.';
          const syncNotice = wasSynced ? '\nℹ️ Ce salon était synchronisé avec sa catégorie. Pour appliquer un accès propre à cette série, ses permissions peuvent désormais être désynchronisées de la catégorie ; les autres permissions du salon sont conservées.' : '';
          return interaction.reply({ content: `✅ Accès configuré pour **${title}**.\n• Salon : ${channel}\n• Rôle de série : <@&${role.id}>\n• Les membres ayant ce rôle peuvent voir le salon ; ceux qui perdent le rôle perdent cet accès automatiquement.\n• Les administrateurs conservent l’accès.\n${managerNotice}\n• Seule la permission **Voir le salon** a été modifiée ; les autres permissions existantes sont conservées.${syncNotice}`, flags: MessageFlags.Ephemeral });
        }
      }
      if (interaction.commandName === 'serie' && interaction.options.getSubcommand() === 'salon') {
        if (!canManage(interaction)) return denyManager(interaction);
        const title = interaction.options.getString('serie').trim();
        const channel = interaction.options.getChannel('salon');
        const exists = db.listSeriesNames().some(item => item.series_title.toLowerCase() === title.toLowerCase());
        if (!exists) return interaction.reply({ content: `Série **${title}** introuvable. Crée d'abord une fiche pour cette série.`, flags: MessageFlags.Ephemeral });
        db.setSeriesChannel(title, channel.id);
        return interaction.reply({ content: `✅ Le salon <#${channel.id}> est maintenant associé à la série **${title}**. Dans ce salon, la commande /fiche affichera automatiquement la dernière fiche de cette série.`, flags: MessageFlags.Ephemeral });
      }
      if (interaction.commandName === 'serie' && interaction.options.getSubcommand() === 'couverture') {
        if (!canManage(interaction)) return denyManager(interaction);
        const title = interaction.options.getString('serie').trim();
        const attachment = interaction.options.getAttachment('image');
        if (!attachment || !attachment.contentType?.startsWith('image/')) {
          return interaction.reply({ content: 'Le fichier envoyé doit être une image (PNG, JPG, WEBP, etc.).', flags: MessageFlags.Ephemeral });
        }
        try { await saveSeriesCoverLocally(interaction.guildId, title, attachment); }
        catch (error) { console.warn(`[COUVERTURE] Copie locale impossible pour ${title}: ${error.message}`); }
        const chapters = db.setSeriesCover(title, attachment.url);
        for (const chapter of chapters) await refreshPostedMessage(chapter, interaction.guildId);
        return interaction.reply({ content: `✅ Couverture mise à jour pour **${title}**. Elle sera utilisée pour les nouveaux chapitres et les fiches déjà enregistrées.`, flags: MessageFlags.Ephemeral });
      }
      if (interaction.commandName === 'setdrive') {
        const sub = interaction.options.getSubcommand();
        if (sub === 'email') {
          const email = interaction.options.getString('adresse').trim().toLowerCase();
          if (!validGoogleEmail(email)) return interaction.reply({ content: '⛔ Cette adresse e-mail ne semble pas valide.', flags: MessageFlags.Ephemeral });
          db.setDriveEmail(interaction.user.id, email);
          return interaction.reply({ content: `✅ Ton adresse Google **${email}** est associée à ton compte Discord. Un gestionnaire pourra maintenant t’accorder l’accès au Drive des séries où tu es affecté.`, flags: MessageFlags.Ephemeral });
        }
        if (sub === 'partager') {
          if (!canManage(interaction)) return denyManager(interaction);
          const title = interaction.options.getString('serie').trim();
          const chapter = db.getLatestChapter(title);
          if (!chapter) return interaction.reply({ content: `⛔ Aucune fiche trouvée pour la série **${title}**.`, flags: MessageFlags.Ephemeral });
          const fileId = extractDriveFileId(chapter.drive_url);
          if (!fileId) return interaction.reply({ content: `⛔ Le lien Drive de **${chapter.series_title}** est absent ou n’est pas un lien Google Drive/Docs reconnu. Modifie d’abord la fiche pour ajouter le lien du dossier.`, flags: MessageFlags.Ephemeral });
          const staffIds = db.getLatestAssignedStaff(title);
          if (!staffIds.length) return interaction.reply({ content: `⛔ Aucun membre n’est affecté à la dernière fiche de **${title}**.`, flags: MessageFlags.Ephemeral });
          const withEmails = staffIds.map(id => ({ id, email: db.getDriveEmail(id) }));
          const missing = withEmails.filter(item => !item.email);
          const recipients = withEmails.filter(item => item.email);
          if (!recipients.length) {
            const mentions = missing.map(item => `<@${item.id}>`).join(', ');
            return interaction.reply({ content: `⛔ Aucun membre affecté n’a encore associé son adresse Google. Demande à ces membres d’utiliser \/setdrive email : ${mentions}`, flags: MessageFlags.Ephemeral });
          }
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          try {
            const drive = getDriveClient();
            const shared = [];
            const failed = [];
            for (const person of recipients) {
              try {
                await drive.permissions.create({
                  fileId,
                  requestBody: { type: 'user', role: 'writer', emailAddress: person.email },
                  sendNotificationEmail: true,
                  supportsAllDrives: true,
                  fields: 'id,emailAddress,role'
                });
                shared.push(`<@${person.id}>`);
              } catch (error) {
                const reason = error?.response?.data?.error?.message || error.message;
                failed.push(`<@${person.id}> (${String(reason).slice(0, 160)})`);
              }
            }
            let response = `📁 **Accès Drive — ${chapter.series_title}**\n`;
            response += shared.length ? `✅ Accès éditeur accordé à : ${shared.join(', ')}.\n` : '';
            response += failed.length ? `⚠️ Échec pour : ${failed.join('; ')}. Vérifie que le compte Google connecté au bot a le droit de partager ce dossier.\n` : '';
            response += missing.length ? `ℹ️ Adresse Google manquante pour : ${missing.map(item => `<@${item.id}>`).join(', ')}. Ces membres doivent d’abord utiliser \/setdrive email.\n` : '';
            if (!shared.length && !failed.length) response += 'Aucun partage n’a pu être effectué.';
            return interaction.editReply({ content: response });
          } catch (error) {
            console.error('Erreur setdrive:', error);
            return interaction.editReply({ content: `⛔ Impossible de partager le Drive : ${error.message}\nVérifie que credentials.json est présent, que l’autorisation OAuth a été faite avec npm run drive-auth et que ton compte Google peut partager ce dossier.` });
          }
        }
      }
      if (interaction.commandName === 'fiches') {
        if (!canManage(interaction)) return denyManager(interaction);
        const chapters = db.listChapters();
        const content = chapters.length ? chapters.map(c => `• **${c.series_title}** — chapitre ${c.chapter_no} (ID ${c.id})`).join('\n') : 'Aucune fiche enregistrée pour le moment.';
        return interaction.reply({ content, flags: MessageFlags.Ephemeral });
      }
    }

    if (interaction.isButton() && interaction.customId === 'rubis30:open') {
      return interaction.reply({ ...makePanel(db, interaction.guild.name), flags: MessageFlags.Ephemeral });
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:refresh') {
      return interaction.update(makePanel(db, interaction.guild.name));
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:close') {
      return interaction.update({ content: '👋 Panneau fermé. Tu peux le rouvrir avec `/panel ouvrir`.', embeds: [], components: [] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === 'rubis30:section') {
      const section = interaction.values[0] === 'accueil' ? null : interaction.values[0];
      if (section === 'projets') {
        if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'projects.manage')) return interaction.reply({ content: '🔒 Tu ne disposes pas de la permission **Gérer les projets**.', flags: MessageFlags.Ephemeral });
        const series = db.listSeriesNames().slice(0, 25);
        const rows = [];
        if (series.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('rubis30:project-series').setPlaceholder('Choisir une série à consulter').addOptions(series.map(item => ({ label: item.series_title.slice(0, 100), value: item.series_title.slice(0, 100), description: `${item.chapter_count} chapitre(s) • dernier : ${item.latest_chapter}`.slice(0, 100) })))));
        rows.push(new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('rubis30:project-create').setLabel('Créer une fiche de chapitre').setEmoji('➕').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId('rubis30:project-archives').setLabel('Consulter les archives').setEmoji('🗄️').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour au panneau').setStyle(ButtonStyle.Secondary)
        ));
        return interaction.update({ content: `📚 **Gestion des projets**\n${series.length ? 'Choisis une série pour consulter ses chapitres.' : 'Aucune série active enregistrée.'}\n\nLes archives conservent les fiches, affectations et validations : rien n’est supprimé définitivement.`, embeds: [], components: rows });
      }
      if (section === 'statistiques') {
        if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'stats.view')) return interaction.reply({ content: '🔒 Tu ne disposes pas de la permission **Consulter les statistiques**.', flags: MessageFlags.Ephemeral });
        const period = 'all';
        const ranking = db.getStatsRanking(period, 5);
        const series = db.listValidationSeries();
        const total = ranking.reduce((sum, row) => sum + Number(row.total || 0), 0);
        const members = db.getStatsRanking(period, 1000).length;
        const topLines = await Promise.all(ranking.map(async (row, index) => {
          let name = `<@${row.discord_user_id}>`;
          try { name = (await interaction.guild.members.fetch(row.discord_user_id)).displayName; } catch (_) {}
          return `${['🥇','🥈','🥉'][index] || `**${index + 1}.**`} **${name}** — ${row.total} validation(s)`;
        }));
        const embed = new (require('discord.js').EmbedBuilder)().setColor(0xD9468F)
          .setTitle('📊 Statistiques — La Rubis Scantrad')
          .setDescription('Vue d’ensemble des validations enregistrées dans la base de données.')
          .addFields(
            { name: '✅ Validations', value: `**${total}**`, inline: true },
            { name: '👥 Membres actifs', value: `**${members}**`, inline: true },
            { name: '📚 Séries avec validations', value: `**${series.length}**`, inline: true },
            { name: '🏆 Top contributeurs', value: topLines.join('\n') || 'Aucune validation enregistrée.', inline: false },
            { name: '📖 Activité par série', value: series.slice(0, 10).map(item => `• **${item.series_title}** — ${item.total} validation(s)`).join('\n') || 'Aucune donnée disponible.', inline: false }
          ).setFooter({ text: 'Les statistiques reposent sur les événements de validation conservés.' });
        return interaction.update({ content: '', embeds: [embed], components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('rubis30:stats-period:week').setLabel('7 derniers jours').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('rubis30:stats-period:month').setLabel('Ce mois').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('rubis30:stats-period:all').setLabel('Tout').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('rubis30:stats-back').setLabel('Retour').setStyle(ButtonStyle.Danger)
        )] });
      }
      if (section === 'validations') {
        if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'validations.manage') && !hasConfiguredPermission(interaction, 'validations.remove')) return interaction.reply({ content: '🔒 Tu ne disposes pas de la permission de consulter ou gérer les validations.', flags: MessageFlags.Ephemeral });
        const series = db.listValidationSeries();
        const rows = [];
        if (series.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('rubis30:validation-series').setPlaceholder('Choisir une série').addOptions(series.map(item => ({ label: item.series_title.slice(0, 100), value: item.series_title.slice(0, 100), description: `${item.total} validation(s) enregistrée(s)`.slice(0, 100) })))));
        rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:validation-panel-back').setLabel('Retour au panneau').setStyle(ButtonStyle.Secondary)));
        return interaction.update({ content: `✅ **Centre de validations**\n${series.length ? 'Choisis une série pour consulter ses chapitres et événements de validation.' : 'Aucune validation enregistrée.'}\n\nChaque annulation cible un événement précis et décrémente son compteur associé.`, embeds: [], components: rows });
      }
      if (section === 'equipe') {
        if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Tu ne disposes pas de la permission **Gérer les affectations**.', flags: MessageFlags.Ephemeral });
        const series = db.listSeriesNames().slice(0, 25);
        const menu = new StringSelectMenuBuilder().setCustomId('rubis30:team-series').setPlaceholder('Gérer les affectations par série').addOptions(series.map(item => ({ label: item.series_title.slice(0, 100), value: item.series_title.slice(0, 100), description: `${item.chapter_count} chapitre(s) • dernier : ${item.latest_chapter}`.slice(0, 100) })));
        const memberPicker = new UserSelectMenuBuilder().setCustomId('rubis30:team-profile').setPlaceholder('Consulter la fiche d’un membre').setMinValues(1).setMaxValues(1);
        return interaction.update({ content: '👥 **Gestion de l’équipe**\nChoisis une série pour gérer les affectations, ou sélectionne un membre pour consulter sa fiche et son activité.', embeds: [], components: [...(series.length ? [new ActionRowBuilder().addComponents(menu)] : []), new ActionRowBuilder().addComponents(memberPicker), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Retour au panneau').setStyle(ButtonStyle.Secondary))] });
      }
      if (section === 'parametres') {
        if (!canManage(interaction)) return denyManager(interaction);
        return interaction.update(makeSettingsPayload(db));
      }
      if (section === 'permissions') {
        if (!isAdmin(interaction)) return interaction.reply({ content: '🔒 Seuls les administrateurs peuvent configurer les permissions.', flags: MessageFlags.Ephemeral });
        const { EmbedBuilder, RoleSelectMenuBuilder } = require('discord.js');
        const embed = new EmbedBuilder().setColor(0xD9468F).setTitle('🛡️ Permissions — La Rubis Scantrad')
          .setDescription('Configure les droits par rôle Discord ou crée une exception pour une personne précise. Une exception individuelle (autoriser/refuser) prévaut sur les droits personnalisés de ses rôles. Les permissions administrateur Discord restent prioritaires.')
          .addFields({ name: 'Autorisations configurables', value: ['`projects.manage` — gérer les projets','`chapters.manage` — gérer les chapitres','`team.manage` — gérer les affectations','`validations.manage` — gérer les validations','`validations.remove` — annuler une validation','`stats.view` — consulter les statistiques'].join('\n') });
        return interaction.update({ embeds: [embed], components: [
          new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId('rubis30:permission-role').setPlaceholder('Configurer un rôle Discord').setMinValues(1).setMaxValues(1)),
          new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('rubis30:permission-user').setPlaceholder('Configurer une personne précise').setMinValues(1).setMaxValues(1)),
          new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:permission-back').setLabel('Retour au panneau').setStyle(ButtonStyle.Secondary))
        ] });
      }
      return interaction.update(makePanel(db, interaction.guild.name, section));
    }
    if (interaction.isStringSelectMenu() && interaction.customId === 'rubis30:validation-series') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'validations.manage') && !hasConfiguredPermission(interaction, 'validations.remove')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const seriesTitle = String(interaction.values?.[0] || '').trim();
      if (!seriesTitle) return interaction.reply({ content: '⚠️ Aucune série valide sélectionnée. Retourne au centre de validations et réessaie.', flags: MessageFlags.Ephemeral });
      const roles = db.listValidationRoles(seriesTitle);
      const encoded = Buffer.from(seriesTitle).toString('base64url').slice(0, 55);
      const options = roles.map(item => ({ label: roleLabel(item.role), value: item.role, description: `${item.total} validation(s) dans cette série`.slice(0, 100) }));
      const rows = [];
      if (options.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`rubis30:validation-role-series:${encoded}`).setPlaceholder('Choisir un poste').addOptions(options)));
      rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:validation-back').setLabel('Retour au centre').setStyle(ButtonStyle.Secondary)));
      return interaction.update({ content: `📚 **${seriesTitle}**\n\nChoisis le poste dont tu veux consulter les chapitres validés.\n${options.map(option => `• **${option.label}** : ${roles.find(item => item.role === option.value)?.total || 0} validation(s)`).join('\n') || 'Aucune validation enregistrée pour cette série.'}`, embeds: [], components: rows });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('rubis30:validation-role-series:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'validations.manage') && !hasConfiguredPermission(interaction, 'validations.remove')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const encoded = interaction.customId.split(':')[2] || '';
      let seriesTitle = '';
      try { seriesTitle = Buffer.from(encoded, 'base64url').toString('utf8'); } catch (_) {}
      const role = interaction.values?.[0];
      if (!seriesTitle || !['trad','check','clean','edit','qc'].includes(role)) return interaction.reply({ content: '⚠️ Série ou poste invalide. Recommence depuis le centre.', flags: MessageFlags.Ephemeral });
      const chapters = db.listValidationChaptersByRole(seriesTitle, role);
      const rows = [];
      if (chapters.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`rubis30:validation-chapter:${encoded}:${role}`).setPlaceholder('Choisir un chapitre').addOptions(chapters.slice(0, 25).map(item => ({ label: `CH${item.chapter_no}`.slice(0, 100), value: String(item.chapter_id), description: `${item.total} validation(s) • ${roleLabel(role)}`.slice(0, 100) })))));
      rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:validation-back').setLabel('Retour au centre').setStyle(ButtonStyle.Secondary)));
      return interaction.update({ content: `🧩 **${seriesTitle} — ${roleLabel(role)}**\n\nVoici les chapitres ayant au moins une validation pour ce poste.`, embeds: [], components: rows });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('rubis30:validation-chapter:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'validations.manage') && !hasConfiguredPermission(interaction, 'validations.remove')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const [, , encoded, role] = interaction.customId.split(':');
      let seriesTitle = '';
      try { seriesTitle = Buffer.from(encoded || '', 'base64url').toString('utf8'); } catch (_) {}
      const chapterId = Number(interaction.values?.[0]);
      const selectedChapter = db.getById.get(chapterId);
      if (!seriesTitle || !selectedChapter || selectedChapter.series_title.toLowerCase() !== seriesTitle.toLowerCase() || !['trad','check','clean','edit','qc'].includes(role)) return interaction.reply({ content: '⚠️ Chapitre ou poste invalide. Recommence depuis le centre.', flags: MessageFlags.Ephemeral });
      const events = db.listValidationEventsByChapterId(chapterId).filter(event => event.role === role);
      const rows = [];
      if (events.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('rubis30:validation-event').setPlaceholder(`CH${selectedChapter.chapter_no} — ${roleLabel(role)}`).addOptions(events.slice(0, 25).map((event, index) => ({ label: `CH${selectedChapter.chapter_no} — membre ${String(event.discord_user_id).slice(-6)}`.slice(0, 100), value: String(event.id), description: `${roleLabel(event.role)} • ${event.created_at} • validation ${index + 1}/${events.length}`.slice(0, 100) })))));
      rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:validation-back').setLabel('Retour au centre').setStyle(ButtonStyle.Secondary)));
      return interaction.update({ content: `🧩 **${seriesTitle} — CH${selectedChapter.chapter_no} — ${roleLabel(role)}**\n${events.length} validation(s) enregistrée(s) pour ce chapitre et ce poste. Sélectionne celle à annuler.`, embeds: [], components: rows });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === 'rubis30:validation-event') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'validations.remove')) return interaction.reply({ content: '🔒 Seuls les administrateurs ou les membres autorisés peuvent annuler une validation.', flags: MessageFlags.Ephemeral });
      const eventId = Number(interaction.values[0]);
      const event = db.listValidationEventsForId ? db.listValidationEventsForId(eventId) : db.db.prepare('SELECT * FROM validation_events WHERE id = ?').get(eventId);
      if (!event) return interaction.update({ content: 'Cette validation n’existe plus. Retourne au centre pour actualiser la liste.', embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:validation-back').setLabel('Retour au centre').setStyle(ButtonStyle.Secondary))] });
      return interaction.update({ content: `⚠️ **Confirmer l’annulation de cette validation ?**\n\nSérie : **${event.series_title}**\nChapitre : **${event.chapter_no}**\nPoste : **${roleLabel(event.role)}**\nMembre : <@${event.discord_user_id}>\nÉvénement : #${event.id}\n\nSeul cet événement sera supprimé de l’historique.`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`rubis30:validation-remove:${event.id}`).setLabel('Confirmer l’annulation').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId('rubis30:validation-back').setLabel('Annuler').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:validation-remove:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'validations.remove')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const eventId = Number(interaction.customId.split(':')[2]);
      const result = db.removeValidationEvent(eventId);
      if (!result.ok) {
        const messages = { not_found: 'Cette validation a déjà été supprimée ou n’existe plus.', chapter_not_found: 'La fiche du chapitre est introuvable : aucune modification effectuée.', counter_zero: 'Le compteur est déjà à zéro : l’historique a été conservé.', invalid_role: 'Le poste associé à cet événement est invalide.' };
        return interaction.update({ content: `⚠️ ${messages[result.reason] || 'Annulation impossible.'}`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:validation-back').setLabel('Retour au centre').setStyle(ButtonStyle.Secondary))] });
      }
      if (result.chapter) await refreshPostedMessage(result.chapter, interaction.guildId);
      db.logAdminAction(interaction.user.id, 'validation.remove', String(eventId), `${result.event.series_title} chapitre ${result.event.chapter_no} — ${result.event.role} — membre ${result.event.discord_user_id}`);
      return interaction.update({ content: `🗑️ Validation **${roleLabel(result.event.role)}** de <@${result.event.discord_user_id}> annulée pour **${result.event.series_title} — chapitre ${result.event.chapter_no}**.\n${result.chapter ? `Compteur actualisé : **${result.chapter[`${result.event.role}_count`]}**. La fiche publiée a été actualisée si elle était disponible.` : 'La fiche du chapitre n’existe plus ; l’événement historique a tout de même été supprimé.'}`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:validation-back').setLabel('Retour au centre').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:validation-panel-back') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'validations.manage') && !hasConfiguredPermission(interaction, 'validations.remove')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      return interaction.update(makePanel(db, interaction.guild.name));
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:validation-back') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'validations.manage') && !hasConfiguredPermission(interaction, 'validations.remove')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const series = db.listValidationSeries();
      const rows = [];
      if (series.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('rubis30:validation-series').setPlaceholder('Choisir une série').addOptions(series.map(item => ({ label: item.series_title.slice(0, 100), value: item.series_title.slice(0, 100), description: `${item.total} validation(s)`.slice(0, 100) })))));
      rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:validation-back').setLabel('Actualiser').setStyle(ButtonStyle.Secondary), new ButtonBuilder().setCustomId('rubis30:validation-panel-back').setLabel('Retour au panneau').setStyle(ButtonStyle.Secondary)));
      return interaction.update({ content: `✅ **Centre de validations**\n${series.length ? 'Choisis une série.' : 'Aucune validation enregistrée.'}`, embeds: [], components: rows });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === 'rubis30:project-series') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'projects.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const title = interaction.values[0];
      const chapters = db.listChaptersForSeries(title).slice(0, 25);
      const chapterOptions = chapters.map(item => ({ label: `Chapitre ${item.chapter_no}`.slice(0, 100), value: String(item.chapter_no), description: `Ouvrir la fiche de ${title}`.slice(0, 100) }));
      const rows = [];
      if (chapterOptions.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`rubis30:project-chapter:${Buffer.from(title).toString('base64url').slice(0, 70)}`).setPlaceholder('Choisir un chapitre').addOptions(chapterOptions)));
      const latest = db.getLatestChapter(title);
      const seriesActions = [new ButtonBuilder().setCustomId('rubis30:project-create').setLabel('Créer une fiche').setEmoji('➕').setStyle(ButtonStyle.Success)];
      if (latest) seriesActions.push(new ButtonBuilder().setCustomId(`rubis30:archive-series:${latest.id}`).setLabel('Archiver la série').setEmoji('🗄️').setStyle(ButtonStyle.Danger));
      seriesActions.push(new ButtonBuilder().setCustomId('rubis30:project-archives').setLabel('Archives').setStyle(ButtonStyle.Secondary), new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux séries').setStyle(ButtonStyle.Secondary));
      rows.push(new ActionRowBuilder().addComponents(seriesActions));
      return interaction.update({ content: `📚 **${title}**\n${chapters.length ? `${chapters.length} chapitre(s) affiché(s). Sélectionne un chapitre pour consulter ses informations.` : 'Aucun chapitre actif.'}\n\nL’archivage masque le projet des listes actives sans effacer ses données.`, embeds: [], components: rows });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('rubis30:project-chapter:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'projects.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const chapterNo = Number(interaction.values[0]);
      const encodedTitle = interaction.customId.split(':')[2] || '';
      let title;
      try { title = Buffer.from(encodedTitle, 'base64url').toString('utf8'); } catch { title = ''; }
      const chapter = title && Number.isInteger(chapterNo) ? db.getChapter.get(title, chapterNo) : null;
      if (!chapter) return interaction.reply({ content: 'Fiche introuvable. Reviens à la liste des séries et recommence.', flags: MessageFlags.Ephemeral });
      const back = new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary);
      const actions = [
        new ButtonBuilder().setCustomId(`chapteredit:open:${chapter.id}`).setLabel('Modifier la série').setEmoji('✏️').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`rubis30:project-next:${chapter.id}`).setLabel('Créer le chapitre suivant').setEmoji('➕').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`rubis30:archive-chapter:${chapter.id}`).setLabel('Archiver ce chapitre').setEmoji('🗄️').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`rubis30:delete-chapter:${chapter.id}`).setLabel('Supprimer la fiche').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
        back,
      ];
      return interaction.update({ content: `📄 **${chapter.series_title} — chapitre ${chapter.chapter_no}**\nStatut : ${chapter.done ? 'Terminé' : 'En cours'}\n\nPostes affectés : ${['trad','check','clean','edit','qc'].filter(role => chapter[`${role}_user`]).length}/5\nValidations : ${['trad','check','clean','edit','qc'].map(role => `${role.toUpperCase()} ${chapter[`${role}_count`] || 0}`).join(' • ')}`, embeds: [makeEmbed(chapter)], components: [new ActionRowBuilder().addComponents(actions)] });
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:project-archives') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'projects.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const archived = db.listArchivedItems();
      if (!archived.length) return interaction.update({ content: '🗄️ **Archives des projets**\nAucune série ou chapitre archivé.', embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary))] });
      const options = archived.map(item => {
        if (item.kind === 'series') {
          const latest = db.getLatestChapter(item.series_title);
          return { label: `Série — ${item.series_title}`.slice(0, 100), value: `s:${latest?.id || 0}`, description: `${item.chapter_count} chapitre(s) • archivée le ${item.archived_at}`.slice(0, 100) };
        }
        return { label: `Chap. ${item.chapter_no} — ${item.series_title}`.slice(0, 100), value: `c:${item.id}`, description: `Archivé le ${item.archived_at}`.slice(0, 100) };
      }).filter(option => option.value !== 's:0');
      return interaction.update({ content: '🗄️ **Archives des projets**\nSélectionne une série ou un chapitre pour le restaurer. Les données historiques sont conservées.', embeds: [], components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('rubis30:archive-restore').setPlaceholder('Choisir un élément à restaurer').addOptions(options)), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:delete-chapter:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'chapters.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const id = Number(interaction.customId.split(':')[2]);
      const target = Number.isInteger(id) && id > 0 ? db.getById.get(id) : null;
      if (!target) return interaction.reply({ content: 'Fiche introuvable.', flags: MessageFlags.Ephemeral });
      return interaction.update({ content: `⚠️ **Suppression définitive**\nTu vas supprimer la fiche **${target.series_title} — chapitre ${target.chapter_no}**.\n\nCette action supprimera aussi ses validations et son message Discord publié (si accessible). **Elle ne pourra pas être annulée.**`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`rubis30:delete-confirm:${id}`).setLabel('Oui, supprimer définitivement').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Annuler').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:delete-confirm:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'chapters.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const id = Number(interaction.customId.split(':')[2]);
      try {
        const target = db.getById.get(id);
        if (!target) throw new Error('Fiche introuvable ou déjà supprimée.');
        if (target.posted_channel && target.posted_message) {
          try {
            const channel = await interaction.guild.channels.fetch(target.posted_channel);
            const message = channel?.messages ? await channel.messages.fetch(target.posted_message) : null;
            if (message) await message.delete();
          } catch (error) {
            console.warn(`Message Discord de la fiche ${id} non supprimé (inaccessible ou déjà absent) :`, error.message);
          }
        }
        const deleted = db.deleteChapter(id);
        db.logAdminAction(interaction.user.id, 'chapter.delete', `${deleted.series_title}#${deleted.chapter_no}`, `chapter_id:${id};remaining:${deleted.remaining_chapters}`);
        return interaction.update({ content: `🗑️ **Fiche supprimée définitivement**\n**${deleted.series_title} — chapitre ${deleted.chapter_no}** a été supprimé, ainsi que son historique de validations.\n${deleted.remaining_chapters ? `Il reste ${deleted.remaining_chapters} chapitre(s) dans cette série.` : 'La série ne contient plus de chapitre : ses associations ont également été nettoyées.'}`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary))] });
      } catch (error) {
        return interaction.update({ content: `⛔ Suppression impossible : ${error.message}`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary))] });
      }
    }
    if (interaction.isButton() && (interaction.customId.startsWith('rubis30:archive-series:') || interaction.customId.startsWith('rubis30:archive-chapter:'))) {
      const isSeries = interaction.customId.startsWith('rubis30:archive-series:');
      const permission = isSeries ? 'projects.manage' : 'chapters.manage';
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, permission) && !(isSeries && hasConfiguredPermission(interaction, 'chapters.manage'))) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const id = Number(interaction.customId.split(':')[2]);
      const target = Number.isInteger(id) && id > 0 ? db.getById.get(id) : null;
      if (!target) return interaction.reply({ content: 'Élément introuvable.', flags: MessageFlags.Ephemeral });
      const kind = isSeries ? 'series' : 'chapter';
      const label = isSeries ? `la série **${target.series_title}** et ses ${db.listChaptersForSeries(target.series_title).length} chapitre(s) actif(s)` : `le chapitre **${target.chapter_no}** de **${target.series_title}**`;
      return interaction.update({ content: `⚠️ **Confirmer l’archivage**\nVeux-tu vraiment archiver ${label} ?\n\nAucune fiche, affectation ou validation ne sera supprimée. L’élément pourra être restauré depuis les archives.`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`rubis30:archive-confirm:${kind}:${id}`).setLabel('Confirmer l’archivage').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Annuler').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:archive-confirm:')) {
      const [, , kind, rawId] = interaction.customId.split(':');
      const id = Number(rawId);
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, kind === 'series' ? 'projects.manage' : 'chapters.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      try {
        const target = db.getById.get(id);
        if (!target) throw new Error('Élément introuvable.');
        if (kind === 'series') {
          const result = db.archiveSeries(target.series_title, interaction.user.id);
          db.logAdminAction(interaction.user.id, 'series.archive', target.series_title, `chapters:${result.chapter_count}`);
          return interaction.update({ content: `🗄️ **Série archivée : ${target.series_title}**\n${result.chapter_count} chapitre(s) conservé(s), avec leurs affectations et validations. Tu peux restaurer la série depuis les archives.`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:project-archives').setLabel('Ouvrir les archives').setStyle(ButtonStyle.Primary), new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary))] });
        }
        const archived = db.archiveChapter(id, interaction.user.id);
        db.logAdminAction(interaction.user.id, 'chapter.archive', `${archived.series_title}#${archived.chapter_no}`, `chapter_id:${id}`);
        return interaction.update({ content: `🗄️ **Chapitre ${archived.chapter_no} archivé**\nSérie : **${archived.series_title}**\nLes validations, affectations et la fiche sont conservées.`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:project-archives').setLabel('Ouvrir les archives').setStyle(ButtonStyle.Primary), new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary))] });
      } catch (error) {
        return interaction.reply({ content: `⛔ Archivage impossible : ${error.message}`, flags: MessageFlags.Ephemeral });
      }
    }
    if (interaction.isStringSelectMenu() && interaction.customId === 'rubis30:archive-restore') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'projects.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const [kind, rawId] = interaction.values[0].split(':');
      const id = Number(rawId);
      try {
        if (kind === 's') {
          const chapter = db.getById.get(id);
          if (!chapter) throw new Error('Série introuvable.');
          db.restoreSeries(chapter.series_title);
          db.logAdminAction(interaction.user.id, 'series.restore', chapter.series_title, 'restored_from_archive');
          return interaction.update({ content: `♻️ **Série restaurée : ${chapter.series_title}**\nSes chapitres et son historique sont de nouveau accessibles dans les projets actifs.`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary))] });
        }
        const restored = db.restoreChapter(id);
        db.logAdminAction(interaction.user.id, 'chapter.restore', `${restored.series_title}#${restored.chapter_no}`, `chapter_id:${id}`);
        return interaction.update({ content: `♻️ **Chapitre ${restored.chapter_no} restauré** dans **${restored.series_title}**.`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary))] });
      } catch (error) {
        return interaction.reply({ content: `⛔ Restauration impossible : ${error.message}`, flags: MessageFlags.Ephemeral });
      }
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:project-create') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'projects.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const modal = new ModalBuilder().setCustomId('chapter:create').setTitle('Créer une fiche de chapitre')
        .addComponents(textInput('series_title', 'Titre de la série', '', true), textInput('chapter_no', 'Numéro du chapitre VA', '', true), textInput('va_url', 'Lien VA (http/https)', '', false), textInput('drive_url', 'Lien du dossier Drive (http/https)', '', false), textInput('cover_url', 'URL directe de la couverture (http/https)', '', false));
      return interaction.showModal(modal);
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:project-next:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'chapters.manage') && !hasConfiguredPermission(interaction, 'projects.manage')) return interaction.reply({ content: '🔒 Tu ne disposes pas de la permission **Gérer les chapitres**.', flags: MessageFlags.Ephemeral });
      const sourceId = Number(interaction.customId.split(':')[3]);
      if (!Number.isInteger(sourceId) || sourceId <= 0) return interaction.reply({ content: 'Fiche source invalide.', flags: MessageFlags.Ephemeral });
      try {
        const created = db.createNextChapter(sourceId);
        db.logAdminAction(interaction.user.id, 'chapter.create_next', `${created.series_title}#${created.chapter_no}`, `source:${sourceId}`);
        return interaction.update({ content: `✅ **Chapitre ${created.chapter_no} créé !**\nSérie : **${created.series_title}**\nLes affectations et tarifs ont été repris depuis le chapitre précédent ; les compteurs de validation repartent à zéro.\n\nLa nouvelle fiche n'est pas publiée automatiquement : utilise le parcours de publication habituel lorsque tu es prêt.`, embeds: [makeEmbed(created)], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:project-back').setLabel('Retour aux projets').setStyle(ButtonStyle.Secondary))] });
      } catch (error) {
        return interaction.reply({ content: `Impossible de créer le chapitre suivant : ${error.message}`, flags: MessageFlags.Ephemeral });
      }
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:project-back') {
      return interaction.update(makePanel(db, interaction.guild.name));
    }
    if (interaction.isUserSelectMenu() && interaction.customId === 'rubis30:team-profile') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const { EmbedBuilder } = require('discord.js');
      const memberId = interaction.values[0];
      const assignments = db.getMemberAssignments(memberId);
      const summary = db.getMemberValidationSummary(memberId);
      let displayName = `<@${memberId}>`;
      try {
        const member = await interaction.guild.members.fetch(memberId);
        displayName = `${member.user.tag} (${member.displayName})`;
      } catch {}
      const embed = new EmbedBuilder().setColor(0xD9468F).setTitle('👤 Fiche membre').setDescription(`**${displayName}**\nID : \`${memberId}\``)
        .addFields(
          { name: '📚 Affectations actives', value: `**${assignments.length}**`, inline: true },
          { name: '✅ Validations enregistrées', value: `**${summary.total || 0}**`, inline: true },
          { name: '📅 Cette semaine', value: `**${summary.week_total || 0}**`, inline: true },
          { name: '🗓️ Ce mois-ci', value: `**${summary.month_total || 0}**`, inline: true }
        );
      if (assignments.length) {
        const lines = assignments.slice(0, 20).map(a => `• **${a.series_title}** — chap. ${a.chapter_no} · ${a.role_label}`);
        embed.addFields({ name: 'Affectations', value: lines.join('\n').slice(0, 1024) });
        if (assignments.length > 20) embed.addFields({ name: 'Autres affectations', value: `Et ${assignments.length - 20} autre(s) affectation(s).` });
      } else embed.addFields({ name: 'Affectations', value: 'Aucune affectation active.' });
      const back = new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Retour à l’équipe').setStyle(ButtonStyle.Secondary);
      const history = new ButtonBuilder().setCustomId(`rubis30:team-history:${memberId}`).setLabel('Historique par série').setEmoji('📊').setStyle(ButtonStyle.Secondary);
      const remove = new ButtonBuilder().setCustomId(`rubis30:team-remove-member:${memberId}`).setLabel('Retirer des affectations').setEmoji('🗑️').setStyle(ButtonStyle.Danger).setDisabled(!assignments.length);
      return interaction.update({ content: '', embeds: [embed], components: [new ActionRowBuilder().addComponents(history, remove), new ActionRowBuilder().addComponents(back)] });
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:team-history:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const memberId = interaction.customId.split(':')[2];
      const stats = db.getMemberSeriesStats(memberId);
      const lines = stats.slice(0, 25).map(item => `• **${item.series_title}** — ${roleLabel(item.role)} : **${item.total}** validation(s)`);
      return interaction.update({ content: `📊 **Historique de <@${memberId}> par série**\n${lines.length ? lines.join('\n') : 'Aucune validation enregistrée.'}`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Retour à l’équipe').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:team-remove-member:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const memberId = interaction.customId.split(':')[2];
      const assignments = db.getMemberAssignments(memberId);
      if (!assignments.length) return interaction.update({ content: 'Ce membre n’a aucune affectation active.', embeds: [], components: [] });
      const seriesNames = [...new Set(assignments.map(item => item.series_title))];
      const menu = new StringSelectMenuBuilder().setCustomId(`rubis30:team-remove-series:${memberId}`).setPlaceholder('Choisir une série').addOptions(seriesNames.slice(0,25).map(title => ({ label: title.slice(0,100), value: title.slice(0,100) })));
      return interaction.update({ content: `🗑️ **Retirer les affectations de <@${memberId}>**\nChoisis une série pour retirer uniquement ses affectations dans cette série, ou retire toutes ses affectations.`, embeds: [], components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`rubis30:team-remove-all-confirm:${memberId}`).setLabel('Retirer toutes ses affectations').setStyle(ButtonStyle.Danger)), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Annuler').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('rubis30:team-remove-series:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const memberId = interaction.customId.split(':')[2];
      const series = interaction.values[0];
      const token = Math.random().toString(36).slice(2, 10);
      teamRemovalTargets.set(token, { memberId, series, userId: interaction.user.id });
      return interaction.update({ content: `⚠️ Confirmer le retrait de toutes les affectations de <@${memberId}> dans **${series}** ? Les validations déjà enregistrées seront conservées.`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`rubis30:team-remove-series-confirm:${token}`).setLabel('Confirmer le retrait').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId(`rubis30:team-remove-member:${memberId}`).setLabel('Annuler').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && (interaction.customId.startsWith('rubis30:team-remove-series-confirm:') || interaction.customId.startsWith('rubis30:team-remove-all-confirm:'))) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const parts = interaction.customId.split(':');
      const isAll = parts[1] === 'team-remove-all-confirm';
      let memberId;
      let series = null;
      if (isAll) memberId = parts[2];
      else {
        const target = teamRemovalTargets.get(parts[2]);
        if (!target || target.userId !== interaction.user.id) return interaction.reply({ content: 'Cette confirmation a expiré ou ne t’appartient pas. Recommence depuis la fiche membre.', flags: MessageFlags.Ephemeral });
        ({ memberId, series } = target);
        teamRemovalTargets.delete(parts[2]);
      }
      const changed = db.removeMemberAssignments(memberId, series);
      for (const chapter of changed) await refreshPostedMessage(chapter, interaction.guildId);
      db.logAdminAction(interaction.user.id, 'team.remove_member_assignments', memberId, isAll ? `Toutes les séries (${changed.length} fiche(s))` : `${series} (${changed.length} fiche(s))`);
      return interaction.update({ content: `✅ ${changed.length} affectation(s) de <@${memberId}> retirée(s). Les validations et l’historique sont conservés.`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Retour à l’équipe').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === 'rubis30:team-series') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const title = interaction.values[0];
      const chapters = db.listChaptersForSeries(title).slice(0, 25);
      if (!chapters.length) return interaction.update({ content: `Aucun chapitre trouvé pour **${title}**.`, embeds: [], components: [] });
      const menu = new StringSelectMenuBuilder().setCustomId('rubis30:team-chapter').setPlaceholder('Choisir un chapitre').addOptions(chapters.map(ch => ({ label: `Chapitre ${ch.chapter_no}`.slice(0, 100), value: String(db.getChapter.get(title, ch.chapter_no)?.id || ch.chapter_no) })));
      // Le titre est conservé dans l'état du message via l'identifiant encodé pour éviter les limites Discord.
      return interaction.update({ content: `👥 **${title}**\nChoisis le chapitre dont tu veux modifier l’équipe.`, embeds: [], components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Retour').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === 'rubis30:team-chapter') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const chapterId = Number(interaction.values[0]);
      const chapter = db.getById.get(chapterId);
      if (!chapter) return interaction.reply({ content: 'Chapitre introuvable. Recommence depuis le panneau.', flags: MessageFlags.Ephemeral });
      const title = chapter.series_title;
      const roles = [['trad','Traduction'],['check','Check'],['clean','Clean'],['edit','Édition'],['qc','QC']];
      const menu = new StringSelectMenuBuilder().setCustomId(`rubis30:team-role:${chapterId}`).setPlaceholder('Choisir un poste').addOptions(roles.map(([value,label]) => ({ label, value, description: chapter[`${value}_user`] ? `Actuellement : ${chapter[`${value}_user`]}`.slice(0,100) : 'Aucun membre affecté' })));
      return interaction.update({ content: `📄 **${title} — chapitre ${chapter.chapter_no}**\nChoisis le poste à gérer.`, embeds: [], components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Retour').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('rubis30:team-role:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const chapterId = Number(interaction.customId.split(':')[2]);
      const role = interaction.values[0];
      if (!['trad','check','clean','edit','qc'].includes(role)) return interaction.reply({ content: 'Poste invalide.', flags: MessageFlags.Ephemeral });
      const chapter = db.getById.get(chapterId);
      if (!chapter) return interaction.reply({ content: 'Chapitre introuvable.', flags: MessageFlags.Ephemeral });
      const current = chapter[`${role}_user`] ? `<@${chapter[`${role}_user`]}>` : 'Aucun membre affecté';
      return interaction.update({ content: `👤 **${roleLabel(role)} — ${chapter.series_title}, chapitre ${chapter.chapter_no}**\nAffectation actuelle : ${current}\nChoisis une action.`, embeds: [], components: [
        new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(`rubis30:team-assign:${chapterId}:${role}`).setPlaceholder('Choisir le membre à affecter').setMinValues(1).setMaxValues(1)),
        new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`rubis30:team-remove:${chapterId}:${role}`).setLabel('Retirer l’affectation').setStyle(ButtonStyle.Danger).setDisabled(!chapter[`${role}_user`])),
        new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Retour').setStyle(ButtonStyle.Secondary))
      ] });
    }
    if (interaction.isUserSelectMenu() && interaction.customId.startsWith('rubis30:team-assign:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const [, , id, role] = interaction.customId.split(':');
      const chapter = db.getById.get(Number(id));
      if (!chapter || !['trad','check','clean','edit','qc'].includes(role)) return interaction.reply({ content: 'Chapitre ou poste invalide.', flags: MessageFlags.Ephemeral });
      const memberId = interaction.values[0];
      const updated = db.assignStaff(Number(id), role, memberId, undefined);
      await refreshPostedMessage(updated, interaction.guildId);
      db.logAdminAction(interaction.user.id, 'team.assign', memberId, `${updated.series_title} chapitre ${updated.chapter_no} — ${role}`);
      return interaction.update({ content: `✅ <@${memberId}> est maintenant affecté au poste **${roleLabel(role)}** pour **${updated.series_title} — chapitre ${updated.chapter_no}**.`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Retour à l’équipe').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:team-remove:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'team.manage')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const [, , id, role] = interaction.customId.split(':');
      const chapter = db.getById.get(Number(id));
      if (!chapter || !['trad','check','clean','edit','qc'].includes(role)) return interaction.reply({ content: 'Chapitre ou poste invalide.', flags: MessageFlags.Ephemeral });
      const previous = chapter[`${role}_user`];
      if (!previous) return interaction.update({ content: 'Aucune affectation à retirer.', embeds: [], components: [] });
      const updated = db.removeStaff(Number(id), role);
      await refreshPostedMessage(updated, interaction.guildId);
      db.logAdminAction(interaction.user.id, 'team.remove', previous, `${updated.series_title} chapitre ${updated.chapter_no} — ${role}`);
      return interaction.update({ content: `🗑️ Affectation de <@${previous}> retirée pour **${updated.series_title} — chapitre ${updated.chapter_no}** (${roleLabel(role)}).`, embeds: [], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:team-back').setLabel('Retour à l’équipe').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:team-back-to-panel') {
      return interaction.update(makePanel(db, interaction.guild.name));
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:team-back') {
      const series = db.listSeriesNames().slice(0,25);
      const menu = new StringSelectMenuBuilder().setCustomId('rubis30:team-series').setPlaceholder('Gérer les affectations par série').addOptions(series.map(item => ({ label: item.series_title.slice(0,100), value: item.series_title.slice(0,100) })));
      const memberPicker = new UserSelectMenuBuilder().setCustomId('rubis30:team-profile').setPlaceholder('Consulter la fiche d’un membre').setMinValues(1).setMaxValues(1);
      const backToPanel = new ButtonBuilder().setCustomId('rubis30:team-back-to-panel').setLabel('Retour au panneau').setStyle(ButtonStyle.Secondary);
      return interaction.update({ content: '👥 **Gestion de l’équipe**\nChoisis une série pour gérer les affectations ou sélectionne un membre pour consulter sa fiche.', embeds: [], components: [...(series.length ? [new ActionRowBuilder().addComponents(menu)] : []), new ActionRowBuilder().addComponents(memberPicker), new ActionRowBuilder().addComponents(backToPanel)] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === 'rubis30:settings-notif-role') {
      if (!canManage(interaction)) return denyManager(interaction);
      const group = interaction.values[0];
      if (!['trad_check','clean_edit'].includes(group)) return interaction.reply({ content: 'Groupe de notification introuvable.', flags: MessageFlags.Ephemeral });
      const labels = { trad_check: 'Trad + Check', clean_edit: 'Clean + Edit + QC' };
      const current = db.getNotificationChannel(group);
      const channelMenu = new ChannelSelectMenuBuilder().setCustomId(`rubis30:settings-notif-channel:${group}`).setPlaceholder(`Choisir le salon pour ${labels[group]}`).setMinValues(1).setMaxValues(1).setChannelTypes(0);
      return interaction.update({ content: `📣 **Salon de notification — ${labels[group]}**\nSalon actuel : ${current ? `<#${current}>` : '**Non configuré**'}\nToutes les notifications de ce groupe seront envoyées dans ce salon.`, embeds: [], components: [new ActionRowBuilder().addComponents(channelMenu), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:settings-refresh').setLabel('Retour aux paramètres').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('rubis30:settings-notif-channel:')) {
      if (!canManage(interaction)) return denyManager(interaction);
      const group = interaction.customId.split(':')[2];
      if (!['trad_check','clean_edit'].includes(group)) return interaction.reply({ content: 'Groupe de notification introuvable.', flags: MessageFlags.Ephemeral });
      db.setNotificationChannel(group, interaction.values[0]);
      return interaction.update(makeSettingsPayload(db));
    }
    if (interaction.isChannelSelectMenu() && interaction.customId === 'rubis30:settings-channel') {
      if (!canManage(interaction)) return denyManager(interaction);
      const channelId = interaction.values[0];
      setGuildSetting(db, 'reminders_channel', channelId);
      const enabled = getGuildSetting(db, 'reminders_enabled', '0') === '1';
      const delay = getGuildSetting(db, 'reminders_delay_hours', '24');
      const repeat = getGuildSetting(db, 'reminders_repeat_hours', '24');
      return interaction.update(makeSettingsPayload(db));
    }
    if (interaction.isButton() && ['rubis30:settings-enable','rubis30:settings-disable'].includes(interaction.customId)) {
      if (!canManage(interaction)) return denyManager(interaction);
      const enable = interaction.customId.endsWith('enable');
      if (enable && !getGuildSetting(db, 'reminders_channel')) return interaction.reply({ content: '⚠️ Choisis d’abord un salon pour les rappels.', flags: MessageFlags.Ephemeral });
      setGuildSetting(db, 'reminders_enabled', enable ? '1' : '0');
      const channelId = getGuildSetting(db, 'reminders_channel');
      const delay = getGuildSetting(db, 'reminders_delay_hours', '24');
      const repeat = getGuildSetting(db, 'reminders_repeat_hours', '24');
      return interaction.update(makeSettingsPayload(db));
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:settings-refresh') {
      if (!canManage(interaction)) return denyManager(interaction);
      const enabled = getGuildSetting(db, 'reminders_enabled', '0') === '1';
      const channelId = getGuildSetting(db, 'reminders_channel');
      const delay = getGuildSetting(db, 'reminders_delay_hours', '24');
      const repeat = getGuildSetting(db, 'reminders_repeat_hours', '24');
      return interaction.update(makeSettingsPayload(db));
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:settings-drive-check') {
      if (!canManage(interaction)) return denyManager(interaction);
      await interaction.deferUpdate();
      try {
        const drive = getDriveClient();
        const about = await drive.about.get({ fields: 'user(displayName,emailAddress)' });
        const user = about.data.user || {};
        const panel = makeSettingsPayload(db);
        return interaction.editReply({ ...panel, content: `🟢 **Google Drive connecté**\nCompte : **${user.emailAddress || 'Compte Google autorisé'}**\nNom : ${user.displayName || 'Non communiqué'}\n\n${panel.content}` });
      } catch (error) {
        console.error('Vérification Google Drive :', error);
        const panel = makeSettingsPayload(db);
        return interaction.editReply({ ...panel, content: `🔴 **Connexion Google Drive impossible**\n${error.message}\n\n${panel.content}` });
      }
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:settings-back') {
      if (!canManage(interaction)) return denyManager(interaction);
      return interaction.update(makePanel(db, interaction.guild.name));
    }
    if (interaction.isRoleSelectMenu() && interaction.customId === 'rubis30:permission-role') {
      if (!isAdmin(interaction)) return interaction.reply({ content: '🔒 Accès réservé aux administrateurs.', flags: MessageFlags.Ephemeral });
      const roleId = interaction.values[0];
      const current = db.listRolePermissions(roleId).filter(item => item.allowed).map(item => item.permission_key);
      const choices = [
        ['projects.manage','Gérer les projets'],['chapters.manage','Gérer les chapitres'],['team.manage','Gérer les affectations'],
        ['validations.manage','Gérer les validations'],['validations.remove','Annuler une validation'],['stats.view','Consulter les statistiques']
      ];
      const menu = new StringSelectMenuBuilder().setCustomId(`rubis30:permission-save:${roleId}`).setPlaceholder('Sélectionner les autorisations').setMinValues(0).setMaxValues(choices.length)
        .addOptions(choices.map(([value,label]) => ({ label, value, default: current.includes(value) })));
      return interaction.update({ content: `Rôle sélectionné : <@&${roleId}>. Coche les autorisations à accorder, puis valide.`, embeds: [], components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:permission-back').setLabel('Retour').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isUserSelectMenu() && interaction.customId === 'rubis30:permission-user') {
      if (!isAdmin(interaction)) return interaction.reply({ content: '🔒 Accès réservé aux administrateurs.', flags: MessageFlags.Ephemeral });
      const userId = interaction.values[0];
      const current = db.listUserPermissions(userId);
      const labels = { 'projects.manage':'Gérer les projets', 'chapters.manage':'Gérer les chapitres', 'team.manage':'Gérer les affectations', 'validations.manage':'Gérer les validations', 'validations.remove':'Annuler une validation', 'stats.view':'Consulter les statistiques' };
      const choices = Object.entries(labels).map(([value, label]) => ({ label, value, default: current.some(item => item.permission_key === value) }));
      const summary = current.length ? current.map(item => `• ${labels[item.permission_key] || item.permission_key} : **${item.effect === 'allow' ? 'Autorisé' : 'Refusé'}**`).join('\n') : 'Aucune exception individuelle : les permissions des rôles s’appliquent.';
      const menu = new StringSelectMenuBuilder().setCustomId(`rubis30:user-perm-keys:${userId}`).setPlaceholder('Choisir une ou plusieurs permissions').setMinValues(1).setMaxValues(choices.length).addOptions(choices);
      return interaction.update({ content: `👤 **Permissions individuelles de <@${userId}>**\n${summary}\n\nSélectionne les permissions à modifier, puis choisis Autoriser, Refuser ou Réinitialiser.`, embeds: [], components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`rubis30:user-perm-allow:${userId}`).setLabel('Autoriser').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`rubis30:user-perm-deny:${userId}`).setLabel('Refuser').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`rubis30:user-perm-reset:${userId}`).setLabel('Réinitialiser').setStyle(ButtonStyle.Secondary)
      ), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:permission-back').setLabel('Retour').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('rubis30:user-perm-keys:')) {
      if (!isAdmin(interaction)) return interaction.reply({ content: '🔒 Accès réservé aux administrateurs.', flags: MessageFlags.Ephemeral });
      const userId = interaction.customId.split(':')[3];
      const allowedKeys = ['projects.manage','chapters.manage','team.manage','validations.manage','validations.remove','stats.view'];
      const selected = interaction.values.filter(key => allowedKeys.includes(key));
      if (!selected.length) return interaction.reply({ content: 'Sélectionne au moins une permission.', flags: MessageFlags.Ephemeral });
      // Mémorise la sélection dans le message via son customId afin que les boutons suivants ciblent exactement ces droits.
      const codeByKey = { 'projects.manage':'pm', 'chapters.manage':'cm', 'team.manage':'tm', 'validations.manage':'vm', 'validations.remove':'vr', 'stats.view':'sv' };
      const encoded = selected.map(key => codeByKey[key]).join('.');
      const rows = interaction.message.components;
      const actionRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`rubis30:user-perm-allow:${userId}:${encoded}`).setLabel('Autoriser').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`rubis30:user-perm-deny:${userId}:${encoded}`).setLabel('Refuser').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`rubis30:user-perm-reset:${userId}:${encoded}`).setLabel('Réinitialiser').setStyle(ButtonStyle.Secondary)
      );
      return interaction.update({ content: `👤 Permissions sélectionnées pour <@${userId}> :\n${selected.map(key => `• \`${key}\``).join('\n')}\n\nChoisis l’action à appliquer.`, components: [rows[0], actionRow, rows[2]] });
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:user-perm-')) {
      if (!isAdmin(interaction)) return interaction.reply({ content: '🔒 Accès réservé aux administrateurs.', flags: MessageFlags.Ephemeral });
      const parts = interaction.customId.split(':');
      const action = parts[1].replace('user-perm-', '');
      const userId = parts[2];
      const keyByCode = { pm:'projects.manage', cm:'chapters.manage', tm:'team.manage', vm:'validations.manage', vr:'validations.remove', sv:'stats.view' };
      const selected = (parts[3] || '').split('.').map(code => keyByCode[code]).filter(Boolean);
      if (!selected.length) return interaction.reply({ content: '⚠️ Sélectionne d’abord les permissions à modifier.', flags: MessageFlags.Ephemeral });
      if (action === 'reset') db.clearUserPermissions(userId, selected);
      else for (const key of selected) db.setUserPermission(userId, key, action);
      db.logAdminAction(interaction.user.id, `permissions.user.${action}`, userId, selected.join(', '));
      const label = action === 'allow' ? 'autorisées' : action === 'deny' ? 'refusées' : 'réinitialisées (héritage des rôles restauré)';
      return interaction.update({ content: `✅ Permissions ${label} pour <@${userId}> :\n${selected.map(key => `• \`${key}\``).join('\n')}`, components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:permission-back').setLabel('Retour aux permissions').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('rubis30:permission-save:')) {
      if (!isAdmin(interaction)) return interaction.reply({ content: '🔒 Accès réservé aux administrateurs.', flags: MessageFlags.Ephemeral });
      const roleId = interaction.customId.split(':')[2];
      const keys = ['projects.manage','chapters.manage','team.manage','validations.manage','validations.remove','stats.view'];
      const selected = new Set(interaction.values);
      for (const key of keys) db.setRolePermission(roleId, key, selected.has(key));
      db.logAdminAction(interaction.user.id, 'permissions.role.update', roleId, [...selected].join(', '));
      const summary = selected.size ? [...selected].map(key => `• \`${key}\``).join('\n') : 'Aucune autorisation personnalisée.';
      return interaction.update({ content: `✅ Autorisations mises à jour pour <@&${roleId}>.\n${summary}`, components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('rubis30:permission-back').setLabel('Retour aux permissions').setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:permission-back') {
      if (!isAdmin(interaction)) return interaction.reply({ content: '🔒 Accès réservé aux administrateurs.', flags: MessageFlags.Ephemeral });
      const { EmbedBuilder, RoleSelectMenuBuilder } = require('discord.js');
      const embed = new EmbedBuilder().setColor(0xD9468F).setTitle('🛡️ Permissions — La Rubis Scantrad').setDescription('Configure les droits par rôle Discord ou crée une exception individuelle.');
      return interaction.update({ content: '', embeds: [embed], components: [
        new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId('rubis30:permission-role').setPlaceholder('Configurer un rôle Discord').setMinValues(1).setMaxValues(1)),
        new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('rubis30:permission-user').setPlaceholder('Configurer une personne précise').setMinValues(1).setMaxValues(1))
      ] });
    }
    if (interaction.isButton() && interaction.customId.startsWith('rubis30:stats-period:')) {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'stats.view')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      const period = interaction.customId.split(':').pop();
      const ranking = db.getStatsRanking(period, 5);
      const allRanking = db.getStatsRanking(period, 1000);
      const series = db.listValidationSeries();
      const total = allRanking.reduce((sum, row) => sum + Number(row.total || 0), 0);
      const topLines = await Promise.all(ranking.map(async (row, index) => {
        let name = `<@${row.discord_user_id}>`;
        try { name = (await interaction.guild.members.fetch(row.discord_user_id)).displayName; } catch (_) {}
        return `${['🥇','🥈','🥉'][index] || `**${index + 1}.**`} **${name}** — ${row.total} validation(s)`;
      }));
      const periodLabel = period === 'week' ? '7 derniers jours' : period === 'month' ? 'Ce mois' : 'Toutes les périodes';
      const embed = new (require('discord.js').EmbedBuilder)().setColor(0xD9468F).setTitle(`📊 Statistiques — ${periodLabel}`)
        .setDescription('Classement calculé à partir des validations enregistrées pour la période choisie.')
        .addFields(
          { name: '✅ Validations', value: `**${total}**`, inline: true },
          { name: '👥 Membres actifs', value: `**${allRanking.length}**`, inline: true },
          { name: '🏆 Top contributeurs', value: topLines.join('\n') || 'Aucune validation pour cette période.', inline: false },
          { name: '📚 Séries suivies', value: `**${series.length}** série(s) avec historique de validation.`, inline: false }
        ).setFooter({ text: 'Les événements supprimés ou corrigés ne sont pas comptabilisés.' });
      return interaction.update({ embeds: [embed] });
    }
    if (interaction.isButton() && interaction.customId === 'rubis30:stats-back') {
      if (!isAdmin(interaction) && !hasConfiguredPermission(interaction, 'stats.view')) return interaction.reply({ content: '🔒 Permission insuffisante.', flags: MessageFlags.Ephemeral });
      return interaction.update(makePanel(db, interaction.guild.name));
    }
    if (interaction.isButton() && interaction.customId.startsWith('stats:')) {
      const [, action, value] = interaction.customId.split(':');
      await interaction.deferUpdate();
      if (action === 'page') return showStatsRanking(interaction, db, Math.max(0, Number(value) || 0), true);
      if (action === 'prev') return showStatsRanking(interaction, db, Math.max(0, Number(value) - 1 || 0), true);
      if (action === 'next') return showStatsRanking(interaction, db, Math.max(0, Number(value) + 1 || 0), true);
      if (action === 'user') {
        let target;
        try { target = await client.users.fetch(value); } catch (_) { target = { id: value, username: 'Utilisateur inconnu' }; }
        return showMemberStats(interaction, db, target, true);
      }
      if (action === 'back') return showStatsRanking(interaction, db, Math.max(0, Number(value) || 0), true);
      if (action === 'refresh') {
        let target;
        try { target = await client.users.fetch(value); } catch (_) { target = { id: value, username: 'Utilisateur inconnu' }; }
        return showMemberStats(interaction, db, target, true);
      }
    }

    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('rubis30:series-channel-after-create:')) {
      if (!canManage(interaction)) return denyManager(interaction);
      const chapterId = Number(interaction.customId.split(':').pop());
      const chapter = Number.isInteger(chapterId) && chapterId > 0 ? db.getById.get(chapterId) : null;
      const title = chapter?.series_title || '';
      const channel = interaction.channels.first();
      if (!title || !channel || channel.guildId !== interaction.guildId || !channel.isTextBased()) {
        return interaction.reply({ content: '⛔ Sélection de série ou de salon invalide. Tu peux réessayer avec `/serie salon`.', flags: MessageFlags.Ephemeral });
      }
      db.setSeriesChannel(title, channel.id);
      return interaction.update({
        content: `✅ Fiche créée et salon associé !\n• Série : **${title}**\n• Salon : ${channel}\n\nLa commande \`/fiche\` pourra maintenant publier la dernière fiche de cette série dans ce salon.`,
        embeds: [],
        components: []
      });
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId === 'chapter:create') {
        if (!canManage(interaction)) return denyManager(interaction);
        const title = interaction.fields.getTextInputValue('series_title').trim();
        const chapterNo = Number.parseInt(interaction.fields.getTextInputValue('chapter_no'), 10);
        const vaUrl = interaction.fields.getTextInputValue('va_url').trim();
        const driveUrl = interaction.fields.getTextInputValue('drive_url').trim();
        const coverUrl = interaction.fields.getTextInputValue('cover_url').trim();
        if (!title || !Number.isInteger(chapterNo) || chapterNo < 1) return interaction.reply({ content: 'Titre ou numéro de chapitre invalide.', flags: MessageFlags.Ephemeral });
        if (![vaUrl, driveUrl, coverUrl].every(validHttpUrl)) return interaction.reply({ content: 'Les liens doivent commencer par http:// ou https://.', flags: MessageFlags.Ephemeral });
        try {
          const chapter = db.createChapter({ series_title: title, chapter_no: chapterNo, va_url: vaUrl, drive_url: driveUrl, cover_url: coverUrl });
          const channelSelect = new ChannelSelectMenuBuilder()
            .setCustomId(`rubis30:series-channel-after-create:${chapter.id}`)
            .setPlaceholder('Associer un salon Discord à cette série')
            .setChannelTypes(0);
          return interaction.reply({
            content: `✅ Fiche créée : **${title} — chapitre ${chapterNo}**.\n\nSouhaites-tu associer maintenant un salon Discord à cette série ? Tu pourras toujours le modifier plus tard avec \`/serie salon\`.`,
            embeds: [makeEmbed(chapter)],
            components: [new ActionRowBuilder().addComponents(channelSelect)],
            flags: MessageFlags.Ephemeral
          });
        } catch (e) {
          if (String(e.message).includes('UNIQUE')) return interaction.reply({ content: 'Cette série et ce numéro de chapitre existent déjà. Utilise `/fiche modifier` pour modifier la fiche existante.', flags: MessageFlags.Ephemeral });
          throw e;
        }
      }
      if (interaction.customId.startsWith('chapteredit:save:')) {
        if (!canManage(interaction)) return denyManager(interaction);
        const id = Number(interaction.customId.split(':')[2]);
        const old = db.getById.get(id);
        if (!old) return interaction.reply({ content: 'Fiche introuvable.', flags: MessageFlags.Ephemeral });
        const title = interaction.fields.getTextInputValue('series_title').trim();
        const vaUrl = interaction.fields.getTextInputValue('va_url').trim();
        const driveUrl = interaction.fields.getTextInputValue('drive_url').trim();
        const coverUrl = interaction.fields.getTextInputValue('cover_url').trim();
        if (!title || ![vaUrl, driveUrl, coverUrl].every(validHttpUrl)) return interaction.reply({ content: 'Le nom est obligatoire et les liens doivent être des URL http/https (ou vides).', flags: MessageFlags.Ephemeral });
        try {
          if (title.toLowerCase() !== old.series_title.toLowerCase()) db.renameSeries(old.series_title, title);
          // Le lien VA reste propre au chapitre sélectionné ; Drive et couverture sont partagés par la série.
          db.setSeriesCover(title, coverUrl);
          const updated = db.updateChapter(id, { series_title: title, chapter_no: old.chapter_no, va_url: vaUrl, drive_url: driveUrl, cover_url: coverUrl });
          const all = db.db.prepare('SELECT * FROM chapters WHERE series_title = ? COLLATE NOCASE').all(title);
          for (const item of all) {
            const changed = item.id === id ? updated : db.updateChapter(item.id, { series_title: title, chapter_no: item.chapter_no, va_url: item.va_url, drive_url: driveUrl, cover_url: coverUrl });
            await refreshPostedMessage(changed, interaction.guildId);
          }
          return interaction.reply({ content: `✅ Nom, liens VA/Drive et couverture mis à jour pour toute la série **${title}**. Les fiches déjà publiées ont été actualisées.`, flags: MessageFlags.Ephemeral });
        } catch (e) {
          return interaction.reply({ content: `Impossible de modifier la série : ${e.message}`, flags: MessageFlags.Ephemeral });
        }
      }
      if (interaction.customId.startsWith('tariffedit:save:')) {
        if (!isAdmin(interaction)) return denyAdmin(interaction);
        const [, , idText, role] = interaction.customId.split(':');
        const id = Number(idText);
        if (!roleKeys.has(role)) return interaction.reply({ content: 'Poste invalide.', flags: MessageFlags.Ephemeral });
        const amountText = interaction.fields.getTextInputValue('amount').trim().replace(',', '.');
        const amount = Number(amountText);
        if (!amountText || !Number.isFinite(amount) || amount < 0 || amount > 100000) return interaction.reply({ content: 'Saisis un tarif valide supérieur ou égal à 0.', flags: MessageFlags.Ephemeral });
        const chapter = db.getById.get(id);
        if (!chapter) return interaction.reply({ content: 'Fiche introuvable.', flags: MessageFlags.Ephemeral });
        const updated = db.assignStaff(id, role, undefined, amount);
        await refreshPostedMessage(updated, interaction.guildId);
        return interaction.reply({ content: `✅ Tarif **${role.toUpperCase()}** mis à jour : **${amount.toFixed(2).replace('.', ',')} €** pour **${updated.series_title} — chapitre ${updated.chapter_no}**.`, flags: MessageFlags.Ephemeral });
      }
      if (interaction.customId.startsWith('chapter:edit:')) {
        if (!canManage(interaction)) return denyManager(interaction);
        const id = Number(interaction.customId.split(':')[2]);
        const old = db.getById.get(id);
        if (!old) return interaction.reply({ content: 'Fiche introuvable.', flags: MessageFlags.Ephemeral });
        const title = interaction.fields.getTextInputValue('series_title').trim();
        const chapterNo = Number.parseInt(interaction.fields.getTextInputValue('chapter_no'), 10);
        const vaUrl = interaction.fields.getTextInputValue('va_url').trim();
        const driveUrl = interaction.fields.getTextInputValue('drive_url').trim();
        const coverUrl = interaction.fields.getTextInputValue('cover_url').trim();
        if (!title || !Number.isInteger(chapterNo) || chapterNo < 1 || ![vaUrl, driveUrl, coverUrl].every(validHttpUrl)) return interaction.reply({ content: 'Vérifie le titre, le numéro et les liens (http/https).', flags: MessageFlags.Ephemeral });
        try {
          const updated = db.updateChapter(id, { series_title: title, chapter_no: chapterNo, va_url: vaUrl, drive_url: driveUrl, cover_url: coverUrl });
          await refreshPostedMessage(updated, interaction.guildId);
          return interaction.reply({ content: '✅ Fiche modifiée. Si elle était publiée et que le message existe toujours, elle a été mise à jour.', embeds: [makeEmbed(updated)], flags: MessageFlags.Ephemeral });
        } catch (e) {
          if (String(e.message).includes('UNIQUE')) return interaction.reply({ content: 'Une fiche existe déjà avec ce titre et ce numéro.', flags: MessageFlags.Ephemeral });
          throw e;
        }
      }
    }

    if (interaction.isButton() && interaction.customId.startsWith('chapteredit:open:')) {
      if (!canManage(interaction)) return denyManager(interaction);
      const id = Number(interaction.customId.split(':')[2]);
      const chapter = db.getById.get(id);
      if (!chapter) return interaction.reply({ content: 'Cette fiche n’existe plus.', flags: MessageFlags.Ephemeral });
      const modal = new ModalBuilder().setCustomId(`chapteredit:save:${id}`).setTitle('Modifier la série et ses liens')
        .addComponents(
          textInput('series_title', 'Nom de la série (renomme toute la série)', chapter.series_title, true, TextInputStyle.Short, 100),
          textInput('va_url', 'Lien VA (vide pour retirer)', chapter.va_url, false, TextInputStyle.Short, 400),
          textInput('drive_url', 'Lien Drive (vide pour retirer)', chapter.drive_url, false, TextInputStyle.Short, 400),
          textInput('cover_url', 'URL de couverture (vide pour retirer)', chapter.cover_url, false, TextInputStyle.Short, 400)
        );
      return interaction.showModal(modal);
    }

    if (interaction.isButton() && interaction.customId.startsWith('tariffedit:open:')) {
      if (!isAdmin(interaction)) return denyAdmin(interaction);
      const id = Number(interaction.customId.split(':')[2]);
      const chapter = db.getById.get(id);
      if (!chapter) return interaction.reply({ content: 'Cette fiche n’existe plus.', flags: MessageFlags.Ephemeral });
      const select = new StringSelectMenuBuilder().setCustomId(`tariffedit:role:${id}`).setPlaceholder('Choisir le tarif à modifier')
        .addOptions(roles.map(role => ({ label: role.label, value: role.key, description: `Tarif actuel : ${Number(chapter[`${role.key}_pay`] || 0).toFixed(2)} €` })));
      return interaction.reply({ content: `💶 **Modifier un tarif — ${chapter.series_title} ${chapter.chapter_no}**`, components: [new ActionRowBuilder().addComponents(select)], flags: MessageFlags.Ephemeral });
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('tariffedit:role:')) {
      if (!isAdmin(interaction)) return denyAdmin(interaction);
      const id = Number(interaction.customId.split(':')[2]);
      const role = interaction.values[0];
      if (!roleKeys.has(role)) return interaction.update({ content: 'Poste invalide.', components: [] });
      const chapter = db.getById.get(id);
      if (!chapter) return interaction.update({ content: 'Cette fiche n’existe plus.', components: [] });
      const modal = new ModalBuilder().setCustomId(`tariffedit:save:${id}:${role}`).setTitle(`Tarif ${role.toUpperCase()}`)
        .addComponents(textInput('amount', 'Nouveau tarif en euros (ex. 1.20)', String(chapter[`${role}_pay`] || 0), true, TextInputStyle.Short, 20));
      return interaction.showModal(modal);
    }

    if (interaction.isButton() && interaction.customId.startsWith('staffedit:open:')) {
      if (!canManage(interaction)) return denyManager(interaction);
      const id = Number(interaction.customId.split(':')[2]);
      const chapter = db.getById.get(id);
      if (!chapter) return interaction.reply({ content: 'Cette fiche n’existe plus.', flags: MessageFlags.Ephemeral });
      const select = new StringSelectMenuBuilder()
        .setCustomId(`staffedit:role:${id}`)
        .setPlaceholder('Choisir le poste à modifier')
        .addOptions(roles.map(role => ({ label: role.label, value: role.key, description: `Modifier l’attribution ${role.label}` })));
      return interaction.reply({ content: `✏️ **Modifier le staff — ${chapter.series_title} ${chapter.chapter_no}**\nChoisis le poste dont tu veux changer le membre.`, components: [new ActionRowBuilder().addComponents(select)], flags: MessageFlags.Ephemeral });
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('staffedit:role:')) {
      if (!canManage(interaction)) return denyManager(interaction);
      const id = Number(interaction.customId.split(':')[2]);
      const role = interaction.values[0];
      if (!roleKeys.has(role)) return interaction.reply({ content: 'Poste invalide.', flags: MessageFlags.Ephemeral });
      const chapter = db.getById.get(id);
      if (!chapter) return interaction.update({ content: 'Cette fiche n’existe plus.', components: [] });
      const select = new UserSelectMenuBuilder()
        .setCustomId(`staffedit:user:${id}:${role}`)
        .setPlaceholder(`Choisir le membre pour ${role.toUpperCase()}`)
        .setMinValues(1)
        .setMaxValues(1);
      return interaction.update({ content: `✏️ Poste choisi : **${role.toUpperCase()}**. Sélectionne le membre à attribuer.`, components: [new ActionRowBuilder().addComponents(select)] });
    }

    if (interaction.isUserSelectMenu() && interaction.customId.startsWith('staffedit:user:')) {
      if (!canManage(interaction)) return denyManager(interaction);
      const [, , idText, role] = interaction.customId.split(':');
      const id = Number(idText);
      if (!roleKeys.has(role)) return interaction.update({ content: 'Poste invalide.', components: [] });
      const chapter = db.getById.get(id);
      if (!chapter) return interaction.update({ content: 'Cette fiche n’existe plus.', components: [] });
      const user = interaction.users.first();
      const updated = db.assignStaff(id, role, user.id, undefined);
      await refreshPostedMessage(updated, interaction.guildId);
      return interaction.update({ content: `✅ **${role.toUpperCase()}** attribué à <@${user.id}> pour **${updated.series_title} — chapitre ${updated.chapter_no}**. La fiche a été actualisée.`, components: [] });
    }

    if (interaction.isButton() && interaction.customId.startsWith('validate:')) {
      // Acknowledge validation clicks immediately to respect Discord's 3-second
      // interaction deadline and prevent DiscordAPIError[10062].
      try {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      } catch (error) {
        if (error?.code === 10062 || error?.rawError?.code === 10062) {
          console.warn('Clic de validation arrivé trop tard (10062) ; aucune réponse ne sera envoyée.');
          return;
        }
        throw error;
      }
      const [, role, idText] = interaction.customId.split(':');
      const id = Number(idText);
      if (!roleKeys.has(role)) return;
      let chapter = db.getById.get(id);
      if (!chapter) return interaction.editReply({ content: 'Cette fiche n’existe plus.' });
      const assignedUser = chapter[`${role}_user`];
      if (!canManage(interaction) && assignedUser !== interaction.user.id) return interaction.editReply({ content: `🔒 **Validation non autorisée**\nLe poste **${roleLabel(role)}** de **${chapter.series_title} — chapitre ${chapter.chapter_no}** est attribué à ${assignedUser ? `<@${assignedUser}>` : 'personne'}. Seul le membre attribué ou un gestionnaire peut valider cette étape. Si l’attribution doit changer, demande à un gestionnaire de mettre la fiche à jour.` });
      if (!assignedUser && !canManage(interaction)) return interaction.editReply({ content: `⚠️ **Aucun membre attribué**\nLe poste **${roleLabel(role)}** n’a pas encore de responsable sur **${chapter.series_title} — chapitre ${chapter.chapter_no}**. Un gestionnaire doit attribuer ce poste avant que tu puisses le valider.` });
      // Les boutons représentent des compteurs de progression par poste, pas une validation unique.
      // Check ne peut pas dépasser Trad ; Edit ne peut pas dépasser Check.
      const count = key => Number(chapter[`${key}_count`] ?? (chapter[`${key}_done`] ? 1 : 0));
      if (role === 'check' && count('check') >= count('trad')) return interaction.editReply({ content: `⏳ **Check en attente**\nLa Traduction doit d’abord avancer pour **${chapter.series_title} — chapitre ${chapter.chapter_no}**. Progression actuelle : Trad **${count('trad')}**, Check **${count('check')}**.` });
      if (role === 'edit' && count('edit') >= count('check')) return interaction.editReply({ content: `⏳ **Edit en attente du Check**\nLe Check doit d’abord avancer pour **${chapter.series_title} — chapitre ${chapter.chapter_no}**. Progression actuelle : Check **${count('check')}**, Edit **${count('edit')}**.` });
      // Seul un membre explicitement attribué aux deux postes peut faire
      // avancer Clean et Edit ensemble. Sinon Edit reste limité par Clean,
      // y compris lorsque le poste Clean n'est pas attribué.
      const sameCleanAndEditMember = Boolean(chapter.clean_user && chapter.edit_user && chapter.clean_user === chapter.edit_user);
      if (role === 'edit' && !sameCleanAndEditMember && count('edit') >= count('clean')) {
        return interaction.editReply({ content: `⏳ **Edit en attente du Clean**\nLe poste Clean doit avancer avant Edit pour **${chapter.series_title} — chapitre ${chapter.chapter_no}**. Progression actuelle : Clean **${count('clean')}**, Edit **${count('edit')}**.` });
      }
      if (role === 'qc' && count('qc') >= count('edit')) return interaction.editReply({ content: `⏳ **QC en attente de l’édition**\nL’étape Edit doit être validée avant le QC pour **${chapter.series_title} — chapitre ${chapter.chapter_no}**. Progression actuelle : Edit **${count('edit')}**, QC **${count('qc')}**.` });
      if (role === 'clean' && chapter.clean_user && chapter.clean_user === chapter.edit_user) {
        if (count('edit') < count('check')) return interaction.editReply({ content: `ℹ️ **Clean et Edit sont regroupés pour toi**\nComme tu es affecté aux deux postes de **${chapter.series_title} — chapitre ${chapter.chapter_no}**, clique sur **Edit** pour faire avancer les deux compteurs lorsque le Check est prêt.` });
        return interaction.editReply({ content: `⏳ **En attente du Check**\nLe compteur Check doit avancer avant que tu puisses valider Clean et Edit pour **${chapter.series_title} — chapitre ${chapter.chapter_no}**.` });
      }
      let pairedCleanWasIncremented = false;
      if (role === 'edit' && chapter.clean_user && chapter.clean_user === chapter.edit_user) {
        if (count('edit') >= count('check')) return interaction.editReply({ content: `⏳ **Edit en attente du Check**\nLe Check doit avancer avant Edit pour **${chapter.series_title} — chapitre ${chapter.chapter_no}**.` });
        // Clean peut avoir été validé plus tôt par une autre attribution.
        // Si son compteur est déjà en avance sur Edit, ne le compte pas une seconde fois.
        if (count('clean') <= count('edit')) {
          db.incrementRoleCount(id, 'clean');
          db.recordValidationEvent(interaction.user.id, 'clean', chapter.series_title, chapter.chapter_no, id);
          pairedCleanWasIncremented = true;
        }
        db.incrementRoleCount(id, 'edit');
        db.recordValidationEvent(interaction.user.id, 'edit', chapter.series_title, chapter.chapter_no, id);
      } else {
        db.incrementRoleCount(id, role);
        db.recordValidationEvent(interaction.user.id, role, chapter.series_title, chapter.chapter_no, id);
      }
      chapter = db.getById.get(id);

      // Notifications individuelles : les validations Trad et Check publient
      // dans le salon Trad + Check ; Clean/Edit/QC dans le salon Clean + Edit.
      // Ne jamais pinguer la personne
      // qui vient de valider ni une même personne qui occupe plusieurs postes.
      const notificationGroups = role === 'trad'
        ? [{ group: 'trad_check', roles: ['check'], label: 'CHECK' }]
        : role === 'check'
          ? [{ group: 'trad_check', roles: ['clean', 'edit'], label: 'CLEAN / EDIT' }]
          : role === 'clean'
            ? [{ group: 'clean_edit', roles: ['edit'], label: 'EDIT' }]
            : role === 'edit'
              ? [{ group: 'clean_edit', roles: ['qc'], label: 'QC' }]
              : role === 'qc'
                ? [{ group: 'clean_edit', roles: [], label: 'QC terminé' }]
                : [];
      for (const target of notificationGroups) {
        const targetRoles = target.roles.length ? target.roles : ['qc'];
        for (const targetRole of targetRoles) {
          const configuredChannelId = db.getNotificationChannel(target.group);
          if (!configuredChannelId) { console.warn(`[NOTIFICATION] Salon ${targetRole} non configuré. Configure-le dans Paramètres > Salons de notification par groupe.`); continue; }
          const rawAssignment = chapter[`${targetRole}_user`] ?? null;
          let targetIds = target.roles.length ? [...new Set([normalizeDiscordUserId(rawAssignment)].filter(Boolean))] : [];
          if (role === 'trad' && targetRole === 'check') {
            const rawCheck = chapter.check_user;
            const directCheckId = normalizeDiscordUserId(rawCheck) || String(rawCheck ?? '').replace(/\D/g, '').match(/\d{15,22}/)?.[0] || null;
            targetIds = directCheckId ? [directCheckId] : [];
          }
          const actorId = normalizeDiscordUserId(interaction.user?.id);
          if (role !== 'trad' && !['check', 'clean', 'edit', 'qc'].includes(role)) targetIds = targetIds.filter(uid => uid !== actorId);
          // Le salon de groupe reçoit toujours l'annonce, même si aucun membre n'est affecté au poste suivant.
          // Dans ce cas, on envoie le message sans mention plutôt que de bloquer la notification.
          try {
            const noticeChannel = await client.channels.fetch(configuredChannelId);
            if (!noticeChannel?.isTextBased() || typeof noticeChannel.send !== 'function') { console.warn(`[NOTIFICATION] Le salon configuré pour ${targetRole} n'est pas un salon textuel accessible (${configuredChannelId}).`); continue; }
            await noticeChannel.send({ content: targetIds.length ? targetIds.map(uid => `<@${uid}>`).join(' ') : `📣 Nouvelle étape disponible — **${chapter.series_title} · chapitre ${chapter.chapter_no}**`, embeds: [makeNotificationEmbed(chapter, role, interaction.user)], allowedMentions: { users: targetIds } });
          } catch (error) { console.warn(`Impossible d’envoyer la notification ${targetRole} (${configuredChannelId}) :`, error.message); }
        }
      }
      // L'échec de mise à jour de la fiche ne doit pas empêcher les notifications.
      try {
        await interaction.message.edit({ embeds: [makeEmbed(chapter)], components: makeRows(chapter) });
      } catch (error) {
        console.warn('Validation enregistrée, mais impossible de rafraîchir le message de la fiche :', error.message);
        await refreshPostedMessage(chapter, interaction.guildId);
      }

      // Les notifications individuelles suffisent : aucune annonce de fin de palier.

      // Confirmation volontairement courte : le poste suivi de « validé ».
      let message = `✅ **${roleLabel(role)} validé**`;
      if (role === 'edit' && chapter.clean_user && chapter.clean_user === chapter.edit_user && pairedCleanWasIncremented) {
        message = '✅ **Clean et Edit validés**';
      }
      return interaction.editReply({ content: message });
    }
  } catch (error) {
    console.error(error);
    const message = 'Une erreur est survenue. Vérifie la console du bot pour plus de détails.';
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) await interaction.reply({ content: message, flags: MessageFlags.Ephemeral }).catch(() => {});
  }
});

if (!process.env.DISCORD_TOKEN) {
  console.error('DISCORD_TOKEN manquant. Copie .env.example en .env puis renseigne le token.');
  process.exit(1);
}
client.login(process.env.DISCORD_TOKEN);
