import { readFile } from 'node:fs/promises';
import { EmbedBuilder } from 'discord.js';
import { env } from './config.js';
import { applicationEmojiText } from './emojis.js';

const missingAssets = new Set();

const channelAssetRules = [
  [/TEAM_REQUIREMENTS/i, 'Voraussetzungen.png'],
  [/FRACTION_APPLICATION/i, 'Fraktionsbewerbung.png'],
  [/APPLICATION/i, 'Bewerbung.png'],
];

const assetRules = [
  [/fraktionsbewerbung|fraktion.{0,20}(beantrag|bewerb)/i, 'Fraktionsbewerbung.png'],
  [/discord.{0,12}regelwerk/i, 'Discord-Regelwerk.png'],
  [/ingame.{0,12}regelwerk/i, 'Ingame-Regelwerk.png'],
  [/team.{0,12}regelwerk/i, 'Team-Regelwerk.png'],
  [/content.{0,12}creator.{0,12}regelwerk/i, 'Content-Creator-Regelwerk.png'],
  [/voraussetzungen?|anforderungen/i, 'Voraussetzungen.png'],
  [/willkommen|begr[uü]ssung|welcome/i, 'Willkommen.png'],
  [/verlassen|abschied|leave/i, 'Verlassen.png'],
  [/boost|booster/i, 'Boost.png'],
  [/verify|verifizierung|sicherheitspr[uü]fung/i, 'Verify.png'],
  [/server.?code|beitrittsanleitung/i, 'Servercode.png'],
  [/safe.?zones?|safezones?/i, 'Safezones.png'],
  [/ticket/i, 'Ticket.png'],
  [/support/i, 'Support.png'],
  [/faq/i, 'FAQ.png'],
  [/bug|fehlerbericht/i, 'Bug.png'],
  [/vorschlag|suggestion/i, 'Vorschlaege.png'],
  [/team.?bewerbung|bewerbung.{0,20}team/i, 'Bewerbung.png'],
  [/teamliste|team.?uebersicht|team.?übersicht/i, 'Teamliste.png'],
  [/teambesprech|team.?meeting/i, 'Teambesprechung.png'],
  [/schichtuebersicht|schicht.?übersicht/i, 'Schichtuebersicht.png'],
  [/schichtsystem|schicht/i, 'Schichtsystem.png'],
  [/fraktionsnews/i, 'Fraktionsnews.png'],
  [/fraktion/i, 'Fraktionen.png'],
  [/leitstelle|einsatzmeldung|einsatzsystem/i, 'Leitstelle.png'],
  [/einf[uü]hrung/i, 'Einfuehrung.png'],
  [/self.?roles?|selbstrollen|rollenwahl/i, 'Selfroles.png'],
  [/zeitung|neuigkeiten|\bnews\b/i, 'News.png'],
  [/moderation|modlog/i, 'Moderation.png'],
  [/hilfe|befehlsuebersicht|befehlsübersicht|\bhelp\b/i, 'Hilfe.png'],
  [/ic.?rechte/i, 'IC-Rechte.png'],
  [/botnachricht|bot.?dm/i, 'Botnachricht.png'],
];

function assetFor(title, channelEnv = '') {
  const channel = String(channelEnv ?? '');
  for (const [pattern, filename] of channelAssetRules) {
    if (pattern.test(channel)) return filename;
  }

  const normalizedTitle = String(title ?? '');
  for (const [pattern, filename] of assetRules) {
    if (pattern.test(normalizedTitle)) return filename;
  }
  return null;
}

const COMPONENTS_V2_FLAG = 1 << 15;

// Increment this revision whenever the shared message layout changes.
// The migration module then edits already published bot-owned embeds.
export const EMBED_LAYOUT_REVISION = 'components-v2-no-accent-application-emojis-3';

