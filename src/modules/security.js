import { AuditLogEvent, PermissionFlagsBits } from 'discord.js';
import { bool, int, list, csvWords, env } from '../core/config.js';
import { brandedEmbed, sendLog, toComponentsV2Payload } from '../core/brand.js';
import { isStaff } from '../core/permissions.js';

const joinWindows = new Map();
const messageWindows = new Map();
const honeypotProcessing = new Set();
const integrationChecks = new Set();
const projectExclusions = new Map();
const honeypotNoticeIds = new Map();
const securityStats = { honeypotTotalBans: 0 };
const impersonationWarnings = new Set();
const HONEYPOT_CHANNEL_ID = '1572615492668104905';
const LEGACY_HONEYPOT_CHANNEL_ID = '1570162005082505317';
const COMMAND_CHANNEL_ID = '1576642690752454696';

const normalized = (text) => String(text ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const isProtectedOwner = (userId, guild) => userId === guild.ownerId || list('BOT_OWNER_IDS').includes(userId);

async function kickUser(guild, userId, reason, ctx, label = 'Mitglied') {
  if (!userId || isProtectedOwner(userId, guild)) return false;
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return false;
  try {
    await member.kick(reason);
    ctx.logger.warn('[APP-SCHUTZ] ' + label + ' ' + userId + ' wurde entfernt.');
    return true;
  } catch (error) {
    ctx.logger.warn('[APP-SCHUTZ] ' + label + ' ' + userId + ' konnte nicht entfernt werden: ' + error.message);
    return false;
  }
}

async function sanitizeRole(role, ctx) {
  if (!role || role.managed) return;
  const guild = role.guild;
  const commandChannelId = env('COMMAND_CHANNEL_ID', COMMAND_CHANNEL_ID);
  const commandChannelExists = Boolean(guild.channels.cache.get(commandChannelId));
  let next = role.permissions.bitfield;
  if (bool('BLOCK_EXTERNAL_APPS', true)) {
    next &= ~PermissionFlagsBits.UseExternalApps;
  }
  if (bool('LOCK_COMMAND_CHANNEL', true) && commandChannelExists) {
    next &= ~PermissionFlagsBits.UseApplicationCommands;
  }
  if (next === role.permissions.bitfield) return;
  try {
    await role.setPermissions(next, 'Rheinland Sicherheitsrichtlinie: externe Apps und App-Befehle einschränken');
  } catch (error) {
    ctx.logger.warn('[APP-SCHUTZ] Rollenrechte für ' + role.name + ' (' + role.id + ') konnten nicht angepasst werden: ' + error.message);
  }
}

async function enforceAccessPolicy(guild, ctx) {
  const blockExternalApps = bool('BLOCK_EXTERNAL_APPS', true);
  const lockCommands = bool('LOCK_COMMAND_CHANNEL', true);
  if (!blockExternalApps && !lockCommands) return;

  const commandChannelId = env('COMMAND_CHANNEL_ID', COMMAND_CHANNEL_ID);
  const roles = await guild.roles.fetch();
  const channels = await guild.channels.fetch();
  const commandChannel = channels.get(commandChannelId);
  const canLockCommands = lockCommands && Boolean(commandChannel?.permissionOverwrites);

  for (const role of roles.values()) {
    if (role.managed) continue;
    let next = role.permissions.bitfield;
    if (blockExternalApps) next &= ~PermissionFlagsBits.UseExternalApps;
    if (canLockCommands) next &= ~PermissionFlagsBits.UseApplicationCommands;
    if (next === role.permissions.bitfield) continue;
    try {
      await role.setPermissions(next, 'Rheinland Sicherheitsrichtlinie: Fremd-Apps und App-Befehle einschränken');
    } catch (error) {
      ctx.logger.warn('[APP-SCHUTZ] Rolle ' + role.name + ' konnte nicht aktualisiert werden: ' + error.message);
    }
  }

  if (lockCommands && !canLockCommands) {
    ctx.logger.error('[APP-SCHUTZ] COMMAND_CHANNEL_ID ' + commandChannelId + ' wurde nicht als bearbeitbarer Kanal gefunden. App-Befehle wurden deshalb nicht global eingeschränkt.');
  }

  if (canLockCommands) {
    const commandPermission = PermissionFlagsBits.UseApplicationCommands;
    for (const channel of channels.values()) {
      if (!channel?.permissionOverwrites?.cache) continue;
      for (const overwrite of channel.permissionOverwrites.cache.values()) {
        if (!overwrite.allow.has(commandPermission) && !overwrite.deny.has(commandPermission)) continue;
        await channel.permissionOverwrites.edit(
          overwrite.id,
          { UseApplicationCommands: null },
          'Rheinland Sicherheitsrichtlinie: App-Befehle nur im freigegebenen Kanal',
        ).catch((error) => ctx.logger.warn('[APP-SCHUTZ] App-Befehls-Overwrite in ' + channel.id + ' konnte nicht bereinigt werden: ' + error.message));
      }
    }
    await commandChannel.permissionOverwrites.edit(
      guild.roles.everyone,
      { UseApplicationCommands: true },
      'Rheinland Sicherheitsrichtlinie: freigegebener Befehls-Kanal',
    );
    ctx.logger.info('[APP-SCHUTZ] App-Befehle sind auf #' + commandChannel.name + ' begrenzt.');
  }

  if (blockExternalApps) {
    ctx.logger.info('[APP-SCHUTZ] Berechtigung „Externe Apps verwenden“ wurde aus bearbeitbaren Rollen entfernt.');
  }
}

async function findIntegrationExecutor(guild, integration) {
  if (integration.user?.id) return integration.user;
  try {
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.IntegrationCreate, limit: 10 });
    const entry = logs.entries.find((item) =>
      (item.targetId === integration.id || item.target?.id === integration.id)
      && Date.now() - item.createdTimestamp < 60000);
    return entry?.executor ?? null;
  } catch {
    return null;
  }
}

