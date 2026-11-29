import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { env, teamHierarchyRoleIds } from '../core/config.js';
import { applicationEmojiText } from '../core/emojis.js';
import { attachAsset, brandedEmbed, toComponentsV2Payload } from '../core/brand.js';
import { requireTeamManagement } from '../core/permissions.js';

const WARNING_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const TEAM_UPDATE_PING_ROLE_ID = '1572615494589087857';

const personOption = (builder) => builder.addUserOption((o) =>
  o.setName('person').setDescription('Betroffene Person').setRequired(true));
const reasonOption = (builder) => builder.addStringOption((o) =>
  o.setName('grund').setDescription('Begründung für die Teamaktion').setRequired(true).setMaxLength(800));

const commands = [
  personOption(new SlashCommandBuilder().setName('teamjoin').setDescription('Nimmt eine Person in das Team auf'))
    .addRoleOption((o) => o.setName('rolle').setDescription('Neue Teamrolle').setRequired(true))
    .addRoleOption((o) => o.setName('zusatzrolle').setDescription('Optionale zusätzliche Teamrolle').setRequired(false))
    .addStringOption((o) => o.setName('grund').setDescription('Grund für den Teambeitritt').setRequired(true).setMaxLength(800))
    .toJSON(),
  personOption(new SlashCommandBuilder().setName('teamkick').setDescription('Entfernt eine Person aus dem Team'))
    .addRoleOption((o) => o.setName('rolle').setDescription('Zu entfernende Teamrolle').setRequired(true))
    .addRoleOption((o) => o.setName('zusatzrolle').setDescription('Optionale zusätzliche Rolle zum Entfernen').setRequired(false))
    .addStringOption((o) => o.setName('grund').setDescription('Grund für den Team-Austritt').setRequired(true).setMaxLength(800))
    .toJSON(),
  personOption(new SlashCommandBuilder().setName('uprank').setDescription('Befördert eine Person auf eine höhere Teamrolle'))
    .addRoleOption((o) => o.setName('alte_rolle').setDescription('Bisherige Teamrolle').setRequired(true))
    .addRoleOption((o) => o.setName('neue_rolle').setDescription('Neue, höhere Teamrolle').setRequired(true))
    .addStringOption((o) => o.setName('grund').setDescription('Grund der Beförderung').setRequired(true).setMaxLength(800))
    .toJSON(),
  personOption(new SlashCommandBuilder().setName('derank').setDescription('Stuft eine Person auf eine niedrigere Teamrolle zurück'))
    .addRoleOption((o) => o.setName('neue_rolle').setDescription('Neue, niedrigere Teamrolle').setRequired(true))
    .addRoleOption((o) => o.setName('alte_rolle').setDescription('Bisherige Teamrolle').setRequired(true))
    .addStringOption((o) => o.setName('grund').setDescription('Grund der Herabstufung').setRequired(true).setMaxLength(800))
    .toJSON(),
  personOption(new SlashCommandBuilder().setName('teamwarn').setDescription('Vergibt eine Teamverwarnung für 30 Tage'))
    .addStringOption((o) => o.setName('stufe').setDescription('Welche Warnrolle soll vergeben werden?').setRequired(true)
      .addChoices({ name: 'Warnung 1', value: '1' }, { name: 'Warnung 2', value: '2' }, { name: 'Warnung 3', value: '3' }))
    .addStringOption((o) => o.setName('grund').setDescription('Grund der Verwarnung').setRequired(true).setMaxLength(800))
    .toJSON(),
];

function icon(ctx, key) {
  return applicationEmojiText(ctx, key);
}

function protectedExtraRoleIds() {
  return [
    ...teamHierarchyRoleIds(),
    env('TEAM_MANAGEMENT_COMMAND_ROLE_ID', '1572615490902294616'),
    env('TEAM_UPDATE_PING_ROLE_ID', '1572615494589087857'),
    env('SERVER_TEAM_ROLE_ID'),
    env('HIGH_TEAM_ROLE_ID'),
    env('ON_DUTY_ROLE_ID'),
    env('RESIDENT_ROLE_ID'),
    env('TEAM_WARN_1_ROLE_ID'),
    env('TEAM_WARN_2_ROLE_ID'),
    env('TEAM_WARN_3_ROLE_ID'),
  ].filter(Boolean);
}

function roleCanBeManaged(role, botMember) {
  return Boolean(role && !role.managed && botMember?.permissions?.has(PermissionFlagsBits.ManageRoles) && role.position < botMember.roles.highest.position);
}

