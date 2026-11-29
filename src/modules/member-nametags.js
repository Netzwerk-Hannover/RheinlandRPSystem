import { PermissionFlagsBits } from 'discord.js';
import { env } from '../core/config.js';
import { fetchGuildMemberSnapshot } from '../core/member-fetch.js';

const pendingNicknames = new Map();
const activeReconciliations = new Set();
const NICKNAME_LIMIT = 32;

function memberType(member) {
  if (env('SERVER_TEAM_ROLE_ID', '1572615490910687348') && member.roles.cache.has(env('SERVER_TEAM_ROLE_ID', '1572615490910687348'))) return 'RN';
  if (env('RESIDENT_ROLE_ID', '1572615490923401389') && member.roles.cache.has(env('RESIDENT_ROLE_ID', '1572615490923401389'))) return 'Bürger';
  return null;
}

function prefixedNickname(type, baseName) {
  const prefix = type === 'RN' ? 'RN ✗ ' : 'Bürger ✗ ';
  return Array.from(prefix + baseName.trim()).slice(0, NICKNAME_LIMIT).join('');
}

async function setManagedNickname(member, ctx, state, nickname, reason) {
  const botMember = member.guild.members.me;
  if (!botMember?.permissions?.has(PermissionFlagsBits.ManageNicknames) || !member.manageable) {
    ctx.logger.warn('[NAMETAG] Fehlende Berechtigung oder Rollenposition für ' + member.id + '. Nickname wurde nicht geändert.');
    return;
  }
  state.managedNickname = nickname;
  state.updatedAt = Date.now();
  await ctx.db.set('memberNameTags', member.id, state);
  pendingNicknames.set(member.id, nickname);
  const pendingCleanup = setTimeout(() => pendingNicknames.delete(member.id), 15000);
  pendingCleanup.unref?.();
  try {
    await member.setNickname(nickname, reason);
  } catch (error) {
    pendingNicknames.delete(member.id);
    clearTimeout(pendingCleanup);
    state.managedNickname = member.nickname ?? null;
    await ctx.db.set('memberNameTags', member.id, state);
    ctx.logger.warn('[NAMETAG] Nickname für ' + member.id + ' konnte nicht gesetzt werden: ' + error.message);
  }
}

async function reconcileMember(member, ctx, source = 'update') {
  if (!member || member.user?.bot || activeReconciliations.has(member.id)) return;
  activeReconciliations.add(member.id);
  try {
    const current = member;
    let state = ctx.db.get('memberNameTags', current.id);

    if (state?.manualOverride) return;
    if (state?.managedNickname !== undefined && state.managedNickname !== null && current.nickname !== state.managedNickname) {
      state.manualOverride = true;
      state.manualNickname = current.nickname ?? null;
      state.manualOverrideAt = Date.now();
      await ctx.db.set('memberNameTags', current.id, state);
      ctx.logger.info('[NAMETAG] Manuell geänderter Nickname wird geschützt: ' + current.id);
      return;
    }

    if (!state && current.nickname) {
      await ctx.db.set('memberNameTags', current.id, {
        manualOverride: true,
        manualNickname: current.nickname,
        manualOverrideAt: Date.now(),
      });
      return;
    }

    if (!state) {
      const globalName = current.user.globalName?.trim();
      if (!globalName) {
        ctx.logger.warn('[NAMETAG] Kein Discord-Spitzname/globaler Anzeigename für ' + current.id + '; Anmeldename wird bewusst nicht als Ersatz verwendet.');
        return;
      }
      state = {
        baseName: globalName,
        originalNickname: current.nickname ?? null,
        managedNickname: null,
        manualOverride: false,
        createdAt: Date.now(),
      };
    }

    const type = memberType(current);
    if (type) {
      if (!state.baseName) {
        state.baseName = current.user.globalName?.trim() ?? '';
        if (!state.baseName) return;
      }
      const desired = prefixedNickname(type, state.baseName);
      if (current.nickname !== desired) {
        await setManagedNickname(current, ctx, state, desired, 'Rheinland Netzwerk Nametag-System');
      } else {
        state.managedNickname = desired;
        await ctx.db.set('memberNameTags', current.id, state);
      }
      return;
    }

    if (state.managedNickname !== null && state.managedNickname !== undefined && current.nickname === state.managedNickname) {
      const original = state.originalNickname ?? null;
      pendingNicknames.set(current.id, original);
      const pendingCleanup = setTimeout(() => pendingNicknames.delete(current.id), 15000);
      pendingCleanup.unref?.();
      try {
        await current.setNickname(original, 'Rheinland Netzwerk Nametag-Rolle entfernt');
        await ctx.db.delete('memberNameTags', current.id);
      } catch (error) {
        pendingNicknames.delete(current.id);
        clearTimeout(pendingCleanup);
        ctx.logger.warn('[NAMETAG] Ursprünglicher Nickname für ' + current.id + ' konnte nicht wiederhergestellt werden: ' + error.message);
      }
      return;
    }

    if (!state.managedNickname) await ctx.db.delete('memberNameTags', current.id);
  } finally {
    activeReconciliations.delete(member.id);
  }
}

