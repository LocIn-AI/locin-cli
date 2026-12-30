/** Argument parsing and URL building for `locin check`. Pure, unit-tested. */

export type LocaleParam =
  | { kind: 'query'; name: string }
  | { kind: 'path-prefix'; omitPrefixFor?: string }
  | { kind: 'cookie'; name: string }
  | { kind: 'header' }
  | { kind: 'none' };

export type Viewport = { width: number; height: number; label: string };

export class OptionError extends Error {}

export function listArg(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(listArg);
  if (typeof value === 'number') return [String(value)];
  if (typeof value !== 'string') return [];
  return value.split(',').map((s) => s.trim()).filter(Boolean);
}

export function parseViewports(value: unknown): Viewport[] {
  const list = listArg(value);
  if (list.length === 0) return [{ width: 1280, height: 800, label: '1280x800' }];
  return list.map((v) => {
    const m = /^(\d{2,5})x(\d{2,5})$/i.exec(v);
    if (!m) throw new OptionError(`Invalid viewport "${v}": use WIDTHxHEIGHT, e.g. 1280x800,390x844`);
    const width = Number(m[1]);
    const height = Number(m[2]);
    return { width, height, label: `${width}x${height}` };
  });
}

export function parseLocaleParam(value: unknown, omitPrefixFor?: string): LocaleParam {
  const raw = typeof value === 'string' ? value.trim() : '';
  const [kind, name] = (raw || 'query:lng').split(':', 2).map((s) => s.trim());
  if (omitPrefixFor !== undefined && kind !== 'path-prefix' && kind !== 'path') {
    throw new OptionError('--omit-source-prefix requires --locale-param path-prefix');
  }
  switch (kind) {
    case 'query':
      return { kind: 'query', name: name || 'lng' };
    case 'path-prefix':
    case 'path':
      return omitPrefixFor === undefined ? { kind: 'path-prefix' } : { kind: 'path-prefix', omitPrefixFor };
    case 'cookie':
      if (!name) throw new OptionError('--locale-param cookie needs a cookie name, e.g. cookie:NEXT_LOCALE');
      return { kind: 'cookie', name };
    case 'header':
      return { kind: 'header' };
    case 'none':
      return { kind: 'none' };
    default:
      throw new OptionError(`Invalid --locale-param "${raw}": use query:NAME, path-prefix, cookie:NAME, header or none`);
  }
}

export function describeLocaleParam(p: LocaleParam): string {
  return p.kind === 'query' || p.kind === 'cookie' ? `${p.kind}:${p.name}` : p.kind;
}

/** Pages from `--pages /,/pricing` and/or a file with one path per line (`#` comments). */
export function parsePages(pagesArg: unknown, pagesFile: string | null): string[] {
  const pages = listArg(pagesArg);
  if (pagesFile != null) {
    for (const line of pagesFile.split(/\r?\n/)) {
      const t = line.replace(/#.*$/, '').trim();
      if (t) pages.push(t);
    }
  }
  const normalized = (pages.length ? pages : ['/']).map((p) => (/^https?:\/\//i.test(p) || p.startsWith('/') ? p : `/${p}`));
  return [...new Set(normalized)];
}

export function parseBaseUrl(value: unknown): URL {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new OptionError('Missing --url <base>, e.g. --url http://localhost:3000');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OptionError(`Invalid --url "${raw}"`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new OptionError(`--url must be http(s): ${raw}`);
  return url;
}

/** The URL to load for one page in one locale. */
export function buildPageUrl(base: URL, page: string, locale: string, param: LocaleParam): string {
  const url = /^https?:\/\//i.test(page) ? new URL(page) : new URL(base.href);
  if (!/^https?:\/\//i.test(page)) {
    const [pathPart, query = ''] = page.split('?', 2);
    const basePath = base.pathname.replace(/\/+$/, '');
    url.pathname = `${basePath}${pathPart}` || '/';
    url.search = query ? `?${query}` : base.search;
  }
  if (param.kind === 'query') url.searchParams.set(param.name, locale);
  if (param.kind === 'path-prefix' && locale !== param.omitPrefixFor) {
    const basePath = base.pathname.replace(/\/+$/, '');
    const rest = url.pathname.slice(basePath.length) || '/';
    url.pathname = `${basePath}/${locale}${rest === '/' ? '' : rest}`;
  }
  return url.href;
}

/** `/` → `index`, `/pricing?x=1` → `pricing-x-1`: safe in file names. */
export function pageSlug(page: string): string {
  const s = page
    .replace(/^https?:\/\/[^/]+/i, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'index';
}