async function removeForeignApplications(guild, ctx) {
  if (!bool('BLOCK_FOREIGN_SERVER_APPS', true)) return;
  if (integrationChecks.has(guild.id)) return;
  integrationChecks.add(guild.id);
  try {
    const integrations = await guild.fetchIntegrations();
    const allowedApplicationId = env(
      'COMMAND_APPLICATION_ID',
      env('CLIENT_ID', ctx.client.application?.id ?? ctx.client.user.id),
    );
    for (const integration of integrations.values()) {
      const type = String(integration.type ?? '').toLowerCase();
      const applicationId = integration.application?.id ?? (type === 'discord' ? integration.id : null);
      // Twitch/YouTube and other non-application integrations are not removed here.
      if (!applicationId || applicationId === allowedApplicationId) continue;

      const reason = 'Rheinland Sicherheitsrichtlinie: nicht freigegebene Server-App';
      const appBotId = integration.application?.bot?.id;
      if (appBotId && appBotId !== ctx.client.user.id) {
        await kickUser(guild, appBotId, reason, ctx, 'App-Bot');
      }
      try {
        await integration.delete(reason);
      } catch (error) {
        ctx.logger.error('[APP-SCHUTZ] Fremde App ' + applicationId + ' konnte nicht entfernt werden: ' + error.message);
      }

      const executor = await findIntegrationExecutor(guild, integration);
      if (executor?.id) {
        await kickUser(guild, executor.id, reason + ' hinzugefügt', ctx, 'Installierendes Mitglied');
      }
      await sendLog(
        ctx,
        'SERVER_LOG_CHANNEL_ID',
        'Nicht freigegebene Server-App erkannt',
        'App: ' + (integration.application?.name ?? integration.name ?? 'Unbekannt') +
        '\nApplication-ID: ' + applicationId +
        '\nIntegration entfernt: versucht' +
        '\nInstallierendes Mitglied: ' + (executor ? executor.tag + ' (' + executor.id + ')' : 'nicht ermittelbar'),
      );
    }
  } catch (error) {
    ctx.logger.warn('[APP-SCHUTZ] Server-Integrationen konnten nicht geprüft werden. Benötigt werden ausreichende Server-Verwaltungsrechte: ' + error.message);
  } finally {
    integrationChecks.delete(guild.id);
  }
}

