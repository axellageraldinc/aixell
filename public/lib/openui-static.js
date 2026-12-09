// A still copy of an `openui` program, as HTML. The live renderer is a React bundle that draws one tab at a time and
// needs script, so a shared page cannot use it. This reads the program text itself and writes every part out in full
// (all tabs, all rows, chart values as a table). Pure string work: no DOM, so it also runs under node --test.

const IDENT = /[A-Za-z_$][A-Za-z0-9_$]*/y;
const NUMBER = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

// Parses the statements of a program into { name: expression }. Throws on anything it does not understand, so the
// caller can fall back to showing the source instead of dropping content.
export function parseProgram(source) {
  let i = 0;
  const fail = (what) => { throw new Error(`openui: ${what} at ${i}`); };
  const skip = () => {
    for (;;) {
      while (i < source.length && /\s/.test(source[i])) i += 1;
      if (source.startsWith('//', i)) { while (i < source.length && source[i] !== '\n') i += 1; } else return;
    }
  };
  const match = (re) => { re.lastIndex = i; const m = re.exec(source); if (m) i = re.lastIndex; return m ? m[0] : null; };
  const expect = (ch) => { skip(); if (source[i] !== ch) fail(`expected ${ch}`); i += 1; };
  const list = (close, item) => {
    const out = [];
    skip();
    while (source[i] !== close) {
      if (i >= source.length) fail('unclosed list');
      out.push(item());
      skip();
      if (source[i] === ',') { i += 1; skip(); } else if (source[i] !== close) fail('expected , or close');
    }
    i += 1;
    return out;
  };
  const string = () => {
    const quote = source[i];
    const escapes = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };
    let out = '';
    i += 1;
    while (i < source.length && source[i] !== quote) {
      if (source[i] === '\\' && i + 1 < source.length) {
        const next = source[i + 1];
        if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 2, i + 6))) { out += String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16)); i += 6; continue; }
        out += escapes[next] ?? next;
        i += 2;
      } else { out += source[i]; i += 1; }
    }
    if (i >= source.length) fail('unclosed string');
    i += 1;
    return out;
  };
  const expr = () => {
    skip();
    const start = i;
    const ch = source[i];
    if (ch === '"' || ch === "'") return { s: string(), start, end: i };
    if (ch === '[') { i += 1; const a = list(']', expr); return { a, start, end: i }; }
    if (ch === '{') {
      i += 1;
      const o = list('}', () => { skip(); const key = match(IDENT) ?? (source[i] === '"' ? string() : fail('object key')); expect(':'); return [key, expr()]; });
      return { o, start, end: i };
    }
    const number = match(NUMBER);
    if (number !== null) return { n: Number(number), start, end: i };
    const at = source[i] === '@' ? (i += 1, '@') : '';
    const name = match(IDENT);
    if (!name) fail('unexpected token');
    const nameEnd = i;
    skip();
    if (source[i] === '(') { i += 1; const args = list(')', expr); return { c: at + name, args, start, end: i }; }
    if (name === 'true' || name === 'false') return { b: name === 'true', start, end: nameEnd };
    if (name === 'null') return { z: true, start, end: nameEnd };
    return { r: name, start, end: nameEnd };
  };

  const defs = new Map();
  let first = null;
  skip();
  while (i < source.length) {
    const name = match(IDENT);
    if (!name) fail('expected a name');
    expect('=');
    defs.set(name, expr());
    first ??= name;
    skip();
  }
  return { defs, root: defs.has('root') ? 'root' : first };
}

// Direct children allowed inside a root Card (mirrors src/openui-prompt.js). Only orphaned definitions of these
// components are spliced back into root = Card([...]) — helper nodes like Col, Series, ListItem, or row objects are not.
const CARD_CHILDREN = new Set([
  'TextContent', 'MarkDownRenderer', 'CardHeader', 'InlineHeader', 'Callout', 'TextCallout', 'CodeBlock', 'Separator',
  'BarChart', 'HorizontalBarChart', 'LineChart', 'AreaChart', 'RadarChart', 'PieChart', 'RadialChart', 'SingleStackedBarChart', 'ScatterChart',
  'Table', 'TagBlock', 'Steps', 'EntityList', 'ListBlock',
  'SnippetCardBlock', 'OverviewCardBlock', 'ContextCardBlock', 'CompositeCardBlock',
  'SectionBlock', 'Tabs', 'Accordion', 'Carousel', 'Stack', 'Row', 'Container',
  'Buttons', 'IconButton', 'FollowUpBlock',
]);

