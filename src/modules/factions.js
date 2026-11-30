import { ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder } from 'discord.js';
import { env, list } from '../core/config.js';
import { attachAsset, brandedEmbed, sendLog, sendPanel } from '../core/brand.js';
import { requireFactionManagement } from '../core/permissions.js';

const factionCommand = new SlashCommandBuilder().setName('fraktion').setDescription('Verwaltet die Fraktionen')
  .addSubcommand((s) => s.setName('erstellen').setDescription('Fraktion erstellen').addStringOption((o) => o.setName('name').setDescription('Name').setRequired(true)).addUserOption((o) => o.setName('leitung').setDescription('Fraktionsleitung').setRequired(true)).addRoleOption((o) => o.setName('rolle').setDescription('Discord-Rolle der Fraktion').setRequired(false)))
  .addSubcommand((s) => s.setName('loeschen').setDescription('Fraktion löschen').addStringOption((o) => o.setName('name').setDescription('Fraktionsname').setRequired(true)))
  .addSubcommand((s) => s.setName('hinzufuegen').setDescription('Mitglied hinzufügen').addStringOption((o) => o.setName('name').setDescription('Fraktionsname').setRequired(true)).addUserOption((o) => o.setName('mitglied').setDescription('Mitglied').setRequired(true)))
  .addSubcommand((s) => s.setName('entfernen').setDescription('Mitglied entfernen').addStringOption((o) => o.setName('name').setDescription('Fraktionsname').setRequired(true)).addUserOption((o) => o.setName('mitglied').setDescription('Mitglied').setRequired(true)))
  .addSubcommand((s) => s.setName('liste').setDescription('Alle Fraktionen anzeigen')).toJSON();

const applyButton = () => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('application:fraction').setLabel('Fraktion beantragen').setStyle(ButtonStyle.Primary),
);
async function buildFactionEmbed(ctx) {
  const factions = ctx.db.all('factions');
  const fields = factions.slice(0, 25).map(([name, value]) => ({
    name,
    value: `Leitung: ${value.leaderId ? `<@${value.leaderId}>` : 'Nicht festgelegt'}\nRolle: ${value.roleId ? `<@&${value.roleId}>` : 'Nicht festgelegt'}\nMitglieder: ${value.members?.length ?? 0}\n${(value.members ?? []).slice(0, 12).map((id) => `<@${id}>`).join(', ') || 'Keine Mitglieder'}`,
  }));
  return brandedEmbed('Rheinland Netzwerk • Fraktionsliste', 'Übersicht der registrierten Fraktionen.', { fields });
}
async function refreshFactionPanel(ctx) {
  await sendPanel(ctx, 'fraction-list', 'FRACTION_LIST_CHANNEL_ID', { embeds: [await buildFactionEmbed(ctx)] });
}