async function removeUnauthorizedBot(member, ctx) {
  const allowedBotId = env('COMMAND_APPLICATION_ID', env('CLIENT_ID', ctx.client.user.id));
  if (!member.user.bot || member.id === ctx.client.user.id || member.id === allowedBotId) return false;

  const reason = 'Rheinland Sicherheitsrichtlinie: nicht freigegebener Bot';
  let executor = null;
  try {
    const logs = await member.guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 10 });
    const entry = logs.entries.find((item) =>
      item.targetId === member.id && Date.now() - item.createdTimestamp < 60000);
    executor = entry?.executor ?? null;
  } catch (error) {
    ctx.logger.warn('[APP-SCHUTZ] Bot-Installer konnte nicht aus dem Audit-Log gelesen werden: ' + error.message);
  }

  await member.kick(reason).catch((error) =>
    ctx.logger.warn('[APP-SCHUTZ] Nicht freigegebener Bot ' + member.id + ' konnte nicht entfernt werden: ' + error.message));
  if (executor?.id) await kickUser(member.guild, executor.id, reason + ' hinzugefügt', ctx, 'Installierendes Mitglied');

  await sendLog(
    ctx,
    'SERVER_LOG_CHANNEL_ID',
    'Nicht freigegebener Bot erkannt',
    'Bot: ' + member.user.tag + ' (' + member.id + ')\nInstalliert von: ' +
    (executor ? executor.tag + ' (' + executor.id + ')' : 'nicht ermittelbar') +
    '\nEntfernung des Bots wurde ausgelöst.',
  );
  return true;
}

async function checkNuke(guild, type, target, ctx) {
  if (!bool('ANTI_NUKE_ENABLED', true)) return;
  try {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const action = type === 'channel' ? AuditLogEvent.ChannelDelete : AuditLogEvent.RoleDelete;
    const logs = await guild.fetchAuditLogs({ type: action, limit: 5 });
    const entry = logs.entries.find((item) =>
      item.targetId === target.id && Date.now() - item.createdTimestamp < 15000);
    const executor = entry?.executor;
    if (!executor || executor.id === ctx.client.user.id) return;

    const configuredAction = env('ANTI_NUKE_ACTION', 'log').toLowerCase();
    await sendLog(
      ctx,
      'SERVER_LOG_CHANNEL_ID',
      'Anti-Nuke: ' + (type === 'channel' ? 'Kanal' : 'Rolle') + ' gelöscht',
      'Ausführender: ' + executor.tag + ' (' + executor.id + ')\nZiel: ' +
      (target.name ?? entry.target?.name ?? target.id) + '\nAktion: ' + configuredAction,
    );
    if (configuredAction === 'ban' && !isProtectedOwner(executor.id, guild)) {
      await guild.members.ban(executor.id, { reason: 'Rheinland Anti-Nuke: auffällige ' + type + '-Löschaktion' })
        .catch((error) => ctx.logger.warn('[ANTI-NUKE] Ban nicht möglich: ' + error.message));
    }
  } catch (error) {
    ctx.logger.warn('[ANTI-NUKE] Audit-Log konnte nicht geprüft werden: ' + error.message);
  }
}

