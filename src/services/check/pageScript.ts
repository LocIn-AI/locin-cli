/**
 * Runs inside the browser page (Playwright serializes it with Function#toString),
 * so it must be self-contained: no imports, no outside variables, every helper
 * declared inside the function.
 *
 * It returns the page's visible text and the layout problems it can measure:
 * - text-clipped:   text wider/taller than an `overflow: hidden|clip` box
 * - text-overflow:  text spilling out of its box (`overflow: visible`, e.g. a fixed-width button)
 * - text-truncated: `text-overflow: ellipsis` or `line-clamp` that actually cuts text
 * - viewport-overflow: an element sticking out of the viewport horizontally
 */

export type Rect = { x: number; y: number; width: number; height: number };

export type TextItem = {
  id: number;
  /** id of the nearest ancestor that is also an item, or -1. */
  parent: number;
  selector: string;
  /** The element's own text nodes, whitespace collapsed. */
  ownText: string;
  /** innerText of the element, whitespace collapsed, at most 300 chars. */
  text: string;
  /** Inside `translate="no"`, `.notranslate`, or a code sample (`code`, `pre`, `kbd`, `samp`). */
  noTranslate: boolean;
  /** Inside `code`, `pre`, `kbd` or `samp`: placeholders there are documentation, not leaks. */
  inCode: boolean;
  /** Where the text came from: element text or a `placeholder` attribute. */
  source: 'text' | 'placeholder';
  rect: Rect;
};

export type LayoutIssue = {
  check: 'text-clipped' | 'text-overflow' | 'text-truncated' | 'viewport-overflow';
  selector: string;
  text: string;
  rect: Rect;
  /** How many CSS pixels of text are cut off or stick out. */
  overflowPx: number;
  axis: 'x' | 'y';
};

export type PageScan = {
  lang: string;
  dir: string;
  bodyDirection: string;
  viewportWidth: number;
  viewportHeight: number;
  documentWidth: number;
  documentHeight: number;
  /** The page scrolls horizontally. */
  horizontalScroll: boolean;
  items: TextItem[];
  issues: LayoutIssue[];
};

export type ScanOptions = {
  ignoreSelectors: string[];
  maxItems: number;
};

