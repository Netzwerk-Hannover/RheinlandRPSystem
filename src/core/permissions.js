import { PermissionFlagsBits } from 'discord.js';
import { env, list, teamHierarchyRoleIds, teamRankRoleIdsForGroup, teamRoleIds } from './config.js';

export function isOwner(userId) {
  return list('BOT_OWNER_IDS').includes(userId);
}

export function hasAnyRole(member, roleIds) {
  if (!member || !roleIds?.length) return false;
  return roleIds.some((id) => member.roles?.cache?.has(id));
}

export function isManagement(member) {
  return hasAnyRole(member, [
    ...teamRankRoleIdsForGroup('management'),
    ...list('MANAGEMENT_ROLE_IDS'),
  ]);
}

export function isStaff(member) {
  return Boolean(
    member?.permissions?.has(PermissionFlagsBits.Administrator) ||
    isOwner(member?.id) ||
    isManagement(member) ||
    hasAnyRole(member, [
      ...teamRankRoleIdsForGroup('admin'),
      ...list('ADMIN_ROLE_IDS'),
      ...list('TEAM_ADMIN_ROLE_IDS'),
    ]),
  );
}

export function isTestModerator(member) {
  if (isStaff(member) || hasAnyRole(member, [
    ...teamRankRoleIdsForGroup('moderation'),
    ...list('MODERATOR_ROLE_IDS'),
  ])) return false;
  return hasAnyRole(member, [
    ...teamRankRoleIdsForGroup('testAdmin'),
    ...teamRankRoleIdsForGroup('testModeration'),
  ]);
}

export function isModerator(member) {
  return isStaff(member) || isTestModerator(member) || hasAnyRole(member, [
    ...teamRankRoleIdsForGroup('moderation'),
    ...list('MODERATOR_ROLE_IDS'),
  ]);
}

export function isSupportTeam(member) {
  return isStaff(member) || hasAnyRole(member, [
    ...teamRankRoleIdsForGroup('support'),
    ...list('SUPPORT_TEAM_ROLE_IDS'),
    ...list('SUPPORT_ROLE_ID'),
  ]);
}

export function isFactionManager(member) {
  return isStaff(member) || hasAnyRole(member, [
    ...teamRankRoleIdsForGroup('faction'),
    ...list('FACTION_MANAGEMENT_ROLE_IDS'),
  ]);
}

export function isEventManager(member) {
  return isStaff(member) || hasAnyRole(member, [
    ...teamRankRoleIdsForGroup('events'),
    ...list('EVENT_MANAGEMENT_ROLE_IDS'),
  ]);
}

export function isTeam(member) {
  return isStaff(member) || hasAnyRole(member, [
    ...teamRoleIds(),
    env('SERVER_TEAM_ROLE_ID'),
    env('HIGH_TEAM_ROLE_ID'),
  ].filter(Boolean));
}

export function canManageTeamMember(actor, target, hierarchy = teamHierarchyRoleIds()) {
  if (!actor || !target) return false;
  if (isOwner(actor.id) || actor.permissions?.has(PermissionFlagsBits.Administrator)) return true;

  const actorIndex = hierarchy.findIndex((roleId) => actor.roles?.cache?.has(roleId));
  if (actorIndex < 0) {
    return hasAnyRole(actor, [
      ...teamRankRoleIdsForGroup('admin'),
      ...list('MANAGEMENT_ROLE_IDS'),
      ...list('ADMIN_ROLE_IDS'),
      ...list('TEAM_ADMIN_ROLE_IDS'),
    ]);
  }

  const targetIndex = hierarchy.findIndex((roleId) => target.roles?.cache?.has(roleId));
  const effectiveTargetIndex = targetIndex < 0 ? hierarchy.length : targetIndex;
  return effectiveTargetIndex > actorIndex;
}

async function requirePermission(interaction, predicate, message) {
  if (predicate(interaction.member)) return true;
  await interaction.reply({ content: message, ephemeral: true });
  return false;
}

export async function requireStaff(interaction) {
  return requirePermission(interaction, isStaff, 'Dafür werden Management- oder Adminrechte benötigt.');
}

export async function requireModerator(interaction) {
  return requirePermission(interaction, isModerator, 'Dafür werden mindestens Moderator-Rechte benötigt.');
}

export async function requireFactionManagement(interaction) {
  return requirePermission(interaction, isFactionManager, 'Dafür werden Fraktionsleitungs- oder Managementrechte benötigt.');
}

export async function requireEventManagement(interaction) {
  return requirePermission(interaction, isEventManager, 'Dafür werden Event-Management- oder Managementrechte benötigt.');
}


/** Exklusive Berechtigung für die neuen Teamverwaltungs-Befehle. */
export function isTeamManagement(member) {
  const requiredRoleId = env('TEAM_MANAGEMENT_COMMAND_ROLE_ID', '1572615490902294616');
  return Boolean(requiredRoleId && member?.roles?.cache?.has(requiredRoleId));
}

export async function requireTeamManagement(interaction) {
  if (isTeamManagement(interaction.member)) return true;
  const requiredRoleId = env('TEAM_MANAGEMENT_COMMAND_ROLE_ID', '1572615490902294616');
  await interaction.reply({
    content: 'Dafür benötigst du die Teamverwaltungsrolle <@&' + requiredRoleId + '>.',
    ephemeral: true,
    allowedMentions: { parse: [], roles: [] },
  });
  return false;
}
