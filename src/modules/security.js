import { AuditLogEvent, PermissionFlagsBits } from 'discord.js';
import { bool, int, list, csvWords, env } from '../core/config.js';
import { sendLog } from '../core/brand.js';
import { isStaff } from '../core/permissions.js';

const joinWindows = new Map();
const messageWindows = new Map();
const honeypotProcessing = new Set();
const integrationChecks = new Set();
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

async function triggerHoneypot(message, ctx) {
  const invokingUserId = message.interactionMetadata?.user?.id
    ?? message.interaction?.user?.id
    ?? message.author.id;
  const key = message.guild.id + ':' + invokingUserId;
  if (honeypotProcessing.has(key)) {
    await message.delete().catch(() => null);
    return;
  }
  honeypotProcessing.add(key);
  const reason = 'Rheinland Honeypot: Nachricht/App-Nutzung im gesperrten Kanal ' + message.channelId;
  let banned = false;
  try {
    // When an app responds to a command, use Discord's interaction metadata to
    // ban the person who invoked it, not just the app's bot account.
    try {
      await message.guild.members.ban(invokingUserId, {
        reason,
        deleteMessageSeconds: 86400,
      });
      banned = true;
    } catch (error) {
      ctx.logger.error('[HONEYPOT] Permanenter Ban fehlgeschlagen für ' + invokingUserId + ': ' + error.message);
    }

    if (message.author.bot) {
      await removeForeignApplications(message.guild, ctx);
      if (message.author.id !== ctx.client.user.id && message.author.id !== invokingUserId) {
        await message.guild.members.ban(message.author.id, {
          reason: reason + ' (nicht freigegebene App)',
          deleteMessageSeconds: 86400,
        }).catch((error) =>
          ctx.logger.warn('[HONEYPOT] App-Bot ' + message.author.id + ' konnte nicht zusätzlich gebannt werden: ' + error.message));
      }
    }

    const actor = invokingUserId === message.author.id
      ? message.author
      : await ctx.client.users.fetch(invokingUserId).catch(() => null);
    if (actor && !actor.bot) {
      const dmText = banned
        ? 'Du wurdest dauerhaft vom Discord-Server Rheinland Netzwerk ausgeschlossen. Grund: Du hast eine Nachricht oder App im Honeypot-Schutzkanal ausgelöst.'
        : 'Der Honeypot-Schutz von Rheinland Netzwerk wurde ausgelöst. Der automatische permanente Bann konnte wegen fehlender Bot-Rechte nicht gesetzt werden.';
      await actor.send({ content: dmText }).catch((error) =>
        ctx.logger.warn('[HONEYPOT] DM an ' + invokingUserId + ' fehlgeschlagen: ' + error.message));
    }

    await sendLog(
      ctx,
      'SERVER_LOG_CHANNEL_ID',
      banned ? 'Honeypot ausgelöst • permanenter Bann' : 'Honeypot ausgelöst • Bann fehlgeschlagen',
      'Auslösender Nutzer: ' + invokingUserId +
      '\nNachrichten-/App-Autor: ' + message.author.tag + ' (' + message.author.id + ')' +
      '\nKanal: <#' + message.channelId + '>' +
      '\nPermanenter Bann: ' + (banned ? 'erfolgreich' : 'fehlgeschlagen') +
      '\nNachrichten der letzten 24 Stunden: ' + (banned ? 'durch Discord-Löschoption angefordert' : 'nicht gelöscht'),
    );
  } finally {
    honeypotProcessing.delete(key);
  }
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
    if (await removeUnauthorizedBot(member, ctx)) return;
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
