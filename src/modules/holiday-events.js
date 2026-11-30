import {
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
} from 'discord.js';
import { env, bool } from '../core/config.js';
import { brandedEmbed, toComponentsV2Payload } from '../core/brand.js';

const TIME_ZONE = 'Europe/Berlin';
const ANNOUNCEMENT_CHANNEL_DEFAULT = '1572615493171281969';
const MAX_EVENT_REFRESH_DELAY_MS = 6 * 60 * 60 * 1000;
const EVENT_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const SEND_GRACE_MS = 24 * 60 * 60 * 1000;

const HOLIDAYS = {
  christmas: {
    title: '🎄 Frohe Weihnachten!',
    eventName: (year) => '🎄 Frohe Weihnachten | Rheinland Netzwerk ' + year,
    hour: 0,
    minute: 0,
    end: (year) => ({ month: 12, day: 24, hour: 23, minute: 59 }),
    description: [
      '🎅 **Das gesamte Rheinland Netzwerk RP Team wünscht euch und euren Familien frohe und besinnliche Weihnachten!** 🎁',
      '',
      'Wir hoffen, dass ihr schöne Feiertage mit euren Liebsten verbringen könnt, reichlich Geschenke bekommt und die Weihnachtszeit genießen könnt.',
      '',
      'Vielen Dank, dass ihr Teil unserer Community seid und uns unterstützt. Wir freuen uns auf alles, was wir gemeinsam im neuen Jahr erreichen werden! 💙',
      '',
      'Genießt die Feiertage und lasst es euch gut gehen!',
      '',
      '**Euer Rheinland Netzwerk RP Team** 🎄',
    ].join('\n'),
    eventDescription: '🎄 Feiert mit der Rheinland Netzwerk Community Weihnachten. Wir wünschen euch besinnliche Feiertage, schöne Momente und eine entspannte Weihnachtszeit! 🎁💙',
  },
  newyear: {
    title: '🎆 Frohes neues Jahr!',
    eventName: (year) => '🎆 Silvester & Neujahr | Rheinland Netzwerk ' + year,
    hour: 0,
    minute: 1,
    end: (year) => ({ month: 1, day: 1, hour: 0, minute: 45, year }),
    description: [
      '🥂 **Das gesamte Rheinland Netzwerk RP Team wünscht euch und euren Familien einen guten Rutsch ins neue Jahr und ein frohes, gesundes und erfolgreiches neues Jahr!** 🎉',
      '',
      'Wir hoffen, dass ihr einen schönen Silvesterabend mit euren Liebsten verbringen könnt und das neue Jahr voller Glück, Gesundheit und schöner Momente startet.',
      '',
      'Vielen Dank, dass ihr Teil unserer Community seid und uns im vergangenen Jahr unterstützt habt. Wir freuen uns auf alles, was wir gemeinsam im neuen Jahr erreichen werden! 💙',
      '',
      'Lasst es euch gut gehen, genießt den Abend und kommt gut ins neue Jahr!',
      '',
      '**Euer Rheinland Netzwerk RP Team** 🎆',
    ].join('\n'),
    eventDescription: '🎆 Gemeinsam verabschieden wir das alte Jahr und begrüßen das neue Jahr. Wir wünschen der Rheinland Netzwerk Community einen guten Rutsch und ein glückliches neues Jahr! 🥂🎉',
  },
};

