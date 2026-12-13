// A tiny i18n runtime, like a real app's: ?lng=xx picks the locale, missing keys
// fall back to the key itself (as i18next does without a fallback language).
// Bug on purpose: it sets <html lang> but never <html dir>, so Arabic renders LTR.
(async () => {
  const lng = new URLSearchParams(location.search).get('lng') || 'en';
  const res = await fetch(`/locales/${lng}/translation.json`);
  const dict = res.ok ? await res.json() : {};
  const lookup = (key) => key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), dict);
  const interpolate = (s, vars) => s.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m));
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const value = lookup(el.dataset.i18n);
    const vars = el.dataset.vars ? JSON.parse(el.dataset.vars) : {};
    el.textContent = typeof value === 'string' ? interpolate(value, vars) : el.dataset.i18n;
  }
  document.documentElement.lang = lng;
  document.body.dataset.ready = '1';
})();
