import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

export const slash = value => value.split(path.sep).join('/');
export const hash = value => crypto.createHash('sha256').update(value).digest('hex');
export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export const fail = message => { throw new Error(message); };
export function groupBy(rows,key) {
  const result=new Map();
  for(const row of rows) {
    const value=key(row);
    if(!result.has(value))result.set(value,[]);
    result.get(value).push(row);
  }
  return result;
}
export const builtInExcludes = ['**/node_modules/**', '**/.git/**', '**/library/**', '**/temp/**', '**/build/**', '**/dist/**', '**/.creator/**', '**/Pods/**', '**/*.framework/**', '**/*.xcframework/**', '**/vendor/**', '**/third-party/**', '**/third_party/**', '**/engine/**', '**/native/**', '**/spine-runtimes/**', '**/*.test.*', '**/*.spec.*', '**/tests/**'];

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
}
export function writeCsv(file, rows, fields) {
  const escape = value => '"' + String(Array.isArray(value) ? value.join(' | ') : value ?? '').replaceAll('"', '""') + '"';
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, '\uFEFF' + [fields.map(escape).join(','), ...rows.map(row => fields.map(f => escape(row[f])).join(','))].join('\n') + '\n', { mode: 0o600 });
}
export function inside(root, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)) fail(`Expected a project-relative path: ${relative}`);
  const absolute = path.resolve(root, relative);
  if (absolute === root || !absolute.startsWith(path.resolve(root) + path.sep)) fail(`Path escapes project: ${relative}`);
  let cursor = absolute;
  while (cursor !== path.resolve(root)) {
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) fail(`Symlink mutation is not supported: ${relative}`);
    cursor = path.dirname(cursor);
  }
  return absolute;
}
export function walk(root) {
  if (!fs.existsSync(root)) return [];
  if (fs.lstatSync(root).isSymbolicLink()) return [];
  if (fs.statSync(root).isFile()) return [root];
  return fs.readdirSync(root, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, 'en')).flatMap(entry => {
    if (entry.isSymbolicLink()) return [];
    const file = path.join(root, entry.name);
    if (entry.isDirectory() && ['node_modules','.git','library','temp','build','dist','.creator','Pods'].includes(entry.name)) return [];
    return entry.isDirectory() ? walk(file) : entry.isFile() ? [file] : [];
  });
}
export function loadTypeScript(project) {
  for (const base of [...(project ? [path.join(project, 'package.json')] : []), new URL('../package.json', import.meta.url)]) {
    try {
      const candidate=createRequire(base)('typescript');
      if(typeof candidate.getDecorators==='function')return candidate;
    } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
  fail('A compatible TypeScript version is required. Run npm ci in this tool directory.');
}
export function loadConfig(file, { project: projectOverride, requireProject = true } = {}) {
  const absolute = fs.realpathSync(path.resolve(file));
  const value = readJson(absolute);
  if (value.version !== 1) fail('Configuration version must be 1.');
  const base = path.dirname(absolute);
  const candidate = projectOverride ? path.resolve(projectOverride) : value.project ? path.resolve(base, value.project) : requireProject ? base : null;
  const project = candidate ? fs.realpathSync(candidate) : null;
  if (project && !fs.statSync(project).isDirectory()) fail('Project must be a directory: ' + project);
  return { ...value, configFile: absolute, project, output: path.resolve(base, value.output || 'output'), base };
}
export function uuidForms(value) {
  const [base, ...suffix] = value.split('@');
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(base)) return [value];
  const hex = base.replaceAll('-', ''), tail = suffix.length ? '@' + suffix.join('@') : '';
  return [base + tail, hex.slice(0,2) + Buffer.from(hex.slice(2), 'hex').toString('base64') + tail, hex.slice(0,5) + Buffer.from(hex.slice(5) + '0', 'hex').toString('base64').slice(0,18) + tail];
}
export function expandUuid(value) {
  if (!value || typeof value !== 'string') return value;
  const [base, ...suffix] = value.split('@');
  let hex;
  if (base.length === 22 || base.length === 23) {
    const prefix = base.length === 22 ? 2 : 5;
    hex = base.slice(0,prefix) + Buffer.from(base.slice(prefix) + (prefix === 5 ? 'A' : ''), 'base64').toString('hex').slice(0,32-prefix);
  } else if (/^[\da-f-]{36}$/i.test(base)) hex = base.replaceAll('-', '');
  else return value;
  if (!/^[\da-f]{32}$/i.test(hex)) return value;
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`.toLowerCase() + (suffix.length ? '@' + suffix.join('@') : '');
}
export function uuidV5(namespace, name) {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(namespace)) fail('uuid.namespace must be a UUID.');
  const bytes = crypto.createHash('sha1').update(Buffer.from(namespace.replaceAll('-', ''), 'hex')).update(name).digest().subarray(0,16);
  bytes[6] = bytes[6] & 15 | 80; bytes[8] = bytes[8] & 63 | 128;
  const s = bytes.toString('hex');
  return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;
}
export function metadataIds(value) {
  const result = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (typeof node.uuid === 'string') result.push(node.uuid);
    Object.values(node).forEach(visit);
  }
  visit(value); return [...new Set(result)];
}
export function ignoredByGit(project, file) {
  const result = spawnSync('git', ['check-ignore', '--no-index', '-q', '--', file], { cwd: project, stdio: 'ignore' });
  return result.status === 0;
}
export function textFile(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.includes(0)) return null;
  return bytes.toString('utf8');
}
