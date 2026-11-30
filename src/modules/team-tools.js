import { SlashCommandBuilder } from 'discord.js';
import { isTeam, isTeamManagement } from '../core/permissions.js';
import { attachAsset, brandedEmbed } from '../core/brand.js';

function reply(interaction, title, description, ephemeral = true) {
  return interaction.reply({ embeds: [brandedEmbed(title, description)], ephemeral });
}

function parseCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

function dateKey(date) {
  return date.toISOString().slice(0, 10);
}

function todayDateKey() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}

function buildTaskCommand() {
  return new SlashCommandBuilder().setName('teamaufgabe').setDescription('Verwaltet gemeinsame Team-Aufgaben')
    .addSubcommand((s) => s.setName('erstellen').setDescription('Erstellt eine Team-Aufgabe')
      .addStringOption((o) => o.setName('titel').setDescription('Kurzer Aufgabentitel').setRequired(true).setMaxLength(100))
      .addStringOption((o) => o.setName('beschreibung').setDescription('Was soll erledigt werden?').setRequired(true).setMaxLength(900))
      .addUserOption((o) => o.setName('person').setDescription('Optional zuständiges Teammitglied').setRequired(false)))
    .addSubcommand((s) => s.setName('liste').setDescription('Zeigt offene Team-Aufgaben'))
    .addSubcommand((s) => s.setName('erledigen').setDescription('Markiert eine Aufgabe als erledigt')
      .addStringOption((o) => o.setName('id').setDescription('Aufgaben-ID').setRequired(true).setMaxLength(20)))
    .addSubcommand((s) => s.setName('abbrechen').setDescription('Bricht eine Team-Aufgabe ab')
      .addStringOption((o) => o.setName('id').setDescription('Aufgaben-ID').setRequired(true).setMaxLength(20)))
    .toJSON();
}

function buildAbsenceCommand() {
  return new SlashCommandBuilder().setName('teamabwesenheit').setDescription('Verwaltet Team-Abwesenheiten')
    .addSubcommand((s) => s.setName('eintragen').setDescription('Trägt deine Abwesenheit ein')
      .addStringOption((o) => o.setName('von').setDescription('Startdatum im Format JJJJ-MM-TT').setRequired(true).setMaxLength(10))
      .addStringOption((o) => o.setName('bis').setDescription('Enddatum im Format JJJJ-MM-TT').setRequired(true).setMaxLength(10))
      .addStringOption((o) => o.setName('grund').setDescription('Optionaler Hinweis').setRequired(false).setMaxLength(300)))
    .addSubcommand((s) => s.setName('anzeigen').setDescription('Zeigt deine oder eine Team-Abwesenheit')
      .addUserOption((o) => o.setName('person').setDescription('Teammitglied (nur Management)').setRequired(false)))
    .addSubcommand((s) => s.setName('beenden').setDescription('Beendet eine Abwesenheit')
      .addUserOption((o) => o.setName('person').setDescription('Andere Person (nur Management)').setRequired(false)))
    .toJSON();
}

function openTasks(ctx) {
  return ctx.db.all('teamTasks')
    .map(([id, task]) => ({ id, ...task }))
    .filter((task) => task.status === 'open')
    .sort((a, b) => a.createdAt - b.createdAt);
}

function taskDescription(task) {
  const assigned = task.assignedTo ? '<@' + task.assignedTo + '>' : 'Noch nicht zugewiesen';
  return '**' + task.title + '**\n' + task.description + '\nZuständig: ' + assigned
    + '\nErstellt von: <@' + task.createdBy + '>\nID: ' + task.id;
}

