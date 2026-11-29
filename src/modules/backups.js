import { mkdir, readdir, rename, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { env, bool, int } from '../core/config.js';

function zonedParts(date, timeZone) {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  return Object.fromEntries(formatted.map((part) => [part.type, part.value]));
}

function localPartsAsUtc(parts) {
  return Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
}

function offsetAt(date, timeZone) {
  return localPartsAsUtc(zonedParts(date, timeZone)) - date.getTime();
}

function nextRunDelay(now, timeZone, hour, minute) {
  const current = zonedParts(now, timeZone);
  const currentLocalMinutes = Number(current.hour) * 60 + Number(current.minute);
  const targetLocalMinutes = hour * 60 + minute;
  let targetLocal = Date.UTC(
    Number(current.year),
    Number(current.month) - 1,
    Number(current.day),
    hour,
    minute,
    0,
  );
  if (currentLocalMinutes >= targetLocalMinutes) {
    const nextDay = new Date(targetLocal);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    targetLocal = nextDay.getTime();
  }

  let targetInstant = targetLocal - offsetAt(now, timeZone);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const corrected = targetLocal - offsetAt(new Date(targetInstant), timeZone);
    if (Math.abs(corrected - targetInstant) < 1000) break;
    targetInstant = corrected;
  }
  return Math.max(1000, targetInstant - now.getTime());
}

function localDateString(date, timeZone) {
  const parts = zonedParts(date, timeZone);
  return parts.year + '-' + parts.month + '-' + parts.day;
}

async function serializeGuild(guild, ctx) {
  await guild.fetch();
  const [roles, channels, emojis, stickers] = await Promise.all([
    guild.roles.fetch(),
    guild.channels.fetch(),
    guild.emojis.fetch().catch((error) => {
      ctx.logger.warn('[BACKUP] Emojis konnten nicht vollständig gelesen werden: ' + error.message);
      return null;
    }),
    guild.stickers.fetch().catch((error) => {
      ctx.logger.warn('[BACKUP] Sticker konnten nicht vollständig gelesen werden: ' + error.message);
      return null;
    }),
  ]);

  const channelData = [...channels.values()].filter(Boolean).map((channel) => ({
    id: channel.id,
    name: channel.name,
    type: channel.type,
    position: channel.position,
    parentId: channel.parentId ?? null,
    topic: channel.topic ?? null,
    nsfw: channel.nsfw ?? false,
    rateLimitPerUser: channel.rateLimitPerUser ?? null,
    bitrate: channel.bitrate ?? null,
    userLimit: channel.userLimit ?? null,
    rtcRegion: channel.rtcRegion ?? null,
    videoQualityMode: channel.videoQualityMode ?? null,
    defaultAutoArchiveDuration: channel.defaultAutoArchiveDuration ?? null,
    defaultThreadRateLimitPerUser: channel.defaultThreadRateLimitPerUser ?? null,
    availableTags: channel.availableTags ?? [],
    permissionOverwrites: channel.permissionOverwrites?.cache
      ? [...channel.permissionOverwrites.cache.values()].map((overwrite) => ({
        id: overwrite.id,
        type: overwrite.type,
        allow: overwrite.allow.bitfield.toString(),
        deny: overwrite.deny.bitfield.toString(),
      }))
      : [],
  }));

  const activeThreads = await guild.channels.fetchActiveThreads().catch((error) => {
    ctx.logger.warn('[BACKUP] Aktive Threads konnten nicht gelesen werden: ' + error.message);
    return null;
  });

  return {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    guild: {
      id: guild.id,
      name: guild.name,
      ownerId: guild.ownerId,
      description: guild.description ?? null,
      preferredLocale: guild.preferredLocale,
      verificationLevel: guild.verificationLevel,
      explicitContentFilter: guild.explicitContentFilter,
      defaultMessageNotifications: guild.defaultMessageNotifications,
      afkChannelId: guild.afkChannelId,
      afkTimeout: guild.afkTimeout,
      systemChannelId: guild.systemChannelId,
      rulesChannelId: guild.rulesChannelId,
      publicUpdatesChannelId: guild.publicUpdatesChannelId,
      systemChannelFlags: guild.systemChannelFlags?.bitfield?.toString?.() ?? null,
      features: guild.features,
      premiumTier: guild.premiumTier,
      mfaLevel: guild.mfaLevel,
      nsfwLevel: guild.nsfwLevel,
    },
    roles: [...roles.values()].map((role) => ({
      id: role.id,
      name: role.name,
      color: role.color,
      hoist: role.hoist,
      position: role.position,
      permissions: role.permissions.bitfield.toString(),
      managed: role.managed,
      mentionable: role.mentionable,
      unicodeEmoji: role.unicodeEmoji ?? null,
      tags: role.tags ?? null,
    })),
    channels: channelData,
    activeThreads: [...(activeThreads?.threads?.values?.() ?? [])].map((thread) => ({
      id: thread.id,
      name: thread.name,
      type: thread.type,
      parentId: thread.parentId,
      ownerId: thread.ownerId,
      archived: thread.archived,
      locked: thread.locked,
      autoArchiveDuration: thread.autoArchiveDuration,
      rateLimitPerUser: thread.rateLimitPerUser,
    })),
    emojis: [...(emojis?.values?.() ?? [])].map((emoji) => ({
      id: emoji.id,
      name: emoji.name,
      roles: [...emoji.roles.cache.keys()],
      requireColons: emoji.requireColons,
      managed: emoji.managed,
      animated: emoji.animated,
      available: emoji.available,
    })),
    stickers: [...(stickers?.values?.() ?? [])].map((sticker) => ({
      id: sticker.id,
      name: sticker.name,
      description: sticker.description,
      tags: sticker.tags,
      format: sticker.format,
      type: sticker.type,
      available: sticker.available,
    })),
    limitations: [
      'Dies ist ein Konfigurations-Snapshot, kein vollständiger Server-Klon.',
      'Nachrichten, Mitglieder, Einladungen, Integrationen und Bot-Tokens werden nicht gesichert.',
      'Discord-Nachrichten und Mitgliederdaten lassen sich mit der Bot-API nicht als vollständiges Backup wiederherstellen.',
    ],
  };
}