async function getTarget(interaction) {
  const user = interaction.options.getUser('person', true);
  return interaction.guild.members.fetch(user.id).catch(() => null);
}

async function sendTeamActionLog(ctx, title, description) {
  const channelId = env('TEAM_LOG_CHANNEL_ID');
  if (!channelId) {
    ctx.logger.warn('[TEAM] TEAM_LOG_CHANNEL_ID fehlt; Teamaktion wurde nicht in Discord protokolliert.');
    return null;
  }

  try {
    const channel = await ctx.client.channels.fetch(channelId);
    if (!channel?.isTextBased()) throw new Error('Team-Log-Kanal ist nicht textbasiert oder nicht erreichbar.');

    const pingRoleId = env('TEAM_UPDATE_PING_ROLE_ID', TEAM_UPDATE_PING_ROLE_ID);
    const status = icon(ctx, 'updateHammers');
    const embed = brandedEmbed(`${status ? status + ' ' : ''}${title}`, description);
    const payload = await attachAsset({
      content: pingRoleId ? `<@${pingRoleId}>` : undefined,
      embeds: [embed],
      allowedMentions: { parse: [], users: [], roles: pingRoleId ? [pingRoleId] : [] },
    }, title);
    return await channel.send(toComponentsV2Payload(payload));
  } catch (error) {
    ctx.logger.error('[TEAM] Teamaktion konnte nicht protokolliert werden: ' + error.message);
    return null;
  }
}

async function replyError(interaction, ctx, message) {
  const mark = icon(ctx, 'xAnimatedRed');
  await interaction.reply({ content: `${mark ? mark + ' ' : ''}${message}`, ephemeral: true });
}

async function validateTeamRole(interaction, role, botMember) {
  const configured = teamHierarchyRoleIds();
  if (!configured.includes(role.id)) return 'Die ausgewählte Rolle ist nicht als Teamrang in der Konfiguration hinterlegt.';
  if (!roleCanBeManaged(role, botMember)) return 'Die Rolle kann nicht verwaltet werden. Prüfe Rollen verwalten und die Position der Bot-Rolle.';
  return null;
}

async function expireWarnings(ctx) {
  if (ctx.teamWarningSweepRunning) return;
  ctx.teamWarningSweepRunning = true;
  try {
    const now = Date.now();
    const guildId = env('GUILD_ID');
    const guild = guildId ? await ctx.client.guilds.fetch(guildId).catch(() => null) : null;

    for (const [userId, storedWarning] of ctx.db.all('teamWarnings')) {
      let warning = storedWarning;
      if (Array.isArray(warning) && warning.length) {
        const latest = warning[warning.length - 1];
        const level = Math.min(warning.length, 3);
        const roleId = env('TEAM_WARN_' + level + '_ROLE_ID');
        const createdAt = Number(latest?.at) || 0;
        warning = {
          level,
          roleId,
          reason: latest?.reason ?? 'Historische Teamverwarnung',
          by: latest?.by ?? null,
          guildId: env('GUILD_ID'),
          createdAt,
          expiresAt: createdAt ? createdAt + WARNING_DURATION_MS : now,
        };
        await ctx.db.set('teamWarningHistory', userId, storedWarning);
        await ctx.db.set('teamWarnings', userId, warning);
      }
      if (!warning || !Number.isFinite(warning.expiresAt) || warning.expiresAt > now) continue;

      const member = guild ? await guild.members.fetch(userId).catch(() => null) : null;
      const role = guild && warning.roleId ? await guild.roles.fetch(warning.roleId).catch(() => null) : null;

      if (!guild) {
        ctx.logger.warn('[TEAM-WARN] Guild konnte nicht geladen werden; Ablaufprüfung wird später wiederholt.');
        return;
      }
      try {
        if (member?.roles.cache.has(warning.roleId)) {
          if (!role) {
            ctx.logger.warn(`[TEAM-WARN] Warnrolle ${warning.roleId} existiert nicht mehr; veralteter Eintrag wird entfernt.`);
          } else {
            if (!role.editable) throw new Error('Die Warnrolle kann wegen der Bot-Rollenhierarchie nicht entfernt werden.');
            await member.roles.remove(role, 'Automatischer Ablauf der Teamverwarnung nach 30 Tagen');
          }
        }
        await ctx.db.delete('teamWarnings', userId);
        await sendTeamActionLog(ctx, 'Teamverwarnung abgelaufen', `Person: <@${userId}>\nWarnstufe: ${warning.level ?? 'Unbekannt'}\nUrsprünglicher Grund: ${warning.reason ?? 'Nicht hinterlegt'}\nAutomatisch entfernt am: <t:${Math.floor(now / 1000)}:F>`);
      } catch (error) {
        ctx.logger.warn(`[TEAM-WARN] Ablauf für ${userId} fehlgeschlagen und wird erneut versucht: ${error.message}`);
      }
    }
  } finally {
    ctx.teamWarningSweepRunning = false;
  }
}