function localParts(date) {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

function berlinTimeToUtc(year, month, day, hour, minute) {
  const wallClockUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const probe = new Date(wallClockUtc);
  const parts = localParts(probe);
  const representedAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return new Date(wallClockUtc - (representedAsUtc - wallClockUtc));
}

function scheduleFor(kind, year) {
  const config = HOLIDAYS[kind];
  const month = kind === 'christmas' ? 12 : 1;
  const day = kind === 'christmas' ? 24 : 1;
  const start = berlinTimeToUtc(year, month, day, config.hour, config.minute);
  const eventStart = kind === 'newyear' ? berlinTimeToUtc(year - 1, 12, 31, 23, 45) : start;
  const endParts = config.end(year);
  const endYear = endParts.year ?? year;
  const end = berlinTimeToUtc(endYear, endParts.month, endParts.day, endParts.hour, endParts.minute);
  return { kind, year, start, eventStart, end, ...config };
}

function nextSchedule(kind, now = new Date()) {
  const year = localParts(now).year;
  const thisYear = scheduleFor(kind, year);
  return thisYear.eventStart > now ? thisYear : scheduleFor(kind, year + 1);
}

function markerFor(kind, year) {
  return 'RN-HOLIDAY:' + kind.toUpperCase() + ':' + year;
}

async function ensureUpcomingEvents(guild, ctx) {
  if (!bool('HOLIDAY_EVENTS_ENABLED', true)) return;
  const existing = await guild.scheduledEvents.fetch().catch((error) => {
    ctx.logger.warn('[FEIERTAGE] Discord-Events konnten nicht geladen werden: ' + error.message);
    return null;
  });
  if (!existing) return;

  for (const kind of Object.keys(HOLIDAYS)) {
    const schedule = nextSchedule(kind);
    const name = schedule.eventName(schedule.year);
    const alreadyExists = existing.some((event) =>
      event.name === name && Math.abs(event.scheduledStartTimestamp - schedule.eventStart.getTime()) < 60_000);
    if (alreadyExists) continue;

    try {
      await guild.scheduledEvents.create({
        name,
        description: schedule.eventDescription,
        scheduledStartTime: schedule.eventStart,
        scheduledEndTime: schedule.end,
        privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
        entityType: GuildScheduledEventEntityType.External,
        entityMetadata: { location: 'Rheinland Netzwerk Discord' },
      });
      ctx.logger.info('[FEIERTAGE] Discord-Event erstellt: ' + name);
    } catch (error) {
      ctx.logger.warn('[FEIERTAGE] Discord-Event "' + name + '" konnte nicht erstellt werden: ' + error.message);
    }
  }
}

async function alreadyAnnounced(channel, marker) {
  const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  if (!recent) return false;
  return [...recent.values()].some((message) => {
    if (message.author?.id !== channel.client.user.id) return false;
    const components = (message.components ?? []).map((component) => component.toJSON?.() ?? component);
    return (message.content ?? '').includes(marker) || JSON.stringify(components).includes(marker);
  });
}

async function sendHoliday(kind, year, channel, ctx) {
  const config = HOLIDAYS[kind];
  const marker = markerFor(kind, year);
  if (await alreadyAnnounced(channel, marker)) return false;

  const embed = brandedEmbed(config.title, config.description);
  embed.setFooter({ text: 'Rheinland Netzwerk • ' + marker });
  await channel.send(toComponentsV2Payload({
    content: '@everyone',
    embeds: [embed],
    allowedMentions: { parse: ['everyone'] },
  }));
  ctx.logger.info('[FEIERTAGE] Feiertagsnachricht veröffentlicht: ' + marker);
  return true;
}

async function checkAnnouncements(ctx) {
  if (ctx.holidayCheckRunning || !bool('HOLIDAY_ANNOUNCEMENTS_ENABLED', true)) return;
  ctx.holidayCheckRunning = true;
  try {
    const guildId = env('GUILD_ID');
    const channelId = env('HOLIDAY_ANNOUNCEMENT_CHANNEL_ID', ANNOUNCEMENT_CHANNEL_DEFAULT);
    if (!guildId || !channelId) return;

    const guild = ctx.client.guilds.cache.get(guildId)
      ?? await ctx.client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased?.() || !channel.messages) {
      ctx.logger.warn('[FEIERTAGE] Ankündigungskanal ' + channelId + ' ist nicht erreichbar oder kein Textkanal.');
      return;
    }

    const now = new Date();
    const parts = localParts(now);
    for (const kind of Object.keys(HOLIDAYS)) {
      const currentYearSchedule = scheduleFor(kind, parts.year);
      const age = now.getTime() - currentYearSchedule.start.getTime();
      if (age >= 0 && age <= SEND_GRACE_MS) {
        await sendHoliday(kind, parts.year, channel, ctx);
      }
    }

    if (!ctx.holidayEventsCheckedAt || now.getTime() - ctx.holidayEventsCheckedAt >= EVENT_REFRESH_INTERVAL_MS) {
      await ensureUpcomingEvents(guild, ctx);
      ctx.holidayEventsCheckedAt = now.getTime();
    }
  } finally {
    ctx.holidayCheckRunning = false;
  }
}


function nextAnnouncement(now = new Date()) {
  const year = localParts(now).year;
  const schedules = Object.keys(HOLIDAYS).map((kind) => {
    const current = scheduleFor(kind, year);
    return current.start > now ? current : scheduleFor(kind, year + 1);
  });
  return schedules.sort((a, b) => a.start - b.start)[0];
}

async function runHolidayScheduler(ctx) {
  try {
    await checkAnnouncements(ctx);
  } catch (error) {
    ctx.logger.error('[FEIERTAGE] Ankündigungsprüfung fehlgeschlagen: ' + (error.stack ?? error.message));
  }
  if (ctx.holidayTimer) clearTimeout(ctx.holidayTimer);

  const now = new Date();
  const next = nextAnnouncement(now);
  const untilAnnouncement = Math.max(1000, next.start.getTime() - now.getTime());
  const delay = Math.min(untilAnnouncement, MAX_EVENT_REFRESH_DELAY_MS);

  ctx.holidayTimer = setTimeout(() => {
    void runHolidayScheduler(ctx).catch((error) =>
      ctx.logger.error('[FEIERTAGE] Geplante Prüfung fehlgeschlagen: ' + error.stack));
  }, delay);
  ctx.holidayTimer.unref?.();
}

export default {
  name: 'feiertags-automation',
  async setup(ctx) {
    if (ctx.holidayTimer) clearTimeout(ctx.holidayTimer);
    await runHolidayScheduler(ctx);
  },
};
