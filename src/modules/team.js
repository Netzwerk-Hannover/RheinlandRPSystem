import { int, env, teamHierarchyEntries } from '../core/config.js';
import { brandedEmbed, sendPanel } from '../core/brand.js';

async function buildTeamEmbed(guild) {
  const hierarchy = teamHierarchyEntries();
  if (!hierarchy.length) {
    return brandedEmbed('Rheinland Netzwerk • Teamliste', 'Trage die Discord-Rollen-IDs der Teamränge in der .env ein (TEAM_ROLE_*_ID).');
  }

  // member-nametags lädt den vollständigen Bestand einmalig per REST-Pagination.
  // Die periodische Teamliste liest danach nur noch den aktuellen Gateway-Cache.
  const members = guild.members.cache;
  const buckets = new Map(hierarchy.map(({ roleId }) => [roleId, []]));

  for (const member of members.values()) {
    // Jedes Mitglied erscheint nur unter seinem höchsten Teamrang.
    const highest = hierarchy.find(({ roleId }) => member.roles.cache.has(roleId));
    if (highest) buckets.get(highest.roleId).push(member);
  }

  const fields = hierarchy.map(({ roleId, label }) => {
    const names = buckets.get(roleId)
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'de'))
      .map((member) => `• ${member}`)
      .join('\n');
    const value = names || 'Derzeit niemand eingetragen.';
    return { name: label, value: value.length > 1024 ? `${value.slice(0, 1000)}\n… weitere Mitglieder` : value, inline: false };
  });

  return brandedEmbed(
    'Rheinland Netzwerk • Teamliste',
    `Aktuelle Teamübersicht\n${env('TEAM_MEETING_TEXT', 'Teambesprechung jeden Freitag um 18:00 Uhr.')}`,
    { fields },
  );
}

async function refreshPanel(ctx) {
  const channelId = env('TEAMLIST_CHANNEL_ID');
  if (!channelId) return;
  const channel = await ctx.client.channels.fetch(channelId).catch(() => null);
  if (!channel?.guild || !channel.isTextBased()) return;
  const embed = await buildTeamEmbed(channel.guild);

  // components: [] entfernt auch alte Buttons aus einer bereits existierenden Panel-Nachricht.
  await sendPanel(ctx, 'teamlist', 'TEAMLIST_CHANNEL_ID', {
    embeds: [embed],
    components: [],
  });
}

export default {
  name: 'teamliste',
  async setup(ctx) {
    await refreshPanel(ctx);
    if (ctx.teamListTimer) clearInterval(ctx.teamListTimer);
    const intervalMinutes = int('TEAMLIST_REFRESH_MINUTES', 10, 1, 1440);
    ctx.teamListTimer = setInterval(async () => {
      try {
        await refreshPanel(ctx);
        ctx.logger.info(`[TEAMLIST] Automatisch aktualisiert (Intervall: ${intervalMinutes} Minuten).`);
      } catch (error) {
        ctx.logger.error(`[TEAMLIST] Automatische Aktualisierung fehlgeschlagen: ${error.stack ?? error.message}`);
      }
    }, intervalMinutes * 60 * 1000);
  },
};