export default {
  name: 'member-nametags',
  async setup(ctx) {
    const guildId = env('GUILD_ID');
    const guild = guildId ? await ctx.client.guilds.fetch(guildId).catch((error) => {
      ctx.logger.error('[NAMETAG] Server konnte für den Bestandsabgleich nicht geladen werden: ' + error.message);
      return null;
    }) : null;
    if (!guild) return;

    // Zuerst den gemeinsamen REST-Bestand laden, damit Teamliste und Nametags
    // denselben Snapshot nutzen, auch wenn Spitznamen verwalten gerade fehlt.
    const members = await fetchGuildMemberSnapshot(ctx, guild).catch((error) => {
      ctx.logger.error('[NAMETAG] REST-Bestandsabgleich konnte nicht vollständig geladen werden: ' + error.message);
      return null;
    });
    if (!members) return;

    const botMember = guild.members.me ?? await guild.members.fetch(ctx.client.user.id).catch(() => null);
    if (!botMember?.permissions?.has(PermissionFlagsBits.ManageNicknames)) {
      ctx.logger.warn('[NAMETAG] Die Bot-Rolle benötigt „Spitznamen verwalten“. Nametag-Änderungen werden übersprungen; die Teamliste kann den geladenen Mitgliederbestand weiterhin nutzen.');
      return;
    }

    let changed = 0;
    for (const member of members.values()) {
      if (member.user.bot || !guild.members.cache.has(member.id)) continue;
      const before = member.nickname;
      await reconcileMember(member, ctx, 'startup');
      const afterState = ctx.db.get('memberNameTags', member.id);
      if (afterState?.managedNickname && afterState.managedNickname !== before) changed += 1;
    }
    ctx.logger.info('[NAMETAG] Bestandsabgleich abgeschlossen. Mitglieder geprüft: ' + members.size + ' | Nametags gesetzt/aktualisiert: ' + changed + '.');
  },
  async onMemberAdd(member, ctx) {
    if (member.guild.id !== env('GUILD_ID')) return;
    await reconcileMember(member, ctx, 'join');
  },
  async onMemberUpdate(oldMember, newMember, ctx) {
    if (newMember.guild.id !== env('GUILD_ID')) return;
    if (oldMember.nickname !== newMember.nickname) {
      const isOurChange = pendingNicknames.has(newMember.id) && pendingNicknames.get(newMember.id) === (newMember.nickname ?? null);
      if (isOurChange) {
        pendingNicknames.delete(newMember.id);
        return;
      }

      let state = ctx.db.get('memberNameTags', newMember.id);
      if (!state) {
        state = { manualOverride: true, manualNickname: newMember.nickname ?? null, manualOverrideAt: Date.now() };
      } else {
        state.manualOverride = true;
        state.manualNickname = newMember.nickname ?? null;
        state.manualOverrideAt = Date.now();
      }
      await ctx.db.set('memberNameTags', newMember.id, state);
      ctx.logger.info('[NAMETAG] Manuelle Nickname-Änderung erkannt; automatische Überschreibung deaktiviert für ' + newMember.id + '.');
      return;
    }
    await reconcileMember(newMember, ctx, 'role-update');
  },
  async onMemberRemove(member, ctx) {
    await ctx.db.delete('memberNameTags', member.id);
  },
};