function collectRefs(node, out) {
  if (!node) return;
  if (node.r !== undefined) { out.add(node.r); return; }
  if (node.a) { for (const item of node.a) collectRefs(item, out); return; }
  if (node.o) { for (const [, val] of node.o) collectRefs(val, out); return; }
  if (node.args) { for (const arg of node.args) collectRefs(arg, out); }
}

// Re-attaches orphaned top-level Card-child definitions to `root = Card([...])` in statement order.
// Models write `root = Card([...])` first and sometimes omit variables they define later (e.g. TagBlocks right after
// InlineHeaders); both the live renderer and the static share converter would otherwise drop them silently.
export function repairOpenUI(source) {
  const text = String(source ?? '');
  let parsed;
  try { parsed = parseProgram(text); } catch { return text; }
  const { defs, root } = parsed;
  const rootExpr = defs.get(root);
  if (!rootExpr || rootExpr.c !== 'Card' || !rootExpr.args?.length) return text;
  const firstArg = rootExpr.args[0];
  const childrenNode = firstArg.a ? firstArg : firstArg.r ? defs.get(firstArg.r) : null;
  if (!childrenNode?.a) return text;

  const referenced = new Set();
  for (const expr of defs.values()) collectRefs(expr, referenced);

  const orphans = new Set();
  for (const [name, expr] of defs) {
    if (name !== root && !referenced.has(name) && expr.c && CARD_CHILDREN.has(expr.c)) orphans.add(name);
  }
  if (!orphans.size) return text;

  const entries = childrenNode.a.map((node) => ({ name: node.r ?? null, raw: text.slice(node.start, node.end) }));
  let lastIndex = -1;
  for (const name of defs.keys()) {
    if (name === root) continue;
    const existing = entries.findIndex((e) => e.name === name);
    if (existing !== -1) {
      lastIndex = existing;
    } else if (orphans.has(name)) {
      const insertAt = lastIndex + 1;
      entries.splice(insertAt, 0, { name, raw: name });
      lastIndex = insertAt;
    }
  }
  return `${text.slice(0, childrenNode.start)}[${entries.map((e) => e.raw).join(', ')}]${text.slice(childrenNode.end)}`;
}