async function handleTeamJoin(interaction, ctx, target, reason) {
  const teamRole = interaction.options.getRole('rolle', true);
  const extraRole = interaction.options.getRole('zusatzrolle');
  const botMember = interaction.guild.members.me
    ?? await interaction.guild.members.fetch(ctx.client.user.id).catch(() => null);

  const invalidTeamRole = await validateTeamRole(interaction, teamRole, botMember);
  if (invalidTeamRole) return replyError(interaction, ctx, invalidTeamRole);
  if (extraRole && (extraRole.managed || !roleCanBeManaged(extraRole, botMember) || protectedExtraRoleIds().includes(extraRole.id))) {
    return replyError(interaction, ctx, 'Die Zusatzrolle ist nicht verwaltbar oder ist bereits ein geschützter Teamrang.');
  }
  if (!target.manageable) return replyError(interaction, ctx, 'Die Person kann wegen der Discord-Rollenhierarchie nicht verwaltet werden.');

  const existingTeamRoles = teamHierarchyRoleIds().filter((id) => target.roles.cache.has(id));
  if (existingTeamRoles.length) return replyError(interaction, ctx, 'Die Person besitzt bereits eine Teamrolle. Verwende für einen Rangwechsel /uprank oder /derank.');

  const addedTeamRole = !target.roles.cache.has(teamRole.id);
  const addedExtraRole = Boolean(extraRole && !target.roles.cache.has(extraRole.id));
  try {
    if (addedTeamRole) await target.roles.add(teamRole, `Teambeitritt durch ${interaction.user.tag}: ${reason}`);
    if (addedExtraRole) await target.roles.add(extraRole, `Zusatzrolle beim Teambeitritt durch ${interaction.user.tag}`);
  } catch (error) {
    const rollbackIds = [
      ...(addedExtraRole && target.roles.cache.has(extraRole.id) ? [extraRole.id] : []),
      ...(addedTeamRole && target.roles.cache.has(teamRole.id) ? [teamRole.id] : []),
    ];
    if (rollbackIds.length) {
      await target.roles.remove(rollbackIds, 'Rollback nach fehlgeschlagener Teambeitritts-Rollenvergabe').catch((rollbackError) =>
        ctx.logger.error(`[TEAM] Rollen-Rollback für ${target.id} fehlgeschlagen: ${rollbackError.message}`));
    }
    return replyError(interaction, ctx, `Rollen konnten nicht vollständig vergeben werden. Es wurde ein Rollback versucht. Details: ${error.message}`);
  }

  const now = Date.now();
  const record = {
    teamRoleId: teamRole.id,
    extraRoleId: extraRole?.id ?? null,
    reason,
    joinedBy: interaction.user.id,
    joinedAt: now,
    probationUntil: now + 3 * 24 * 60 * 60 * 1000,
  };
  await ctx.db.set('teamMemberships', target.id, record);

  const done = icon(ctx, 'handshakeAnimated') || icon(ctx, 'checkAnimatedGreen');
  await interaction.reply({
    content: `${done ? done + ' ' : ''}<@${target.id}> ist dem Team beigetreten.\n**Teamrolle:** <@&${teamRole.id}>\n**Zusatzrolle:** ${extraRole ? `<@&${extraRole.id}>` : 'Keine'}\n**Grund:** ${reason}\n**Ausgeführt von:** <@${interaction.user.id}>\n**Datum:** <t:${Math.floor(now / 1000)}:F>\n**Probezeit:** 3 Tage (bis <t:${Math.floor(record.probationUntil / 1000)}:F>)`,
    allowedMentions: { parse: [], users: [target.id, interaction.user.id], roles: [] },
  });
  await sendTeamActionLog(ctx, 'Teambeitritt', `<@${target.id}> ist dem Team beigetreten.\nTeamrolle: <@&${teamRole.id}>\nZusatzrolle: ${extraRole ? `<@&${extraRole.id}>` : 'Keine'}\nGrund: ${reason}\nAusgeführt von: <@${interaction.user.id}>\nDatum: <t:${Math.floor(now / 1000)}:F>\nProbezeit: 3 Tage (bis <t:${Math.floor(record.probationUntil / 1000)}:F>)`);
}

