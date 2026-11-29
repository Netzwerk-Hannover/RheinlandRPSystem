import { readFile } from 'node:fs/promises';
import { env } from '../core/config.js';
import { brandedEmbed, toComponentsV2Payload } from '../core/brand.js';

export default {
  name: 'welcome-leave',
  async onMemberAdd(member, ctx) {
    const channelId = env('WELCOME_CHANNEL_ID');
    if (!channelId) return;
    const channel = await ctx.client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) return;

    // Channel IDs come from .env so the welcome text always points to the
    // channels configured for the current Rheinland Netzwerk server.
    const verifyChannelId = env('VERIFY_CHANNEL_ID', '1572615492668104910');
    const rulesChannelId = env('RULES_DISCORD_CHANNEL_ID', '1572615493171281962');
    const introChannelId = env('INTRO_CHANNEL_ID', '1572615493171281967');

    const description = [
      'Hey {user}, schön, dass du zu uns gefunden hast!',
      '',
      'Wir sind Rheinland Netzwerk, ein deutscher Mid-Hardcore-Roleplay-Server auf Roblox (Notruf Hamburg).',
      '',
      '## So startest du bei uns',
      '**1. Verifiziere dich**',
      'Gehe zuerst in den Verifizierungskanal und schließe die Verifizierung ab: <#' + verifyChannelId + '>',
      '',
      '**2. Lies das Discord-Regelwerk**',
      'Bitte lies dir unsere Regeln aufmerksam durch, damit du weißt, worauf es bei uns ankommt: <#' + rulesChannelId + '>',
      '',
      '**3. Lerne die Community kennen**',
      'Schau dich in Ruhe um und stelle dich gerne vor: <#' + introChannelId + '>',
      '',
      'Wir wünschen dir viel Spaß bei Rheinland Netzwerk und eine tolle Roleplay-Zeit!',
      '',
      'Dein **Rheinland Netzwerk Support-Team**',
    ].join('\n')
      .replaceAll('{user}', `<@${member.id}>`)
      .replaceAll('{username}', member.user.username);

    const embed = brandedEmbed('Herzlich willkommen auf Rheinland Netzwerk', description, {
      thumbnail: member.user.displayAvatarURL({ size: 256 }),
    });
    let files = [];
    try {
      const banner = await readFile(new URL('../../assets/Willkommen.png', import.meta.url));
      embed.setImage('attachment://Willkommen.png');
      files = [{ attachment: banner, name: 'Willkommen.png' }];
    } catch {
      ctx.logger.warn('[WELCOME] assets/Willkommen.png fehlt. Willkommensnachricht wird ohne Hauptbild gesendet.');
    }

    await channel.send(toComponentsV2Payload({
      content: `<@${member.id}>`,
      embeds: [embed],
      files,
      allowedMentions: { users: [member.id] },
    }));
  },

  async onMemberRemove(member, ctx) {
    const channelId = env('LEAVE_CHANNEL_ID');
    if (!channelId) return;
    const channel = await ctx.client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) return;

    const username = member.user?.username ?? member.displayName ?? 'Ein Mitglied';
    const description = [
      '**{username}** hat Rheinland Netzwerk verlassen.',
      '',
      'Wir bedanken uns für die gemeinsame Zeit, die Gespräche und die vielen gemeinsamen Roleplay-Momente.',
      '',
      'Schade, dass du gehst. Wir wünschen dir für deinen weiteren Weg alles Gute und hoffen, dass du vielleicht irgendwann wieder bei uns vorbeischaust.',
      '',
      '**Du bist bei Rheinland Netzwerk jederzeit wieder willkommen.**',
      '',
      '-# Discord-ID: ' + member.id,
    ].join('\n').replaceAll('{username}', username);

    const embed = brandedEmbed('Mitglied hat Rheinland Netzwerk verlassen', description, {
      thumbnail: member.user?.displayAvatarURL?.({ size: 256 }),
    });
    let files = [];
    try {
      const banner = await readFile(new URL('../../assets/Verlassen.png', import.meta.url));
      embed.setImage('attachment://Verlassen.png');
      files = [{ attachment: banner, name: 'Verlassen.png' }];
    } catch {
      ctx.logger.warn('[WELCOME] assets/Verlassen.png fehlt. Austrittsnachricht wird ohne Hauptbild gesendet.');
    }

    await channel.send(toComponentsV2Payload({
      content: `<@${member.id}>`,
      embeds: [embed],
      files,
      allowedMentions: { users: [member.id] },
    }));
  },
};
