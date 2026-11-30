import { ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder } from 'discord.js';
import { env, int, list, teamRankRoleIdsForGroup } from '../core/config.js';
import { sendLog } from '../core/brand.js';

const CLAIM_PREFIX = 'support-claim:';
const CASES = 'supportCases';
const WAITING_CHANNEL = () => env('VOICE_247_CHANNEL_ID');
const ALERT_CHANNEL = () => env('SUPPORT_PING_CHANNEL_ID');
const TEAM_ROLE = () => env('TEAM_UPDATE_PING_ROLE_ID');

function teamRoleIds() {
  return [...new Set([TEAM_ROLE(), ...teamRankRoleIdsForGroup('support'), ...list('SUPPORT_TEAM_ROLE_IDS'), ...list('SUPPORT_ROLE_ID')].filter(Boolean))];
}

function claimRow(userId, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(CLAIM_PREFIX + userId).setLabel('Support-Fall übernehmen').setStyle(ButtonStyle.Primary).setDisabled(disabled),
  );
}

async function alertChannel(ctx) {
  const channel = await ctx.client.channels.fetch(ALERT_CHANNEL()).catch(() => null);
  return channel?.isTextBased() ? channel : null;
}

async function notify(ctx, record, reopened = false) {
  const channel = await alertChannel(ctx);
  if (!channel) {
    ctx.logger.warn('[SUPPORT] SUPPORT_PING_CHANNEL_ID ist kein erreichbarer Textkanal.');
    return null;
  }
  const roleIds = teamRoleIds();
  const mention = roleIds.map((id) => '<@&' + id + '>').join(' ');
  const content = (mention ? mention + '\n' : '') +
    (reopened ? '🔁 **Support-Fall wieder geöffnet**\n' : '🆘 **Neuer Support-Fall**\n') +
    'Nutzer: <@' + record.userId + '>\nWarteraum: <#' + WAITING_CHANNEL() + '>\n' +
    (record.issue ? 'Anliegen: ' + record.issue + '\n' : '') +
    (record.claimedBy ? 'Übernommen von: <@' + record.claimedBy + '>\n' : '') +
    'Status: ' + (record.status === 'active' ? 'Support läuft' : 'Wartet auf Übernahme');
  return channel.send({
    content,
    components: record.status === 'open' ? [claimRow(record.userId)] : [],
    allowedMentions: { roles: roleIds, users: [record.userId, ...(record.claimedBy ? [record.claimedBy] : [])] },
  });
}

async function reopen(ctx, record, reason) {
  const next = { ...record, status: 'open', claimedBy: null, claimedAt: null, supportChannelId: null, alertMessageId: null, updatedAt: Date.now() };
  await ctx.db.set(CASES, record.userId, next);
  ctx.logger.info('[SUPPORT] Fall ' + record.userId + ' wieder geöffnet: ' + reason);
  await notify(ctx, next, true);
}

async function evaluateClaim(ctx, record) {
  if (record.status !== 'claimed' || !record.claimedAt) return;
  const guild = ctx.client.guilds.cache.get(env('GUILD_ID'));
  if (!guild) return;
  const user = guild.voiceStates.cache.get(record.userId);
  const helper = guild.voiceStates.cache.get(record.claimedBy);
  const waitId = WAITING_CHANNEL();
  const deadline = record.claimedAt + 5 * 60 * 1000;

  if (user?.channelId && helper?.channelId && user.channelId === helper.channelId && user.channelId !== waitId) {
    const next = { ...record, status: 'active', supportChannelId: user.channelId, updatedAt: Date.now() };
    await ctx.db.set(CASES, record.userId, next);
    ctx.logger.info('[SUPPORT] Fall ' + record.userId + ' wird in ' + user.channelId + ' betreut.');
    return;
  }
  if (Date.now() >= deadline) await reopen(ctx, record, '5-Minuten-Frist abgelaufen');
}

