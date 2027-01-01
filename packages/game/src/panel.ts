import type { PanelRef } from './desk.ts';
import { opening, sameRef } from './desk.ts';
import type { Point, Rect, View } from './place.ts';
import { clampInto, DOCK, EDGE, placeBeside, placeNear, rectOf, TOP_BAR } from './place.ts';
import type {
  Act,
  Block,
  Figure,
  IconName,
  ListRow,
  PanelModel,
  SummaryItem,
  Tone,
} from './panels.ts';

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
  line: '<circle cx="3.5" cy="12.5" r="1.6"/><circle cx="12.5" cy="3.5" r="1.6"/><path d="M5 11.2c3.4-1 1.6-4.8 5.8-6.2"/>',
  bus: '<rect x="3" y="2" width="10" height="10" rx="2"/><path d="M3 6.2h10M3 9.2h10M5.2 12v1.8M10.8 12v1.8"/>',
  tram: '<rect x="3" y="3.5" width="10" height="8.5" rx="2"/><path d="M3 8h10M8 3.5V1.5M5.5 1.5h5M5.5 12l-1 2M10.5 12l1 2"/>',
  person: '<circle cx="8" cy="5" r="2.5"/><path d="M3 14c.5-3 2.5-4.5 5-4.5s4.5 1.5 5 4.5"/>',
  building: '<path d="M3.5 14V2.5h6V14M9.5 6h3V14M2 14h12M5.5 5h2M5.5 8h2M5.5 11h2"/>',
  money:
    '<circle cx="8" cy="8" r="5.8"/><path d="M10 6.2c-.4-.7-1.1-1-2-1-1.2 0-2 .6-2 1.4 0 2 4 1 4 3 0 .8-.8 1.4-2 1.4-.9 0-1.6-.3-2-1M8 4v1.2M8 10.8V12"/>',
  people:
    '<circle cx="6" cy="5.5" r="2.2"/><path d="M1.8 13.5c.3-2.5 2-3.7 4.2-3.7s3.9 1.2 4.2 3.7M10.5 3.6a2.2 2.2 0 0 1 0 4.2M12 10c1.3.4 2.1 1.6 2.3 3.5"/>',
  clock: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.5V8l2.3 1.5"/>',
  route:
    '<circle cx="3.5" cy="12.5" r="1.6"/><circle cx="12.5" cy="3.5" r="1.6"/><path d="M5 11.2c3.4-1 1.6-4.8 5.8-6.2"/>',
  stop: '<rect x="4" y="1.8" width="8" height="6" rx="1.5"/><path d="M8 7.8v6.4M5.5 14.2h5"/>',
  wear: '<path d="M2.5 11a5.5 5.5 0 1 1 11 0"/><path d="M8 11l2.4-3.4"/>',
  boarding: '<path d="M2 8h9M8 4.8 11.2 8 8 11.2M13.5 3v10"/>',
  work: '<rect x="2" y="5" width="12" height="8" rx="1.5"/><path d="M6 5V3.5h4V5M2 9h12"/>',
  school:
    '<path d="M1.5 6 8 3l6.5 3L8 9z"/><path d="M4 7.6V11c1.2 1.2 2.6 1.6 4 1.6s2.8-.4 4-1.6V7.6"/>',
  car: '<path d="M2.5 11V8.2L4 5h8l1.5 3.2V11zM2.5 8.5h11M4 11v2M12 11v2"/>',
  walk: '<circle cx="8.5" cy="2.8" r="1.4"/><path d="M8 5.5 6.5 9l2.5 2 .5 3M8 5.5l2.5 2 1.5.3M6.5 9 5 11.5"/>',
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

/** A tooltip's attribute (see tooltip.ts), or nothing. */
function tipAttr(tip: string | undefined): string {
  return tip === undefined || tip === '' ? '' : ` data-tip="${esc(tip)}"`;
}

