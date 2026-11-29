import { env } from './config.js';

let loadedApplicationEmojis = new Map();

export const APPLICATION_EMOJI_DEFINITIONS = Object.freeze({
  greenDotAnimated: '1533802364895756339',
  handshakeAnimated: '1533054639753138177',
  redDotAnimated: '1533054636162940969',
  warningAnimated: '1533054627455438930',
  xAnimatedRed: '1533054620090241115',
  checkAnimatedGreen: '1533054566038245436',
  folder: '1532620848748560416',
  web: '1532620117299560570',
  person: '1532619030458925117',
  discord: '1527708565110915183',
  lockRed: '1527687217332621464',
  updateHammers: '1527670756656414820',
  supporter: '1527670754332643489',
  xRed: '1526713831198560367',
  trashRed: '1526361119021596703',
  ticket: '1526361114068389898',
  checkGreen: '1526360886158295091',
  trophy: '1526360594855360416',
  poll: '1526360591017574493',
  unlockGreen: '1526360589025148931',
  bug: '1526360586571616336',
  warningYellow: '1526360584725987338',
  coins: '1526360582712983674',
  flagUK: '1501640562246287520',
  flagDE: '1501640523977326712',
});

export async function loadApplicationEmojis(client, logger) {
  const result = new Map();
  const missing = [];
  let applicationCount = 0;
  let guildCount = 0;

  const applicationManager = client.application?.emojis;
  let applicationEmojis = new Map();
  if (applicationManager?.fetch) {
    try {
      applicationEmojis = await applicationManager.fetch();
    } catch (error) {
      logger.warn('[APP-EMOJIS] Application-Emojis konnten nicht geladen werden: ' + error.message);
    }
  }

  let serverEmojis = new Map();
  const guildId = env('GUILD_ID');
  const guild = guildId
    ? (client.guilds.cache.get(guildId) ?? await client.guilds.fetch(guildId).catch((error) => {
      logger.warn('[APP-EMOJIS] Konfigurierter Discord-Server konnte für Emoji-Abgleich nicht geladen werden: ' + error.message);
      return null;
    }))
    : null;
  if (guild) {
    try {
      serverEmojis = await guild.emojis.fetch();
    } catch (error) {
      logger.warn('[APP-EMOJIS] Server-Emojis konnten nicht geladen werden: ' + error.message);
    }
  }

  for (const [key, id] of Object.entries(APPLICATION_EMOJI_DEFINITIONS)) {
    const applicationEmoji = applicationEmojis.get(id);
    const serverEmoji = serverEmojis.get(id);
    const emoji = applicationEmoji ?? serverEmoji;
    if (!emoji) {
      missing.push(`${key} (${id})`);
      continue;
    }
    result.set(key, emoji);
    if (applicationEmoji) applicationCount += 1;
    else guildCount += 1;
  }

  loadedApplicationEmojis = result;
  if (missing.length) {
    logger.warn('[EMOJIS] Nicht in Bot-Anwendung oder konfiguriertem Server gefunden: ' + missing.join(', '));
  }
  logger.info(`[EMOJIS] ${result.size}/${Object.keys(APPLICATION_EMOJI_DEFINITIONS).length} Emojis geladen (${applicationCount} Bot-Anwendung, ${guildCount} Server).`);
  return result;
}

export function applicationEmoji(ctx, key) {
  return ctx?.applicationEmojis?.get(key) ?? loadedApplicationEmojis.get(key) ?? null;
}

export function applicationEmojiText(ctx, key) {
  const emoji = applicationEmoji(ctx, key);
  return emoji ? emoji.toString() : '';
}

export function applicationEmojiOption(ctx, key) {
  const emoji = applicationEmoji(ctx, key);
  return emoji ? { id: emoji.id, name: emoji.name, animated: emoji.animated } : null;
}