export default {
  name: 'support-ping',
  commands: [new SlashCommandBuilder().setName('support').setDescription('Fordert das Support-Team an').addStringOption((o) => o.setName('anliegen').setDescription('Kurze Beschreibung').setRequired(true).setMaxLength(500)).toJSON()],

  async setup(ctx) {
    // Nach einem Neustart offene Fälle bleiben erhalten; abgelaufene Übernahmen werden freigegeben.
    for (const [, record] of ctx.db.all(CASES)) {
      if (record.status === 'claimed') await evaluateClaim(ctx, record);
    }
    if (ctx.supportCaseTimer) clearInterval(ctx.supportCaseTimer);
    ctx.supportCaseTimer = setInterval(async () => {
      for (const [, record] of ctx.db.all(CASES)) {
        try { await evaluateClaim(ctx, record); }
        catch (error) { ctx.logger.warn('[SUPPORT] Fallprüfung fehlgeschlagen: ' + error.message); }
      }
    }, 10000);
  },

  async onVoiceStateUpdate(oldState, newState, ctx) {
    const waitingId = WAITING_CHANNEL();
    if (!waitingId || newState.member?.user.bot) return;
    if (newState.channelId === waitingId && oldState.channelId !== waitingId) {
      const existing = ctx.db.get(CASES, newState.id);
      if (existing && ['open', 'claimed', 'active'].includes(existing.status)) return;
      const record = { userId: newState.id, status: 'open', issue: '', createdAt: Date.now(), claimedBy: null, claimedAt: null, supportChannelId: null, alertMessageId: null };
      await ctx.db.set(CASES, record.userId, record);
      const message = await notify(ctx, record);
      if (message) await ctx.db.set(CASES, record.userId, { ...record, alertMessageId: message.id });
    }
    for (const [, record] of ctx.db.all(CASES)) {
      if (record.status === 'claimed') await evaluateClaim(ctx, record);
    }
  },

  async onInteraction(i, ctx) {
    if (!i.isButton() || !i.customId.startsWith(CLAIM_PREFIX)) return false;
    const userId = i.customId.slice(CLAIM_PREFIX.length);
    const record = ctx.db.get(CASES, userId);
    if (!record || record.status !== 'open') {
      await i.reply({ content: 'Dieser Support-Fall ist nicht mehr verfügbar.', ephemeral: true });
      return true;
    }
    const member = i.member;
    const eligible = teamRoleIds().some((roleId) => member?.roles?.cache?.has(roleId));
    if (!eligible) {
      await i.reply({ content: 'Nur das Support-Team kann diesen Fall übernehmen.', ephemeral: true });
      return true;
    }
    const next = { ...record, status: 'claimed', claimedBy: i.user.id, claimedAt: Date.now(), updatedAt: Date.now() };
    await ctx.db.set(CASES, userId, next);
    await i.reply({ content: 'Du hast den Support-Fall übernommen. Du hast 5 Minuten, um mit dem Nutzer in einem Support-Sprachraum zu sein.', ephemeral: true });
    const channel = await alertChannel(ctx);
    if (channel && record.alertMessageId) {
      const message = await channel.messages.fetch(record.alertMessageId).catch(() => null);
      if (message) await message.edit({ content: message.content + '\nÜbernommen von: <@' + i.user.id + '> · Frist: 5 Minuten', components: [claimRow(userId, true)], allowedMentions: { parse: [] } }).catch(() => null);
    }
    await evaluateClaim(ctx, next);
    return true;
  },

  async execute(i, ctx) {
    const roleIds = teamRoleIds();
    const channel = await alertChannel(ctx);
    if (!roleIds.length || !channel) {
      await i.reply({ content: 'Support ist nicht vollständig konfiguriert. Prüfe SUPPORT_PING_CHANNEL_ID und die Teamrollen.', ephemeral: true });
      return;
    }
    const last = ctx.db.get('supportCooldown', i.user.id, 0);
    if (Date.now() - last < int('SUPPORT_COOLDOWN_SECONDS', 300, 30, 3600) * 1000) {
      await i.reply({ content: 'Bitte warte noch, bevor du erneut den Support pingst.', ephemeral: true });
      return;
    }
    const issue = i.options.getString('anliegen');
    const record = { userId: i.user.id, status: 'open', issue, createdAt: Date.now(), claimedBy: null, claimedAt: null, supportChannelId: null, alertMessageId: null };
    await ctx.db.set(CASES, i.user.id, record);
    const message = await notify(ctx, record);
    if (!message) {
      await ctx.db.delete(CASES, i.user.id);
      await i.reply({ content: 'Der Support-Kanal ist nicht erreichbar.', ephemeral: true });
      return;
    }
    await ctx.db.set(CASES, i.user.id, { ...record, alertMessageId: message.id });
    await ctx.db.set('supportCooldown', i.user.id, Date.now());
    await i.reply({ content: 'Das Support-Team wurde benachrichtigt.', ephemeral: true });
    await sendLog(ctx, 'SERVER_LOG_CHANNEL_ID', 'Support-Ping', i.user + ' hat Support angefordert. Anliegen: ' + issue);
  },
};