export default {
  name: 'team-aufgaben-und-abwesenheiten',
  commands: [buildTaskCommand(), buildAbsenceCommand()],
  async execute(interaction, ctx) {
    if (!isTeam(interaction.member)) {
      await reply(interaction, 'Nur für das Team', 'Diese Funktion ist ausschließlich für Rheinland Netzwerk Teammitglieder verfügbar.');
      return;
    }

    if (interaction.commandName === 'teamaufgabe') {
      const subcommand = interaction.options.getSubcommand();
      if (subcommand === 'erstellen') {
        if (!isTeamManagement(interaction.member)) {
          await reply(interaction, 'Keine Berechtigung', 'Nur die Teamverwaltung darf neue Aufgaben erstellen.');
          return;
        }
        const title = interaction.options.getString('titel', true).trim();
        const description = interaction.options.getString('beschreibung', true).trim();
        const assignedUser = interaction.options.getUser('person');
        if (assignedUser) {
          const member = await interaction.guild.members.fetch(assignedUser.id).catch(() => null);
          if (!member || !isTeam(member)) {
            await reply(interaction, 'Person nicht im Team', 'Die ausgewählte Person ist kein aktives Teammitglied.');
            return;
          }
        }
        const id = Date.now().toString(36).toUpperCase();
        const task = { title, description, assignedTo: assignedUser?.id ?? null, createdBy: interaction.user.id, createdAt: Date.now(), status: 'open' };
        await ctx.db.set('teamTasks', id, task);
        await reply(interaction, 'Team-Aufgabe erstellt', 'Die Aufgabe **' + title + '** wurde angelegt.\nAufgaben-ID: ' + id + '\nZuständig: ' + (assignedUser ? '<@' + assignedUser.id + '>' : 'Noch nicht zugewiesen'));
        if (assignedUser) {
          await assignedUser.send(await attachAsset({
            embeds: [brandedEmbed('Neue Team-Aufgabe', 'Dir wurde eine Aufgabe zugewiesen.\n\n' + taskDescription({ id, ...task }))],
          }, 'Team')).catch(() => null);
        }
        return;
      }

      if (subcommand === 'liste') {
        const tasks = openTasks(ctx);
        const description = tasks.length
          ? tasks.slice(0, 15).map((task) => taskDescription(task)).join('\n\n')
          : 'Aktuell sind keine offenen Team-Aufgaben vorhanden.';
        await interaction.reply({ embeds: [brandedEmbed('Offene Team-Aufgaben', description)], ephemeral: true });
        return;
      }

      const id = interaction.options.getString('id', true).trim().toUpperCase();
      const task = ctx.db.get('teamTasks', id);
      if (!task || task.status !== 'open') {
        await reply(interaction, 'Aufgabe nicht gefunden', 'Diese Aufgabe existiert nicht oder wurde bereits abgeschlossen.');
        return;
      }
      const mayUpdate = isTeamManagement(interaction.member) || task.assignedTo === interaction.user.id || task.createdBy === interaction.user.id;
      if (!mayUpdate) {
        await reply(interaction, 'Keine Berechtigung', 'Nur die zuständige Person oder die Teamverwaltung darf diese Aufgabe ändern.');
        return;
      }
      const isComplete = subcommand === 'erledigen';
      task.status = isComplete ? 'completed' : 'cancelled';
      task.finishedAt = Date.now();
      task.finishedBy = interaction.user.id;
      await ctx.db.set('teamTasks', id, task);
      await reply(interaction, isComplete ? 'Aufgabe erledigt' : 'Aufgabe abgebrochen',
        '**' + task.title + '** wurde ' + (isComplete ? 'als erledigt markiert' : 'abgebrochen') + '.\nGeändert von: <@' + interaction.user.id + '>');
      return;
    }

    if (interaction.commandName === 'teamabwesenheit') {
      const subcommand = interaction.options.getSubcommand();
      if (subcommand === 'eintragen') {
        const startText = interaction.options.getString('von', true);
        const endText = interaction.options.getString('bis', true);
        const start = parseCalendarDate(startText);
        const end = parseCalendarDate(endText);
        if (!start || !end || end < start) {
          await reply(interaction, 'Ungültiger Zeitraum', 'Bitte gib gültige Daten im Format JJJJ-MM-TT ein. Das Enddatum darf nicht vor dem Startdatum liegen.');
          return;
        }
        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);
        if (end < today) {
          await reply(interaction, 'Zeitraum liegt in der Vergangenheit', 'Das Enddatum muss heute oder in der Zukunft liegen.');
          return;
        }
        const overlapping = ctx.db.all('teamAbsences').find(([, absence]) =>
          absence.userId === interaction.user.id && absence.status === 'active'
          && absence.endDate >= dateKey(start) && absence.startDate <= dateKey(end));
        if (overlapping) {
          await reply(interaction, 'Abwesenheit bereits eingetragen', 'Für diesen Zeitraum besteht bereits eine aktive Abwesenheit.');
          return;
        }
        const id = interaction.user.id + '-' + Date.now();
        const reason = interaction.options.getString('grund')?.trim() || 'Kein Grund angegeben';
        await ctx.db.set('teamAbsences', id, {
          userId: interaction.user.id,
          startDate: dateKey(start),
          endDate: dateKey(end),
          reason,
          createdAt: Date.now(),
          status: 'active',
        });
        await reply(interaction, 'Abwesenheit eingetragen',
          'Deine Abwesenheit wurde vorgemerkt.\n**Von:** ' + dateKey(start) + '\n**Bis:** ' + dateKey(end) + '\n**Hinweis:** ' + reason);
        return;
      }

      if (subcommand === 'anzeigen') {
        const target = interaction.options.getUser('person') ?? interaction.user;
        if (target.id !== interaction.user.id && !isTeamManagement(interaction.member)) {
          await reply(interaction, 'Keine Berechtigung', 'Du darfst nur deine eigene Abwesenheit einsehen.');
          return;
        }
        const absences = ctx.db.all('teamAbsences')
          .map(([, item]) => item)
          .filter((item) => item.userId === target.id && item.status === 'active' && item.endDate >= todayDateKey())
          .sort((a, b) => a.startDate.localeCompare(b.startDate));
        const description = absences.length
          ? absences.map((item) => '**' + item.startDate + ' bis ' + item.endDate + '**\nGrund: ' + item.reason).join('\n\n')
          : 'Für diese Person ist keine aktive Abwesenheit eingetragen.';
        await interaction.reply({ embeds: [brandedEmbed('Team-Abwesenheit', 'Person: <@' + target.id + '>\n\n' + description)], ephemeral: true });
        return;
      }

      const target = interaction.options.getUser('person') ?? interaction.user;
      if (target.id !== interaction.user.id && !isTeamManagement(interaction.member)) {
        await reply(interaction, 'Keine Berechtigung', 'Nur die Teamverwaltung darf Abwesenheiten anderer Personen beenden.');
        return;
      }
      const matching = ctx.db.all('teamAbsences').filter(([, item]) => item.userId === target.id && item.status === 'active');
      if (!matching.length) {
        await reply(interaction, 'Keine aktive Abwesenheit', 'Für diese Person ist keine aktive Abwesenheit eingetragen.');
        return;
      }
      for (const [id, item] of matching) {
        item.status = 'ended';
        item.endedAt = Date.now();
        item.endedBy = interaction.user.id;
        await ctx.db.set('teamAbsences', id, item);
      }
      await reply(interaction, 'Abwesenheit beendet', 'Die Abwesenheit von <@' + target.id + '> wurde beendet.');
    }
  },
};