async function pruneOldBackups(directory, guildId, retentionDays, ctx) {
  if (retentionDays <= 0) return;
  const prefix = 'rheinland-guild-' + guildId + '-';
  const cutoff = Date.now() - retentionDays * 86400000;
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith('.json')) continue;
    const datePart = entry.name.slice(prefix.length, -5);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) continue;
    const timestamp = Date.parse(datePart + 'T00:00:00Z');
    if (Number.isFinite(timestamp) && timestamp < cutoff) {
      await unlink(path.join(directory, entry.name)).catch((error) =>
        ctx.logger.warn('[BACKUP] Altes Backup konnte nicht entfernt werden: ' + error.message));
    }
  }
}

async function createBackup(guild, ctx) {
  const timezone = env('BACKUP_TIMEZONE', 'Europe/Berlin');
  const directory = path.resolve(env('BACKUP_DIRECTORY', './backups'));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const snapshot = await serializeGuild(guild, ctx);
  const date = localDateString(new Date(), timezone);
  const filename = 'rheinland-guild-' + guild.id + '-' + date + '.json';
  const destination = path.join(directory, filename);
  const temporary = destination + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(snapshot, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, destination);
  await pruneOldBackups(directory, guild.id, int('BACKUP_RETENTION_DAYS', 30, 1, 3650), ctx);
  ctx.logger.info('[BACKUP] Server-Konfiguration gesichert: ' + destination);
}

export default {
  name: 'taegliche-server-backups',
  async setup(ctx) {
    if (!bool('BACKUP_ENABLED', true)) {
      ctx.logger.info('[BACKUP] Automatische Backups sind deaktiviert.');
      return;
    }

    const guildId = env('GUILD_ID');
    if (!guildId) {
      ctx.logger.warn('[BACKUP] GUILD_ID fehlt. Backup-Scheduler wurde nicht gestartet.');
      return;
    }

    const guild = await ctx.client.guilds.fetch(guildId).catch((error) => {
      ctx.logger.error('[BACKUP] Zielserver konnte nicht geladen werden: ' + error.message);
      return null;
    });
    if (!guild) return;

    const timezone = env('BACKUP_TIMEZONE', 'Europe/Berlin');
    const time = env('BACKUP_TIME', '00:00');
    const match = /^(\d{2}):(\d{2})$/.exec(time);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
      ctx.logger.error('[BACKUP] BACKUP_TIME muss im Format HH:MM stehen, z. B. 00:00.');
      return;
    }

    const hour = Number(match[1]);
    const minute = Number(match[2]);
    // Validate the timezone before creating the repeating scheduler.
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: timezone }).format(new Date());
    } catch (error) {
      ctx.logger.error('[BACKUP] Ungültige BACKUP_TIMEZONE: ' + error.message);
      return;
    }

    const schedule = () => {
      if (ctx.shuttingDown) return;
      const delay = nextRunDelay(new Date(), timezone, hour, minute);
      ctx.backupTimer = setTimeout(async () => {
        try {
          await createBackup(guild, ctx);
        } catch (error) {
          ctx.logger.error('[BACKUP] Nächtliches Backup fehlgeschlagen: ' + (error.stack ?? error.message));
        } finally {
          schedule();
        }
      }, delay);
      ctx.backupTimer.unref?.();
      ctx.logger.info('[BACKUP] Nächstes Server-Backup um ' + time + ' (' + timezone + ').');
    };

    schedule();
  },
};
