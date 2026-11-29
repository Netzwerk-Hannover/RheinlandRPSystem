export const env = (name, fallback = '') => {
  const value = process.env[name];
  return value === undefined || value === null || value.trim() === '' ? fallback : value.trim();
};

export const bool = (name, fallback = false) => {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'ja', 'on'].includes(value.trim().toLowerCase());
};

export const int = (name, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  const raw = Number.parseInt(env(name, String(fallback)), 10);
  return Number.isFinite(raw) ? Math.min(max, Math.max(min, raw)) : fallback;
};

export const list = (name) => env(name).split(',').map((part) => part.trim()).filter(Boolean);
export const firstId = (name) => env(name) || null;
export const csvWords = (name) => list(name).map((item) => item.toLowerCase());

const isDiscordRoleId = (value) => /^\d{15,22}$/.test(value ?? '');
const uniqueRoleIds = (values) => [...new Set(values.filter(isDiscordRoleId))];

/**
 * Die Reihenfolge ist die verbindliche Teamhierarchie: Rang 1 ist am höchsten.
 * Die Rang-IDs werden einzeln in der .env gepflegt, damit sie eindeutig bleiben.
 */
export const TEAM_ROLE_DEFINITIONS = Object.freeze([
  { key: 'projectOwner', label: 'Projektinhaber', envKey: 'TEAM_ROLE_PROJECT_OWNER_ID', groups: ['owner', 'management'] },
  { key: 'deputyProjectOwner', label: 'Stv. Projektinhaber', envKey: 'TEAM_ROLE_DEPUTY_PROJECT_OWNER_ID', groups: ['owner', 'management'] },
  { key: 'projectLead', label: 'Projektleitung', envKey: 'TEAM_ROLE_PROJECT_LEAD_ID', groups: ['management'] },
  { key: 'deputyProjectLead', label: 'Stv. Projektleitung', envKey: 'TEAM_ROLE_DEPUTY_PROJECT_LEAD_ID', groups: ['management'] },
  { key: 'management', label: 'Management', envKey: 'TEAM_ROLE_MANAGEMENT_ID', groups: ['management'] },
  { key: 'deputyManagement', label: 'Stv. Management', envKey: 'TEAM_ROLE_DEPUTY_MANAGEMENT_ID', groups: ['management'] },
  { key: 'teamLead', label: 'Teamleitung', envKey: 'TEAM_ROLE_TEAM_LEAD_ID', groups: ['management'] },
  { key: 'deputyTeamLead', label: 'Stv. Teamleitung', envKey: 'TEAM_ROLE_DEPUTY_TEAM_LEAD_ID', groups: ['management'] },
  { key: 'factionManagement', label: 'Fraktionverwaltung', envKey: 'TEAM_ROLE_FACTION_MANAGEMENT_ID', groups: ['faction'] },
  { key: 'eventManager', label: 'Eventmanager', envKey: 'TEAM_ROLE_EVENT_MANAGER_ID', groups: ['events'] },
  { key: 'deputyEventManager', label: 'Stv. Eventmanager', envKey: 'TEAM_ROLE_DEPUTY_EVENT_MANAGER_ID', groups: ['events'] },
  { key: 'headAdmin', label: 'Head Admin', envKey: 'TEAM_ROLE_HEAD_ADMIN_ID', groups: ['admin'] },
  { key: 'admin', label: 'Admin', envKey: 'TEAM_ROLE_ADMIN_ID', groups: ['admin'] },
  { key: 'testAdmin', label: 'Test Admin', envKey: 'TEAM_ROLE_TEST_ADMIN_ID', groups: ['testAdmin'] },
  { key: 'headModerator', label: 'Head Moderator', envKey: 'TEAM_ROLE_HEAD_MODERATOR_ID', groups: ['moderation'] },
  { key: 'moderator', label: 'Moderator', envKey: 'TEAM_ROLE_MODERATOR_ID', groups: ['moderation'] },
  { key: 'testModerator', label: 'Test Moderator', envKey: 'TEAM_ROLE_TEST_MODERATOR_ID', groups: ['testModeration'] },
  { key: 'headSupporter', label: 'Head Supporter', envKey: 'TEAM_ROLE_HEAD_SUPPORTER_ID', groups: ['support'] },
  { key: 'supporter', label: 'Supporter', envKey: 'TEAM_ROLE_SUPPORTER_ID', groups: ['support'] },
  { key: 'testSupporter', label: 'Test Supporter', envKey: 'TEAM_ROLE_TEST_SUPPORTER_ID', groups: ['support'] },
]);

/**
 * Gibt die Rollen in der fest definierten Rangfolge zurück.
 * Solange mindestens eine der neuen TEAM_ROLE_*_ID-Variablen gesetzt ist,
 * werden die einzelnen Variablen verwendet. Die alte CSV-Variable bleibt
 * als Rückwärtskompatibilität für ältere .env-Dateien erhalten.
 */
export function teamHierarchyEntries() {
  const individualEntries = TEAM_ROLE_DEFINITIONS
    .map((definition) => ({ ...definition, roleId: env(definition.envKey) }))
    .filter((definition) => isDiscordRoleId(definition.roleId));
  if (individualEntries.length) return individualEntries;

  // Rückwärtskompatibilität: alte Konfigurationen besitzen nur eine ID-Liste.
  return uniqueRoleIds(list('TEAM_HIERARCHY_ROLE_IDS')).map((roleId, index) => ({
    key: `legacy${index}`,
    label: `Teamrang ${index + 1}`,
    roleId,
    groups: [],
  }));
}

export function teamHierarchyRoleIds() {
  return teamHierarchyEntries().map(({ roleId }) => roleId);
}

/** Alle Teamränge plus zusätzliche, ältere TEAM_ROLE_IDS-Einträge. */
export function teamRoleIds() {
  return uniqueRoleIds([...teamHierarchyRoleIds(), ...list('TEAM_ROLE_IDS')]);
}

export function teamRoleConfigStatus() {
  const assigned = new Map();
  const issues = [];
  let configured = 0;

  for (const definition of TEAM_ROLE_DEFINITIONS) {
    const value = env(definition.envKey);
    if (!value) continue;
    configured += 1;
    if (!isDiscordRoleId(value)) {
      issues.push(`${definition.envKey} enthält keine gültige Discord-Rollen-ID.`);
      continue;
    }
    if (assigned.has(value)) {
      issues.push(`${definition.envKey} und ${assigned.get(value)} verwenden dieselbe Rollen-ID.`);
    } else {
      assigned.set(value, definition.envKey);
    }
  }

  const legacyConfigured = configured === 0 && uniqueRoleIds(list('TEAM_HIERARCHY_ROLE_IDS')).length > 0;
  return { configured, total: TEAM_ROLE_DEFINITIONS.length, legacyConfigured, issues };
}

/** Rollen einer Funktionsgruppe, ergänzt um die konfigurierten Einzel-IDs. */
export function teamRankRoleIdsForGroup(group) {
  return uniqueRoleIds(TEAM_ROLE_DEFINITIONS
    .filter((definition) => definition.groups.includes(group))
    .map(({ envKey }) => env(envKey)));
}

export function parseSelfRoles() {
  return env('SELFROLE_OPTIONS').split(',').map((entry) => {
    const [label, roleId] = entry.split('|').map((part) => part?.trim());
    return label && isDiscordRoleId(roleId ?? '') ? { label, roleId } : null;
  }).filter(Boolean).slice(0, 25);
}