export function scanPage(options: ScanOptions): PageScan {
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'svg', 'SVG', 'CANVAS', 'IFRAME', 'VIDEO', 'AUDIO', 'OBJECT', 'HEAD', 'META', 'LINK', 'TITLE']);
  const FORM_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION']);
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = window.innerHeight;
  const sx = window.scrollX;
  const sy = window.scrollY;

  const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
  const round = (n: number) => Math.round(n * 10) / 10;
  const docRect = (r: DOMRect): Rect => ({ x: round(r.left + sx), y: round(r.top + sy), width: round(r.width), height: round(r.height) });

  const ignored = (el: Element) => {
    for (const s of options.ignoreSelectors) {
      try {
        if (el.closest(s)) return true;
      } catch {
        /* invalid selector: ignore it */
      }
    }
    return false;
  };

  const simpleIdent = /^[A-Za-z][\w-]*$/;
  const selectorFor = (el: Element): string => {
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement && parts.length < 5) {
      if (cur.id && simpleIdent.test(cur.id)) {
        parts.unshift(`#${cur.id}`);
        break;
      }
      let part = cur.tagName.toLowerCase();
      const classes = Array.from(cur.classList).filter((c) => simpleIdent.test(c) && c.length <= 30).slice(0, 2);
      if (classes.length) part += `.${classes.join('.')}`;
      const parent: Element | null = cur.parentElement;
      if (parent) {
        const tag = cur.tagName;
        const same = Array.from(parent.children).filter((c) => c.tagName === tag);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(' > ');
  };

  const styleCache = new Map<Element, CSSStyleDeclaration>();
  const style = (el: Element) => {
    let cs = styleCache.get(el);
    if (!cs) {
      cs = getComputedStyle(el);
      styleCache.set(el, cs);
    }
    return cs;
  };

  const isVisible = (el: Element, r: DOMRect) => {
    if (r.width * r.height < 4 || r.width < 2 || r.height < 2) return false;
    const cs = style(el);
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse' || cs.display === 'none') return false;
    if (Number(cs.opacity) === 0) return false;
    // Screen-reader-only patterns.
    if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || /inset\(50%/.test(cs.clipPath)) return false;
    const check = (el as Element & { checkVisibility?: (o: object) => boolean }).checkVisibility;
    if (typeof check === 'function' && !check.call(el, { checkOpacity: true, checkVisibilityCSS: true })) return false;
    return true;
  };

  const ownText = (el: Element) => {
    let t = '';
    for (const n of Array.from(el.childNodes)) if (n.nodeType === 3) t += n.textContent ?? '';
    return collapse(t);
  };

  const isInlineLevel = (el: Element) => {
    const d = style(el).display;
    return d === 'inline' || d === 'contents';
  };

  // Flex layout turns even an inline label into a block. Only include in-flow
  // labels that let the button itself handle clipping.
  const isFlexLabel = (button: Element, child: Element) => {
    if (button.tagName !== 'BUTTON') return false;
    const display = style(button).display;
    if (display !== 'flex' && display !== 'inline-flex') return false;
    const cs = style(child);
    return cs.display === 'block' && cs.position !== 'absolute' && cs.position !== 'fixed'
      && cs.overflowX === 'visible' && cs.overflowY === 'visible'
      && !ignored(child) && isVisible(child, child.getBoundingClientRect());
  };

  /** Text nodes of `el` and its inline children or direct flex labels. */
  const inlineTextNodes = (el: Element): Text[] => {
    const nodes: Text[] = [];
    const walk = (node: Element) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) {
          if ((child.textContent ?? '').trim()) nodes.push(child as Text);
        } else if (child.nodeType === 1) {
          const c = child as Element;
          if (SKIP_TAGS.has(c.tagName)) continue;
          if (isInlineLevel(c)) {
            if (ignored(c)) continue;
            // A display:contents wrapper has no box of its own to measure.
            if (style(c).display !== 'contents' && !isVisible(c, c.getBoundingClientRect())) continue;
            walk(c);
          } else if (node === el && isFlexLabel(el, c)) {
            walk(c);
          }
        }
      }
    };
    walk(el);
    return nodes;
  };

  /** Union of the boxes of `el`'s inline text, or null when there is none. */
  const textBox = (el: Element) => {
    const nodes = inlineTextNodes(el);
    if (!nodes.length) return null;
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    const range = document.createRange();
    for (const n of nodes) {
      range.selectNodeContents(n);
      for (const r of Array.from(range.getClientRects())) {
        if (r.width === 0 && r.height === 0) continue;
        left = Math.min(left, r.left);
        right = Math.max(right, r.right);
        top = Math.min(top, r.top);
        bottom = Math.max(bottom, r.bottom);
      }
    }
    return left === Infinity ? null : { left, right, top, bottom };
  };

  const items: TextItem[] = [];
  const issues: LayoutIssue[] = [];
  const itemIds = new Map<Element, number>();
  const reportedButtons = new Map<Element, { left: number; right: number }>();
  const all = document.body ? Array.from(document.body.querySelectorAll('*')) : [];

  const nearestItem = (el: Element) => {
    let p = el.parentElement;
    while (p) {
      const id = itemIds.get(p);
      if (id !== undefined) return id;
      p = p.parentElement;
    }
    return -1;
  };

  const inSkippedTag = (el: Element) => {
    let p: Element | null = el;
    while (p && p !== document.body) {
      if (SKIP_TAGS.has(p.tagName)) return true;
      p = p.parentElement;
    }
    return false;
  };

  for (const el of all) {
    if (items.length >= options.maxItems) break;
    if (inSkippedTag(el) || ignored(el)) continue;
    const r = el.getBoundingClientRect();
    if (!isVisible(el, r)) continue;
    const inCode = !!el.closest('code, pre, kbd, samp');
    const noTranslate = inCode || !!el.closest('[translate="no"], .notranslate');

    if (FORM_TAGS.has(el.tagName)) {
      const ph = collapse(el.getAttribute('placeholder') ?? '');
      if (ph) {
        const id = items.length;
        items.push({ id, parent: nearestItem(el), selector: selectorFor(el), ownText: ph, text: ph, noTranslate, inCode, source: 'placeholder', rect: docRect(r) });
      }
      continue;
    }

    const own = ownText(el);
    if (own) {
      const id = items.length;
      itemIds.set(el, id);
      const inner = collapse((el as HTMLElement).innerText ?? own);
      items.push({ id, parent: nearestItem(el), selector: selectorFor(el), ownText: own, text: inner.slice(0, 300), noTranslate, inCode, source: 'text', rect: docRect(r) });
    }

    // ── Layout: only boxes that hold text ──
    if (isInlineLevel(el)) continue;
    const box = textBox(el);
    if (!box) continue;
    const cs = style(el);
    const label = collapse((el as HTMLElement).innerText ?? el.textContent ?? '').slice(0, 200);
    if (!label) continue;
    const tooWide = el.scrollWidth > el.clientWidth + 1;
    const tooTall = el.scrollHeight > el.clientHeight + 2;
    // Padding box: where text may be painted inside an overflow:hidden element.
    const padLeft = r.left + el.clientLeft;
    const padRight = padLeft + el.clientWidth;
    const padTop = r.top + el.clientTop;
    const padBottom = padTop + el.clientHeight;
    const clipsX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
    const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
    const outRight = Math.max(box.right - padRight, padLeft - box.left);
    const outBottom = box.bottom - padBottom;
    const clamp = (cs as CSSStyleDeclaration & { webkitLineClamp?: string }).webkitLineClamp;

    const before = issues.length;
    if (cs.textOverflow === 'ellipsis' && tooWide && clipsX && outRight > 1) {
      issues.push({ check: 'text-truncated', selector: selectorFor(el), text: label, rect: docRect(r), overflowPx: round(outRight), axis: 'x' });
    } else if (clamp && clamp !== 'none' && tooTall) {
      issues.push({ check: 'text-truncated', selector: selectorFor(el), text: label, rect: docRect(r), overflowPx: round(el.scrollHeight - el.clientHeight), axis: 'y' });
    } else if (tooWide && clipsX && outRight > 1) {
      issues.push({ check: 'text-clipped', selector: selectorFor(el), text: label, rect: docRect(r), overflowPx: round(outRight), axis: 'x' });
    } else if (tooTall && clipsY && outBottom > 2) {
      issues.push({ check: 'text-clipped', selector: selectorFor(el), text: label, rect: docRect(r), overflowPx: round(outBottom), axis: 'y' });
    } else if (tooWide && cs.overflowX === 'visible' && (box.right > r.right + 1 || box.left < r.left - 1)) {
      // A shrinking flex label can overflow both itself and the button. Only
      // suppress it if this label crosses the button's already reported edge.
      const parent = el.parentElement;
      const bounds = parent && reportedButtons.get(parent);
      if (parent && bounds && isFlexLabel(parent, el) && (box.right > bounds.right + 1 || box.left < bounds.left - 1)) continue;
      const out = Math.max(box.right - r.right, r.left - box.left);
      issues.push({ check: 'text-overflow', selector: selectorFor(el), text: label, rect: docRect(r), overflowPx: round(out), axis: 'x' });
    }
    if (el.tagName === 'BUTTON' && issues.length > before && issues[before].axis === 'x') {
      reportedButtons.set(el, clipsX ? { left: padLeft, right: padRight } : r);
    }
  }

  // ── Viewport: elements sticking out to the left or right ──
  const docWidth = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
  const horizontalScroll = docWidth > vw + 1;
  const clippedByAncestor = (el: Element) => {
    let p = el.parentElement;
    while (p && p !== document.body && p !== document.documentElement) {
      if (style(p).overflowX !== 'visible') return true;
      p = p.parentElement;
    }
    return false;
  };
  const sticksOut = (r: DOMRect) => r.right > vw + 1 || r.left < -1;
  let viewportCount = 0;
  for (const el of all) {
    if (viewportCount >= 10) break;
    if (inSkippedTag(el) || ignored(el)) continue;
    const r = el.getBoundingClientRect();
    if (!sticksOut(r) || !isVisible(el, r)) continue;
    // Fully off-screen (off-canvas menus) is intentional unless the page scrolls to it.
    if (!horizontalScroll && (r.left >= vw || r.right <= 0)) continue;
    if (style(el).position === 'fixed' && (r.left >= vw || r.right <= 0)) continue;
    // Report the outermost element only.
    const parent = el.parentElement;
    if (parent && parent !== document.body && sticksOut(parent.getBoundingClientRect())) continue;
    if (clippedByAncestor(el)) continue;
    const label = collapse((el as HTMLElement).innerText ?? el.textContent ?? '').slice(0, 200);
    if (!label && !horizontalScroll) continue;
    const out = Math.max(r.right - vw, -r.left);
    issues.push({ check: 'viewport-overflow', selector: selectorFor(el), text: label, rect: docRect(r), overflowPx: round(out), axis: 'x' });
    viewportCount++;
  }

  return {
    lang: document.documentElement.getAttribute('lang') ?? '',
    dir: document.documentElement.getAttribute('dir') ?? '',
    bodyDirection: document.body ? getComputedStyle(document.body).direction : '',
    viewportWidth: vw,
    viewportHeight: vh,
    documentWidth: docWidth,
    documentHeight: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
    horizontalScroll,
    items,
    issues,
  };
}