async function handleTeamKick(interaction, ctx, target, reason) {
  const teamRole = interaction.options.getRole('rolle', true);
  const extraRole = interaction.options.getRole('zusatzrolle');
  const botMember = interaction.guild.members.me
    ?? await interaction.guild.members.fetch(ctx.client.user.id).catch(() => null);
  const invalidTeamRole = await validateTeamRole(interaction, teamRole, botMember);
  if (invalidTeamRole) return replyError(interaction, ctx, invalidTeamRole);
  if (storedMembership?.teamRoleId === teamRole.id && storedMembership.extraRoleId && !storedExtraRole && !selectedExtraRole) {
    return replyError(interaction, ctx, 'Die beim Teambeitritt gespeicherte Zusatzrolle existiert nicht mehr. Prüfe die Teammitgliedschaft, bevor du den Kick ausführst.');
  }
  if (extraRole && (extraRole.managed || !roleCanBeManaged(extraRole, botMember) || protectedExtraRoleIds().includes(extraRole.id))) {
    return replyError(interaction, ctx, 'Die Zusatzrolle ist nicht verwaltbar oder ist bereits eine geschützte Systemrolle.');
  }
  if (!target.manageable) return replyError(interaction, ctx, 'Die Person kann wegen der Discord-Rollenhierarchie nicht verwaltet werden.');
  if (!target.roles.cache.has(teamRole.id)) return replyError(interaction, ctx, 'Die Person besitzt die ausgewählte Teamrolle nicht.');

  const removeIds = [teamRole.id, ...(extraRole && target.roles.cache.has(extraRole.id) ? [extraRole.id] : [])];
  try {
    await target.roles.remove(removeIds, `Team-Austritt durch ${interaction.user.tag}: ${reason}`);
  } catch (error) {
    return replyError(interaction, ctx, `Die Teamrollen konnten nicht vollständig entfernt werden. Details: ${error.message}`);
  }

  const existing = ctx.db.get('teamMemberships', target.id);
  if (!existing || existing.teamRoleId === teamRole.id) await ctx.db.delete('teamMemberships', target.id);

  const done = icon(ctx, 'redDotAnimated') || icon(ctx, 'xAnimatedRed');
  await interaction.reply({
    content: `${done ? done + ' ' : ''}<@${target.id}> wurde aus dem Team entfernt.\n**Entfernte Teamrolle:** <@&${teamRole.id}>\n**Entfernte Zusatzrolle:** ${extraRole ? `<@&${extraRole.id}>` : 'Keine'}\n**Grund:** ${reason}\n**Ausgeführt von:** <@${interaction.user.id}>\n**Datum:** <t:${Math.floor(Date.now() / 1000)}:F>`,
    allowedMentions: { parse: [], users: [target.id, interaction.user.id], roles: [] },
  });
  await sendTeamActionLog(ctx, 'Teammitglied entfernt', `<@${target.id}> wurde aus dem Team entfernt.\nEntfernte Teamrolle: <@&${teamRole.id}>\nEntfernte Zusatzrolle: ${extraRole ? `<@&${extraRole.id}>` : 'Keine'}\nGrund: ${reason}\nAusgeführt von: <@${interaction.user.id}>\nDatum: <t:${Math.floor(Date.now() / 1000)}:F>`);
}

