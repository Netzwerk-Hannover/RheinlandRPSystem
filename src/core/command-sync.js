import { REST, Routes } from 'discord.js';

const isSnowflake = (value) => /^\d{15,22}$/.test(String(value ?? ''));

function requiredOptionOrderErrors(command) {
  const issues = [];
  const inspect = (options, prefix) => {
    if (!Array.isArray(options) || !options.length) return;
    const areParameters = options.every((option) => option.type !== 1 && option.type !== 2);
    if (areParameters) {
      let optionalSeen = false;
      for (const option of options) {
        if (option.required === true && optionalSeen) {
          issues.push(prefix + '/' + option.name + ' ist Pflicht, steht aber hinter einer optionalen Option.');
        }
        if (option.required !== true) optionalSeen = true;
      }
    }
    for (const option of options) {
      if (Array.isArray(option.options)) inspect(option.options, prefix + '/' + option.name);
    }
  };
  inspect(command.options, '/' + command.name);
  return issues;
}

export function validateSlashCommands(commands) {
  if (!Array.isArray(commands) || commands.length === 0) throw new Error('Es wurden keine Slash-Commands aus den Modulen geladen.');
  if (commands.length > 100) throw new Error('Discord erlaubt höchstens 100 Guild-Commands; geladen wurden ' + commands.length + '.');

  const names = new Set();
  const issues = [];
  for (const command of commands) {
    if (!command?.name) {
      issues.push('Ein Slash-Command besitzt keinen Namen.');
      continue;
    }
    if (names.has(command.name)) issues.push('Slash-Command /' + command.name + ' ist doppelt.');
    names.add(command.name);
    issues.push(...requiredOptionOrderErrors(command));
  }
  if (issues.length) throw new Error('Slash-Command-Prüfung fehlgeschlagen:\\n- ' + issues.join('\\n- '));
  return true;
}

export async function registerSlashCommands({ token, applicationId, commandApplicationId, guildId, commands, logger }) {
  try {
    if (!token) throw new Error('DISCORD_TOKEN fehlt.');
    if (!isSnowflake(applicationId)) throw new Error('CLIENT_ID fehlt oder ist keine gültige Discord-Application-ID.');
    if (!isSnowflake(guildId)) throw new Error('GUILD_ID fehlt oder ist keine gültige Discord-Server-ID.');
    if (commandApplicationId && commandApplicationId !== applicationId) {
      throw new Error('COMMAND_APPLICATION_ID stimmt nicht mit CLIENT_ID überein. Beide müssen dieselbe Bot-Anwendung bezeichnen.');
    }
    validateSlashCommands(commands);

    const rest = new REST({ version: '10' }).setToken(token);
    const botUser = await rest.get(Routes.user());
    if (botUser?.id !== applicationId) {
      throw new Error('Der DISCORD_TOKEN gehört zur Anwendung ' + (botUser?.id ?? 'unbekannt') +
        ', CLIENT_ID ist aber ' + applicationId + '. Token und Client-ID gehören nicht zusammen.');
    }
    logger.info('[COMMANDS] Bot-Token bestätigt: Application-ID ' + applicationId + '.');

    const globalRoute = Routes.applicationCommands(applicationId);
    const guildRoute = Routes.applicationGuildCommands(applicationId, guildId);
    const oldGlobalCommands = await rest.get(globalRoute);
    const previousGuildCommands = await rest.get(guildRoute);

    if (Array.isArray(oldGlobalCommands) && oldGlobalCommands.length > 0) {
      await rest.put(globalRoute, { body: [] });
      logger.info('[COMMANDS] ' + oldGlobalCommands.length + ' alte globale Commands entfernt: ' +
        oldGlobalCommands.map((command) => '/' + command.name).join(', '));
    } else {
      logger.info('[COMMANDS] Keine alten globalen Commands vorhanden.');
    }

    await rest.put(guildRoute, { body: commands });
    const confirmed = await rest.get(guildRoute);
    const expected = commands.map((command) => String(command.name)).sort();
    const actual = (Array.isArray(confirmed) ? confirmed : []).map((command) => String(command.name)).sort();

    if (expected.length !== actual.length || expected.some((name, index) => name !== actual[index])) {
      const expectedSet = new Set(expected);
      const actualSet = new Set(actual);
      const missing = expected.filter((name) => !actualSet.has(name));
      const unexpected = actual.filter((name) => !expectedSet.has(name));
      throw new Error('Discord-Command-Abgleich unvollständig. Fehlend: ' +
        (missing.map((name) => '/' + name).join(', ') || 'keine') +
        '. Unerwartet: ' + (unexpected.map((name) => '/' + name).join(', ') || 'keine') + '.');
    }

    logger.info('[COMMANDS] Guild ' + guildId + ': ' + actual.length + '/' + expected.length +
      ' aktuelle Commands von Discord bestätigt: ' + actual.map((name) => '/' + name).join(', '));
    logger.info('[COMMANDS] Vorherige Guild-Commands: ' + (Array.isArray(previousGuildCommands) ? previousGuildCommands.length : 0) +
      '. Die Liste wurde vollständig ersetzt; entfernte Befehle bleiben nicht registriert.');
    return { count: actual.length, removedGlobal: Array.isArray(oldGlobalCommands) ? oldGlobalCommands.length : 0 };
  } catch (error) {
    error.commandSyncFailure = true;
    throw error;
  }
}
