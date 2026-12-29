import { placeTip, rectOf } from './place.ts';

/** How long the cursor rests on something before its tip shows, ms. */
const DELAY = 300;

/**
 * Tooltips for anything with a data-tip attribute, in the game's own look
 * rather than the browser's slow title box. One element, moved to whatever
 * the cursor rests on. It goes by elementFromPoint, so disabled buttons
 * (which take no pointer events of their own) still say why they're off.
 */
export function installTooltips(): void {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.id = 'tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  let over: Element | undefined;
  let timer: number | undefined;

  const hide = (): void => {
    window.clearTimeout(timer);
    timer = undefined;
    tip.hidden = true;
  };
  const show = (): void => {
    const text = over?.getAttribute('data-tip') ?? '';
    if (over === undefined || !over.isConnected || text === '') {
      hide();
      return;
    }
    tip.textContent = text;
    tip.hidden = false;
    const at = placeTip(
      rectOf(over.getBoundingClientRect()),
      { w: tip.offsetWidth, h: tip.offsetHeight },
      { w: window.innerWidth, h: window.innerHeight },
    );
    tip.style.left = `${String(at.x)}px`;
    tip.style.top = `${String(at.y)}px`;
  };

  document.addEventListener('pointermove', (event) => {
    const el = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-tip]');
    const next = el ?? undefined;
    if (next === over) {
      // The same thing, its words maybe changed (Follow, then Stop following).
      if (tip.hidden !== true && next?.getAttribute('data-tip') !== tip.textContent) {
        show();
      }
      return;
    }
    over = next;
    hide();
    if (over !== undefined) {
      timer = window.setTimeout(show, DELAY);
    }
  });
  // A click acts; the tip would only be in the way of what it opens.
  document.addEventListener('pointerdown', () => {
    over = undefined;
    hide();
  });
  document.addEventListener('pointerleave', () => {
    over = undefined;
    hide();
  });
}