async function applyProjectExclusion(userId, sourceGuild, ctx, reason, countAsPerson = true) {
  const existing = projectExclusions.get(userId) ?? null;
  const knownGuilds = new Map([...ctx.client.guilds.cache.values()].map((guild) => [guild.id, guild]));
  if (sourceGuild) knownGuilds.set(sourceGuild.id, sourceGuild);

  const newlyBannedGuildIds = [];
  for (const guild of knownGuilds.values()) {
    if (existing?.bannedGuildIds?.includes(guild.id) && guild.id !== sourceGuild?.id) continue;
    try {
      await guild.members.ban(userId, { reason, deleteMessageSeconds: 86400 });
      newlyBannedGuildIds.push(guild.id);
    } catch (error) {
      // A member already banned in a server is expected to fail this call.
      if (error.code !== 10026) {
        ctx.logger.warn('[PROJEKTAUSSCHLUSS] Ban von ' + userId + ' in Server ' + guild.id + ' fehlgeschlagen: ' + error.message);
      }
    }
  }

  const record = existing ?? {
    userId,
    reason,
    sourceGuildId: sourceGuild?.id ?? null,
    createdAt: Date.now(),
    bannedGuildIds: [],
    countedAsBan: false,
    countAsPerson,
  };
  record.countAsPerson = record.countAsPerson !== false && countAsPerson;
  record.bannedGuildIds = [...new Set([...(record.bannedGuildIds ?? []), ...newlyBannedGuildIds])];
  record.updatedAt = Date.now();
  if (record.countAsPerson && record.bannedGuildIds.length > 0 && !record.countedAsBan) {
    securityStats.honeypotTotalBans += 1;
    record.countedAsBan = true;
  }
  projectExclusions.set(userId, record);

  return {
    bannedGuildIds: record.bannedGuildIds,
    newlyBannedGuildIds,
    totalBans: securityStats.honeypotTotalBans,
  };
}
async function updateHoneypotNotice(guild, ctx) {
  if (!bool('HONEYPOT_WARNING_ENABLED', true)) return;
  const channelId = env('HONEYPOT_CHANNEL_ID', HONEYPOT_CHANNEL_ID);
  const channel = await guild.channels.fetch(channelId).catch((error) => {
    ctx.logger.warn('[HONEYPOT] Hinweis-Kanal ' + channelId + ' konnte nicht geladen werden: ' + error.message);
    return null;
  });
  if (!channel?.isTextBased?.() || !channel.messages || !channel.send) {
    ctx.logger.warn('[HONEYPOT] Hinweis-Kanal ' + channelId + ' ist nicht beschreibbar oder kein Textkanal.');
    return;
  }

  const totalBans = securityStats.honeypotTotalBans;
  const embed = brandedEmbed(
    'HONEYPOT-SCHUTZ – NICHT SCHREIBEN',
    [
      'Dieser Kanal ist ein geschützter Honeypot-Kanal von **Rheinland Netzwerk**.',
      '',
      '**Schreibe hier keine Nachrichten und löse keine App aus.** Jede Nachricht oder App-Interaktion in diesem Kanal löst den permanenten Projektausschluss aus.',
      '',
      'Deine Nachrichten der letzten **24 Stunden** werden auf den vom Schutzsystem verwalteten Servern zur Löschung markiert. Du wirst dauerhaft von Rheinland Netzwerk und den durch das Schutzsystem verwalteten Projekten ausgeschlossen.',
    ].join('\n'),
    {
      fields: [
        {
          name: 'Dauerhafter Projektausschluss',
          value: 'Eine Nutzung dieses Kanals führt zum permanenten Ausschluss.',
        },
        {
          name: 'Bisher dauerhaft ausgeschlossene Personen',
          value: '**' + totalBans + '**',
        },
      ],
    },
  );

  const panelKey = 'honeypot-warning:' + guild.id;
  const savedId = honeypotNoticeIds.get(panelKey);
  let warning = savedId ? await channel.messages.fetch(savedId).catch(() => null) : null;
  if (!warning) {
    const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    warning = recent
      ? [...recent.values()].find((message) => {
        if (message.author?.id !== ctx.client.user.id) return false;
        if (message.content?.includes('SCHREIBE NICHT IN DIESEN CHANNEL')) return true;
        const components = (message.components ?? []).map((component) => component.toJSON?.() ?? component);
        return JSON.stringify(components).includes('HONEYPOT-SCHUTZ');
      })
      : null;
  }

  const payload = toComponentsV2Payload({
    embeds: [embed],
    allowedMentions: { parse: [] },
  });
  if (warning) {
    // When converting the old plain-text notice, explicitly clear classic fields.
    await warning.edit({
      ...payload,
      content: null,
      embeds: [],
    });
  } else {
    warning = await channel.send(payload);
  }
  honeypotNoticeIds.set(panelKey, warning.id);
}

async function enforceProjectExclusion(member, ctx) {
  const record = projectExclusions.get(member.id) ?? null;
  if (!record) return false;
  const reason = 'Rheinland Netzwerk: permanenter, projektweiter Honeypot-Ausschluss';
  const result = await applyProjectExclusion(member.id, member.guild, ctx, reason, record.countAsPerson !== false);
  await updateHoneypotNotice(member.guild, ctx);
  await sendLog(
    ctx,
    'SERVER_LOG_CHANNEL_ID',
    'Projektweite Sperrliste ausgelöst',
    'Mitglied: ' + member.user.tag + ' (' + member.id + ')\nServer: ' + member.guild.name +
    '\nErneuter Beitritt wurde gebannt. Erfolgreich gesperrte Server: ' + result.bannedGuildIds.length,
  );
  return true;
}