/** data- attributes (and id, disabled, the active class, the tooltip) for a button doing `a`. */
function actAttrs(a: Act, extraClass = ''): string {
  const cls = [extraClass, a.active === true ? 'active' : ''].filter(Boolean).join(' ');
  return [
    `data-act="${esc(a.act)}"`,
    a.arg === undefined ? '' : `data-arg="${String(a.arg)}"`,
    a.id === undefined ? '' : `id="${esc(a.id)}"`,
    a.disabled === true ? 'disabled' : '',
    cls === '' ? '' : `class="${cls}"`,
    tipAttr(a.tip).trim(),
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
      : `<span class="dot ${row.dot ?? 'none'}"${tipAttr(row.dotTip)}></span>`;
  const text = `<span class="row-text"><span class="row-title">${esc(row.title)}</span>${
    row.sub === undefined ? '' : `<span class="row-sub${tone(row.subTone)}">${esc(row.sub)}</span>`
  }</span>`;
  const figures = (row.figures ?? [])
    .map((f: Figure) => `<span class="fig${tone(f.tone)}"${tipAttr(f.tip)}>${esc(f.text)}</span>`)
    .join('');
  const button =
    row.button === undefined
      ? ''
      : `<button type="button" aria-label="${esc(row.button.tip)}" ${actAttrs(row.button, 'icon-button small')}>${icon(row.button.icon)}</button>`;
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
          return `<dt${tipAttr(r.tip)}>${esc(r.label)}</dt>${value}`;
        })
        .join('')}</dl>`;
    case 'table':
      return `<table class="tally"><thead><tr>${block.head
        .map((h) => `<th${tipAttr(h.tip)}>${esc(h.text)}</th>`)
        .join('')}</tr></thead><tbody>${block.rows
        .map(
          (r) =>
            `<tr><th${tipAttr(r.tip)}>${esc(r.label)}</th>${r.cells
              .map((c) => `<td class="${tone(c.tone).trim()}">${esc(c.text)}</td>`)
              .join('')}</tr>`,
        )
        .join('')}</tbody></table>`;
    case 'stepper':
      return `<div class="stepper${block.indent === true ? ' indent' : ''}"><span class="label"${tipAttr(
        block.tip,
      )}>${esc(block.label)}</span><button type="button" aria-label="Down" ${actAttrs(
        block.down,
        'step',
      )}>−</button><span class="value">${esc(
        block.value,
      )}</span><button type="button" aria-label="Up" ${actAttrs(block.up, 'step')}>+</button>${
        block.note === undefined ? '' : `<span class="note">${esc(block.note)}</span>`
      }</div>`;
    case 'toggle':
      return `<div class="toggle"><span class="label"${tipAttr(block.tip)}>${esc(block.label)}</span><span class="segmented">${block.options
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

/** The stat tiles and meters under the header. */
function summaryHtml(items: readonly SummaryItem[]): string {
  const parts: string[] = [];
  let tiles: string[] = [];
  const flush = (): void => {
    if (tiles.length > 0) {
      parts.push(`<div class="tiles" style="--n:${String(tiles.length)}">${tiles.join('')}</div>`);
      tiles = [];
    }
  };
  for (const item of items) {
    if (item.kind === 'tile') {
      tiles.push(
        `<div class="tile${tone(item.tone)}"${tipAttr(item.tip)}>${icon(item.icon)}<b>${esc(item.value)}</b><span>${esc(item.label)}</span></div>`,
      );
    } else {
      flush();
      const width = Math.round(Math.max(0, Math.min(1, item.fraction)) * 100);
      parts.push(
        `<div class="meter${tone(item.tone)}"${tipAttr(item.tip)}><div class="meter-head"><span>${esc(item.label)}</span><b>${esc(item.text)}</b></div><div class="bar"><i style="width:${String(width)}%"></i></div></div>`,
      );
    }
  }
  flush();
  return `<div class="summary">${parts.join('')}</div>`;
}

/** The header glyph: the kind of thing this is, in the line's colour when it has one. */
function glyphOf(model: PanelModel): IconName {
  switch (model.kind) {
    case 'bus':
      return model.badge === 'Tram' ? 'tram' : 'bus';
    case 'line':
      return model.badge === 'Tram' ? 'tram' : 'line';
    case 'depot':
    case 'person':
    case 'building':
      return model.kind;
  }
}

/** The whole panel as HTML. */
export function panelHtml(model: PanelModel): string {
  const glyph = `<span class="glyph"${
    model.swatch === undefined ? '' : ` style="--c:${esc(model.swatch)}"`
  }>${icon(glyphOf(model))}</span>`;
  const badge =
    model.badge === undefined || model.badge === ''
      ? ''
      : `<span class="badge">${esc(model.badge)}</span>`;
  const header = `<header>${glyph}<div class="heading"><h2>${esc(model.title)}</h2><p class="status"><span class="dot ${model.dot}"${tipAttr(model.dotTip)}></span>${esc(
    model.status,
  )}</p></div>${badge}<button type="button" class="icon-button close" data-act="close" id="${model.kind}-close" aria-label="Close" data-tip="Close (Esc)">${icon(
    'close',
  )}</button></header>`;
  const actions = `<nav class="actions">${model.actions
    .map(
      (a) =>
        `<button type="button" aria-label="${esc(a.tip)}" ${actAttrs(a, 'icon-button')}>${icon(a.icon)}</button>`,
    )
    .join('')}</nav>`;
  const popover =
    model.popover === undefined
      ? ''
      : `<div class="popover">${model.popover.map(blockHtml).join('')}</div>`;
  const summary =
    model.summary === undefined || model.summary.length === 0 ? '' : summaryHtml(model.summary);
  const tabs = `<div class="tabs" role="tablist">${model.tabs
    .map(
      (t) =>
        `<button type="button" role="tab" data-act="tab" data-tab="${t.id}" id="${model.kind}-tab-${t.id}" class="${
          t.id === model.tab ? 'active' : ''
        }"${tipAttr(t.tip)}>${esc(t.label)}</button>`,
    )
    .join('')}</div>`;
  return `${header}${actions}${popover}${summary}${tabs}<div class="tab-body">${model.body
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

/** Where a new panel goes: next to a point on screen, or beside the panel it was opened from. */
export type PanelAnchor = Point | { readonly beside: Rect };

/** What a panel's button asks for, and which panel and button it came from. */
export type OnAct = (panel: Panel, act: string, arg: number | undefined, from: HTMLElement) => void;

/** One floating panel for one thing; the Desk makes, stacks and closes them. */
export class Panel {
  /** The open tab and whether the menu is open; reset when it shows another thing. */
  tab = 'info';
  menu = false;
  readonly root: HTMLElement;
  private thing: PanelRef;
  private anchor: PanelAnchor | undefined;
  private fresh = true;
  private html = '';
  /** Top left on screen, px; undefined until first placed. */
  private at: Point | undefined;
  /** Dragged by the player: other things shown in it open where they left it. */
  private pinned = false;
  /** Where the other panels are, to keep clear of them. */
  private readonly taken: (self: Panel) => readonly Rect[];

  constructor(
    ref: PanelRef,
    anchor: PanelAnchor | undefined,
    onAct: OnAct,
    onTab: () => void,
    taken: (self: Panel) => readonly Rect[],
  ) {
    this.taken = taken;
    this.thing = ref;
    this.anchor = anchor;
    this.root = document.createElement('section');
    this.root.className = 'panel card';
    this.root.hidden = true;
    this.label();
    document.body.append(this.root);
    this.root.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('[data-act]') : null;
      if (!(target instanceof HTMLElement) || target.hasAttribute('disabled')) {
        return;
      }
      const act = target.dataset['act'] ?? '';
      if (act === 'tab') {
        this.tab = target.dataset['tab'] ?? 'info';
        onTab();
        return;
      }
      const arg = target.dataset['arg'];
      onAct(this, act, arg === undefined ? undefined : Number(arg), target);
    });
    this.dragging();
  }

  get ref(): PanelRef {
    return this.thing;
  }

  /** Top left on screen, once placed. */
  get place(): Point | undefined {
    return this.at;
  }

  /** Shows another thing of its kind: back to Info, and by the new click unless pinned. */
  replace(ref: PanelRef, anchor: PanelAnchor | undefined): void {
    this.thing = ref;
    this.tab = 'info';
    this.menu = false;
    this.anchor = this.pinned ? undefined : anchor;
    this.fresh = true;
    this.label();
  }

  show(model: PanelModel): void {
    const html = panelHtml(model);
    if (html !== this.html) {
      this.html = html;
      if (this.root.childNodes.length === 0) {
        this.root.innerHTML = html;
      } else {
        // Patch the children; the root's own attributes are the Desk's.
        const holder = this.root.cloneNode(false) as HTMLElement;
        holder.innerHTML = html;
        patchChildren(this.root, holder);
      }
    }
    this.root.hidden = false;
    if (this.fresh) {
      this.fresh = false;
      this.placeNew();
    }
    this.keepInView();
  }

  /** Pulses its glow: it was asked for again and is already open. */
  flash(): void {
    this.root.animate(
      [
        {},
        {
          borderColor: '#f4f8ff',
          boxShadow: '0 0 0 2px rgb(45 224 200 / 70%), 0 0 32px rgb(45 224 200 / 70%)',
          offset: 0.3,
        },
        {},
      ],
      { duration: 600, easing: 'ease-out' },
    );
  }

  remove(): void {
    this.root.remove();
  }

  /** Clamps it into the window (it grows with its tab, and windows shrink). */
  keepInView(): void {
    if (this.at === undefined || this.root.hidden === true) {
      return;
    }
    this.at = clampInto(this.at, this.size(), viewport());
    this.root.style.left = `${String(this.at.x)}px`;
    this.root.style.top = `${String(this.at.y)}px`;
    this.root.style.bottom = 'auto';
  }

  private label(): void {
    this.root.id = `panel-${this.thing.kind}-${String(this.thing.id)}`;
    this.root.dataset['kind'] = this.thing.kind;
  }

  private placeNew(): void {
    const anchor = this.anchor;
    this.anchor = undefined;
    const size = this.size();
    if (anchor === undefined) {
      // Pinned, or nothing to go by: where it is, or the bottom left as before.
      this.at ??= clampInto({ x: EDGE, y: Number.POSITIVE_INFINITY }, size, viewport());
    } else if ('beside' in anchor) {
      this.at = placeBeside(anchor.beside, size, viewport(), this.taken(this));
    } else {
      this.at = placeNear(anchor, size, viewport(), this.taken(this));
    }
  }

  private size(): { w: number; h: number } {
    return { w: this.root.offsetWidth, h: this.root.offsetHeight };
  }

  /** Dragging by the header (not its buttons) moves it, and pins it. */
  private dragging(): void {
    const root = this.root;
    let grab: Point | undefined;
    root.addEventListener('pointerdown', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        event.button !== 0 ||
        target === null ||
        target.closest('header') === null ||
        target.closest('button') !== null
      ) {
        return;
      }
      const rect = root.getBoundingClientRect();
      grab = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      root.setPointerCapture(event.pointerId);
      root.classList.add('dragging');
      event.preventDefault();
    });
    root.addEventListener('pointermove', (event) => {
      if (grab === undefined) {
        return;
      }
      this.at = { x: event.clientX - grab.x, y: event.clientY - grab.y };
      this.pinned = true;
      this.keepInView();
    });
    const drop = (event: PointerEvent): void => {
      if (grab !== undefined) {
        grab = undefined;
        root.classList.remove('dragging');
        root.releasePointerCapture(event.pointerId);
      }
    };
    root.addEventListener('pointerup', drop);
    root.addEventListener('pointercancel', drop);
  }
}

