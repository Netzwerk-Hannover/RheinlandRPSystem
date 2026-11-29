import { SlashCommandBuilder } from 'discord.js';
import { attachAsset, brandedEmbed } from '../core/brand.js';

export default {
  name: 'hilfe',
  commands: [new SlashCommandBuilder().setName('help').setDescription('Zeigt die verfügbaren Rheinland-Netzwerk-Befehle').toJSON()],
  async execute(i) {
    const fields = [
      { name: 'Allgemein', value: '`/regelwerk` · `/servercode` · `/help`' },
      { name: 'Support', value: '`/ticketinfo` · `/support` · `/anliegen` · `/bewerbung` · `/icrechte`' },
      { name: 'Teamverwaltung', value: '`/teamjoin` · `/teamkick` · `/uprank` · `/derank` · `/teamwarn`' },
      { name: 'Team und Schichten', value: '`/einstempeln` · `/ausstempeln` · `/schichtstatus` · `/schichtzeit` · `/schichtliste`' },
      { name: 'Fraktionen', value: '`/fraktion` · `/frakliste` · `/fraknews` · `/fraktion-beantragen`' },
      { name: 'Leitstelle', value: '`/einsatz`' },
      { name: 'Community', value: '`/zeitung`' },
      { name: 'Moderation und Verwaltung', value: '`/warn` · `/timeout` · `/untimeout` · `/kick` · `/ban` · `/purge` · `/slowmode` · `/botdm` · `/massrole`' },
    ];
    await i.reply(await attachAsset({
      embeds: [brandedEmbed('Rheinland Netzwerk • Befehle', 'Die verfügbaren Befehle hängen von deinen Rollen und den aktivierten Modulen ab.', { fields })],
      ephemeral: true,
    }, 'Hilfe'));
  },
};