const EMBED_TITLE_EMOJI_RULES = [
  { pattern: /honeypot|anti.?raid|anti.?nuke|anti.?spam|gesperrt|sperre|zugriff verweigert/i, key: 'lockRed' },
  { pattern: /bug|fehlerbericht|fehler melden/i, key: 'bug' },
  { pattern: /abgelehnt|fehlgeschlagen|nicht korrekt|nicht gefunden|ungültig|\berror\b/i, key: 'xAnimatedRed' },
  { pattern: /angenommen|erfolgreich|abgeschlossen|gespeichert|erstellt|gestartet|aktiviert|freigeschaltet|korrekt|bestanden|online/i, key: 'checkAnimatedGreen' },
  { pattern: /teamwarn|verwarn|regelwerk|regelverstoß|moderation|warnung|sicherheitswarn/i, key: 'warningAnimated' },
  { pattern: /ticket/i, key: 'ticket' },
  { pattern: /bewertung|feedback|trophäe|boost/i, key: 'trophy' },
  { pattern: /support/i, key: 'supporter' },
  { pattern: /verifizierung|verify|captcha|sicherheitsprüfung/i, key: 'unlockGreen' },
  { pattern: /bewerbung|beantragung|bewerben/i, key: 'person' },
  { pattern: /willkommen|begrüßung|beitritt|teamjoin|neu beigetreten/i, key: 'handshakeAnimated' },
  { pattern: /verlassen|abschied|teamkick|gekickt|entfernt|entlassen/i, key: 'redDotAnimated' },
  { pattern: /gelöscht|delete|papierkorb/i, key: 'trashRed' },
  { pattern: /vorschlag|abstimmung|stimme/i, key: 'poll' },
  { pattern: /zeitung|neuigkeiten|ankündigung|\bnews\b|server.?code|internet|leitstelle|einsatz/i, key: 'web' },
  { pattern: /discord/i, key: 'discord' },
  { pattern: /safe.?zone/i, key: 'lockRed' },
  { pattern: /schicht|dienst|teamliste|teambesprech|team.?rang|teamverwaltung|rang geändert|befördert|herabgestuft/i, key: 'updateHammers' },
  { pattern: /fraktion|server.?information|kanal|datei|backup|archiv|hilfe|befehle|einführung|selfroles|rollenwahl/i, key: 'folder' },
  { pattern: /ic.?rechte|person|mitglied|nickname|nametag/i, key: 'person' },
];

function decorateEmbedTitle(title, explicitKey = null) {
  const value = String(title ?? '').trim();
  if (!value) return value;
  if (/^<(?:a)?:[a-zA-Z0-9_]+:\d+>\s*/.test(value)) return value.slice(0, 256);
  const key = explicitKey ?? EMBED_TITLE_EMOJI_RULES.find(({ pattern }) => pattern.test(value))?.key;
  const marker = key ? applicationEmojiText(null, key) : '';
  return (marker ? marker + ' ' : '') + value;
}

