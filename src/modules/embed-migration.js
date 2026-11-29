import { bool, env, int } from '../core/config.js';
import { EMBED_LAYOUT_REVISION, toComponentsV2MessageEdit } from '../core/brand.js';

const COMPONENTS_V2_FLAG = 1 << 15;
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function collectChannels(guild, ctx) {
  const channels = await guild.channels.fetch();
  const targets = new Map(
    [...channels.values()]
      .filter((channel) => channel?.isTextBased?.() && channel.messages?.fetch)
      .map((channel) => [channel.id, channel]),
  );

  const active = await guild.channels.fetchActiveThreads().catch((error) => {
    ctx.logger.warn('[EMBED-MIGRATION] Aktive Threads konnten nicht vollständig geladen werden: ' + error.message);
    return null;
  });
  for (const thread of active?.threads?.values?.() ?? []) targets.set(thread.id, thread);

  for (const parent of channels.values()) {
    if (!parent?.threads?.fetchArchived) continue;
    for (const type of ['public', 'private']) {
      const archived = await parent.threads.fetchArchived({ type, limit: 100 }).catch(() => null);
      for (const thread of archived?.threads?.values?.() ?? []) targets.set(thread.id, thread);
    }
  }
  return targets;
}

export default {
  name: 'embed-components-v2-migration',
  async setup(ctx) {
    if (!bool('EMBED_V2_MIGRATION_ENABLED', true)) {
      ctx.logger.info('[EMBED-MIGRATION] Migration ist per .env deaktiviert.');
      return;
    }
    if (ctx.db.get('system', 'embedLayoutRevision') === EMBED_LAYOUT_REVISION) return;

    const guildId = env('GUILD_ID');
    if (!guildId) {
      ctx.logger.warn('[EMBED-MIGRATION] GUILD_ID fehlt. Bestehende Embeds wurden nicht bearbeitet.');
      return;
    }
    const guild = await ctx.client.guilds.fetch(guildId).catch((error) => {
      ctx.logger.error('[EMBED-MIGRATION] Server konnte nicht geladen werden: ' + error.message);
      return null;
    });
    if (!guild) return;

    const botId = ctx.client.user.id;
    const maxMessages = int('EMBED_MIGRATION_MAX_MESSAGES', 20000, 100, 100000);
    const waitMs = int('EMBED_MIGRATION_DELAY_MS', 100, 0, 2000);
    let scanned = 0;
    let converted = 0;
    let failed = 0;
    let capped = false;

    let targets;
    try {
      targets = await collectChannels(guild, ctx);
    } catch (error) {
      ctx.logger.error('[EMBED-MIGRATION] Kanäle konnten nicht geladen werden: ' + error.message);
      return;
    }

    ctx.logger.info('[EMBED-MIGRATION] Prüfe bis zu ' + maxMessages + ' Nachrichten in ' + targets.size + ' Kanälen/Threads.');
    for (const channel of targets.values()) {
      let before;
      while (true) {
        if (scanned >= maxMessages) {
          capped = true;
          break;
        }

        let batch;
        try {
          batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        } catch (error) {
          failed += 1;
          ctx.logger.warn('[EMBED-MIGRATION] Nachrichten aus #' + channel.name + ' (' + channel.id + ') konnten nicht gelesen werden: ' + error.message);
          break;
        }
        if (!batch.size) break;

        const messages = [...batch.values()];
        const oldest = messages.reduce((a, b) => a.createdTimestamp <= b.createdTimestamp ? a : b);
        for (const message of messages) {
          scanned += 1;
          const isV2 = Boolean((message.flags?.bitfield ?? 0) & COMPONENTS_V2_FLAG);
          const hasClassicEmbeds = Boolean(message.embeds?.length);
          if (message.author?.id !== botId || (!hasClassicEmbeds && !isV2)) continue;

          try {
            await message.edit(toComponentsV2MessageEdit(message));
            converted += 1;
            if (waitMs) await delay(waitMs);
          } catch (error) {
            failed += 1;
            ctx.logger.warn('[EMBED-MIGRATION] Nachricht ' + message.id + ' in #' + channel.name + ' konnte nicht umgestellt werden: ' + error.message);
          }
          if (scanned >= maxMessages) {
            capped = true;
            break;
          }
        }

        if (capped || batch.size < 100) break;
        before = oldest.id;
      }
      if (capped) break;
    }

    ctx.logger.info('[EMBED-MIGRATION] Geprüft: ' + scanned + ' | Umgestellt: ' + converted + ' | Fehler: ' + failed + '.');
    if (!failed && !capped) {
      await ctx.db.set('system', 'embedLayoutRevision', EMBED_LAYOUT_REVISION);
      ctx.logger.info('[EMBED-MIGRATION] Alle erreichbaren Bot-Embeds wurden auf Components V2 ohne Akzentfarbe umgestellt.');
    } else {
      ctx.logger.warn('[EMBED-MIGRATION] Migration bleibt offen und wird beim nächsten Start erneut geprüft. ' +
        (capped ? 'EMBED_MIGRATION_MAX_MESSAGES erhöhen, falls der Server mehr Nachrichten besitzt. ' : '') +
        (failed ? 'Fehlende Leseberechtigungen oder API-Fehler beheben.' : ''));
    }
  },
};
