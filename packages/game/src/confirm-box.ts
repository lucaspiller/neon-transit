import type { Rect } from './place.ts';
import { placeUnder } from './place.ts';
import type { Confirm } from './panels.ts';

/**
 * The small "are you sure?" popover for things that can't be undone,
 * anchored to the button (or the spot on the map) that asked. Enter or its
 * button goes ahead; Escape, Cancel or a click anywhere else lets it go.
 * Its buttons are #confirm-ok and #confirm-cancel, for scripts.
 */
export class ConfirmBox {
  private readonly root: HTMLElement;
  private onOk: (() => void) | undefined;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'confirm';
    this.root.id = 'confirm';
    this.root.setAttribute('role', 'alertdialog');
    this.root.hidden = true;
    document.body.append(this.root);
    this.root.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      if (button?.id === 'confirm-ok') {
        this.ok();
      } else if (button?.id === 'confirm-cancel') {
        this.cancel();
      }
    });
    // Ahead of the game's own keys: Escape here mustn't also drop the selection.
    window.addEventListener(
      'keydown',
      (event) => {
        if (this.root.hidden === true) {
          return;
        }
        if (event.key === 'Escape' || event.key === 'Enter') {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (event.key === 'Enter') {
            this.ok();
          } else {
            this.cancel();
          }
        }
      },
      { capture: true },
    );
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (this.root.hidden !== true && !this.root.contains(event.target as Node)) {
          this.cancel();
        }
      },
      { capture: true },
    );
  }

  get open(): boolean {
    return this.root.hidden !== true;
  }

  /** Asks `confirm`, next to `anchor` (screen px), and runs `onOk` if the player goes ahead. */
  ask(confirm: Confirm, anchor: Rect, onOk: () => void): void {
    this.onOk = onOk;
    this.root.replaceChildren();
    const text = document.createElement('p');
    text.textContent = confirm.text;
    const buttons = document.createElement('div');
    buttons.className = 'confirm-buttons';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.id = 'confirm-cancel';
    cancel.textContent = 'Cancel';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.id = 'confirm-ok';
    ok.className = 'danger';
    ok.textContent = confirm.ok;
    buttons.append(cancel, ok);
    this.root.append(text, buttons);
    this.root.hidden = false;
    const at = placeUnder(
      anchor,
      { w: this.root.offsetWidth, h: this.root.offsetHeight },
      { w: window.innerWidth, h: window.innerHeight },
    );
    this.root.style.left = `${String(at.x)}px`;
    this.root.style.top = `${String(at.y)}px`;
    ok.focus({ preventScroll: true });
  }

  cancel(): void {
    this.root.hidden = true;
    this.onOk = undefined;
  }

  private ok(): void {
    const run = this.onOk;
    this.cancel();
    run?.();
  }
}
