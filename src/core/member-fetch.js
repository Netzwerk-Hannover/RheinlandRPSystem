const PAGE_SIZE = 1000;

/**
 * Holt Mitglieder per REST-Pagination statt Gateway Request Guild Members (Opcode 8).
 * Das Ergebnis wird pro Prozess wiederverwendet; discord.js aktualisiert den Cache
 * anschließend über die normalen Guild-Member-Gateway-Events.
 */
export async function fetchGuildMemberSnapshot(ctx, guild) {
  if (ctx.guildMemberSnapshot?.guildId === guild.id) {
    return ctx.guildMemberSnapshot.members;
  }
  if (ctx.guildMemberSnapshotPromise) {
    const current = ctx.guildMemberSnapshotPromise;
    const snapshot = await current;
    if (snapshot.guildId === guild.id) return snapshot.members;
  }

  const promise = (async () => {
    const members = new Map();
    let after;

    while (true) {
      const page = await guild.members.list({
        limit: PAGE_SIZE,
        ...(after ? { after } : {}),
      });

      for (const [id, member] of page) members.set(id, member);

      if (page.size < PAGE_SIZE) break;

      const lastId = page.last()?.id;
      if (!lastId || lastId === after) {
        throw new Error('Die Discord-Mitgliederliste lieferte keinen neuen Pagination-Cursor.');
      }
      after = lastId;
    }

    // Übernehme Events, die während der Pagination bereits im Cache angekommen sind.
    for (const [id, member] of guild.members.cache) members.set(id, member);

    const snapshot = { guildId: guild.id, members };
    ctx.guildMemberSnapshot = snapshot;
    ctx.logger.info('[MEMBERS] REST-Bestandsabgleich abgeschlossen: ' + members.size + ' Mitglieder. Kein Gateway-Opcode-8-Vollabruf verwendet.');
    return snapshot;
  })();

  ctx.guildMemberSnapshotPromise = promise;
  try {
    const snapshot = await promise;
    return snapshot.members;
  } finally {
    if (ctx.guildMemberSnapshotPromise === promise) ctx.guildMemberSnapshotPromise = null;
  }
}