export default {
  name: 'fraktionssystem',
  commands: [
    factionCommand,
    new SlashCommandBuilder().setName('frakliste').setDescription('Zeigt die aktuelle Fraktionsliste').toJSON(),
    new SlashCommandBuilder().setName('fraknews').setDescription('Veröffentlicht Fraktions-News').addStringOption((o) => o.setName('titel').setDescription('Überschrift').setRequired(true).setMaxLength(100)).addStringOption((o) => o.setName('text').setDescription('Nachricht').setRequired(true).setMaxLength(1800)).toJSON(),
    new SlashCommandBuilder().setName('fraktion-beantragen').setDescription('Stellt eine Fraktionsbewerbung per Formular').toJSON(),
  ],
  async setup(ctx) {
    await refreshFactionPanel(ctx);
    await sendPanel(ctx, 'fraction-news-info', 'FRACTION_NEWS_CHANNEL_ID', {
      embeds: [brandedEmbed('Rheinland Netzwerk • Fraktions-News', 'Hier veröffentlicht die Projektleitung offizielle Neuigkeiten und Informationen zu den Fraktionen.')],
    });
    await sendPanel(ctx, 'fraction-apply-info', 'FRACTION_APPLICATION_PANEL_CHANNEL_ID', {
      embeds: [brandedEmbed('Rheinland Netzwerk • Fraktion beantragen', 'Über den Button startest du die Beantragung deiner eigenen Fraktion. Der Fragebogen wird dir per Direktnachricht gestellt.')],
      components: [applyButton()],
    });
  },
  async execute(i, ctx) {
    if (i.commandName === 'fraktion-beantragen') {
      if (ctx.db.get('fractionFlows', i.user.id)) { await i.reply({ content: 'Du hast bereits eine laufende Fraktionsbeantragung per DM. Beantworte zuerst die offenen Fragen.', ephemeral: true }); return; }
      try {
        await i.user.send(await attachAsset({ embeds: [brandedEmbed('Fraktion beantragen', 'Ich stelle dir nacheinander fünf Fragen. Antworte bitte jeweils direkt auf diese DM.\n\n**1/5:** Wie soll deine Fraktion heißen?')] }, 'Fraktionsbewerbung'));
        await ctx.db.set('fractionFlows', i.user.id, { step: 0, answers: [], startedAt: Date.now() });
        await i.reply({ content: 'Ich habe dir eine DM mit dem Fraktions-Fragebogen geschickt.', ephemeral: true });
      } catch { await i.reply({ content: 'Ich konnte dir keine DM senden. Aktiviere Direktnachrichten vom Server und starte erneut.', ephemeral: true }); }
      return;
    }
    if (i.commandName === 'frakliste' || (i.commandName === 'fraktion' && i.options.getSubcommand() === 'liste')) {
      await i.reply(await attachAsset({ embeds: [await buildFactionEmbed(ctx)], ephemeral: i.commandName === 'fraktion' }, 'Fraktionen')); return;
    }
    if (i.commandName === 'fraknews') {
      if (!await requireFactionManagement(i)) return;
      const channelId = env('FRACTION_NEWS_CHANNEL_ID');
      const channel = channelId ? await ctx.client.channels.fetch(channelId).catch(() => null) : null;
      if (!channel?.isTextBased()) { await i.reply({ content: 'FRACTION_NEWS_CHANNEL_ID ist nicht eingerichtet.', ephemeral: true }); return; }
      const roleId = env('FRACTION_NEWS_ROLE_ID'); const title = i.options.getString('titel'); const text = i.options.getString('text');
      const newsEmbed = brandedEmbed(title, text, { emojiKey: 'web' });
      await channel.send(await attachAsset({ content: roleId ? `<@&${roleId}>` : undefined, embeds: [newsEmbed], allowedMentions: { roles: roleId ? [roleId] : [] } }, 'Fraktionsnews'));
      await i.reply({ content: 'Fraktions-News wurden veröffentlicht.', ephemeral: true }); return;
    }
    if (!await requireFactionManagement(i)) return;
    const sub = i.options.getSubcommand(); const name = i.options.getString('name');
    if (sub === 'erstellen') {
      const leader = i.options.getUser('leitung');
      const duplicateFaction = ctx.db.all('factions').find(([existingName]) => existingName.toLocaleLowerCase('de') === name.toLocaleLowerCase('de'));
      if (duplicateFaction) { await i.reply({ content: 'Eine Fraktion mit diesem Namen existiert bereits.', ephemeral: true }); return; }
      const role = i.options.getRole('rolle');
      const allowedRoleIds = list('FRACTION_ROLE_IDS');
      if (role && ((allowedRoleIds.length && !allowedRoleIds.includes(role.id)) || role.managed || role.position >= i.guild.members.me.roles.highest.position)) { await i.reply({ content: 'Diese Rolle ist nicht freigegeben oder liegt über der Bot-Rolle.', ephemeral: true }); return; }
      const leaderMember = await i.guild.members.fetch(leader.id).catch(() => null);
      if (!leaderMember) { await i.reply({ content: 'Die ausgewählte Fraktionsleitung ist nicht mehr auf dem Server.', ephemeral: true }); return; }
      if (!leaderMember.manageable) { await i.reply({ content: 'Die Fraktionsleitung kann wegen der Discord-Rollenhierarchie nicht verwaltet werden.', ephemeral: true }); return; }
      const addedLeaderRole = Boolean(role && !leaderMember.roles.cache.has(role.id));
      try {
        if (addedLeaderRole) await leaderMember.roles.add(role, 'Rheinland Netzwerk: Fraktionsleitung zugewiesen');
        await ctx.db.set('factions', name, { name, leaderId: leader.id, roleId: role?.id ?? null, members: [leader.id], createdAt: Date.now() });
      } catch (error) {
        if (addedLeaderRole && leaderMember.roles.cache.has(role.id)) await leaderMember.roles.remove(role, 'Rollback nach fehlgeschlagener Fraktionserstellung').catch(() => null);
        await i.reply({ content: 'Die Fraktion konnte nicht sicher erstellt werden. Details: ' + error.message, ephemeral: true });
        return;
      }
      await i.reply({ content: 'Fraktion **' + name + '** wurde erstellt. Leitung: ' + leader + (role ? '\\nRolle: ' + role.name : '') + '.', ephemeral: true });
    } else if (sub === 'loeschen') {
      const existing = ctx.db.get('factions', name);
      if (!existing) { await i.reply({ content: 'Fraktion nicht gefunden.', ephemeral: true }); return; }
      if (existing.roleId) {
        const factionRole = await i.guild.roles.fetch(existing.roleId).catch(() => null);
        if (factionRole && !factionRole.editable) { await i.reply({ content: 'Die Fraktionsrolle kann wegen der Discord-Rollenhierarchie nicht entfernt werden.', ephemeral: true }); return; }
        try {
          for (const id of existing.members ?? []) {
            const member = await i.guild.members.fetch(id).catch(() => null);
            if (member?.roles.cache.has(existing.roleId)) {
              if (!member.manageable) throw new Error('Mitglied ' + id + ' kann nicht verwaltet werden.');
              await member.roles.remove(existing.roleId, 'Rheinland Netzwerk: Fraktion gelöscht');
            }
          }
        } catch (error) {
          await i.reply({ content: 'Die Fraktion bleibt gespeichert, weil nicht alle Rollen sicher entfernt werden konnten. Korrigiere die Berechtigungen und versuche es erneut. Details: ' + error.message, ephemeral: true });
          return;
        }
      }
      await ctx.db.delete('factions', name);
      await i.reply({ content: 'Fraktion **' + name + '** wurde gelöscht.', ephemeral: true });
    } else {
      const entry = ctx.db.get('factions', name);
      if (!entry) { await i.reply({ content: 'Fraktion nicht gefunden.', ephemeral: true }); return; }
      const member = i.options.getUser('mitglied');
      const guildMember = await i.guild.members.fetch(member.id).catch(() => null);
      if (!guildMember) { await i.reply({ content: 'Das ausgewählte Mitglied ist nicht mehr auf dem Server.', ephemeral: true }); return; }
      if (!guildMember.manageable) { await i.reply({ content: 'Das Mitglied kann wegen der Discord-Rollenhierarchie nicht verwaltet werden.', ephemeral: true }); return; }
      const isAdding = sub === 'hinzufuegen';
      if (entry.roleId) {
        const factionRole = await i.guild.roles.fetch(entry.roleId).catch(() => null);
        if (!factionRole || !factionRole.editable) { await i.reply({ content: 'Die konfigurierte Fraktionsrolle existiert nicht mehr oder kann nicht verwaltet werden.', ephemeral: true }); return; }
        try {
          if (isAdding && !guildMember.roles.cache.has(entry.roleId)) await guildMember.roles.add(factionRole, 'Rheinland Netzwerk: Fraktionsbeitritt');
          if (!isAdding && guildMember.roles.cache.has(entry.roleId)) await guildMember.roles.remove(factionRole, 'Rheinland Netzwerk: Fraktionsaustritt');
        } catch (error) {
          await i.reply({ content: 'Die Discord-Rolle konnte nicht geändert werden. Die Fraktionsliste wurde nicht aktualisiert. Details: ' + error.message, ephemeral: true });
          return;
        }
      }
      if (isAdding) entry.members = [...new Set([...(entry.members ?? []), member.id])];
      else {
        entry.members = (entry.members ?? []).filter((id) => id !== member.id);
        if (entry.leaderId === member.id) entry.leaderId = entry.members[0] ?? null;
      }
      await ctx.db.set('factions', name, entry);
      await i.reply({ content: member + ' wurde ' + (isAdding ? 'zu' : 'aus') + ' **' + name + '** ' + (isAdding ? 'hinzugefügt' : 'entfernt') + '.', ephemeral: true });
    }
    await refreshFactionPanel(ctx);
    await sendLog(ctx, 'TEAM_LOG_CHANNEL_ID', 'Fraktionsverwaltung', `Aktion: ${sub}\nFraktion: ${name}\nVon: ${i.user}`);
  },
  async onMessage(message, ctx) {
    if (message.guild || message.author.bot) return;
    const flow = ctx.db.get('fractionFlows', message.author.id);
    if (!flow) return;
    const answer = [message.content?.trim(), ...message.attachments.map((file) => file.url)].filter(Boolean).join('\n').slice(0, 1500);
    if (!answer) { await message.reply(await attachAsset({ embeds: [brandedEmbed('Antwort fehlt', 'Bitte sende eine Textantwort oder einen Anhang, damit der Fragebogen fortgesetzt werden kann.')] }, 'Fraktionsbewerbung')); return; }
    flow.answers.push(answer);
    flow.step += 1;
    const questions = [
      'Wie soll deine Fraktion heißen?',
      'Wer soll die Fraktionsleitung übernehmen? Nenne Discord- und Ingame-Namen.',
      'Beschreibe das Konzept, die Aufgaben und das Ziel deiner Fraktion.',
      'Wie viele Mitglieder planst du und wer gehört bereits dazu?',
      'Wie oft seid ihr aktiv und warum sollte die Fraktion aufgenommen werden?',
    ];
    if (flow.step < questions.length) {
      await ctx.db.set('fractionFlows', message.author.id, flow);
      await message.reply(await attachAsset({ embeds: [brandedEmbed('Fraktionsantrag • Schritt ' + (flow.step + 1) + '/' + questions.length, questions[flow.step])] }, 'Fraktionsbewerbung'));
      return;
    }
    const payload = { userId: message.author.id, name: flow.answers[0], leader: flow.answers[1], concept: flow.answers[2], members: flow.answers[3], activity: flow.answers[4], createdAt: Date.now(), status: 'open' };
    const key = `${message.author.id}-${Date.now()}`;
    const application = { type: 'fraction', userId: message.author.id, age: 'Nicht angegeben', name: payload.name, experience: payload.concept, motivation: `Fraktionsleitung: ${payload.leader}\nMitglieder: ${payload.members}\nAktivität: ${payload.activity}`, createdAt: payload.createdAt, status: 'open' };
    await ctx.db.set('fractionApplications', key, payload);
    await ctx.db.set('applications', key, application);
    await ctx.db.delete('fractionFlows', message.author.id);
    const channelKey = env('FRACTION_APPLICATION_LOG_CHANNEL_ID') ? 'FRACTION_APPLICATION_LOG_CHANNEL_ID' : 'APPLICATION_LOG_CHANNEL_ID';
    const channelId = env(channelKey);
    const channel = channelId ? await ctx.client.channels.fetch(channelId).catch(() => null) : null;
    if (channel?.isTextBased()) {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`application:decision:${key}:approve`).setLabel('Annehmen').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`application:decision:${key}:reject`).setLabel('Ablehnen').setStyle(ButtonStyle.Danger),
      );
      const applicationEmbed = brandedEmbed('Neue Fraktionsbeantragung', `Antragsteller: <@${message.author.id}>\nFraktion: ${payload.name}\nLeitung: ${payload.leader}\nKonzept: ${payload.concept}\nMitglieder: ${payload.members}\nAktivität: ${payload.activity}`);
      await channel.send(await attachAsset({ embeds: [applicationEmbed], components: [row], allowedMentions: { parse: [] } }, 'Fraktionsbewerbung'));
    }
    await message.reply(await attachAsset({ embeds: [brandedEmbed('Fraktionsantrag übermittelt', 'Dein Fraktionsantrag wurde vollständig übermittelt. Die Projektleitung erhält ihn im Bewerbungs-Log und meldet sich per Direktnachricht bei dir.')] }, 'Fraktionsbewerbung'));
  },
};
