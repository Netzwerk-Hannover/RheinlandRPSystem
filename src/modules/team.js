import { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { env, teamHierarchyEntries, teamRoleIds } from '../core/config.js';
import { attachAsset, brandedEmbed, sendPanel } from '../core/brand.js';

async function buildTeamEmbed(guild) {
  const hierarchy = teamHierarchyEntries();
  if (!hierarchy.length) {
    return brandedEmbed('Rheinland Netzwerk • Teamliste', 'Trage die Discord-Rollen-IDs der Teamränge in der .env ein (TEAM_ROLE_*_ID).');
  }

  const members = await guild.members.fetch();
  const buckets = new Map(hierarchy.map(({ roleId }) => [roleId, []]));

  for (const member of members.values()) {
    // Eine Person wird ausschließlich unter ihrem höchsten Teamrang aufgeführt.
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
  await sendPanel(ctx, 'teamlist', 'TEAMLIST_CHANNEL_ID', {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('teamlist:refresh').setLabel('Teamliste aktualisieren').setStyle(ButtonStyle.Primary))],
  });
}

export default {
  name: 'teamliste',
  commands: [new SlashCommandBuilder().setName('teamliste').setDescription('Zeigt die aktuelle Rheinland-Netzwerk-Teamliste').toJSON()],
  async setup(ctx) { await refreshPanel(ctx); },
  async onInteraction(i, ctx) {
    if (!i.isButton() || i.customId !== 'teamlist:refresh') return false;
    await i.deferReply({ ephemeral: true });
    const embed = await buildTeamEmbed(i.guild);
    await i.editReply(await attachAsset({ embeds: [embed] }, 'Teamliste'));
    await refreshPanel(ctx);
    return true;
  },
  async onMemberUpdate(oldMember, newMember, ctx) {
    const roleIds = teamRoleIds();
    const changed = roleIds.some((id) => oldMember.roles.cache.has(id) !== newMember.roles.cache.has(id));
    if (changed) await refreshPanel(ctx);
  },
  async execute(i) {
    await i.deferReply({ ephemeral: true });
    await i.editReply(await attachAsset({ embeds: [await buildTeamEmbed(i.guild)] }, 'Teamliste'));
  },
};
