import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ActivityType, Client, Events, GatewayIntentBits, Partials, Routes,
} from 'discord.js';
import { env, bool, teamRoleConfigStatus } from './src/core/config.js';
import { JsonStore } from './src/core/store.js';
import { logger } from './src/core/logger.js';
import { sendLog, toComponentsV2Payload } from './src/core/brand.js';
import { loadModules } from './src/core/module-loader.js';
import { loadApplicationEmojis } from './src/core/emojis.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MODULE_DIR = path.join(ROOT, 'src', 'modules');
const token = env('DISCORD_TOKEN');

if (!token) {
  logger.error('DISCORD_TOKEN fehlt. Trage den Bot-Token in die .env ein.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel, Partials.Message, Partials.User, Partials.GuildMember, Partials.Reaction],
});

const db = await new JsonStore().init();
const ctx = { client, db, logger };
const modules = await loadModules(MODULE_DIR, logger);
const teamRoleStatus = teamRoleConfigStatus();
if (!teamRoleStatus.legacyConfigured && teamRoleStatus.configured < teamRoleStatus.total) {
  logger.warn(`[ROLES] ${teamRoleStatus.configured}/${teamRoleStatus.total} Team-Rollen-IDs eingetragen. Nicht konfigurierte Ränge erscheinen nicht in der Teamliste.`);
}
for (const issue of teamRoleStatus.issues) logger.warn(`[ROLES] ${issue}`);

const commandMap = new Map();
const commandJson = [];
for (const module of modules) {
  for (const command of module.commands ?? []) {
    const data = typeof command.toJSON === 'function' ? command.toJSON() : command;
    if (commandMap.has(data.name)) {
      logger.warn(`[COMMAND] Doppelter Slash-Command ignoriert: /${data.name}`);
      continue;
    }
    commandMap.set(data.name, module);
    commandJson.push(data);
  }
}

