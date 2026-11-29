import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = path.join(root, 'src', 'modules');
const coreDirectory = path.join(root, 'src', 'core');
const coreFiles = (await readdir(coreDirectory)).filter((file) => file.endsWith('.js')).sort();
const entries = await readdir(directory, { withFileTypes: true });
const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).map((entry) => entry.name).sort();
const unexpectedEntries = entries.filter((entry) => !entry.isFile() || !entry.name.endsWith('.js'));
const moduleNames = new Map();
const commandNames = new Map();
const forbiddenCommands = new Set(['faq', 'blacklist', 'teamupdate', 'downrank']);

function checkRequiredOptionOrder(command) {
  const issues = [];
  const inspect = (options, prefix) => {
    if (!Array.isArray(options) || !options.length) return;
    const areParameters = options.every((option) => option.type !== 1 && option.type !== 2);
    if (areParameters) {
      let optionalSeen = false;
      for (const option of options) {
        if (option.required === true && optionalSeen) issues.push(prefix + '/' + option.name + ' ist Pflicht, steht aber hinter einer optionalen Option.');
        if (option.required !== true) optionalSeen = true;
      }
    }
    for (const option of options) if (Array.isArray(option.options)) inspect(option.options, prefix + '/' + option.name);
  };
  inspect(command.options, '/' + command.name);
  return issues;
}
let failed = false;

for (const file of coreFiles) {
  const absolute = path.join(coreDirectory, file);
  const syntax = spawnSync(process.execPath, ['--check', absolute], { encoding: 'utf8' });
  if (syntax.status !== 0) {
    failed = true;
    process.stderr.write('FEHLER src/core/' + file + ': ' + (syntax.stderr || syntax.stdout).trim() + '\\n');
  }
}

for (const entry of unexpectedEntries) {
  failed = true;
  process.stderr.write('FEHLER ' + entry.name + ': Unter src/modules/ ist pro Modul genau eine .js-Datei erlaubt; Unterordner und Zusatzdateien sind nicht zulässig.\n');
}

for (const file of files) {
  const absolute = path.join(directory, file);
  const source = await readFile(absolute, 'utf8');
  const syntax = spawnSync(process.execPath, ['--check', absolute], { encoding: 'utf8' });
  const problems = [];
  if (syntax.status !== 0) problems.push((syntax.stderr || syntax.stdout).trim());
  if (!/export\s+default\s*\{/.test(source)) problems.push('default export fehlt');

  let module = null;
  try {
    module = (await import(pathToFileURL(absolute).href)).default;
  } catch (error) {
    problems.push('Modul kann nicht importiert werden: ' + error.message);
  }

  const moduleName = module?.name ?? null;
  if (!moduleName) problems.push('Modulname fehlt');
  if (moduleName) {
    if (moduleNames.has(moduleName)) problems.push('Modulname doppelt: ' + moduleName + ' (auch in ' + moduleNames.get(moduleName) + ')');
    else moduleNames.set(moduleName, file);
  }

  for (const command of module?.commands ?? []) {
    const data = typeof command?.toJSON === 'function' ? command.toJSON() : command;
    const commandName = data?.name;
    if (!commandName) {
      problems.push('Slash-Command ohne gültigen Namen gefunden');
      continue;
    }
    problems.push(...checkRequiredOptionOrder(data));
    if (forbiddenCommands.has(commandName) || commandName.endsWith('-panel')) {
      problems.push('Veralteter oder ausdrücklich entfernter Slash-Command: /' + commandName);
    }
    if (commandNames.has(commandName)) {
      problems.push('Slash-Command doppelt: /' + commandName + ' (auch in ' + commandNames.get(commandName) + ')');
    } else {
      commandNames.set(commandName, file);
    }
  }

  if (problems.length) {
    failed = true;
    process.stderr.write('FEHLER ' + file + ': ' + problems.join(' | ') + '\n');
  } else {
    process.stdout.write('OK ' + file + ' → ' + moduleName + '\n');
  }
}

if (files.length === 0) {
  failed = true;
  process.stderr.write('FEHLER: src/modules/ enthält keine Modul-Scripts.\n');
}
if (failed) process.exit(1);
process.stdout.write('\n' + files.length + ' einzelne Module und ' + commandNames.size + ' eindeutige Slash-Commands geprüft.\n');
