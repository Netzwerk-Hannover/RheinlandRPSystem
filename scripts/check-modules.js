import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = path.join(root, 'src', 'modules');
const entries = await readdir(directory, { withFileTypes: true });
const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).map((entry) => entry.name).sort();
const unexpectedEntries = entries.filter((entry) => !entry.isFile() || !entry.name.endsWith('.js'));
let failed = false;
const moduleNames = new Map();

for (const entry of unexpectedEntries) {
  failed = true;
  process.stderr.write(`FEHLER ${entry.name}: Unter src/modules/ ist pro Modul genau eine .js-Datei erlaubt; Unterordner und Zusatzdateien sind nicht zulässig.\n`);
}

for (const file of files) {
  const absolute = path.join(directory, file);
  const source = await readFile(absolute, 'utf8');
  const syntax = spawnSync(process.execPath, ['--check', absolute], { encoding: 'utf8' });
  const problems = [];
  if (syntax.status !== 0) problems.push((syntax.stderr || syntax.stdout).trim());
  if (!/export\s+default\s*\{/.test(source)) problems.push('default export fehlt');
  let moduleName = null;
  try {
    const imported = await import(pathToFileURL(absolute).href);
    moduleName = imported.default?.name ?? null;
  } catch (error) {
    problems.push(`Modul kann nicht importiert werden: ${error.message}`);
  }
  if (!moduleName) problems.push('Modulname fehlt');
  if (moduleName) {
    if (moduleNames.has(moduleName)) problems.push(`Modulname doppelt: ${moduleName} (auch in ${moduleNames.get(moduleName)})`);
    else moduleNames.set(moduleName, file);
  }
  if (problems.length) {
    failed = true;
    process.stderr.write(`FEHLER ${file}: ${problems.join(' | ')}\n`);
  } else {
    process.stdout.write(`OK ${file} → ${moduleName}\n`);
  }
}

if (files.length === 0) {
  failed = true;
  process.stderr.write('FEHLER: src/modules/ enthält keine Modul-Scripts.\n');
}
if (failed) process.exit(1);
process.stdout.write(`\n${files.length} einzelne Module strukturell geprüft. Jedes Modul besitzt genau ein eigenes Script. Für den Gateway-Test werden ein gültiger Discord-Token und die Discord-Berechtigungen benötigt.\n`);