async function triggerHoneypot(message, ctx) {
  const invokingUserId = message.interactionMetadata?.user?.id
    ?? message.interaction?.user?.id
    ?? (message.author.bot ? null : message.author.id);
  const key = message.guild.id + ':' + (invokingUserId ?? message.author.id);
  if (honeypotProcessing.has(key)) {
    await message.delete().catch(() => null);
    return;
  }
  honeypotProcessing.add(key);
  const reason = 'Rheinland Honeypot: Nachricht/App-Nutzung im gesperrten Kanal ' + message.channelId;
  let result = { bannedGuildIds: [], newlyBannedGuildIds: [], totalBans: securityStats.honeypotTotalBans };
  try {
    // Permanently exclude the triggering user from every server where this bot
    // is installed. Discord is asked to remove their last 24 hours of messages
    // in each of those servers as part of the ban.
    if (invokingUserId) {
      result = await applyProjectExclusion(invokingUserId, message.guild, ctx, reason, true);
    }

    if (message.author.bot && message.author.id !== ctx.client.user.id && message.author.id !== invokingUserId) {
      await applyProjectExclusion(
        message.author.id,
        message.guild,
        ctx,
        reason + ' (nicht freigegebene App)',
        false,
      );
      await removeForeignApplications(message.guild, ctx);
    }

    await updateHoneypotNotice(message.guild, ctx);

    const actor = !invokingUserId
      ? null
      : invokingUserId === message.author.id
        ? message.author
        : await ctx.client.users.fetch(invokingUserId).catch(() => null);
    if (actor && !actor.bot) {
      await actor.send(toComponentsV2Payload({
        embeds: [brandedEmbed('Projektausschluss', 'Du wurdest dauerhaft von Rheinland Netzwerk und den durch das Schutzsystem verwalteten Projekten ausgeschlossen. Grund: Nutzung des Honeypot-Schutzkanals. Discord wurde angewiesen, deine Nachrichten der letzten 24 Stunden in diesen Servern zu löschen.')],
      })).catch((error) =>
        ctx.logger.warn('[HONEYPOT] DM an ' + invokingUserId + ' fehlgeschlagen: ' + error.message));
    }

    await sendLog(
      ctx,
      'SERVER_LOG_CHANNEL_ID',
      'Honeypot ausgelöst • Projektausschluss',
      'Auslösender Nutzer: ' + (invokingUserId ?? 'nicht ermittelbar') +
      '\nNachrichten-/App-Autor: ' + message.author.tag + ' (' + message.author.id + ')' +
      '\nKanal: <#' + message.channelId + '>' +
      '\nErfolgreich gesperrte Server: ' + result.bannedGuildIds.length +
      '\nBisher dauerhaft ausgeschlossene Personen: ' + result.totalBans +
      '\nNachrichten der letzten 24 Stunden: Löschung per Discord-Ban angefordert.',
    );
  } finally {
    honeypotProcessing.delete(key);
  }
}

function memberImpersonatesOfficialName(member) {
  if (!bool('IMPERSONATION_NAME_GUARD_ENABLED', true)) return false;
  const name = normalized(member.displayName ?? member.user.username);
  const officialNames = list('PROTECTED_DISPLAY_NAMES');
  const defaults = ['owner', 'administrator', 'admin', 'projektleitung', 'serverteam', 'highteam'];
  const candidates = officialNames.length ? officialNames.map(normalized) : defaults;
  const isTrusted = isStaff(member)
    || [env('SERVER_TEAM_ROLE_ID'), env('HIGH_TEAM_ROLE_ID')].filter(Boolean).some((id) => member.roles.cache.has(id));
  return !isTrusted && candidates.includes(name);
}

