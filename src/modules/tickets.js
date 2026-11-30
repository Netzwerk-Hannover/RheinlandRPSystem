import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { env, list, bool, int, teamRankRoleIdsForGroup } from '../core/config.js';
import { attachAsset, brandedEmbed, sendLog, sendPanel } from '../core/brand.js';
import { isStaff } from '../core/permissions.js';
import { applicationEmojiText } from '../core/emojis.js';

const types = {
  support: { label: 'Support', category: 'TICKET_CATEGORY_SUPPORT_ID', staff: 'TICKET_SUPPORT_ROLE_IDS' },
  highteam: { label: 'HighTeam', category: 'TICKET_CATEGORY_HIGHTEAM_ID', staff: 'TICKET_HIGHTEAM_ROLE_IDS' },
  fraction: { label: 'Fraktion', category: 'TICKET_CATEGORY_FRACTION_ID', staff: 'TICKET_FRACTION_ROLE_IDS' },
  unban: { label: 'Entbannung', category: 'TICKET_CATEGORY_UNBAN_ID', staff: 'TICKET_UNBAN_ROLE_IDS' },
  leadership: { label: 'Leitung', category: 'TICKET_CATEGORY_LEADERSHIP_ID', staff: 'TICKET_LEADERSHIP_ROLE_IDS' },
};

const panelRow = () => new ActionRowBuilder().addComponents(
  new StringSelectMenuBuilder()
    .setCustomId('ticket:type')
    .setPlaceholder('Ticketart auswählen')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      { label: 'Support', value: 'support', description: 'Allgemeine Fragen und Hilfe' },
      { label: 'HighTeam', value: 'highteam', description: 'Anliegen an das HighTeam' },
      { label: 'Fraktion', value: 'fraction', description: 'Fraktionsfragen und Probleme' },
      { label: 'Entbannung', value: 'unban', description: 'Einspruch gegen eine Sperre' },
      { label: 'Leitung', value: 'leadership', description: 'Anliegen an Owner und Co-Owner' },
    ),
);
const ticketButtons = (handlerId = null) => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('ticket:claim').setLabel(handlerId ? 'Ticket bereits übernommen' : 'Ticket übernehmen').setStyle(ButtonStyle.Primary).setDisabled(Boolean(handlerId)),
  new ButtonBuilder().setCustomId('ticket:close-request').setLabel('Schließungsanfrage').setStyle(ButtonStyle.Secondary),
  new ButtonBuilder().setCustomId('ticket:close').setLabel('Ticket schließen').setStyle(ButtonStyle.Danger),
);

const reopenButtonRow = () => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('ticket:reopen').setLabel('Ticket wieder öffnen').setStyle(ButtonStyle.Success),
);

function scheduleTicketDeletion(ctx, channel, reason, delayMs = 30_000) {
  ctx.ticketDeletionTimers ??= new Map();
  const existing = ctx.ticketDeletionTimers.get(channel.id);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(async () => {
    ctx.ticketDeletionTimers.delete(channel.id);
    await channel.delete(reason).catch((error) => ctx.logger.warn('[TICKETS] Ticket ' + channel.id + ' konnte nicht automatisch gelöscht werden: ' + error.message));
  }, Math.max(0, delayMs));
  timer.unref?.();
  ctx.ticketDeletionTimers.set(channel.id, timer);
}

function findTicketByChannel(ctx, channelId) {
  return ctx.db.all('tickets').find(([, value]) => value.channelId === channelId) ?? [];
}

async function checkTicketInactivity(ctx) {
  if (ctx.ticketInactivityRunning) return;
  ctx.ticketInactivityRunning = true;
  try {
    const now = Date.now();
    const threshold = int('TICKET_INACTIVITY_HOURS', 24, 1, 168) * 60 * 60 * 1000;
    const cooldown = int('TICKET_REMINDER_COOLDOWN_HOURS', 24, 1, 168) * 60 * 60 * 1000;
    for (const [ownerId, entry] of ctx.db.all('tickets')) {
      if (entry.status !== 'open') continue;
      const lastActivity = Number(entry.lastActivityAt ?? entry.openedAt ?? now);
      if (!Number.isFinite(lastActivity) || now - lastActivity < threshold) continue;
      if (entry.lastInactivityReminderAt && now - entry.lastInactivityReminderAt < cooldown) continue;
      const channel = await ctx.client.channels.fetch(entry.channelId).catch(() => null);
      if (!channel?.isTextBased?.()) continue;
      const reminder = await channel.send(await attachAsset({
        embeds: [brandedEmbed('Ticket wartet auf Rückmeldung', 'In diesem Ticket gab es seit längerer Zeit keine neue Nachricht. Bitte gib kurz Bescheid, ob du noch Unterstützung benötigst oder ob das Anliegen erledigt ist.')],
      }, 'Ticket')).catch((error) => {
        ctx.logger.warn('[TICKETS] Inaktivitätserinnerung fehlgeschlagen: ' + error.message);
        return null;
      });
      if (!reminder) continue;
      entry.lastInactivityReminderAt = now;
      await ctx.db.set('tickets', ownerId, entry);
    }
  } finally {
    ctx.ticketInactivityRunning = false;
  }
}

function ticketNotificationRoleId(type) {
  return type === 'highteam'
    ? env('HIGH_TEAM_ROLE_ID', '1572615490910687347')
    : env('SERVER_TEAM_ROLE_ID', '1572615490910687348');
}

async function ticketReply(interaction, title, description, options = {}) {
  return interaction.reply({ embeds: [brandedEmbed(title, description)], ephemeral: true, ...options });
}

