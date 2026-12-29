import type { Act, Block, IconName, ListRow, PanelModel, Tone } from './panels.ts';

/**
 * The line, depot and bus panels' one look: a header (state dot, title,
 * status, close), a row of icon actions, an optional menu, tabs, and the
 * open tab. It draws a PanelModel to HTML and patches the page in place,
 * so the buttons stay put (and clicks land) while the numbers tick.
 */

/** 16 px line icons, drawn in the button's colour. */
const ICONS: Readonly<Record<IconName, string>> = {
  'add-stop': '<circle cx="6" cy="10" r="3"/><path d="M6 7V2.5M12 3v6M9 6h6"/>',
  depot: '<path d="M2 14V6.5L8 3l6 3.5V14"/><path d="M5 14V9h6v5M5 11h6"/>',
  swap: '<path d="M3 5h9l-2.5-2.5M13 11H4l2.5 2.5"/>',
  remove: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>',
  centre:
    '<circle cx="8" cy="8" r="4.5"/><circle cx="8" cy="8" r="1"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2"/>',
  buy: '<rect x="2.5" y="3" width="11" height="8" rx="1.5"/><path d="M8 5v4M6 7h4M5 11v2M11 11v2"/>',
  sell: '<circle cx="8" cy="8" r="5.5"/><path d="M10 6.2c-.4-.7-1.1-1-2-1-1.2 0-2 .6-2 1.4 0 2 4 1 4 3 0 .8-.8 1.4-2 1.4-.9 0-1.6-.3-2-1M8 4v1.2M8 10.8V12"/>',
  follow:
    '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  home: '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
};

function icon(name: IconName): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;
}

