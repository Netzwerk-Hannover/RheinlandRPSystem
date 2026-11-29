import { env, list } from '../core/config.js';
import { sendLog } from '../core/brand.js';

export default {
  name: 'autorole',
  async onMemberAdd(member, ctx) {
    const roleIds = [...new Set([...list('AUTOROLE_IDS'), env('RESIDENT_ROLE_ID'), '1572615490923401393'].filter(Boolean))];
    if (!roleIds.length) return;

    const results = await Promise.allSettled(roleIds.map(async (roleId) => {
      if (!/^\d{15,22}$/.test(roleId)) throw new Error(`Ungültige Rollen-ID: ${roleId}`);
      const role = await member.guild.roles.fetch(roleId);
      if (!role) throw new Error(`Rolle ${roleId} wurde auf dem Server nicht gefunden.`);
      if (member.roles.cache.has(roleId)) return role.name;
      await member.roles.add(role, 'Rheinland Netzwerk Autorolle');
      ctx.logger.info(`[AUTOROLE] Rolle "${role.name}" an ${member.user.tag} vergeben.`);
      return role.name;
    }));

    const failed = results.filter((result) => result.status === 'rejected');
    for (const result of failed) {
      ctx.logger.warn(`[AUTOROLE] Rolle konnte ${member.user.tag} nicht zugewiesen werden: ${result.reason?.message ?? result.reason}`);
    }
    if (failed.length) {
      await sendLog(ctx, 'SERVER_LOG_CHANNEL_ID', 'Autorollen nicht vollständig vergeben', `Mitglied: ${member}\nFehlgeschlagen: ${failed.length}/${roleIds.length}. Bitte Rollen-IDs, Bot-Rollenposition und die Berechtigung „Rollen verwalten“ prüfen.`);
    }
  },
};
