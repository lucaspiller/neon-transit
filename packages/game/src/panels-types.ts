import type { DepotView, StopView } from '@neon-transit/sim';
import type { Fleet, PanelLine } from './fleet.ts';

export type Dot = 'ok' | 'warn' | 'bad';

export type Tone = 'warn' | 'bad' | 'good' | 'dim';

/** A button: what it does (and to what), and how it looks. */
export interface Act {
  readonly act: string;
  readonly arg?: number | undefined;
  /** The element id, for scripts; unique on the page. */
  readonly id?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly active?: boolean | undefined;
  /** What it does, or why it can't, shown on hover. */
  readonly tip?: string | undefined;
}

export interface Action extends Act {
  readonly icon: IconName;
  readonly tip: string;
}

export type IconName =
  | 'add-stop'
  | 'depot'
  | 'swap'
  | 'remove'
  | 'centre'
  | 'buy'
  | 'sell'
  | 'follow'
  | 'home'
  | 'close'
  // Glyphs for the header and the stat tiles (panel.ts draws them all).
  | 'line'
  | 'bus'
  | 'tram'
  | 'person'
  | 'building'
  | 'money'
  | 'people'
  | 'clock'
  | 'route'
  | 'stop'
  | 'wear'
  | 'boarding'
  | 'work'
  | 'school'
  | 'car'
  | 'walk';

export interface ListRow {
  /** Clicking the row. */
  readonly open?: Act | undefined;
  readonly swatch?: string | undefined;
  readonly dot?: Dot | undefined;
  readonly dotTip?: string | undefined;
  readonly title: string;
  /** A second, dimmer line under the title. */
  readonly sub?: string | undefined;
  readonly subTone?: Tone | undefined;
  /** Short figures on the right. */
  readonly figures?: readonly Figure[];
  readonly button?: (Act & { readonly icon: IconName; readonly tip: string }) | undefined;
}

/** A short figure, and what it means. */
export interface Figure {
  readonly text: string;
  readonly tone?: Tone | undefined;
  readonly tip?: string | undefined;
}

export type Block =
  | { readonly kind: 'section'; readonly title: string }
  | {
      readonly kind: 'facts';
      readonly rows: readonly {
        readonly label: string;
        readonly tip: string;
        readonly value: string;
        readonly tone?: Tone | undefined;
        readonly open?: Act | undefined;
      }[];
    }
  | {
      readonly kind: 'table';
      readonly head: readonly { readonly text: string; readonly tip?: string | undefined }[];
      readonly rows: readonly {
        readonly label: string;
        readonly tip: string;
        readonly cells: readonly { readonly text: string; readonly tone?: Tone | undefined }[];
      }[];
    }
  | {
      readonly kind: 'stepper';
      readonly label: string;
      readonly tip: string;
      readonly value: string;
      readonly down: Act;
      readonly up: Act;
      readonly note?: string | undefined;
      readonly indent?: boolean | undefined;
    }
  | {
      readonly kind: 'toggle';
      readonly label: string;
      readonly tip: string;
      readonly options: readonly (Act & { readonly text: string })[];
    }
  | { readonly kind: 'list'; readonly rows: readonly ListRow[]; readonly empty: string }
  | { readonly kind: 'note'; readonly text: string; readonly tone?: Tone | undefined };

/**
 * What the panel shows at a glance under its header, whichever tab is open:
 * stat tiles (an icon, a number, what it is) and meters (a bar against a limit).
 */
export type SummaryItem =
  | {
      readonly kind: 'tile';
      readonly icon: IconName;
      readonly label: string;
      readonly value: string;
      readonly tone?: Tone | undefined;
      readonly tip?: string | undefined;
    }
  | {
      readonly kind: 'meter';
      readonly label: string;
      /** The figure at the right of the bar, e.g. "12 / 40". */
      readonly text: string;
      /** How full the bar is, 0 to 1. */
      readonly fraction: number;
      readonly tone?: Tone | undefined;
      readonly tip?: string | undefined;
    };

export interface PanelModel {
  /** Which thing it shows, e.g. "line:2": a new key resets the panel (tab, popover). */
  readonly key: string;
  /** Prefix for element ids: line, depot, bus, person or building. */
  readonly kind: 'line' | 'depot' | 'bus' | 'person' | 'building';
  readonly title: string;
  readonly swatch?: string | undefined;
  /** A short label by the title: "Tram", "School". */
  readonly badge?: string | undefined;
  readonly status: string;
  readonly dot: Dot;
  /** Why the dot is the colour it is. */
  readonly dotTip: string;
  readonly actions: readonly Action[];
  readonly tabs: readonly { readonly id: string; readonly label: string; readonly tip: string }[];
  readonly tab: string;
  /** Stat tiles and meters between the actions and the tabs. */
  readonly summary?: readonly SummaryItem[] | undefined;
  readonly body: readonly Block[];
  /** A menu under the actions (the line's depot picker), when open. */
  readonly popover?: readonly Block[] | undefined;
}

/** What the panels read. */
export interface PanelContext {
  readonly stops: readonly StopView[];
  readonly lines: readonly PanelLine[];
  readonly depots: readonly DepotView[];
  /** The service period now. */
  readonly period: number;
  /** People waiting per stop, in `stops` order. */
  readonly waiting: ArrayLike<number>;
  /** People who gave up per stop today, in `stops` order. */
  readonly gaveUp: ArrayLike<number>;
  readonly fleet: Fleet;
  readonly tick: number;
  /** A depot's name with its district. */
  readonly depotName: (depot: DepotView) => string;
}
