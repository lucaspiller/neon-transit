import type { PanelRef } from './desk.ts';
import { opening, sameRef } from './desk.ts';
import type { Point, Rect } from './place.ts';
import { clampInto, EDGE, placeBeside, placeNear, rectOf } from './place.ts';
import type { Act, Block, Figure, IconName, ListRow, PanelModel, Tone } from './panels.ts';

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

/** The whole panel as HTML. */
export function panelHtml(model: PanelModel): string {
  const swatch =
    model.swatch === undefined
      ? ''
      : `<span class="swatch" style="--c:${esc(model.swatch)}"></span>`;
  const header = `<header><span class="dot ${model.dot}"${tipAttr(model.dotTip)}></span>${swatch}<div class="heading"><h2>${esc(model.title)}</h2><p class="status">${esc(
    model.status,
  )}</p></div><button type="button" class="icon-button close" data-act="close" id="${model.kind}-close" aria-label="Close" data-tip="Close (Esc)">${icon(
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
  const tabs = `<div class="tabs" role="tablist">${model.tabs
    .map(
      (t) =>
        `<button type="button" role="tab" data-act="tab" data-tab="${t.id}" id="${model.kind}-tab-${t.id}" class="${
          t.id === model.tab ? 'active' : ''
        }"${tipAttr(t.tip)}>${esc(t.label)}</button>`,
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
          boxShadow: '0 0 0 2px rgb(25 230 255 / 70%), 0 0 32px rgb(25 230 255 / 70%)',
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
 * front; the front one is what the map highlights and what Esc closes.
 */
export class Desk {
  private readonly panels: Panel[] = [];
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
    this.raise(panel);
    return panel;
  }

  close(panel: Panel): void {
    const at = this.panels.indexOf(panel);
    if (at < 0) {
      return;
    }
    this.panels.splice(at, 1);
    panel.remove();
    this.onClosed(panel.ref);
    this.stack();
    this.onFront(this.front);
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

function viewport(): { w: number; h: number } {
  return { w: window.innerWidth, h: window.innerHeight };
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
