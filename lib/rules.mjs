import { fail } from './common.mjs';

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Globs are anchored. Each * / ** / ? contributes one replacement capture.
export function glob(pattern, { captures = false, ignoreCase = false } = {}) {
  if (typeof pattern !== 'string') fail('Glob patterns must be strings.');
  let result = '^';
  for (let i=0;i<pattern.length;i++) {
    const char = pattern[i];
    if (char === '*') {
      if (pattern[i+1] === '*') {
        i++;
        if (pattern[i+1] === '/') { result += captures ? '(?:(.*)/)?' : '(?:.*/)?'; i++; }
        else result += captures ? '(.*)' : '.*';
      } else result += captures ? '([^/]*)' : '[^/]*';
    } else if (char === '?') result += captures ? '([^/])' : '[^/]';
    else result += escape(char);
  }
  return new RegExp(result + '$', ignoreCase ? 'i' : '');
}
export const matches = (value, patterns = []) => patterns.some(pattern => glob(pattern).test(value));
export function selected(file, include, exclude) { return matches(file, include) && !matches(file, exclude); }
export function caseName(name, format = 'preserve') {
  const words = name.split(/[_\-\.\s]+/).filter(Boolean);
  const pascal = words.map(word => word[0].toUpperCase() + word.slice(1)).join('');
  if (format === 'pascal') return pascal;
  if (format === 'camel') return pascal ? pascal[0].toLowerCase() + pascal.slice(1) : '';
  if (format === 'preserve') return name;
  fail(`Unsupported case transform: ${format}`);
}
export function renameName(name, settings = {}) {
  let value = name, matched = false;
  for (const rule of settings.rules || []) {
    const matcher = rule.regex ? new RegExp(rule.regex, rule.ignoreCase ? 'i' : '') : glob(rule.match, { captures: true, ignoreCase: rule.ignoreCase });
    for (let n=0;n<(rule.repeat ? 20 : 1);n++) {
      const match = matcher.exec(value);
      if (!match) break;
      matched = true;
      const next = value.replace(matcher, rule.replace ?? '');
      if (next === value) break;
      value = next;
      if (n === 19) fail(`Rename rule did not stabilize for ${name}.`);
    }
  }
  const prefix = settings.prefix || '', suffix = settings.suffix || '';
  const dedupe=settings.dedupeAffixes!==false;
  const hadPrefix=!!(prefix&&dedupe&&value.startsWith(prefix));
  if(hadPrefix)value=value.slice(prefix.length);
  const hadSuffix=!!(suffix&&dedupe&&value.endsWith(suffix));
  if(hadSuffix)value=value.slice(0,-suffix.length);
  value = caseName(value, settings.case || 'preserve');
  if (prefix && (hadPrefix||!dedupe||!value.startsWith(prefix))) value = prefix + value;
  if (suffix && (hadSuffix||!dedupe||!value.endsWith(suffix))) value += suffix;
  if (!value || !/^[A-Za-z_$][\w$]*$/.test(value)) fail(`Invalid identifier after rename: ${name} -> ${value}`);
  return { value, matched };
}
export function propertySettings(settings = {}, visibility = 'public', kind = 'properties') {
  const visibilities = ['public', 'private', 'protected'];
  if (!visibilities.includes(visibility)) fail('Property visibility must be public, private or protected.');
  const groups = settings.byVisibility;
  if (groups !== undefined) {
    if (!groups || typeof groups !== 'object' || Array.isArray(groups)) fail(kind + '.byVisibility must be an object.');
    const fields = ['enabled', 'rules', 'case', 'prefix', 'suffix', 'dedupeAffixes'];
    for (const [key, override] of Object.entries(groups)) {
      if (!visibilities.includes(key)) fail('Unsupported ' + kind + '.byVisibility key: ' + key);
      if (!override || typeof override !== 'object' || Array.isArray(override)) fail(kind + '.byVisibility.' + key + ' must be an object.');
      for (const [field, value] of Object.entries(override)) {
        if (!fields.includes(field)) fail('Unsupported ' + kind + '.byVisibility.' + key + ' field: ' + field);
        if (['enabled', 'dedupeAffixes'].includes(field) && typeof value !== 'boolean') fail(key + '.' + field + ' must be a boolean.');
        if (['prefix', 'suffix'].includes(field) && typeof value !== 'string') fail(key + '.' + field + ' must be a string.');
        if (field === 'case' && !['preserve', 'pascal', 'camel'].includes(value)) fail('Unsupported case transform: ' + value);
        if (field === 'rules' && !Array.isArray(value)) fail(key + '.rules must be an array.');
      }
    }
  }
  return { ...settings, ...groups?.[visibility] };
}
export function renameFilename(name, settings) {
  const match = /^(.*?)(\.types)?(\.d)?\.ts$/.exec(name);
  if (!match) return name;
  return renameName(match[1], settings).value + (match[2] || '') + (match[3] || '') + '.ts';
}