async function ticketUpdate(interaction, title, description, options = {}) {
  return interaction.update({ embeds: [brandedEmbed(title, description)], ...options });
}

const makeField = (id, label, style = TextInputStyle.Short, required = true, max = 500, value = null) => {
  const field = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
  if (value) field.setValue(value.slice(0, max));
  return new ActionRowBuilder().addComponents(field);
};

function createTicketModal(type, user) {
  const modal = new ModalBuilder().setCustomId(`ticket:create:${type}`).setTitle(`${types[type].label} Ticket eröffnen`);
  if (type === 'unban') {
    modal.addComponents(
      makeField('roblox_name', 'Roblox-Name', TextInputStyle.Short, true, 100),
      makeField('discord_name', 'Discord-Name', TextInputStyle.Short, true, 100, user.tag),
      makeField('roblox_id', 'Roblox-ID (nur Zahlen)', TextInputStyle.Short, true, 30),
      makeField('ban_reason', 'Warum wurdest du gebannt?', TextInputStyle.Paragraph, true, 900),
      makeField('appeal', 'Warum sollst du entbannt werden?', TextInputStyle.Paragraph, true, 900),
    );
  } else {
    modal.addComponents(
      makeField('roblox_name', 'Roblox-Name', TextInputStyle.Short, true, 100),
      makeField('discord_name', 'Discord-Name', TextInputStyle.Short, true, 100, user.tag),
      makeField('subject', 'Betreff', TextInputStyle.Short, true, 100),
      makeField('details', 'Ticket-Anliegen / Beschreibung', TextInputStyle.Paragraph, true, 1600),
    );
  }
  return modal;
}

function staffRoles(type) {
  const defaultGroups = {
    support: [...teamRankRoleIdsForGroup('support'), ...list('SUPPORT_TEAM_ROLE_IDS'), ...list('SUPPORT_ROLE_ID')],
    highteam: [...teamRankRoleIdsForGroup('admin'), env('HIGH_TEAM_ROLE_ID')].filter(Boolean),
    fraction: [...teamRankRoleIdsForGroup('faction'), ...list('FACTION_MANAGEMENT_ROLE_IDS')],
    unban: teamRankRoleIdsForGroup('moderation'),
    leadership: teamRankRoleIdsForGroup('management'),
  };
  return [...new Set([
    ...list('TICKET_STAFF_ROLE_IDS'),
    ...(defaultGroups[type] ?? []),
    ...list(types[type].staff),
  ])];
}

function isTicketStaff(member, type) {
  return isStaff(member) || staffRoles(type).some((id) => member?.roles?.cache?.has(id));
}

function ticketPermissionOverwrites(guild, userId, botId, roles) {
  return [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: userId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
    { id: botId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
    ...roles.map((id) => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] })),
  ];
}

async function ensureLeadershipCategory(guild, ctx) {
  const savedId = ctx.db.get('ticketCategories', 'leadership');
  const saved = savedId ? await guild.channels.fetch(savedId).catch(() => null) : null;
  if (saved?.type === ChannelType.GuildCategory) return saved.id;

  const roles = staffRoles('leadership');
  const category = await guild.channels.create({
    name: env('TICKET_CATEGORY_LEADERSHIP_NAME', 'Leitungs Ticket (Owner Co Owner)'),
    type: ChannelType.GuildCategory,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: ctx.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
      ...roles.map((id) => ({ id, allow: [PermissionFlagsBits.ViewChannel] })),
    ],
    reason: 'Rheinland Netzwerk: Leitungsticket-Kategorie automatisch erstellen',
  });
  await ctx.db.set('ticketCategories', 'leadership', category.id);
  await sendLog(ctx, 'SERVER_LOG_CHANNEL_ID', 'Ticket-Kategorie erstellt', `Die Kategorie ${category.name} wurde automatisch angelegt. ID: ${category.id}`);
  return category.id;
}