async function handleRankChange(interaction, ctx, target, reason, direction) {
  const oldRole = interaction.options.getRole('alte_rolle', true);
  const newRole = interaction.options.getRole('neue_rolle', true);
  const hierarchy = teamHierarchyRoleIds();
  const oldIndex = hierarchy.indexOf(oldRole.id);
  const newIndex = hierarchy.indexOf(newRole.id);

  if (oldIndex < 0 || newIndex < 0) return replyError(interaction, ctx, 'Alte und neue Rolle müssen in der konfigurierten Team-Rangfolge hinterlegt sein.');
  if (oldRole.id === newRole.id) return replyError(interaction, ctx, 'Alte und neue Teamrolle dürfen nicht identisch sein.');
  if (direction === 'up' && newIndex >= oldIndex) return replyError(interaction, ctx, 'Bei /uprank muss die neue Rolle in der Rangfolge über der alten Rolle stehen.');
  if (direction === 'down' && newIndex <= oldIndex) return replyError(interaction, ctx, 'Bei /derank muss die neue Rolle in der Rangfolge unter der alten Rolle stehen.');
  if (!target.roles.cache.has(oldRole.id)) return replyError(interaction, ctx, 'Die Person besitzt die angegebene alte Rolle nicht.');
  if (target.roles.cache.has(newRole.id)) return replyError(interaction, ctx, 'Die Person besitzt die neue Rolle bereits.');
  const currentTeamRoles = hierarchy.filter((id) => target.roles.cache.has(id));
  if (currentTeamRoles.length !== 1 || currentTeamRoles[0] !== oldRole.id) {
    return replyError(interaction, ctx, 'Die Person muss genau die ausgewählte alte Teamrolle besitzen. Andere Teamrollen müssen zuerst bereinigt werden.');
  }

  const botMember = interaction.guild.members.me
    ?? await interaction.guild.members.fetch(ctx.client.user.id).catch(() => null);
  if (!target.manageable || !roleCanBeManaged(oldRole, botMember) || !roleCanBeManaged(newRole, botMember)) {
    return replyError(interaction, ctx, 'Die Person oder eine der Rollen kann wegen der Discord-Rollenhierarchie nicht verwaltet werden.');
  }

  try {
    await target.roles.add(newRole, `Team-Rangänderung durch ${interaction.user.tag}: ${reason}`);
    try {
      await target.roles.remove(oldRole, `Alte Teamrolle nach Rangänderung durch ${interaction.user.tag}`);
    } catch (error) {
      await target.roles.remove(newRole, 'Rollback nach fehlgeschlagener Entfernung der alten Teamrolle').catch((rollbackError) =>
        ctx.logger.error(`[TEAM] Rollen-Rollback für ${target.id} fehlgeschlagen: ${rollbackError.message}`));
      throw error;
    }
  } catch (error) {
    return replyError(interaction, ctx, `Rangänderung fehlgeschlagen. Die alte Rolle blieb nach Möglichkeit erhalten. Details: ${error.message}`);
  }

  const action = direction === 'up' ? 'befördert' : 'herabgestuft';
  await interaction.reply({
    content: `${icon(ctx, 'checkAnimatedGreen')} <@${target.id}> wurde ${action}.\n**Alte Rolle:** <@&${oldRole.id}>\n**Neue Rolle:** <@&${newRole.id}>\n**Grund:** ${reason}\n**Ausgeführt von:** <@${interaction.user.id}>\n**Datum:** <t:${Math.floor(Date.now() / 1000)}:F>`,
    allowedMentions: { parse: [], users: [target.id, interaction.user.id], roles: [] },
  });
  await sendTeamActionLog(ctx, direction === 'up' ? 'Teammitglied befördert' : 'Teammitglied herabgestuft',
    `<@${target.id}> wurde ${action}.\nAlte Rolle: <@&${oldRole.id}>\nNeue Rolle: <@&${newRole.id}>\nGrund: ${reason}\nAusgeführt von: <@${interaction.user.id}>\nDatum: <t:${Math.floor(Date.now() / 1000)}:F>`);
}

