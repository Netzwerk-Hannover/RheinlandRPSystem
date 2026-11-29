import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { env, teamHierarchyRoleIds } from '../core/config.js';
import { sendLog } from '../core/brand.js';
import { canManageTeamMember, requireStaff } from '../core/permissions.js';

const userOption = (builder) => builder.addUserOption((o) => o.setName('mitglied').setDescription('Betroffenes Teammitglied').setRequired(true));
const hasAdministratorPermission = (member) => member?.permissions?.has(PermissionFlagsBits.Administrator);

export default {
  name: 'teamverwaltung',
  commands: [
    userOption(new SlashCommandBuilder().setName('uprank').setDescription('Befördert ein Teammitglied')).toJSON(),
    userOption(new SlashCommandBuilder().setName('downrank').setDescription('Stuft ein Teammitglied herunter')).toJSON(),
    new SlashCommandBuilder().setName('teamupdate').setDescription('Dokumentiert eine Teammaßnahme')
      .addUserOption((o) => o.setName('mitglied').setDescription('Teammitglied').setRequired(true))
      .addStringOption((o) => o.setName('aktion').setDescription('Maßnahme').setRequired(true).addChoices({ name: 'Verwarnung', value: 'warn' }, { name: 'Kick', value: 'kick' }, { name: 'Rolle vergeben', value: 'role-add' }, { name: 'Rolle entfernen', value: 'role-remove' }))
      .addStringOption((o) => o.setName('grund').setDescription('Begründung').setRequired(true).setMaxLength(800))
      .addRoleOption((o) => o.setName('rolle').setDescription('Bei Rollenaktion erforderliche Rolle').setRequired(false)).toJSON(),
  ],
  async execute(i, ctx) {
    if (i.commandName === 'teamupdate') {
      const permittedRoleId = env('SERVER_TEAM_ROLE_ID');
      if (!permittedRoleId || !i.member?.roles?.cache?.has(permittedRoleId)) {
        await i.reply({
          content: permittedRoleId
            ? 'Team-Updates dürfen ausschließlich mit der Rolle **Server Team** vergeben werden.'
            : 'Die Rollen-ID für **Server Team** fehlt in der .env. Bitte SERVER_TEAM_ROLE_ID eintragen.',
          ephemeral: true,
        });
        return;
      }
    } else if (!await requireStaff(i)) {
      return;
    }

    const target = i.options.getMember('mitglied');
    if (!target) { await i.reply({ content: 'Mitglied wurde nicht gefunden.', ephemeral: true }); return; }

    const hierarchy = teamHierarchyRoleIds();
    if (i.commandName !== 'teamupdate' && !canManageTeamMember(i.member, target, hierarchy)) {
      await i.reply({ content: 'Du kannst keine Teammitglieder mit gleichem oder höherem Rang verwalten. Deine Position muss über der des Zielmitglieds liegen.', ephemeral: true });
      return;
    }

    if (i.commandName === 'uprank' || i.commandName === 'downrank') {
      if (hierarchy.length < 2) {
        await i.reply({ content: 'Trage mindestens zwei der 20 TEAM_ROLE_*_ID-Rollen in der .env ein.', ephemeral: true });
        return;
      }
      const currentIndex = hierarchy.findIndex((id) => target.roles.cache.has(id));
      const effectiveCurrentIndex = currentIndex < 0 ? hierarchy.length : currentIndex;
      const nextIndex = i.commandName === 'uprank' ? effectiveCurrentIndex - 1 : effectiveCurrentIndex + 1;
      const actorIndex = hierarchy.findIndex((id) => i.member.roles?.cache?.has(id));
      const actorCanBypassRankLimit = hasAdministratorPermission(i.member);

      if (nextIndex < 0 || nextIndex >= hierarchy.length) {
        await i.reply({ content: 'Für dieses Mitglied ist keine weitere Beförderung oder Herabstufung möglich.', ephemeral: true });
        return;
      }
      if (!actorCanBypassRankLimit && actorIndex >= 0 && nextIndex <= actorIndex) {
        await i.reply({ content: 'Du darfst niemanden auf deinen eigenen Rang oder einen höheren Rang befördern.', ephemeral: true });
        return;
      }

      const currentRankIds = hierarchy.filter((id) => target.roles.cache.has(id));
      try {
        if (currentRankIds.length) await target.roles.remove(currentRankIds, `Team-Rangänderung durch ${i.user.tag}`);
        await target.roles.add(hierarchy[nextIndex], `Team-Rangänderung durch ${i.user.tag}`);
      } catch (error) {
        await i.reply({ content: `Die Rangänderung ist fehlgeschlagen. Prüfe die Bot-Rollenposition und die Berechtigung „Rollen verwalten“. Details: ${error.message}`, ephemeral: true });
        return;
      }

      const role = await i.guild.roles.fetch(hierarchy[nextIndex]).catch(() => null);
      const actionLabel = i.commandName === 'uprank' ? 'befördert' : 'herabgestuft';
      await i.reply({ content: `${target} wurde auf **${role?.name ?? 'neue Position'}** ${actionLabel}.`, ephemeral: true });
      await sendLog(ctx, 'TEAM_LOG_CHANNEL_ID', 'Team-Rang geändert', `Mitglied: ${target}\nVorheriger Rang: ${currentIndex < 0 ? 'Keiner' : `<@&${hierarchy[currentIndex]}>`}\nNeuer Rang: <@&${hierarchy[nextIndex]}>\nDurchgeführt von: ${i.user}`);
      return;
    }

    const action = i.options.getString('aktion');
    const reason = i.options.getString('grund');
    const role = i.options.getRole('rolle');
    let result = 'Maßnahme dokumentiert.';

    if (action === 'warn') {
      const warnings = ctx.db.get('teamWarnings', target.id, []);
      warnings.push({ reason, by: i.user.id, at: Date.now() });
      await ctx.db.set('teamWarnings', target.id, warnings);

      const warningRoleIds = [env('TEAM_WARN_1_ROLE_ID'), env('TEAM_WARN_2_ROLE_ID'), env('TEAM_WARN_3_ROLE_ID')];
      const warningLevel = Math.min(warnings.length, 3);
      const nextWarningRoleId = warningRoleIds[warningLevel - 1];
      try {
        const existingWarningRoles = warningRoleIds.filter((id) => id && target.roles.cache.has(id));
        if (existingWarningRoles.length) await target.roles.remove(existingWarningRoles, 'Team-Warnstufe aktualisieren');
        if (nextWarningRoleId) await target.roles.add(nextWarningRoleId, `Team-Verwarnung ${warningLevel}/3`);
      } catch (error) {
        ctx.logger.warn(`[TEAM] Warnrolle konnte für ${target.id} nicht aktualisiert werden: ${error.message}`);
      }
      result = `Verwarnung gespeichert. Gesamt: ${warnings.length} · Warnstufe ${warningLevel}/3${warnings.length >= 3 ? ' (maximale Warnstufe erreicht)' : ''}`;
    } else if (action === 'kick') {
      if (!target.kickable) {
        await i.reply({ content: 'Dieses Mitglied kann aufgrund der Discord-Rollenhierarchie nicht vom Bot entfernt werden.', ephemeral: true });
        return;
      }
      await target.kick(`Teammaßnahme durch ${i.user.tag}: ${reason}`);
      result = 'Teammitglied wurde vom Server entfernt.';
    } else if (action === 'role-add' || action === 'role-remove') {
      if (!role) { await i.reply({ content: 'Für diese Aktion musst du eine Rolle auswählen.', ephemeral: true }); return; }
      const protectedRoleIds = [
        ...hierarchy,
        env('SERVER_TEAM_ROLE_ID'),
        env('HIGH_TEAM_ROLE_ID'),
        env('ON_DUTY_ROLE_ID'),
        env('TEAM_WARN_1_ROLE_ID'),
        env('TEAM_WARN_2_ROLE_ID'),
        env('TEAM_WARN_3_ROLE_ID'),
      ].filter(Boolean);
      if (protectedRoleIds.includes(role.id)) {
        await i.reply({ content: 'Teamränge und geschützte Systemrollen dürfen nicht über /teamupdate vergeben oder entfernt werden.', ephemeral: true });
        return;
      }
      if (!role.editable || !target.manageable) {
        await i.reply({ content: 'Diese Rolle oder dieses Mitglied kann aufgrund der Discord-Rollenhierarchie nicht verwaltet werden.', ephemeral: true });
        return;
      }
      if (action === 'role-add') await target.roles.add(role, reason); else await target.roles.remove(role, reason);
      result = `${action === 'role-add' ? 'Rolle vergeben' : 'Rolle entfernt'}: ${role.name}`;
    }

    await i.reply({ content: result, ephemeral: true });
    await sendLog(ctx, 'TEAM_LOG_CHANNEL_ID', 'Team-Update', `Mitglied: ${target}\nAktion: ${action}\nGrund: ${reason}\nDurchgeführt von: ${i.user}`);
  },
};