/** The z-index of the backmost panel; each one in front is one more. */
const Z_BASE = 5;

/**
 * The open panels, back to front. A pointer down on one brings it to the
 * front; the front one is what the map highlights. Esc closes the one
 * opened last (clicking one doesn't change that), then the one before it;
 * Backspace closes them all.
 */
export class Desk {
  private readonly panels: Panel[] = [];
  /** The same panels in the order they were opened (or opened again), oldest first. */
  private readonly opened: Panel[] = [];
  private readonly onAct: OnAct;
  private readonly onTab: () => void;
  /** After the front panel changed (opened, brought forward, closed). */
  private readonly onFront: (panel: Panel | undefined) => void;
  /** After a panel closed, or showed something else, with what it showed. */
  private readonly onClosed: (ref: PanelRef) => void;

  constructor(
    onAct: OnAct,
    onTab: () => void,
    onFront: (panel: Panel | undefined) => void,
    onClosed: (ref: PanelRef) => void,
  ) {
    this.onAct = onAct;
    this.onTab = onTab;
    this.onFront = onFront;
    this.onClosed = onClosed;
    window.addEventListener('resize', () => {
      for (const panel of this.panels) {
        panel.keepInView();
      }
    });
  }

  get all(): readonly Panel[] {
    return this.panels;
  }