export default {
  name: 'tickets',
  commands: [
    new SlashCommandBuilder().setName('ticketinfo').setDescription('Zeigt Informationen zu deinem offenen Ticket').toJSON(),
    new SlashCommandBuilder().setName('schliessungsanfrage').setDescription('Stellt im aktuellen Ticket eine Schließungsanfrage').addStringOption((option) => option.setName('grund').setDescription('Grund für die Schließung').setRequired(true).setMaxLength(800)).toJSON(),
    new SlashCommandBuilder().setName('ticketprio').setDescription('Ändert die Priorität des aktuellen Tickets').addStringOption((option) => option.setName('stufe').setDescription('Neue Priorität').setRequired(true).addChoices({ name: 'Normal', value: 'normal' }, { name: 'Wichtig', value: 'wichtig' }, { name: 'Dringend', value: 'dringend' })).toJSON(),
    new SlashCommandBuilder().setName('ticketnotiz').setDescription('Hinterlegt eine interne Notiz zum aktuellen Ticket').addStringOption((option) => option.setName('text').setDescription('Interne Notiz, nur im Ticket-Log').setRequired(true).setMaxLength(900)).toJSON(),
    new SlashCommandBuilder().setName('ticketweiterleiten').setDescription('Leitet das aktuelle Ticket an einen Bereich weiter').addStringOption((option) => option.setName('ziel').setDescription('Zielbereich').setRequired(true).addChoices({ name: 'Support', value: 'support' }, { name: 'HighTeam', value: 'highteam' }, { name: 'Fraktion', value: 'fraction' }, { name: 'Entbannung', value: 'unban' }, { name: 'Leitung', value: 'leadership' })).addStringOption((option) => option.setName('grund').setDescription('Grund der Weiterleitung').setRequired(true).setMaxLength(500)).toJSON(),
    new SlashCommandBuilder().setName('ticketuebergabe').setDescription('Übergibt das aktuelle Ticket an ein anderes Teammitglied').addUserOption((option) => option.setName('person').setDescription('Neuer Bearbeiter').setRequired(true)).toJSON(),
    new SlashCommandBuilder().setName('ticketstatistik').setDescription('Zeigt die Ticket-Statistik').addUserOption((option) => option.setName('person').setDescription('Optional ein Teammitglied').setRequired(false)).toJSON(),
  ],
  async setup(ctx) {
    await sendPanel(ctx, 'tickets', 'TICKET_PANEL_CHANNEL_ID', {
      embeds: [brandedEmbed('Rheinland Netzwerk • Ticket-System', 'Wähle im Auswahlmenü genau eine Ticketart. Danach öffnet sich das passende Formular mit deinen Roblox- und Discord-Daten sowie deinem Anliegen.\n\n**Support** · Allgemeine Hilfe\n**HighTeam** · Anliegen an das HighTeam\n**Fraktion** · Fragen und Probleme zu Fraktionen\n**Entbannung** · Einspruch gegen einen Ban, inklusive Roblox-ID\n**Leitung** · Direkte Anliegen an Owner / Co-Owner')],
      components: [panelRow()],
    });
    ctx.ticketDeletionTimers ??= new Map();
    for (const [, entry] of ctx.db.all('tickets')) {
      if (entry.status !== 'closed' || !entry.closedAt || !entry.channelId) continue;
      const remaining = 30_000 - (Date.now() - entry.closedAt);
      const channel = await ctx.client.channels.fetch(entry.channelId).catch(() => null);
      if (channel && remaining <= 30_000) scheduleTicketDeletion(ctx, channel, 'Geschlossenes Ticket nach 30 Sekunden bereinigen', remaining);
    }
    if (ctx.ticketInactivityTimer) clearInterval(ctx.ticketInactivityTimer);
    ctx.ticketInactivityTimer = setInterval(() => {
      void checkTicketInactivity(ctx).catch((error) => ctx.logger.error('[TICKETS] Inaktivitätsprüfung fehlgeschlagen: ' + error.stack));
    }, 5 * 60 * 1000);
    ctx.ticketInactivityTimer.unref?.();
  },
  async execute(interaction, ctx) {
    if (interaction.commandName === 'schliessungsanfrage') {
      const found = ctx.db.all('tickets').find(([, value]) => value.channelId === interaction.channelId);
      const [ownerId, entry] = found ?? [];
      if (!entry || entry.status !== 'open') { await ticketReply(interaction, 'Ticket nicht verfügbar', 'Dieser Befehl funktioniert nur in einem offenen Ticket.'); return; }
      if (interaction.user.id !== entry.ownerId && !isTicketStaff(interaction.member, entry.type)) { await ticketReply(interaction, 'Keine Berechtigung', 'Nur der Ticket-Ersteller oder das zuständige Team kann eine Schließungsanfrage stellen.'); return; }
      if (entry.closeRequest) { await ticketReply(interaction, 'Anfrage bereits vorhanden', 'Für dieses Ticket besteht bereits eine offene Schließungsanfrage.'); return; }
      const reason = interaction.options.getString('grund', true).trim();
      if (!reason) { await ticketReply(interaction, 'Grund fehlt', 'Bitte gib einen aussagekräftigen Grund für die Schließung an.'); return; }
      entry.closeRequest = { requesterId: interaction.user.id, reason, createdAt: Date.now() };
      await ctx.db.set('tickets', ownerId, entry);
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket:close-approve').setLabel('Schließung zustimmen').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('ticket:close-deny').setLabel('Ablehnen').setStyle(ButtonStyle.Secondary),
      );
      await interaction.channel.send(await attachAsset({ embeds: [brandedEmbed('Schließungsanfrage', `Anfrage von <@${interaction.user.id}>\n**Grund:** ${reason}\n\nDie andere beteiligte Person muss der Schließung zustimmen.`)], components: [row], allowedMentions: { users: [interaction.user.id] } }, 'Ticket'));
      await ticketReply(interaction, 'Schließungsanfrage erstellt', 'Die Schließungsanfrage wurde im Ticket veröffentlicht.');
      return;
    }
    if (['ticketprio', 'ticketnotiz', 'ticketweiterleiten', 'ticketuebergabe'].includes(interaction.commandName)) {
      const [ownerId, entry] = findTicketByChannel(ctx, interaction.channelId);
      if (!entry || entry.status !== 'open') { await ticketReply(interaction, 'Kein offenes Ticket', 'Dieser Befehl muss in einem offenen Ticket verwendet werden.'); return; }
      if (!isTicketStaff(interaction.member, entry.type)) { await ticketReply(interaction, 'Keine Berechtigung', 'Diese Ticket-Funktion ist nur für das zuständige Team verfügbar.'); return; }

      if (interaction.commandName === 'ticketprio') {
        const priority = interaction.options.getString('stufe', true);
        const labels = { normal: 'Normal', wichtig: 'Wichtig', dringend: 'Dringend' };
        entry.priority = priority;
        entry.priorityUpdatedAt = Date.now();
        entry.priorityUpdatedBy = interaction.user.id;
        await ctx.db.set('tickets', ownerId, entry);
        await interaction.channel.send(await attachAsset({ embeds: [brandedEmbed('Ticket-Priorität geändert', 'Neue Priorität: **' + labels[priority] + '**\nGeändert von: <@' + interaction.user.id + '>')] }, 'Ticket'));
        await ticketReply(interaction, 'Priorität gespeichert', 'Die Priorität wurde auf **' + labels[priority] + '** gesetzt.');
        return;
      }

      if (interaction.commandName === 'ticketnotiz') {
        const note = interaction.options.getString('text', true).trim();
        const logId = env('TICKET_LOG_CHANNEL_ID');
        const logChannel = logId ? await ctx.client.channels.fetch(logId).catch(() => null) : null;
        if (!logChannel?.isTextBased?.()) { await ticketReply(interaction, 'Ticket-Log nicht verfügbar', 'Die interne Notiz konnte nicht gespeichert werden, weil der Ticket-Log-Kanal nicht erreichbar ist.'); return; }
        await logChannel.send(await attachAsset({ embeds: [brandedEmbed('Interne Ticket-Notiz', 'Ticket: <#' + interaction.channelId + '>\nErsteller: <@' + entry.ownerId + '>\nVerfasst von: <@' + interaction.user.id + '>\n\n' + note)], allowedMentions: { parse: [] } }, 'Ticket'));
        await ticketReply(interaction, 'Interne Notiz gespeichert', 'Die Notiz wurde ausschließlich im Ticket-Log hinterlegt.');
        return;
      }

      if (interaction.commandName === 'ticketweiterleiten') {
        const nextType = interaction.options.getString('ziel', true);
        const reason = interaction.options.getString('grund', true).trim();
        if (!types[nextType] || nextType === entry.type) { await ticketReply(interaction, 'Weiterleitung nicht möglich', 'Wähle einen anderen gültigen Ticketbereich aus.'); return; }
        let categoryId = env(types[nextType].category);
        if (nextType === 'leadership' && !categoryId) categoryId = await ensureLeadershipCategory(interaction.guild, ctx);
        const category = categoryId ? await interaction.guild.channels.fetch(categoryId).catch(() => null) : null;
        if (!category || category.type !== ChannelType.GuildCategory) { await ticketReply(interaction, 'Zielkategorie nicht verfügbar', 'Die konfigurierte Ticket-Kategorie für ' + types[nextType].label + ' ist nicht erreichbar.'); return; }
        const previousType = entry.type;
        const nextRoles = staffRoles(nextType);
        try {
          await interaction.channel.setParent(category.id, { lockPermissions: false });
          await interaction.channel.permissionOverwrites.set(ticketPermissionOverwrites(interaction.guild, entry.ownerId, ctx.client.user.id, nextRoles));
        } catch (error) {
          ctx.logger.error('[TICKETS] Weiterleitung von ' + interaction.channelId + ' fehlgeschlagen: ' + error.message);
          await ticketReply(interaction, 'Weiterleitung fehlgeschlagen', 'Die Kanalberechtigungen oder Kategorie konnten nicht aktualisiert werden. Bitte prüfe die Bot-Rechte.');
          return;
        }
        entry.type = nextType;
        entry.forwardedFrom = previousType;
        entry.forwardedAt = Date.now();
        entry.forwardedBy = interaction.user.id;
        await ctx.db.set('tickets', ownerId, entry);
        const pingRoleId = ticketNotificationRoleId(nextType);
        await interaction.channel.send(await attachAsset({ content: '<@' + entry.ownerId + '> <@&' + pingRoleId + '>', embeds: [brandedEmbed('Ticket weitergeleitet', 'Dieses Ticket wurde von **' + types[previousType].label + '** an **' + types[nextType].label + '** weitergeleitet.\n**Grund:** ' + reason)], allowedMentions: { users: [entry.ownerId], roles: [pingRoleId] } }, 'Ticket'));
        await ticketReply(interaction, 'Ticket weitergeleitet', 'Das Ticket wurde an **' + types[nextType].label + '** übergeben.');
        await sendLog(ctx, 'TICKET_LOG_CHANNEL_ID', 'Ticket weitergeleitet', 'Ticket: <#' + interaction.channelId + '>\nVon: ' + types[previousType].label + '\nAn: ' + types[nextType].label + '\nGrund: ' + reason + '\nAusgeführt von: <@' + interaction.user.id + '>');
        return;
      }

      const newHandler = interaction.options.getUser('person', true);
      const targetMember = await interaction.guild.members.fetch(newHandler.id).catch(() => null);
      if (!targetMember || !isTicketStaff(targetMember, entry.type)) { await ticketReply(interaction, 'Ungültiger Bearbeiter', 'Die ausgewählte Person gehört nicht zum zuständigen Ticket-Team.'); return; }
      if (newHandler.id === interaction.user.id) { await ticketReply(interaction, 'Keine Übergabe nötig', 'Du bist bereits der ausführende Bearbeiter.'); return; }
      const previousHandler = entry.handlerId;
      entry.handlerId = newHandler.id;
      entry.handedOverAt = Date.now();
      entry.handedOverBy = interaction.user.id;
      await ctx.db.set('tickets', ownerId, entry);
      await interaction.channel.send(await attachAsset({ embeds: [brandedEmbed('Ticket übergeben', 'Neuer Bearbeiter: <@' + newHandler.id + '>\nVorheriger Bearbeiter: ' + (previousHandler ? '<@' + previousHandler + '>' : 'Nicht zugeordnet') + '\nÜbergeben von: <@' + interaction.user.id + '>')] }, 'Ticket'));
      await ticketReply(interaction, 'Ticket übergeben', 'Das Ticket wurde an <@' + newHandler.id + '> übergeben.');
      await sendLog(ctx, 'TICKET_LOG_CHANNEL_ID', 'Ticket übergeben', 'Ticket: <#' + interaction.channelId + '>\nNeuer Bearbeiter: <@' + newHandler.id + '>\nÜbergeben von: <@' + interaction.user.id + '>');
      return;
    }

    if (interaction.commandName === 'ticketstatistik') {
      if (!Object.keys(types).some((type) => isTicketStaff(interaction.member, type))) { await ticketReply(interaction, 'Keine Berechtigung', 'Ticket-Statistiken sind nur für das Team verfügbar.'); return; }
      const target = interaction.options.getUser('person');
      const records = ctx.db.all('tickets').map(([id, value]) => ({ ownerId: id, ...value }));
      const relevant = target ? records.filter((ticket) => ticket.handlerId === target.id) : records;
      const openCount = relevant.filter((ticket) => ticket.status === 'open').length;
      const closedCount = relevant.filter((ticket) => ticket.status === 'closed').length;
      const feedback = ctx.db.all('ticketFeedback').map(([, value]) => value).filter((value) => !target || value.handlerId === target.id);
      const average = feedback.length ? (feedback.reduce((sum, value) => sum + Number(value.stars || 0), 0) / feedback.length).toFixed(2) : 'Noch keine Bewertungen';
      const description = (target ? 'Bearbeiter: <@' + target.id + '>\n' : 'Gesamter Ticket-Bestand\n')
        + '**Offen:** ' + openCount + '\n**Geschlossen:** ' + closedCount + '\n**Gesamt:** ' + relevant.length
        + '\n**Bewertungen:** ' + feedback.length + '\n**Durchschnitt:** ' + average;
      await ticketReply(interaction, 'Ticket-Statistik', description);
      return;
    }

    const ticket = ctx.db.get('tickets', interaction.user.id);
    await ticketReply(interaction, ticket?.status === 'open' ? 'Dein Ticket' : 'Ticket-System', ticket?.status === 'open' ? 'Dein offenes Ticket: <#' + ticket.channelId + '>' : 'Du kannst über das Ticket-Panel ein neues Ticket eröffnen.');
  },
  async onMessage(message, ctx) {
    if (!message.guild || message.author?.bot) return;
    const [ownerId, entry] = findTicketByChannel(ctx, message.channelId);
    if (!entry || entry.status !== 'open') return;
    const now = Date.now();
    if (now - Number(entry.lastActivityAt ?? 0) < 60_000) return;
    entry.lastActivityAt = now;
    await ctx.db.set('tickets', ownerId, entry);
  },
  async onInteraction(i, ctx) {
    if (i.isStringSelectMenu() && i.customId === 'ticket:type') {
      const type = i.values[0];
      if (!types[type]) { await ticketReply(i, 'Unbekannte Ticketart', 'Bitte wähle eine gültige Ticketart aus.'); return true; }
      const existing = ctx.db.get('tickets', i.user.id);
      if (existing?.status === 'open') { await ticketReply(i, 'Ticket bereits geöffnet', `Du hast bereits ein offenes Ticket: <#${existing.channelId}>`); return true; }
      await i.showModal(createTicketModal(type, i.user));
      return true;
    }

    if (i.isModalSubmit() && i.customId.startsWith('ticket:create:')) {
      const type = i.customId.split(':')[2];
      if (!types[type]) { await ticketReply(i, 'Unbekannte Ticketart', 'Bitte wähle eine gültige Ticketart aus.'); return true; }
      const existing = ctx.db.get('tickets', i.user.id);
      if (existing?.status === 'open') { await ticketReply(i, 'Ticket bereits geöffnet', `Du hast bereits ein offenes Ticket: <#${existing.channelId}>`); return true; }

      const form = {
        type,
        robloxName: i.fields.getTextInputValue('roblox_name').trim(),
        discordName: i.fields.getTextInputValue('discord_name').trim(),
        subject: type === 'unban' ? 'Entbannungsantrag' : i.fields.getTextInputValue('subject').trim(),
        details: type === 'unban'
          ? `**Roblox-ID:** ${i.fields.getTextInputValue('roblox_id').trim()}\n**Ban-Grund:** ${i.fields.getTextInputValue('ban_reason').trim()}\n**Entbannungs-Begründung:** ${i.fields.getTextInputValue('appeal').trim()}`
          : i.fields.getTextInputValue('details').trim(),
      };
      if (type === 'unban' && !/^\d{5,20}$/.test(i.fields.getTextInputValue('roblox_id').trim())) {
        await ticketReply(i, 'Ungültige Roblox-ID', 'Bitte gib eine gültige Roblox-ID mit 5 bis 20 Ziffern an.');
        return true;
      }

      const guild = i.guild;
      const roles = staffRoles(type);
      let categoryId = env(types[type].category);
      if (type === 'leadership' && !categoryId) categoryId = await ensureLeadershipCategory(guild, ctx);
      const category = categoryId ? await guild.channels.fetch(categoryId).catch(() => null) : null;
      if (categoryId && (!category || category.type !== ChannelType.GuildCategory)) {
        await ticketReply(i, 'Ticket-Kategorie nicht verfügbar', `Die Ticket-Kategorie für ${types[type].label} ist nicht erreichbar oder keine Discord-Kategorie.`);
        return true;
      }
      try {
        const baseName = `ticket-${type}-${i.user.username}`.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 90);
        const channel = await guild.channels.create({
          name: baseName,
          type: ChannelType.GuildText,
          parent: categoryId || undefined,
          permissionOverwrites: ticketPermissionOverwrites(guild, i.user.id, ctx.client.user.id, roles),
          reason: `${types[type].label} Ticket von ${i.user.tag}`,
        });
        const record = { channelId: channel.id, status: 'open', type, subject: form.subject, form, openedAt: Date.now(), lastActivityAt: Date.now(), priority: 'normal', ownerId: i.user.id, handlerId: null };
        await ctx.db.set('tickets', i.user.id, record);
        const pingRoleId = ticketNotificationRoleId(type);
        const fields = [
          { name: 'Roblox-Name', value: form.robloxName.slice(0, 1024) || '—', inline: true },
          { name: 'Discord-Name', value: form.discordName.slice(0, 1024) || '—', inline: true },
          { name: 'Ticketart', value: types[type].label, inline: true },
          { name: 'Priorität', value: 'Normal', inline: true },
          { name: 'Anliegen', value: form.details.slice(0, 1024) || '—' },
        ];
        const ticketEmbed = brandedEmbed(`Ticket: ${form.subject}`, 'Das Ticket wurde eröffnet. Ein Teammitglied kann es über „Ticket übernehmen“ annehmen.', { fields });
        await channel.send(await attachAsset({
          content: `<@${i.user.id}> <@&${pingRoleId}>`,
          embeds: [ticketEmbed],
          components: [ticketButtons()],
          allowedMentions: { users: [i.user.id], roles: [pingRoleId] },
        }, 'Ticket'));
        await ticketReply(i, `${types[type].label}-Ticket erstellt`, `Dein Ticket wurde erstellt: ${channel}`);
        await sendLog(ctx, 'TICKET_LOG_CHANNEL_ID', `${types[type].label}-Ticket eröffnet`, `Ersteller: <@${i.user.id}>\nKanal: ${channel}\nRoblox: ${form.robloxName}\nDiscord: ${form.discordName}\nBetreff: ${form.subject}\nAnliegen: ${form.details}`);
      } catch (error) {
        ctx.logger.error(`[TICKETS] ${error.stack ?? error.message}`);
        await ticketReply(i, 'Ticket konnte nicht erstellt werden', 'Bitte kontaktiere den Support.').catch(() => null);
      }
      return true;
    }

    if (i.isButton() && ['ticket:close-approve', 'ticket:close-deny'].includes(i.customId)) {
      const found = ctx.db.all('tickets').find(([, value]) => value.channelId === i.channelId);
      const [ownerId, entry] = found ?? [];
      if (!entry?.closeRequest || entry.status !== 'open') { await ticketReply(i, 'Keine offene Schließungsanfrage', 'Für dieses Ticket liegt derzeit keine offene Schließungsanfrage vor.'); return true; }
      const requesterId = entry.closeRequest.requesterId;
      const otherParty = i.user.id === entry.ownerId || (requesterId === entry.ownerId && isTicketStaff(i.member, entry.type));
      if (i.user.id === requesterId || !otherParty) { await ticketReply(i, 'Entscheidung nicht möglich', 'Nur die andere beteiligte Person darf über diese Schließungsanfrage entscheiden.'); return true; }
      if (i.customId === 'ticket:close-deny') {
        entry.closeRequest = null;
        await ctx.db.set('tickets', ownerId, entry);
        await ticketUpdate(i, 'Schließungsanfrage abgelehnt', `Die Schließungsanfrage von <@${requesterId}> wurde abgelehnt.`, { components: [] });
        return true;
      }
      const closeReason = entry.closeRequest.reason;
      entry.status = 'closed'; entry.closedAt = Date.now(); entry.closeRequest = null;
      await ctx.db.set('tickets', ownerId, entry);
      await ticketUpdate(i, 'Schließung bestätigt', `Die Schließung wurde von <@${i.user.id}> bestätigt. Das Ticket kann innerhalb von 30 Sekunden wieder geöffnet werden.`, { components: [reopenButtonRow()] });
      await i.channel.permissionOverwrites.edit(entry.ownerId, { SendMessages: false }).catch(() => null);
      await sendLog(ctx, 'TICKET_LOG_CHANNEL_ID', 'Ticket-Schließung bestätigt', `Ticket: <#${i.channelId}>\nGrund: ${closeReason}`);
      scheduleTicketDeletion(ctx, i.channel, 'Ticket nach bestätigter Schließung nach 30 Sekunden löschen');
      return true;
    }

    if (i.isButton() && i.customId === 'ticket:reopen') {
      const [ownerId, entry] = findTicketByChannel(ctx, i.channelId);
      const timer = ctx.ticketDeletionTimers?.get(i.channelId);
      if (!entry || entry.status !== 'closed' || !timer) { await ticketReply(i, 'Wiederöffnung nicht mehr möglich', 'Das Zeitfenster zum Wiederöffnen ist abgelaufen.'); return true; }
      if (i.user.id !== entry.ownerId && !isTicketStaff(i.member, entry.type)) { await ticketReply(i, 'Keine Berechtigung', 'Nur der Ticket-Ersteller oder das zuständige Team darf das Ticket wieder öffnen.'); return true; }
      clearTimeout(timer);
      ctx.ticketDeletionTimers.delete(i.channelId);
      entry.status = 'open';
      entry.closedAt = null;
      entry.reopenedAt = Date.now();
      entry.reopenedBy = i.user.id;
      entry.lastActivityAt = Date.now();
      await ctx.db.set('tickets', ownerId, entry);
      await i.channel.permissionOverwrites.edit(entry.ownerId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true }).catch((error) => ctx.logger.warn('[TICKETS] Ticket-Berechtigung konnte nicht wiederhergestellt werden: ' + error.message));
      await ticketUpdate(i, 'Ticket wieder geöffnet', 'Das Ticket wurde innerhalb des Zeitfensters wieder geöffnet. Die Bearbeitung kann fortgesetzt werden.', { components: [ticketButtons(entry.handlerId)] });
      await sendLog(ctx, 'TICKET_LOG_CHANNEL_ID', 'Ticket wieder geöffnet', 'Ticket: <#' + i.channelId + '>\nWieder geöffnet von: <@' + i.user.id + '>');
      return true;
    }

    if (i.isButton() && i.customId === 'ticket:close-request') {
      const modal = new ModalBuilder().setCustomId('ticket:close-request-modal').setTitle('Schließungsanfrage');
      modal.addComponents(makeField('reason', 'Grund für die Schließung', TextInputStyle.Paragraph, true, 800));
      await i.showModal(modal);
      return true;
    }

    if (i.isModalSubmit() && i.customId === 'ticket:close-request-modal') {
      const found = ctx.db.all('tickets').find(([, value]) => value.channelId === i.channelId);
      const [ownerId, entry] = found ?? [];
      if (!entry || entry.status !== 'open') { await ticketReply(i, 'Ticket nicht offen', 'Dieses Ticket ist nicht mehr offen.'); return true; }
      if (i.user.id !== entry.ownerId && !isTicketStaff(i.member, entry.type)) { await ticketReply(i, 'Keine Berechtigung', 'Nur der Ticket-Ersteller oder das zuständige Team kann eine Schließungsanfrage stellen.'); return true; }
      if (entry.closeRequest) { await ticketReply(i, 'Anfrage bereits vorhanden', 'Es besteht bereits eine offene Schließungsanfrage.'); return true; }
      const reason = i.fields.getTextInputValue('reason').trim();
      if (!reason) { await ticketReply(i, 'Grund fehlt', 'Bitte gib einen aussagekräftigen Grund für die Schließung an.'); return true; }
      entry.closeRequest = { requesterId: i.user.id, reason, createdAt: Date.now() };
      await ctx.db.set('tickets', ownerId, entry);
      const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('ticket:close-approve').setLabel('Schließung zustimmen').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId('ticket:close-deny').setLabel('Ablehnen').setStyle(ButtonStyle.Secondary));
      await i.channel.send(await attachAsset({ embeds: [brandedEmbed('Schließungsanfrage', `Anfrage von <@${i.user.id}>\n**Grund:** ${reason}\n\nDie andere beteiligte Person muss der Schließung zustimmen.`)], components: [row], allowedMentions: { users: [i.user.id] } }, 'Ticket'));
      await ticketReply(i, 'Schließungsanfrage erstellt', 'Die Schließungsanfrage wurde im Ticket veröffentlicht.');
      return true;
    }

    if (i.isButton() && i.customId === 'ticket:claim') {
      const found = ctx.db.all('tickets').find(([, value]) => value.channelId === i.channelId);
      const [ownerId, entry] = found ?? [];
      if (!entry || entry.status !== 'open') { await ticketReply(i, 'Ticket nicht offen', 'Dieses Ticket ist nicht mehr offen.'); return true; }
      if (!isTicketStaff(i.member, entry.type)) { await ticketReply(i, 'Keine Berechtigung', 'Nur das zuständige Team kann ein Ticket übernehmen.'); return true; }
      if (entry.handlerId && entry.handlerId !== i.user.id) { await ticketReply(i, 'Ticket bereits übernommen', `Dieses Ticket wird bereits von <@${entry.handlerId}> bearbeitet.`); return true; }
      if (entry.handlerId) { await ticketReply(i, 'Ticket bereits übernommen', `Dieses Ticket wurde bereits von <@${entry.handlerId}> übernommen.`); return true; }
      entry.handlerId = i.user.id;
      entry.claimedAt = Date.now();
      await ctx.db.set('tickets', ownerId, entry);
      await i.message.edit({ components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('ticket:claim').setLabel(`Übernommen von ${i.user.username}`.slice(0, 80)).setStyle(ButtonStyle.Primary).setDisabled(true), new ButtonBuilder().setCustomId('ticket:close-request').setLabel('Schließungsanfrage').setStyle(ButtonStyle.Secondary), new ButtonBuilder().setCustomId('ticket:close').setLabel('Ticket schließen').setStyle(ButtonStyle.Danger))] }).catch(() => null);
      await ticketReply(i, 'Ticket übernommen', 'Du hast dieses Ticket übernommen.');
      await i.channel.send(await attachAsset({ embeds: [brandedEmbed('Ticket übernommen', `Zuständiges Teammitglied: <@${i.user.id}>`)] }, 'Ticket'));
      await sendLog(ctx, 'TICKET_LOG_CHANNEL_ID', 'Ticket übernommen', `Ticket: <#${i.channelId}>\nBearbeiter: <@${i.user.id}>`);
      return true;
    }

    if (i.isButton() && i.customId === 'ticket:close') {
      const found = ctx.db.all('tickets').find(([, value]) => value.channelId === i.channelId);
      const [ownerId, entry] = found ?? [];
      if (!entry || entry.status !== 'open') { await ticketReply(i, 'Ticket nicht verfügbar', 'Dieses Ticket ist bereits geschlossen oder nicht registriert.'); return true; }
      if (i.user.id !== entry.ownerId && !isTicketStaff(i.member, entry.type)) {
        await ticketReply(i, 'Keine Berechtigung', 'Nur der Ticket-Ersteller oder das zuständige Team darf schließen.'); return true;
      }
      entry.status = 'closed'; entry.closedAt = Date.now();
      if (i.user.id !== entry.ownerId && !entry.handlerId) entry.handlerId = i.user.id;
      await ctx.db.set('tickets', ownerId, entry);
      await i.channel.send(await attachAsset({ embeds: [brandedEmbed('Ticket geschlossen', `Geschlossen von <@${i.user.id}>. Das Ticket kann innerhalb von 30 Sekunden wieder geöffnet werden.`)], components: [reopenButtonRow()] }, 'Ticket'));
      await i.channel.permissionOverwrites.edit(entry.ownerId, { SendMessages: false }).catch(() => null);
      await ticketReply(i, 'Ticket geschlossen', 'Das Ticket wurde geschlossen. Es wird in 30 Sekunden gelöscht.');

      if (bool('TICKET_CLOSE_TRANSCRIPT', true)) {
        const logChannelId = env('TICKET_LOG_CHANNEL_ID');
        const logChannel = logChannelId ? await ctx.client.channels.fetch(logChannelId).catch(() => null) : null;
        if (logChannel?.isTextBased()) {
          const history = await i.channel.messages.fetch({ limit: 100 }).catch(() => null);
          if (history?.size) {
            const lines = [...history.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp).map((message) => {
              const attachments = [...message.attachments.values()].map((file) => file.url).join(' ');
              return `[${new Date(message.createdTimestamp).toISOString()}] ${message.author?.tag ?? 'Unbekannt'}: ${(message.content || '[kein Text]').slice(0, 3000)} ${attachments}`;
            }).join('\n').slice(-90000);
            await logChannel.send(await attachAsset({
              embeds: [brandedEmbed('Ticket-Transcript', `Ersteller: <@${entry.ownerId}>\nBearbeiter: ${entry.handlerId ? `<@${entry.handlerId}>` : 'Nicht zugeordnet'}`)],
              files: [{ attachment: Buffer.from(lines, 'utf8'), name: `ticket-${entry.type}-${entry.ownerId}-${Date.now()}.txt` }],
              allowedMentions: { parse: [] },
            }, 'Ticket')).catch((error) => ctx.logger.warn(`[TICKETS] Transcript konnte nicht gesendet werden: ${error.message}`));
          }
        }
      }
      const ratingButtons = new ActionRowBuilder().addComponents([1, 2, 3, 4, 5].map((stars) => new ButtonBuilder().setCustomId(`ticket:rate:${entry.ownerId}:${stars}`).setLabel('★'.repeat(stars)).setStyle(stars < 3 ? ButtonStyle.Secondary : ButtonStyle.Primary)));
      const owner = await ctx.client.users.fetch(entry.ownerId).catch(() => null);
      if (owner) await owner.send(await attachAsset({ embeds: [brandedEmbed('Support bewerten', 'Wie bewertest du deinen Support bei Rheinland Netzwerk?')], components: [ratingButtons] }, 'Ticket')).catch(() => null);
      await sendLog(ctx, 'TICKET_LOG_CHANNEL_ID', 'Ticket geschlossen', `Ticket von <@${entry.ownerId}>\nTicketart: ${types[entry.type]?.label ?? entry.type}\nBearbeiter: ${entry.handlerId ? `<@${entry.handlerId}>` : 'Nicht zugeordnet'}\nGeschlossen von: <@${i.user.id}>\nKanal-ID: ${i.channelId}`);
      scheduleTicketDeletion(ctx, i.channel, 'Ticket nach 30 Sekunden geschlossen');
      return true;
    }

    if (i.isButton() && i.customId.startsWith('ticket:rate:')) {
      const [, , ownerId, starsRaw] = i.customId.split(':');
      const stars = Number(starsRaw);
      const entry = ctx.db.get('tickets', ownerId);
      if (i.user.id !== ownerId || !entry || !Number.isInteger(stars) || stars < 1 || stars > 5) {
        await ticketReply(i, 'Bewertung nicht zugeordnet', 'Diese Bewertung kann nicht zugeordnet werden.');
        return true;
      }
      const modal = new ModalBuilder().setCustomId(`ticket:feedback:${ownerId}:${stars}`).setTitle('Support bewerten');
      modal.addComponents(makeField('comment', 'Kommentar (optional)', TextInputStyle.Paragraph, false, 700));
      await i.showModal(modal);
      return true;
    }

    if (i.isModalSubmit() && i.customId.startsWith('ticket:feedback:')) {
      const [, , ownerId, starsRaw] = i.customId.split(':');
      if (i.user.id !== ownerId) { await ticketReply(i, 'Bewertung nicht möglich', 'Diese Bewertung gehört zu einem anderen Mitglied.'); return true; }
      const comment = i.fields.getTextInputValue('comment') || '';
      const blocked = env('BAD_WORDS').split(',').map((word) => word.trim().toLowerCase()).filter(Boolean);
      if (blocked.some((word) => comment.toLowerCase().includes(word))) { await ticketReply(i, 'Bitte sachlich bleiben', 'Formuliere deine Bewertung bitte sachlich und ohne Beleidigungen.'); return true; }
      const entry = ctx.db.get('tickets', ownerId);
      const rating = { stars: Number(starsRaw), comment, userId: ownerId, handlerId: entry?.handlerId ?? null, createdAt: Date.now() };
      await ctx.db.set('ticketFeedback', `${ownerId}-${Date.now()}`, rating);
      await sendLog(ctx, 'FEEDBACK_LOG_CHANNEL_ID', 'Ticket-Bewertung eingegangen', `Bewertung: ${applicationEmojiText(ctx, 'trophy').repeat(rating.stars)} (${rating.stars}/5)\nMitglied: <@${ownerId}>\nBearbeiter: ${rating.handlerId ? `<@${rating.handlerId}>` : 'Nicht zugeordnet'}\nKommentar: ${comment || 'Kein Kommentar'}`);
      await ticketReply(i, 'Vielen Dank für dein Feedback', 'Deine Bewertung wurde gespeichert.');
      return true;
    }
    return false;
  },
};