async function runModules(method, ...args) {
  for (const module of modules) {
    if (typeof module[method] !== 'function') continue;
    try { await module[method](...args, ctx); }
    catch (error) {
      logger.error(`[${module.name}:${method}] ${error.stack ?? error.message}`);
      await sendLog(ctx, 'LOG_CHANNEL_ID', `Modulfehler: ${module.name}`, `Event: ${method}\n${error.stack ?? error.message}`);
    }
  }
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Discord liefert vor dem Gateway-Login das verbleibende IDENTIFY-Kontingent.
 * Bei 0 verbleibenden Starts warten wir auf reset_after, statt den Hosting-
 * Neustartzyklus immer wieder neue Gateway-Identifies verbrauchen zu lassen.
 */
async function waitForGatewaySessionStart() {
  let networkDelay = 5000;
  while (true) {
    let response;
    try {
      response = await fetch('https://discord.com/api/v10/gateway/bot', {
        headers: { Authorization: `Bot ${token}`, 'User-Agent': 'RheinlandRPSystem/1.0' },
      });
    } catch (error) {
      logger.warn(`[GATEWAY] Gateway-Vorabfrage fehlgeschlagen: ${error.message}. Neuer Versuch in ${Math.round(networkDelay / 1000)} Sekunden.`);
      await sleep(networkDelay);
      networkDelay = Math.min(networkDelay * 2, 300000);
      continue;
    }

    const payload = await response.json().catch(() => ({}));
    if (response.status === 429) {
      const retryAfter = Number(payload.retry_after ?? response.headers.get('retry-after') ?? 60);
      const waitMs = Math.max(1000, Math.ceil(retryAfter * 1000) + 1000);
      logger.warn(`[GATEWAY] Discord begrenzt die Gateway-Vorabfrage (HTTP 429). Warte ${Math.ceil(waitMs / 1000)} Sekunden und frage erst danach erneut ab.`);
      await sleep(waitMs);
      continue;
    }
    if (response.status === 401) {
      throw new Error('Discord hat den Bot-Token abgelehnt (HTTP 401). Token im Discord Developer Portal erneuern und im Bot-Hosting aktualisieren.');
    }
    if (response.status >= 500) {
      logger.warn(`[GATEWAY] Discord-Gateway antwortet mit HTTP ${response.status}. Neuer Versuch in ${Math.round(networkDelay / 1000)} Sekunden.`);
      await sleep(networkDelay);
      networkDelay = Math.min(networkDelay * 2, 300000);
      continue;
    }
    if (!response.ok) {
      const failure = new Error(`Discord-Gateway-Vorabfrage fehlgeschlagen (HTTP ${response.status}): ${JSON.stringify(payload).slice(0, 500)}`);
      failure.status = response.status;
      throw failure;
    }

    const limit = payload.session_start_limit;
    if (!limit || typeof limit.remaining !== 'number') {
      logger.warn('[GATEWAY] Discord hat kein Session-Start-Limit zurückgegeben. Fahre mit dem normalen Login fort.');
      return;
    }
    if (limit.remaining <= 0) {
      const waitMs = Math.max(60000, Number(limit.reset_after) || 60000) + 1500;
      logger.error(`[GATEWAY] Kein IDENTIFY-Start mehr verfügbar (0/${limit.total}). Discord setzt das Kontingent in ungefähr ${Math.ceil(waitMs / 60000)} Minuten zurück. Der Bot wartet automatisch und startet keinen Login-Neustartzyklus.`);
      await sleep(waitMs);
      continue;
    }

    logger.info(`[GATEWAY] Session-Start-Kontingent: ${limit.remaining}/${limit.total} verfügbar; max. Parallelität: ${limit.max_concurrency ?? 'unbekannt'}.`);
    return;
  }
}

async function registerCommands() {
  if (!client.application?.id) throw new Error('Discord Application ID ist nach dem Ready-Event nicht verfügbar.');
  const configuredClientId = env('CLIENT_ID');
  if (configuredClientId && configuredClientId !== client.application.id) {
    throw new Error('CLIENT_ID passt nicht zum Bot-Token. Bitte Anwendung und Token in der .env prüfen.');
  }

  const guildId = env('GUILD_ID');
  if (!guildId) {
    throw new Error('GUILD_ID fehlt. Rheinland Netzwerk registriert Slash-Commands ausschließlich als Guild-Commands; eine globale Registrierung wird bewusst verhindert.');
  }

  // Früher global registrierte Commands bleiben unabhängig von der Guild-Registrierung bestehen.
  // Deshalb werden alle globalen Commands dieser Anwendung ausdrücklich entfernt.
  const globalRoute = Routes.applicationCommands(client.application.id);
  const oldGlobalCommands = await client.rest.get(globalRoute);
  if (Array.isArray(oldGlobalCommands) && oldGlobalCommands.length) {
    await client.rest.put(globalRoute, { body: [] });
    logger.info('[COMMANDS] ' + oldGlobalCommands.length + ' veraltete globale Slash-Commands entfernt: ' +
      oldGlobalCommands.map((command) => '/' + command.name).join(', '));
  } else {
    logger.info('[COMMANDS] Keine alten globalen Slash-Commands vorhanden.');
  }

  // PUT ersetzt die komplette Guild-Command-Liste. Entfernte Befehle bleiben dadurch nicht zurück.
  const guildRoute = Routes.applicationGuildCommands(client.application.id, guildId);
  await client.rest.put(guildRoute, { body: commandJson });
  logger.info('[COMMANDS] ' + commandJson.length + ' aktuelle Slash-Commands ausschließlich für Guild ' + guildId + ' registriert.');
}

async function applyAnimatedAvatar() {
  if (!bool('BOT_AVATAR_ON_START', false)) return;
  const configuredPath = env('BOT_AVATAR_PATH', 'assets/logo.gif');
  const avatarPath = path.resolve(ROOT, configuredPath);
  try {
    const { readFile } = await import('node:fs/promises');
    const bytes = await readFile(avatarPath);
    const signature = bytes.subarray(0, 6).toString('ascii');
    if (!['GIF87a', 'GIF89a'].includes(signature)) throw new Error('Die Avatar-Datei ist keine gültige GIF-Datei.');
    if (bytes.length > 10 * 1024 * 1024) throw new Error('Die GIF-Datei ist größer als 10 MB.');
    await client.rest.patch(Routes.user(), { body: { avatar: `data:image/gif;base64,${bytes.toString('base64')}` } });
    logger.info('[AVATAR] Animiertes Bot-Logo wurde aktualisiert.');
  } catch (error) {
    logger.warn(`[AVATAR] Bot-Avatar konnte nicht aktualisiert werden: ${error.message}`);
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  logger.info(`[START] ${readyClient.user.tag} online | Node ${process.version}`);
  const statusTypes = { PLAYING: ActivityType.Playing, STREAMING: ActivityType.Streaming, LISTENING: ActivityType.Listening, WATCHING: ActivityType.Watching, COMPETING: ActivityType.Competing };
  readyClient.user.setPresence({ activities: [{ name: env('BOT_STATUS', 'Rheinland Netzwerk | /help'), type: statusTypes[env('BOT_ACTIVITY_TYPE', 'WATCHING').toUpperCase()] ?? ActivityType.Watching }], status: 'online' });
  try { ctx.applicationEmojis = await loadApplicationEmojis(readyClient, logger); }
  catch (error) { ctx.applicationEmojis = new Map(); logger.error('[APP-EMOJIS] Application-Emojis konnten nicht geladen werden: ' + error.message); }
  await applyAnimatedAvatar();
  try { await registerCommands(); }
  catch (error) { logger.error(`[COMMANDS] Registrierung fehlgeschlagen: ${error.stack ?? error.message}`); }
  await runModules('setup');
  logger.info('[START] Alle Module wurden initialisiert.');
  await sendLog(ctx, 'LOG_CHANNEL_ID', 'Bot gestartet', `Rheinland Netzwerk ist online.\nNode.js: ${process.version}\nGeladene Module: ${modules.length}\nSlash-Commands: ${commandJson.length}`);
});

function patchInteractionOutput(interaction) {
  for (const method of ['reply', 'followUp', 'editReply', 'update']) {
    const original = interaction[method];
    if (typeof original !== 'function' || original.__rheinlandV2) continue;
    const wrapped = function (payload, ...args) {
      return original.call(this, toComponentsV2Payload(payload), ...args);
    };
    Object.defineProperty(wrapped, '__rheinlandV2', { value: true });
    try { interaction[method] = wrapped; }
    catch (error) { logger.warn('[EMBEDS] Interaction-Ausgabe ' + method + ' konnte nicht zentral angepasst werden: ' + error.message); }
  }
}

client.on(Events.InteractionCreate, async (interaction) => {
  patchInteractionOutput(interaction);
  try {
    if (interaction.isChatInputCommand()) {
      const expectedApplicationId = env('COMMAND_APPLICATION_ID', '1570178253589577869');
      const allowedChannelId = env('COMMAND_CHANNEL_ID', '1576642690752454696');
      const configuredGuildId = env('GUILD_ID');
      if (client.application?.id !== expectedApplicationId || interaction.applicationId !== expectedApplicationId) {
        logger.warn('[COMMANDS] Interaktion mit nicht freigegebener Application-ID abgewiesen.');
        await interaction.reply({ content: 'Diese Anwendung ist auf Rheinland Netzwerk nicht freigegeben.', ephemeral: true }).catch(() => null);
        return;
      }
      if (!interaction.guildId || interaction.guildId !== configuredGuildId || interaction.channelId !== allowedChannelId) {
        await interaction.reply({ content: 'Befehle sind ausschließlich in <#' + allowedChannelId + '> auf diesem Server erlaubt.', ephemeral: true }).catch(() => null);
        return;
      }
      const module = commandMap.get(interaction.commandName);
      if (!module?.execute) { await interaction.reply({ content: 'Dieser Befehl ist derzeit nicht verfügbar.', ephemeral: true }); return; }
      await module.execute(interaction, ctx);
      return;
    }
    for (const module of modules) {
      if (typeof module.onInteraction !== 'function') continue;
      const handled = await module.onInteraction(interaction, ctx);
      if (handled) return;
    }
  } catch (error) {
    logger.error(`[INTERACTION] ${error.stack ?? error.message}`);
    await sendLog(ctx, 'LOG_CHANNEL_ID', 'Interaktionsfehler', error.stack ?? error.message);
    const payload = { content: 'Bei der Verarbeitung ist ein Fehler aufgetreten. Das Team wurde über den Fehler informiert.', ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => null);
    else await interaction.reply(payload).catch(() => null);
  }
});

const eventBindings = [
  [Events.GuildMemberAdd, 'onMemberAdd'],
  [Events.GuildMemberRemove, 'onMemberRemove'],
  [Events.GuildMemberUpdate, 'onMemberUpdate'],
  [Events.MessageCreate, 'onMessage'],
  [Events.MessageDelete, 'onMessageDelete'],
  [Events.MessageUpdate, 'onMessageUpdate'],
  [Events.ChannelCreate, 'onChannelCreate'],
  [Events.ChannelDelete, 'onChannelDelete'],
  [Events.RoleCreate, 'onRoleCreate'],
  [Events.RoleUpdate, 'onRoleUpdate'],
  [Events.RoleDelete, 'onRoleDelete'],
  [Events.GuildIntegrationsUpdate, 'onGuildIntegrationsUpdate'],
  [Events.GuildBanAdd, 'onGuildBanAdd'],
  [Events.GuildBanRemove, 'onGuildBanRemove'],
  [Events.VoiceStateUpdate, 'onVoiceStateUpdate'],
  [Events.InviteCreate, 'onInviteCreate'],
  [Events.InviteDelete, 'onInviteDelete'],
];
for (const [event, method] of eventBindings) client.on(event, (...args) => runModules(method, ...args));

client.on(Events.ShardDisconnect, (closeEvent, shardId) => {
  logger.warn(`[GATEWAY] Shard ${shardId} getrennt. Code: ${closeEvent?.code ?? 'unbekannt'} | Grund: ${closeEvent?.reason || 'nicht angegeben'}`);
  if (closeEvent?.code === 4008) {
    logger.warn('[GATEWAY] Discord hat den Gateway-Datenverkehr begrenzt. discord.js verwaltet die Wiederverbindung; den Hosting-Prozess nicht manuell in einer schnellen Schleife neu starten.');
  } else if (closeEvent?.code === 4004) {
    logger.error('[GATEWAY] Authentifizierung fehlgeschlagen. Den Bot-Token prüfen bzw. erneuern.');
  } else if (closeEvent?.code === 4013 || closeEvent?.code === 4014) {
    logger.error('[GATEWAY] Ungültige oder nicht freigeschaltete Intents. Im Developer Portal und in index.js abgleichen.');
  }
});
client.on(Events.ShardReconnecting, (shardId) => logger.warn(`[GATEWAY] Shard ${shardId} verbindet erneut.`));
client.on(Events.ShardResume, (shardId, replayedEvents) => logger.info(`[GATEWAY] Shard ${shardId} fortgesetzt; ${replayedEvents} Events nachgeholt.`));
client.on(Events.Warn, (warning) => logger.warn(warning));
client.on(Events.Error, (error) => {
  logger.error(`Discord-Client: ${error.stack ?? error.message}`);
  void sendLog(ctx, 'LOG_CHANNEL_ID', 'Discord-Client-Fehler', error.stack ?? error.message);
});
client.on(Events.ShardError, (error, shardId) => logger.error(`Shard ${shardId}: ${error.message}`));
process.on('unhandledRejection', (reason) => {
  logger.error(`Unhandled rejection: ${reason?.stack ?? reason}`);
  void sendLog(ctx, 'LOG_CHANNEL_ID', 'Unhandled Rejection', String(reason?.stack ?? reason));
});
process.on('uncaughtException', (error) => {
  logger.error(`Uncaught exception: ${error.stack ?? error.message}`);
  void sendLog(ctx, 'LOG_CHANNEL_ID', 'Uncaught Exception', error.stack ?? error.message);
});

async function shutdown(signal) {
  ctx.shuttingDown = true;
  logger.warn(`[SHUTDOWN] ${signal} empfangen.`);
  for (const timer of [ctx.shiftTimer, ctx.meetingTimer, ctx.teamListTimer, ctx.backupTimer, ctx.teamWarningTimer]) if (timer) clearInterval(timer);
  client.destroy();
  process.exit(0);
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

try {
  await waitForGatewaySessionStart();
  await client.login(token);
} catch (error) {
  logger.error(`Login fehlgeschlagen: ${error.stack ?? error.message}`);
  const rateLimited = error?.status === 429 || error?.code === 4008 || /rate.?limit|too many requests/i.test(error?.message ?? '');
  const rejectedToken = error?.status === 401 || /HTTP 401|TokenInvalid|token abgelehnt/i.test(error?.message ?? error?.name ?? '');
  const rejectedRequest = error?.status >= 400 && error?.status < 500;
  if (rateLimited || rejectedToken || rejectedRequest) {
    logger.error(rateLimited
      ? '[GATEWAY] Kein sofortiger Prozess-Neustart: Dadurch würden weitere Login-/IDENTIFY-Versuche ausgelöst. Prozess bleibt im Wartezustand. Prüfe das Discord-Sessionlimit und starte erst nach Freigabe erneut.'
      : rejectedToken
        ? '[GATEWAY] Discord hat den Token abgelehnt. Prozess bleibt ohne weitere Login-Versuche stehen. Token im Developer Portal erneuern und im Bot-Hosting aktualisieren.'
        : `[GATEWAY] Discord hat die Anfrage mit HTTP ${error.status} abgelehnt. Prozess bleibt ohne weitere Versuche stehen. Fehler prüfen, bevor der Bot neu gestartet wird.`);
    // Verhindert automatische Hosting-Restart-Loops und wiederholte ungültige Anfragen.
    while (true) await sleep(60 * 60 * 1000);
  } else {
    process.exitCode = 1;
  }
}