function decorateV2TextContent(content) {
  if (typeof content !== 'string' || !content) return content;
  return content.replace(/^## (.+)$/m, (_match, title) => '## ' + decorateEmbedTitle(title));
}

function decorateV2Components(components) {
  return (components ?? []).map((component) => {
    const data = component?.toJSON?.() ?? component;
    if (!data || typeof data !== 'object') return data;
    const updated = { ...data };
    if (updated.type === 10 && typeof updated.content === 'string') {
      updated.content = decorateV2TextContent(updated.content);
    }
    if (Array.isArray(updated.components)) updated.components = decorateV2Components(updated.components);
    return updated;
  });
}

function embedData(embed) {
  return embed?.toJSON?.() ?? embed?.data ?? embed ?? {};
}

function fileName(file) {
  return file?.name ?? file?.attachment?.name ?? file?.data?.name ?? null;
}

function mediaUrl(url, attachments = [], files = []) {
  if (typeof url !== 'string' || !url) return null;
  if (!url.startsWith('attachment://')) return url;
  const name = url.slice('attachment://'.length);
  const existing = attachments.find((item) => item?.name === name);
  if (existing?.url) return existing.url;
  if (files.some((file) => fileName(file) === name)) return url;
  return null;
}

function timestampText(timestamp) {
  if (!timestamp) return '';
  const unix = Math.floor(new Date(timestamp).getTime() / 1000);
  return Number.isFinite(unix) ? '<t:' + unix + ':F>' : '';
}

function embedText(data) {
  const parts = [];
  if (data.author?.name) parts.push('-# ' + data.author.name);
  if (data.title) {
    const decoratedTitle = decorateEmbedTitle(data.title);
    const title = data.url ? '[' + decoratedTitle + '](' + data.url + ')' : decoratedTitle;
    parts.push('## ' + title);
  }
  if (data.description) parts.push(data.description);
  for (const field of data.fields ?? []) {
    const name = String(field.name ?? '').trim();
    const value = String(field.value ?? '').trim();
    if (name || value) parts.push((name ? '**' + name + '**\n' : '') + value);
  }
  const footer = String(data.footer?.text ?? '').trim();
  const timestamp = timestampText(data.timestamp);
  if (footer || timestamp) parts.push('-# ' + [footer, timestamp].filter(Boolean).join(' • '));
  return parts.filter(Boolean).join('\n\n');
}

function takeText(text, budget) {
  if (!text || budget.remaining <= 0) return null;
  const value = String(text).slice(0, budget.remaining);
  budget.remaining -= value.length;
  return value ? { type: 10, content: value } : null;
}

function serializeComponent(component) {
  return component?.toJSON?.() ?? component;
}

/**
 * Converts classic Discord embeds into Components V2 containers.
 * An explicit null accent_color means that the container has no accent bar.
 * The legacy embeds/content keys are removed, as required by Components V2.
 */
export function toComponentsV2Payload(payload, { attachments = [] } = {}) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.embeds) || payload.embeds.length === 0) {
    return payload;
  }

  const fullText = [
    ...(payload.content ? [String(payload.content)] : []),
    ...payload.embeds.map((embed) => embedText(embedData(embed))),
  ].filter(Boolean).join('\n\n');
  const tooLong = fullText.length > 4000;
  const budget = { remaining: tooLong ? 3200 : 4000 };
  const components = [];
  const content = takeText(payload.content, budget);
  if (content) components.push(content);

  const files = [...(payload.files ?? [])];
  for (const embed of payload.embeds) {
    const data = embedData(embed);
    const body = takeText(embedText(data), budget);
    const children = [];
    const thumbnail = mediaUrl(data.thumbnail?.url, attachments, files);
    const image = mediaUrl(data.image?.url, attachments, files);

    if (body && thumbnail) {
      children.push({
        type: 9,
        components: [body],
        accessory: { type: 11, media: { url: thumbnail } },
      });
    } else if (body) {
      children.push(body);
    } else if (thumbnail) {
      children.push({ type: 12, items: [{ media: { url: thumbnail } }] });
    }

    if (image) children.push({ type: 12, items: [{ media: { url: image } }] });

    if (children.length) {
      components.push({
        type: 17,
        accent_color: null,
        components: children,
      });
    }
  }

  if (tooLong) {
    const filename = 'rheinland-embed-inhalt-' + Date.now() + '.txt';
    files.push({ attachment: Buffer.from(fullText, 'utf8'), name: filename });
    const firstContainer = components.find((component) => component.type === 17);
    const fileComponent = { type: 13, file: { url: 'attachment://' + filename } };
    if (firstContainer) firstContainer.components.push(fileComponent);
    else components.push(fileComponent);
    const note = takeText('-# Der vollständige Inhalt ist zusätzlich als Textdatei angehängt.', budget);
    if (note) components.unshift(note);
  }

  for (const component of payload.components ?? []) components.push(serializeComponent(component));

  const currentFlags = typeof payload.flags === 'number'
    ? payload.flags
    : Number(payload.flags?.bitfield ?? 0);
  const { content: _content, embeds: _embeds, components: _oldComponents, flags: _flags, ...rest } = payload;

  return {
    ...rest,
    ...(tooLong ? { files } : {}),
    flags: currentFlags | COMPONENTS_V2_FLAG,
    components,
  };
}

export function toComponentsV2MessageEdit(message) {
  const attachments = [...(message.attachments?.values?.() ?? [])];
  const isV2 = Boolean((message.flags?.bitfield ?? 0) & COMPONENTS_V2_FLAG);
  let payload;

  if (isV2) {
    // When the layout revision changes, re-edit already migrated messages too.
    // Re-apply a null accent to every container while preserving all text,
    // media references, action rows, select menus and attachments.
    const components = decorateV2Components(message.components).map((component) =>
      component?.type === 17 ? { ...component, accent_color: null } : component,
    );
    payload = {
      flags: COMPONENTS_V2_FLAG,
      components,
      allowedMentions: { parse: [] },
    };
  } else {
    payload = toComponentsV2Payload({
      content: message.content || undefined,
      embeds: message.embeds,
      components: message.components,
      flags: COMPONENTS_V2_FLAG,
      allowedMentions: { parse: [] },
    }, { attachments });
  }

  // Explicitly clear classic message fields while enabling Components V2.
  // discord.js otherwise may serialize its default empty content value on edit,
  // which Discord rejects together with IS_COMPONENTS_V2.
  payload.content = null;
  payload.embeds = [];

  if (attachments.length) {
    payload.attachments = attachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.name,
      ...(attachment.description ? { description: attachment.description } : {}),
    }));
  }
  return payload;
}