const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// md: turns a markdown string into already-safe HTML (the app's renderer, cleaned afterwards by the share allow-list).
export function openuiToHtml(source, md = (text) => `<p>${esc(text)}</p>`) {
  const { defs, root } = parseProgram(repairOpenUI(source));
  if (!root) throw new Error('openui: empty program');
  const seen = new Set();
  const resolve = (node) => {
    if (node?.r !== undefined) {
      if (!defs.has(node.r)) throw new Error(`openui: unknown name ${node.r}`);
      if (seen.has(node.r)) throw new Error('openui: reference loop');
      seen.add(node.r);
      const value = resolve(defs.get(node.r));
      seen.delete(node.r);
      return value;
    }
    return node;
  };
  const text = (node) => {
    const v = resolve(node);
    if (v === undefined || v === null) return '';
    if (v.s !== undefined) return v.s;
    if (v.n !== undefined) return String(v.n);
    if (v.b !== undefined) return String(v.b);
    if (v.c !== undefined && v.args) return v.args.map(text).filter(Boolean).join(' ');
    return '';
  };
  const items = (node) => { const v = resolve(node); return v?.a ?? (v ? [v] : []); };
  const arg = (v, k) => v.args[k];
  const para = (value) => (value ? md(value) : '');
  const section = (title, body) => `<h4>${esc(title)}</h4>${body}`;
  const rowsTable = (head, rows) => `<table>${head ? `<thead><tr>${head.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

  const sources = (node) => {
    const list = items(node).map(resolve).filter((o) => o?.o);
    if (!list.length) return '';
    const get = (o, key) => text(o.o.find(([k]) => k === key)?.[1]);
    return `<p><strong>Sources</strong></p><ol>${list.map((o) => { const url = get(o, 'url'); const label = esc(get(o, 'title') || get(o, 'sourceName') || url); return `<li>${/^https?:\/\//i.test(url) ? `<a href="${esc(url)}">${label}</a>` : label}</li>`; }).join('')}</ol>`;
  };

  const render = (node) => {
    const v = resolve(node);
    if (!v) return '';
    if (v.s !== undefined) return para(v.s);
    if (v.a) return v.a.map(render).join('');
    if (v.c === undefined) return '';
    const kids = (k) => items(arg(v, k)).map(render).join('');
    switch (v.c) {
      case 'Card': case 'Stack': case 'Row': case 'Container': return `<div>${kids(0)}${v.c === 'Card' ? sources(arg(v, 1)) : ''}</div>`;
      case 'CardHeader': return `${text(arg(v, 0)) ? `<h4>${esc(text(arg(v, 0)))}</h4>` : ''}${para(text(arg(v, 1)))}`;
      case 'InlineHeader': return `${section(text(arg(v, 0)), '')}${para(text(arg(v, 1)))}`;
      case 'TextContent': case 'MarkDownRenderer': return para(text(arg(v, 0)));
      case 'Callout': case 'TextCallout': return `<blockquote>${text(arg(v, 1)) ? `<p><strong>${esc(text(arg(v, 1)))}</strong></p>` : ''}${para(text(arg(v, 2)))}</blockquote>`;
      case 'CodeBlock': return `<pre><code>${esc(text(arg(v, 1)))}</code></pre>`;
      case 'Separator': return '<hr>';
      case 'TagBlock': return `<p>${items(arg(v, 0)).map((t) => `<span class="tag">${esc(text(t))}</span>`).join(' ')}</p>`;
      case 'Table': {
        const cols = items(arg(v, 0)).map(resolve).filter((c) => c?.c === 'Col');
        const height = Math.max(0, ...cols.map((c) => items(arg(c, 1)).length));
        const body = Array.from({ length: height }, (_, r) => cols.map((c) => text(items(arg(c, 1))[r])));
        return rowsTable(cols.map((c) => text(arg(c, 0))), body);
      }
      case 'EntityList': {
        const rows = items(arg(v, 0)).map((row) => { const o = resolve(row); const get = (key) => text(o?.o?.find(([k]) => k === key)?.[1]); return [get('left'), get('right')]; });
        return rowsTable(null, rows);
      }
      case 'BarChart': case 'HorizontalBarChart': case 'LineChart': case 'AreaChart': case 'RadarChart': {
        const labels = items(arg(v, 0)).map(text);
        const series = items(arg(v, 1)).map(resolve).filter((s) => s?.c === 'Series');
        return rowsTable(['', ...series.map((s) => text(arg(s, 0)))], labels.map((label, r) => [label, ...series.map((s) => text(items(arg(s, 1))[r]))]));
      }
      case 'Steps': return `<ol>${items(arg(v, 0)).map((s) => { const o = resolve(s); return `<li><strong>${esc(text(arg(o, 0)))}</strong>${para(text(arg(o, 1)))}</li>`; }).join('')}</ol>`;
      case 'ListBlock': return `<${arg(v, 1) && text(arg(v, 1)) === 'number' ? 'ol' : 'ul'}>${items(arg(v, 0)).map((s) => { const o = resolve(s); return `<li><strong>${esc(text(arg(o, 0)))}</strong>${text(arg(o, 1)) ? ` ${esc(text(arg(o, 1)))}` : ''}</li>`; }).join('')}</${arg(v, 1) && text(arg(v, 1)) === 'number' ? 'ol' : 'ul'}>`;
      case 'Tabs': case 'SectionBlock': return items(arg(v, 0)).map(render).join('');
      case 'TabItem': case 'SectionItem': return section(text(arg(v, 1)), items(arg(v, 2)).map(render).join(''));
      case 'OverviewCardBlock': case 'ContextCardBlock': return `<ul>${items(arg(v, 0)).map((s) => `<li>${esc(text(s))}</li>`).join('')}</ul>`;
      case 'IconText': return para(`${text(arg(v, 2)) ? `**${text(arg(v, 2))}**` : ''} ${text(arg(v, 3))}`.trim());
      case 'MetricIndicatorInline': return `<p>${esc(text(arg(v, 0)))} ${esc(text(arg(v, 1)))}</p>`;
      case 'Button': case 'Buttons': case 'IconButton': case 'FollowUpBlock': case 'FollowUpItem': case 'Icon': return '';
      default: throw new Error(`openui: no static form for ${v.c}`);
    }
  };
  return render({ r: root });
}
