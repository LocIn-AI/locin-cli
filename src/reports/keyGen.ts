// Shared semantic-key generation. Used by both the existing noRawStrings
// fixer (Pass 1) and the candidateStrings fixer (Pass 2) so a string ends
// up with the same translation key regardless of which pass found it.
//
// Stateless aside from the caller-owned `seenKeys` set: same (filename, text)
// pair must produce the same key per rule instance, so each rule's create()
// owns its own Set.

export function deriveComponentName(filePath: string): string {
  let rel = String(filePath ?? '').replace(/\\/g, '/');
  const srcIdx = rel.lastIndexOf('/src/');
  if (srcIdx >= 0) rel = rel.slice(srcIdx + 5);
  rel = rel.replace(/^(components|pages|views|screens)\//, '');
  rel = rel.replace(/\.(page|component)?\.(tsx?|jsx?)$/, '').replace(/\.(tsx?|jsx?)$/, '');
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length) return 'app';
  const generic = new Set(['index', 'route', 'page', 'layout', 'component']);
  let lastPart = parts[parts.length - 1];
  if (generic.has(lastPart.toLowerCase()) && parts.length > 1) {
    parts.pop();
    lastPart = parts[parts.length - 1];
  }
  return lastPart
    .replace(/[-_]+(.)/g, (_, c: string) => c.toUpperCase())
    .replace(/^./, (c) => c.toLowerCase());
}

export function deriveTextSlug(text: string): string {
  let cleaned = String(text ?? '').trim().replace(/^[^\p{L}\p{N}]+/u, '').trim();
  if (!cleaned) cleaned = 'text';
  const words = cleaned
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0)
    .slice(0, 4);
  if (!words.length) return 'text';
  const camel = words
    .map((w, i) =>
      i === 0
        ? w.toLowerCase()
        : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join('');
  return camel.slice(0, 30) || 'text';
}

export function generateSemanticKey(
  filename: string,
  text: string,
  seenKeys: Set<string>,
): string {
  const component = deriveComponentName(filename);
  const slug = deriveTextSlug(text);
  let key = `${component}.${slug}`;
  if (seenKeys.has(key)) {
    let counter = 2;
    while (seenKeys.has(`${key}${counter}`)) counter++;
    key = `${key}${counter}`;
  }
  seenKeys.add(key);
  return key;
}