export async function attachAsset(payload, title, channelEnv = '') {
  const filename = assetFor(title, channelEnv);
  if (!filename || !Array.isArray(payload?.embeds) || !payload.embeds[0]) {
    return toComponentsV2Payload(payload);
  }

  const embeds = [...payload.embeds];
  const first = embeds[0];
  const data = embedData(first);
  if (data.image?.url) return toComponentsV2Payload(payload);

  try {
    const attachment = await readFile(new URL('../../assets/' + filename, import.meta.url));
    if (typeof first.setImage === 'function') first.setImage('attachment://' + filename);
    else embeds[0] = { ...data, image: { url: 'attachment://' + filename } };
    return toComponentsV2Payload({
      ...payload,
      embeds,
      files: [...(payload.files ?? []), { attachment, name: filename }],
    });
  } catch (error) {
    if (!missingAssets.has(filename)) {
      missingAssets.add(filename);
      console.warn('[ASSETS] Datei assets/' + filename + ' fehlt. Das passende Bild wird ohne Grafik gesendet.');
    }
    return toComponentsV2Payload(payload);
  }
}

export function brandedEmbed(title, description = '', options = {}) {
  const decoratedTitle = decorateEmbedTitle(title, options.emojiKey);
  const embed = new EmbedBuilder()
    .setTitle(decoratedTitle.slice(0, 256))
    .setDescription(String(description).slice(0, 4096))
    .setFooter({ text: 'Rheinland Netzwerk - V2  •   Roleplay Server mit Niveau •  Since 2025' })
    .setTimestamp();
  if (options.fields?.length) embed.addFields(options.fields.slice(0, 25));
  if (options.image) embed.setImage(options.image);
  if (options.thumbnail) embed.setThumbnail(options.thumbnail);
  if (options.url) embed.setURL(options.url);
  return embed;
}

export async function sendLog(ctx, channelEnv, title, description, options = {}) {
  const channelId = env(channelEnv);
  if (!channelId) return null;
  try {
    const channel = await ctx.client.channels.fetch(channelId);
    if (!channel?.isTextBased()) return null;
    const payload = await attachAsset({
      embeds: [brandedEmbed(title, description, options)],
      allowedMentions: { parse: [], users: [], roles: [] },
    }, title, channelEnv);
    return await channel.send(payload);
  } catch (error) {
    ctx.logger.warn(`[LOG:${channelEnv}] ${error.message}`);
    return null;
  }
}

function messageHasPanelTitle(message, title) {
  if (message.embeds?.some((embed) => embed.title === title)) return true;
  const componentData = (message.components ?? []).map(serializeComponent);
  return JSON.stringify(componentData).includes(title);
}

export async function sendPanel(ctx, key, channelEnv, payload) {
  const channelId = env(channelEnv);
  if (!channelId) return null;
  try {
    const channel = await ctx.client.channels.fetch(channelId);
    if (!channel?.isTextBased() || !channel.messages) return null;

    const panelTitle = embedData(payload.embeds?.[0])?.title ?? null;
    payload = await attachAsset(payload, panelTitle, channelEnv);

    const messageId = ctx.db.get('panels', key);
    let panelMessage = messageId
      ? await channel.messages.fetch(messageId).catch(() => null)
      : null;

    let duplicates = [];
    if (panelTitle) {
      const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
      duplicates = recent
        ? [...recent.values()].filter((message) =>
          message.author?.id === ctx.client.user.id && messageHasPanelTitle(message, panelTitle))
        : [];
      if (!panelMessage) {
        panelMessage = duplicates.sort((a, b) => a.createdTimestamp - b.createdTimestamp)[0] ?? null;
      }
    }

    if (panelMessage) {
      await panelMessage.edit(payload);
      await ctx.db.set('panels', key, panelMessage.id);
      for (const duplicate of duplicates) {
        if (duplicate.id !== panelMessage.id) {
          await duplicate.delete().catch((error) =>
            ctx.logger.warn('[PANEL:' + key + '] Doppelte Panel-Nachricht konnte nicht entfernt werden: ' + error.message));
        }
      }
      return panelMessage;
    }

    const message = await channel.send(payload);
    await ctx.db.set('panels', key, message.id);
    return message;
  } catch (error) {
    ctx.logger.warn('[PANEL:' + key + '] ' + error.message);
    return null;
  }
}

export async function safeReply(interaction, payload) {
  payload = toComponentsV2Payload(payload);
  try {
    if (interaction.deferred || interaction.replied) return await interaction.followUp(payload);
    return await interaction.reply(payload);
  } catch (error) {
    if (error.code !== 10062 && error.code !== 40060) throw error;
    return null;
  }
}