function esc(text: string): string {
  return text.replace(
    /[&<>"]/g,
    (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c] ?? ''};`,
  );
}

/** data- attributes (and id, disabled, the active class) for a button doing `a`. */
function actAttrs(a: Act, extraClass = ''): string {
  const cls = [extraClass, a.active === true ? 'active' : ''].filter(Boolean).join(' ');
  return [
    `data-act="${esc(a.act)}"`,
    a.arg === undefined ? '' : `data-arg="${String(a.arg)}"`,
    a.id === undefined ? '' : `id="${esc(a.id)}"`,
    a.disabled === true ? 'disabled' : '',
    cls === '' ? '' : `class="${cls}"`,
  ]
    .filter(Boolean)
    .join(' ');
}

function tone(t: Tone | undefined): string {
  return t === undefined ? '' : ` tone-${t}`;
}

function rowHtml(row: ListRow): string {
  const lead =
    row.swatch !== undefined
      ? `<span class="swatch" style="--c:${esc(row.swatch)}"></span>`
      : `<span class="dot ${row.dot ?? 'none'}"></span>`;
  const text = `<span class="row-text"><span class="row-title">${esc(row.title)}</span>${
    row.sub === undefined ? '' : `<span class="row-sub${tone(row.subTone)}">${esc(row.sub)}</span>`
  }</span>`;
  const figures = (row.figures ?? [])
    .map((f) => `<span class="fig${tone(f.tone)}">${esc(f.text)}</span>`)
    .join('');
  const button =
    row.button === undefined
      ? ''
      : `<button type="button" title="${esc(row.button.tip)}" ${actAttrs(row.button, 'icon-button small')}>${icon(row.button.icon)}</button>`;
  const inner = `${lead}${text}<span class="figs">${figures}</span>`;
  const open =
    row.open === undefined
      ? `<div class="item">${inner}</div>`
      : `<button type="button" ${actAttrs(row.open, 'item')}>${inner}</button>`;
  return `<li>${open}${button}</li>`;
}

function blockHtml(block: Block): string {
  switch (block.kind) {
    case 'section':
      return `<h3>${esc(block.title)}</h3>`;
    case 'facts':
      return `<dl class="facts">${block.rows
        .map((r) => {
          const value =
            r.open === undefined
              ? `<dd class="${tone(r.tone).trim()}">${esc(r.value)}</dd>`
              : `<dd><button type="button" ${actAttrs(r.open, `link${tone(r.tone)}`)}>${esc(r.value)}</button></dd>`;
          return `<dt>${esc(r.label)}</dt>${value}`;
        })
        .join('')}</dl>`;
    case 'table':
      return `<table class="tally"><thead><tr>${block.head
        .map((h) => `<th>${esc(h)}</th>`)
        .join('')}</tr></thead><tbody>${block.rows
        .map(
          (r) =>
            `<tr><th>${esc(r.label)}</th>${r.cells
              .map((c) => `<td class="${tone(c.tone).trim()}">${esc(c.text)}</td>`)
              .join('')}</tr>`,
        )
        .join('')}</tbody></table>`;
    case 'stepper':
      return `<div class="stepper${block.indent === true ? ' indent' : ''}"><span class="label">${esc(
        block.label,
      )}</span><button type="button" title="Down" ${actAttrs(block.down, 'step')}>−</button><span class="value">${esc(
        block.value,
      )}</span><button type="button" title="Up" ${actAttrs(block.up, 'step')}>+</button>${
        block.note === undefined ? '' : `<span class="note">${esc(block.note)}</span>`
      }</div>`;
    case 'toggle':
      return `<div class="toggle"><span class="label">${esc(block.label)}</span><span class="segmented">${block.options
        .map((o) => `<button type="button" ${actAttrs(o)}>${esc(o.text)}</button>`)
        .join('')}</span></div>`;
    case 'list':
      return block.rows.length === 0
        ? `<p class="empty">${esc(block.empty)}</p>`
        : `<ul class="list">${block.rows.map(rowHtml).join('')}</ul>`;
    case 'note':
      return `<p class="note${tone(block.tone)}">${esc(block.text)}</p>`;
  }
}

/** The whole panel as HTML. */
export function panelHtml(model: PanelModel): string {
  const swatch =
    model.swatch === undefined
      ? ''
      : `<span class="swatch" style="--c:${esc(model.swatch)}"></span>`;
  const header = `<header><span class="dot ${model.dot}" title="${
    model.dot === 'ok' ? 'Running fine' : model.dot === 'warn' ? 'Needs a look' : 'Not running'
  }"></span>${swatch}<div class="heading"><h2>${esc(model.title)}</h2><p class="status">${esc(
    model.status,
  )}</p></div><button type="button" class="icon-button close" data-act="close" id="${model.kind}-close" title="Close (Esc)">${icon(
    'close',
  )}</button></header>`;
  const actions = `<nav class="actions">${model.actions
    .map(
      (a) =>
        `<button type="button" title="${esc(a.tip)}" aria-label="${esc(a.tip)}" ${actAttrs(a, 'icon-button')}>${icon(a.icon)}</button>`,
    )
    .join('')}</nav>`;
  const popover =
    model.popover === undefined
      ? ''
      : `<div class="popover">${model.popover.map(blockHtml).join('')}</div>`;
  const tabs = `<div class="tabs" role="tablist">${model.tabs
    .map(
      (t) =>
        `<button type="button" role="tab" data-act="tab" data-tab="${t.id}" id="${model.kind}-tab-${t.id}" class="${
          t.id === model.tab ? 'active' : ''
        }">${esc(t.label)}</button>`,
    )
    .join('')}</div>`;
  return `${header}${actions}${popover}${tabs}<div class="tab-body">${model.body
    .map(blockHtml)
    .join('')}</div>`;
}

/** Makes `from`'s children match `to`'s, keeping nodes that are the same kind. */
function patch(from: Element, to: Element): void {
  for (const { name } of [...from.attributes]) {
    if (!to.hasAttribute(name)) {
      from.removeAttribute(name);
    }
  }
  for (const { name, value } of [...to.attributes]) {
    if (from.getAttribute(name) !== value) {
      from.setAttribute(name, value);
    }
  }
  const next = [...to.childNodes];
  next.forEach((node, k) => {
    const have = from.childNodes[k];
    if (have === undefined) {
      from.append(node.cloneNode(true));
    } else if (
      have.nodeType !== node.nodeType ||
      (have instanceof Element && node instanceof Element && have.tagName !== node.tagName)
    ) {
      have.replaceWith(node.cloneNode(true));
    } else if (have instanceof Element && node instanceof Element) {
      patch(have, node);
    } else if (have.nodeValue !== node.nodeValue) {
      have.nodeValue = node.nodeValue;
    }
  });
  while (from.childNodes.length > next.length) {
    from.lastChild?.remove();
  }
}

export class Panel {
  /** The open tab and whether the menu is open, for the thing shown; reset when it changes. */
  tab = 'info';
  menu = false;
  private key: string | undefined;
  private html = '';

  private readonly root: HTMLElement;

  constructor(
    root: HTMLElement,
    onAct: (act: string, arg: number | undefined) => void,
    onChange: () => void,
  ) {
    this.root = root;
    root.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('[data-act]') : null;
      if (!(target instanceof HTMLElement) || target.hasAttribute('disabled')) {
        return;
      }
      const act = target.dataset['act'] ?? '';
      if (act === 'tab') {
        this.tab = target.dataset['tab'] ?? 'info';
        onChange();
        return;
      }
      const arg = target.dataset['arg'];
      onAct(act, arg === undefined ? undefined : Number(arg));
    });
  }

  /** Before building the model: the thing it'll show, so a new one starts on Info. */
  showing(key: string | undefined): void {
    if (key !== this.key) {
      this.key = key;
      this.tab = 'info';
      this.menu = false;
    }
  }

  show(model: PanelModel | undefined): void {
    this.root.hidden = model === undefined;
    if (model === undefined) {
      this.html = '';
      return;
    }
    const html = panelHtml(model);
    if (html === this.html) {
      return;
    }
    this.html = html;
    this.root.dataset['kind'] = model.kind;
    if (this.root.childNodes.length === 0) {
      this.root.innerHTML = html;
    } else {
      // Patch the children; the root's own attributes are the page's.
      const holder = this.root.cloneNode(false) as HTMLElement;
      holder.innerHTML = html;
      patchChildren(this.root, holder);
    }
  }
}

function patchChildren(from: Element, to: Element): void {
  const next = [...to.childNodes];
  next.forEach((node, k) => {
    const have = from.childNodes[k];
    if (have === undefined) {
      from.append(node.cloneNode(true));
    } else if (
      have instanceof Element &&
      node instanceof Element &&
      have.tagName === node.tagName
    ) {
      patch(have, node);
    } else {
      have.replaceWith(node.cloneNode(true));
    }
  });
  while (from.childNodes.length > next.length) {
    from.lastChild?.remove();
  }
}