async function inspectMemberIdentity(member, ctx) {
  if (!memberImpersonatesOfficialName(member)) return false;
  const warningKey = member.guild.id + ':' + member.id + ':' + normalized(member.displayName);
  if (impersonationWarnings.has(warningKey)) return true;
  impersonationWarnings.add(warningKey);

  const quarantineRoleId = env('RAID_QUARANTINE_ROLE_ID');
  if (quarantineRoleId) {
    await member.roles.add(quarantineRoleId, 'Rheinland Sicherheit: möglicher Identitätsmissbrauch').catch((error) =>
      ctx.logger.warn('[IDENTITÄTSSCHUTZ] Quarantäne für ' + member.id + ' fehlgeschlagen: ' + error.message));
  } else if (bool('IMPERSONATION_TIMEOUT_ENABLED', true)) {
    await member.timeout(int('IMPERSONATION_TIMEOUT_MINUTES', 10, 1, 1440) * 60_000,
      'Rheinland Sicherheit: möglicher Identitätsmissbrauch').catch((error) =>
      ctx.logger.warn('[IDENTITÄTSSCHUTZ] Timeout für ' + member.id + ' fehlgeschlagen: ' + error.message));
  }
  await sendLog(ctx, 'MOD_LOG_CHANNEL_ID', 'Möglicher Identitätsmissbrauch',
    'Mitglied: <@' + member.id + '> (' + member.user.tag + ')\nAnzeigename: ' + member.displayName
    + '\nQuarantäne-Rolle: ' + (quarantineRoleId ? '<@&' + quarantineRoleId + '>' : 'nicht konfiguriert'));
  return true;
}

async function inspectAccountAge(member, ctx) {
  if (!bool('ACCOUNT_AGE_GUARD_ENABLED', true)) return;
  const minimumDays = int('ACCOUNT_AGE_MIN_DAYS', 7, 1, 365);
  const createdAt = Number(member.user.createdTimestamp);
  if (!Number.isFinite(createdAt)) return;
  const ageDays = (Date.now() - createdAt) / 86_400_000;
  if (ageDays >= minimumDays) return;

  const action = env('ACCOUNT_AGE_ACTION', 'log').toLowerCase();
  const quarantineRoleId = env('RAID_QUARANTINE_ROLE_ID');
  if (action === 'quarantine' && quarantineRoleId) {
    await member.roles.add(quarantineRoleId, 'Rheinland Sicherheit: sehr neuer Discord-Account').catch((error) =>
      ctx.logger.warn('[ACCOUNT-ALTER] Quarantäne für ' + member.id + ' fehlgeschlagen: ' + error.message));
  } else if (action === 'timeout') {
    await member.timeout(int('ACCOUNT_AGE_TIMEOUT_MINUTES', 10, 1, 1440) * 60_000,
      'Rheinland Sicherheit: Account-Alter unter der konfigurierten Mindestgrenze').catch((error) =>
      ctx.logger.warn('[ACCOUNT-ALTER] Timeout für ' + member.id + ' fehlgeschlagen: ' + error.message));
  }

  await sendLog(ctx, 'SERVER_LOG_CHANNEL_ID', 'Neuer Discord-Account beigetreten',
    'Mitglied: <@' + member.id + '>\nAccount-Alter: ' + ageDays.toFixed(1) + ' Tage'
    + '\nMindestalter: ' + minimumDays + ' Tage\nAktion: ' + action);
}

function extractLinks(content) {
  return String(content ?? '').match(/https?:\/\/[^\s<>()]+|www\.[^\s<>()]+/gi) ?? [];
}

function isAllowedExternalLink(rawUrl) {
  const allowedDomains = list('ALLOWED_LINK_DOMAINS').map((domain) => domain.toLowerCase());
  if (!allowedDomains.length) return false;
  try {
    const url = new URL(rawUrl.startsWith('www.') ? 'https://' + rawUrl : rawUrl);
    const hostname = url.hostname.toLowerCase();
    return allowedDomains.some((domain) => hostname === domain || hostname.endsWith('.' + domain));
  } catch {
    return false;
  }
}