  get front(): Panel | undefined {
    return this.panels.at(-1);
  }

  /** The panel opened last, the one Esc closes. */
  get newest(): Panel | undefined {
    return this.opened.at(-1);
  }

  find(ref: PanelRef): Panel | undefined {
    return this.panels.find((p) => sameRef(p.ref, ref));
  }

  /** Opens `ref` the way `from` asks (see desk.ts), at `anchor` if it's new or moved. */
  open(ref: PanelRef, from: 'map' | 'panel', anchor: PanelAnchor | undefined): Panel {
    const how = opening(
      this.panels.map((p) => p.ref),
      ref,
      from,
    );
    const there = how.do === 'add' ? undefined : this.panels[how.at];
    if (there === undefined) {
      const panel = new Panel(ref, anchor, this.onAct, this.onTab, (self) =>
        this.panels.flatMap((p) =>
          p === self || p.root.hidden === true ? [] : [rectOf(p.root.getBoundingClientRect())],
        ),
      );
      panel.root.addEventListener('pointerdown', () => {
        this.raise(panel);
      });
      this.panels.push(panel);
      this.opened.push(panel);
      this.raise(panel);
      return panel;
    }
    const panel = there;
    if (how.do === 'replace') {
      const was = panel.ref;
      panel.replace(ref, anchor);
      this.onClosed(was);
    } else {
      panel.flash();
    }
    this.opened.splice(this.opened.indexOf(panel), 1);
    this.opened.push(panel);
    this.raise(panel);
    return panel;
  }