async function handleTeamWarn(interaction, ctx, target, reason) {
  const level = Number(interaction.options.getString('stufe', true));
  const warningRoleIds = [env('TEAM_WARN_1_ROLE_ID'), env('TEAM_WARN_2_ROLE_ID'), env('TEAM_WARN_3_ROLE_ID')];
  const selectedRoleId = warningRoleIds[level - 1];
  if (!selectedRoleId || !/^\d{15,22}$/.test(selectedRoleId)) {
    return replyError(interaction, ctx, `Die Rollen-ID für Warnstufe ${level} fehlt oder ist ungültig. Bitte TEAM_WARN_${level}_ROLE_ID prüfen.`);
  }

  const botMember = interaction.guild.members.me
    ?? await interaction.guild.members.fetch(ctx.client.user.id).catch(() => null);
  const selectedRole = await interaction.guild.roles.fetch(selectedRoleId).catch(() => null);
  if (!target.manageable || !roleCanBeManaged(selectedRole, botMember)) {
    return replyError(interaction, ctx, 'Die Person oder Warnrolle kann wegen der Discord-Rollenhierarchie nicht verwaltet werden.');
  }

  const oldWarningRoles = warningRoleIds.filter((id) => id && id !== selectedRoleId && target.roles.cache.has(id));
  const addedSelectedRole = !target.roles.cache.has(selectedRoleId);
  try {
    if (addedSelectedRole) {
      await target.roles.add(selectedRole, `Teamverwarnung ${level} durch ${interaction.user.tag}: ${reason}`);
    }
    if (oldWarningRoles.length) {
      await target.roles.remove(oldWarningRoles, 'Vorherige Warnstufe durch neue Teamverwarnung ersetzen');
    }
  } catch (error) {
    if (addedSelectedRole && target.roles.cache.has(selectedRoleId)) {
      await target.roles.remove(selectedRoleId, 'Rollback nach fehlgeschlagener Teamverwarnung').catch((rollbackError) =>
        ctx.logger.error(`[TEAM-WARN] Rollback für ${target.id} fehlgeschlagen: ${rollbackError.message}`));
    }
    return replyError(interaction, ctx, `Warnrolle konnte nicht gesetzt werden. Details: ${error.message}`);
  }

  const previous = ctx.db.get('teamWarnings', target.id);
  if (Array.isArray(previous) && previous.length) await ctx.db.set('teamWarningHistory', target.id, previous);
  const now = Date.now();
  const warning = {
    level,
    roleId: selectedRoleId,
    reason,
    by: interaction.user.id,
    guildId: interaction.guild.id,
    createdAt: now,
    expiresAt: now + WARNING_DURATION_MS,
  };
  await ctx.db.set('teamWarnings', target.id, warning);

  await interaction.reply({
    content: `${icon(ctx, 'warningAnimated')} <@${target.id}> hat eine Teamverwarnung erhalten.\n**Warnstufe:** ${level}/3\n**Grund:** ${reason}\n**Ausgeführt von:** <@${interaction.user.id}>\n**Datum:** <t:${Math.floor(now / 1000)}:F>\n**Automatische Entfernung:** <t:${Math.floor(warning.expiresAt / 1000)}:F> (<t:${Math.floor(warning.expiresAt / 1000)}:R>)`,
    allowedMentions: { parse: [], users: [target.id, interaction.user.id], roles: [] },
  });
  await sendTeamActionLog(ctx, `Teamverwarnung ${level}/3`,
    `<@${target.id}> erhielt eine Teamverwarnung.\nWarnrolle: <@&${selectedRoleId}>\nGrund: ${reason}\nAusgeführt von: <@${interaction.user.id}>\nDatum: <t:${Math.floor(now / 1000)}:F>\nAutomatische Entfernung: <t:${Math.floor(warning.expiresAt / 1000)}:F>`);
}

export default {
  name: 'teamverwaltung',
  commands,
  async setup(ctx) {
    await expireWarnings(ctx);
    if (ctx.teamWarningTimer) clearInterval(ctx.teamWarningTimer);
    ctx.teamWarningTimer = setInterval(() => {
      void expireWarnings(ctx).catch((error) => ctx.logger.error('[TEAM-WARN] Prüfung fehlgeschlagen: ' + error.message));
    }, 60 * 1000);
    ctx.teamWarningTimer.unref?.();
  },
  async execute(interaction, ctx) {
    if (!await requireTeamManagement(interaction)) return;
    if (!interaction.inGuild()) return replyError(interaction, ctx, 'Dieser Befehl funktioniert nur auf dem Rheinland Netzwerk Server.');

    const target = await getTarget(interaction);
    if (!target) return replyError(interaction, ctx, 'Die ausgewählte Person ist nicht mehr auf dem Server.');
    if (target.id === interaction.user.id) return replyError(interaction, ctx, 'Du kannst diese Teamaktion nicht gegen dich selbst ausführen.');

    const reason = interaction.options.getString('grund', true).trim();
    if (!reason) return replyError(interaction, ctx, 'Bitte gib einen gültigen Grund an.');

    if (interaction.commandName === 'teamjoin') return handleTeamJoin(interaction, ctx, target, reason);
    if (interaction.commandName === 'teamkick') return handleTeamKick(interaction, ctx, target, reason);
    if (interaction.commandName === 'uprank') return handleRankChange(interaction, ctx, target, reason, 'up');
    if (interaction.commandName === 'derank') return handleRankChange(interaction, ctx, target, reason, 'down');
    if (interaction.commandName === 'teamwarn') return handleTeamWarn(interaction, ctx, target, reason);
    return undefined;
  },
};