async function applyLinkGuard(message, ctx) {
  const links = extractLinks(message.content);
  if (!links.length) return false;

  if (bool('SCAM_LINK_GUARD_ENABLED', true)) {
    const baitPattern = /free\s*nitro|discord\s*nitro|steam\s*gift|claim.{0,30}(?:gift|reward|prize)|verify.{0,30}account|crypto\s*airdrop|wallet\s*connect/i;
    const suspiciousHost = links.some((link) => /(?:xn--|bit\.ly|tinyurl\.com|t\.co\/|cutt\.ly|rb\.gy|is\.gd)/i.test(link));
    if (baitPattern.test(message.content) && (links.length > 0 || suspiciousHost)) {
      await message.delete().catch(() => null);
      await message.member.timeout(int('SCAM_LINK_TIMEOUT_MINUTES', 60, 1, 1440) * 60_000,
        'Rheinland Sicherheit: verdächtiger Scam-Link').catch((error) =>
        ctx.logger.warn('[SCAM-SCHUTZ] Timeout für ' + message.author.id + ' fehlgeschlagen: ' + error.message));
      await sendLog(ctx, 'MOD_LOG_CHANNEL_ID', 'Verdächtiger Scam-Link blockiert',
        'Mitglied: <@' + message.author.id + '>\nKanal: <#' + message.channelId + '>\nErkannte Links: ' + links.slice(0, 3).join(', '));
      return true;
    }
  }

  const inviteMatch = message.content.match(/(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord\.com\/invite)\/([a-z0-9-]+)/i);
  if (inviteMatch && bool('BLOCK_DISCORD_INVITES', true)) {
    const allowedCodes = list('ALLOWED_DISCORD_INVITE_CODES').map((code) => code.toLowerCase());
    if (!allowedCodes.includes(inviteMatch[1].toLowerCase())) {
      await message.delete().catch(() => null);
      await sendLog(ctx, 'MOD_LOG_CHANNEL_ID', 'Nicht erlaubter Discord-Einladungslink entfernt',
        'Mitglied: <@' + message.author.id + '>\nKanal: <#' + message.channelId + '>');
      return true;
    }
  }

  if (bool('BLOCK_EXTERNAL_LINKS', false) && links.some((link) => !isAllowedExternalLink(link))) {
    await message.delete().catch(() => null);
    await sendLog(ctx, 'MOD_LOG_CHANNEL_ID', 'Nicht freigegebener externer Link entfernt',
      'Mitglied: <@' + message.author.id + '>\nKanal: <#' + message.channelId + '>');
    return true;
  }
  return false;
}

