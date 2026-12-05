/** Pure helpers for `npm run client:new` (kept separate so they can be tested). */

export const INDEX_MARKER = '// new clients are added above this line';

/** "Joe's Plumbing & Drain" -> "joes-plumbing-and-drain" */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length <= 40) return slug;
  const cut = slug.slice(0, 40);
  return cut.includes('-') ? cut.slice(0, cut.lastIndexOf('-')) : cut;
}

export function isValidClientId(id: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) && id.length <= 40;
}

/** "acme-plumbing" -> "acmePlumbing" (a valid TypeScript name). */
export function variableName(id: string): string {
  const camel = id.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
  return /^[0-9]/.test(camel) ? `client${camel.charAt(0).toUpperCase()}${camel.slice(1)}` : camel;
}

/** Problems with a business name, or empty if it's fine. */
export function businessNameProblems(name: string): string[] {
  const p: string[] = [];
  if (name.trim().length < 2) p.push('The business name is too short.');
  if (name.length > 60) p.push('The business name is over 60 characters (texts would get long).');
  if (/[\r\n]|\*\/|`|\$\{/.test(name)) p.push('The business name has characters that are not allowed.');
  return p;
}

/** Turns src/clients/_template.ts into a new client's file. */
export function renderClientFile(template: string, id: string, businessName: string): string {
  const tipsAt = template.indexOf(' * Tips:');
  if (tipsAt < 0 || !template.includes('__CLIENT_ID__') || !template.includes('__BUSINESS_NAME__')) {
    throw new Error('src/clients/_template.ts does not look like the client template');
  }
  const header = [
    '/**',
    ` * CLIENT: ${businessName}`,
    ` * Fill in every line marked FILL IN, then run:  npm run client:check -- ${id}`,
    ' *',
    '',
  ].join('\n');
  const literal = businessName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return (header + template.slice(tipsAt))
    .replace(/__CLIENT_ID__/g, id)
    .replace("'__BUSINESS_NAME__', // FILL IN if different", `'${literal}',`)
    .replace(/__BUSINESS_NAME__/g, literal);
}

/** Adds the new client to src/clients/index.ts. */
export function addToIndex(indexSource: string, id: string): string {
  if (indexSource.includes(`from './${id}'`)) throw new Error(`Client "${id}" is already in src/clients/index.ts`);
  const markerAt = indexSource.indexOf(INDEX_MARKER);
  if (markerAt < 0) throw new Error(`Could not find the line "${INDEX_MARKER}" in src/clients/index.ts`);
  const name = variableName(id);
  const importLine = `import ${name} from './${id}';\n`;

  // Insert the list entry just above the marker line (same indentation).
  const lineStart = indexSource.lastIndexOf('\n', markerAt) + 1;
  const indentation = indexSource.slice(lineStart, markerAt);
  let out = `${indexSource.slice(0, lineStart)}${indentation}${name},\n${indexSource.slice(lineStart)}`;

  // Insert the import after the last import line.
  const imports = [...out.matchAll(/^import .*;$/gm)];
  const last = imports[imports.length - 1];
  const at = last ? last.index! + last[0].length + 1 : 0;
  out = out.slice(0, at) + importLine + out.slice(at);
  return out;
}