  close(panel: Panel): void {
    const at = this.panels.indexOf(panel);
    if (at < 0) {
      return;
    }
    this.panels.splice(at, 1);
    this.opened.splice(this.opened.indexOf(panel), 1);
    panel.remove();
    this.onClosed(panel.ref);
    this.stack();
    this.onFront(this.front);
  }

  /** Closes every panel, front to back. */
  closeAll(): void {
    for (const panel of [...this.panels].reverse()) {
      this.close(panel);
    }
  }

  /** Draws each panel; one whose thing is gone (`model` undefined) closes. */
  render(model: (panel: Panel) => PanelModel | undefined): void {
    for (const panel of [...this.panels]) {
      const m = model(panel);
      if (m === undefined) {
        this.close(panel);
      } else {
        panel.show(m);
      }
    }
  }

  private raise(panel: Panel): void {
    const at = this.panels.indexOf(panel);
    if (at !== this.panels.length - 1) {
      this.panels.splice(at, 1);
      this.panels.push(panel);
    }
    this.stack();
    this.onFront(panel);
  }

  private stack(): void {
    this.panels.forEach((p, k) => {
      p.root.style.zIndex = String(Z_BASE + k);
    });
  }
}

/** The window less the bars: panels keep clear of the top bars and the tool dock. */
function viewport(): View {
  return { w: window.innerWidth, h: window.innerHeight, top: TOP_BAR, bottom: DOCK };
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