export default {
  name: 'raid-nuke-spam-honeypot-schutz',
  async setup(ctx) {
    const guildId = env('GUILD_ID');
    if (!guildId) {
      ctx.logger.warn('[SICHERHEIT] GUILD_ID fehlt. App-Schutz konnte nicht initialisiert werden.');
      return;
    }
    const guild = await ctx.client.guilds.fetch(guildId).catch((error) => {
      ctx.logger.error('[SICHERHEIT] Zielserver konnte nicht geladen werden: ' + error.message);
      return null;
    });
    if (!guild) return;
    await enforceAccessPolicy(guild, ctx);
    await removeForeignApplications(guild, ctx);
    await updateHoneypotNotice(guild, ctx);
  },
  async onRoleCreate(role, ctx) {
    await sanitizeRole(role, ctx);
  },
  async onRoleUpdate(oldRole, newRole, ctx) {
    await sanitizeRole(newRole, ctx);
  },
  async onGuildIntegrationsUpdate(guild, ctx) {
    if (guild.id !== env('GUILD_ID')) return;
    await removeForeignApplications(guild, ctx);
  },
  async onMemberAdd(member, ctx) {
    if (await enforceProjectExclusion(member, ctx)) return;
    if (await removeUnauthorizedBot(member, ctx)) return;
    await inspectAccountAge(member, ctx);
    await inspectMemberIdentity(member, ctx);
    if (!bool('ANTI_RAID_ENABLED', true)) return;

    const now = Date.now();
    const windowMs = int('ANTI_RAID_WINDOW_SECONDS', 10, 2, 60) * 1000;
    const recent = (joinWindows.get(member.guild.id) ?? []).filter((time) => now - time <= windowMs);
    recent.push(now);
    joinWindows.set(member.guild.id, recent);

    if (recent.length >= int('ANTI_RAID_MAX_JOINS', 5, 3, 100)) {
      const quarantine = env('RAID_QUARANTINE_ROLE_ID');
      if (quarantine) await member.roles.add(quarantine, 'Rheinland Anti-Raid Schutz Stufe 10').catch(() => null);
      await member.timeout(
        int('ANTI_RAID_TIMEOUT_MINUTES', 60, 1, 1440) * 60000,
        'Rheinland Anti-Raid Schutz Stufe 10',
      ).catch((error) => ctx.logger.warn('[ANTI-RAID] Timeout für ' + member.id + ' fehlgeschlagen: ' + error.message));
      await sendLog(
        ctx,
        'SERVER_LOG_CHANNEL_ID',
        'Anti-Raid Stufe 10 ausgelöst',
        recent.length + ' Beitritte innerhalb von ' + int('ANTI_RAID_WINDOW_SECONDS', 10) +
        ' Sekunden. Neues Mitglied: <@' + member.id + '>. Quarantäne/Timeout wurden ausgelöst.',
      );
    }
  },
  async onMemberUpdate(oldMember, newMember, ctx) {
    if (oldMember.displayName !== newMember.displayName) await inspectMemberIdentity(newMember, ctx);
  },
  async onMessage(message, ctx) {
    if (!message.guild) return;

    const honeypots = new Set([
      ...list('HONEYPOT_CHANNEL_IDS'),
      env('HONEYPOT_CHANNEL_ID', HONEYPOT_CHANNEL_ID),
      HONEYPOT_CHANNEL_ID,
      LEGACY_HONEYPOT_CHANNEL_ID,
    ]);
    if (honeypots.has(message.channelId)) {
      if (message.author.id === ctx.client.user.id) return;
      await triggerHoneypot(message, ctx);
      return;
    }

    if (message.author.bot) return;
    if (!message.member || isStaff(message.member)) return;

    const blockedWords = csvWords('BAD_WORDS');
    const content = normalized(message.content);
    if (blockedWords.some((word) => word && content.includes(word))) {
      await message.delete().catch(() => null);
      await sendLog(
        ctx,
        'MOD_LOG_CHANNEL_ID',
        'Wortfilter ausgelöst',
        'Mitglied: ' + message.author + '\nKanal: <#' + message.channelId +
        '>\nNachricht wurde wegen des konfigurierten Wortfilters entfernt.',
      );
      return;
    }

    if (await applyLinkGuard(message, ctx)) return;

    if (!bool('ANTI_SPAM_ENABLED', true)) return;
    const key = message.guild.id + ':' + message.author.id;
    const now = Date.now();
    const windowMs = int('ANTI_SPAM_WINDOW_SECONDS', 6, 2, 60) * 1000;
    const state = messageWindows.get(key) ?? [];
    const recent = state.filter((item) => now - item.at <= windowMs);
    recent.push({ at: now, content });
    messageWindows.set(key, recent);

    const duplicates = recent.filter((item) => item.content === content).length;
    const maxMessages = int('ANTI_SPAM_MAX_MESSAGES', 4, 3, 30);
    const duplicateLimit = int('ANTI_SPAM_DUPLICATE_LIMIT', 2, 2, 10);
    const massMention = message.mentions.everyone
      || message.mentions.users.size >= 5
      || message.mentions.roles.size >= 3;
    const linkCount = (content.match(/https?:\/\/|discord\.gg\//g) ?? []).length;
    const linkFlood = linkCount >= int('ANTI_SPAM_LINK_LIMIT', 4, 2, 20);
    const messageFlood = recent.length > maxMessages || duplicates >= duplicateLimit;

    if (massMention || linkFlood || messageFlood) {
      await message.delete().catch(() => null);
      await message.member.timeout(
        int('ANTI_SPAM_TIMEOUT_MINUTES', 60, 1, 1440) * 60000,
        'Rheinland Anti-Spam Schutz Stufe 10',
      ).catch((error) => ctx.logger.warn('[ANTI-SPAM] Timeout für ' + message.author.id + ' fehlgeschlagen: ' + error.message));
      messageWindows.delete(key);
      await sendLog(
        ctx,
        'MOD_LOG_CHANNEL_ID',
        'Anti-Spam Stufe 10 ausgelöst',
        message.author.tag + ' wurde in <#' + message.channelId +
        '> wegen Nachrichtenflut, Wiederholungen, Massen-Erwähnungen oder Link-Spam timeoutet.',
      );
    }

    if (messageWindows.size > 20000) {
      for (const [entryKey, entries] of messageWindows) {
        if (!entries.some((entry) => now - entry.at <= 60000)) messageWindows.delete(entryKey);
      }
    }
  },
  async onChannelDelete(channel, ctx) {
    if (channel.guild) await checkNuke(channel.guild, 'channel', channel, ctx);
  },
  async onRoleDelete(role, ctx) {
    await checkNuke(role.guild, 'role', role, ctx);
  },
};
