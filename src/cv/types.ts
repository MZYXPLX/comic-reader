export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Direction = 'ltr' | 'rtl';

export type PageKind = 'comic' | 'art' | 'none';

export interface RawPanel {
  bbox: Rect;
  /** Convex hull in page (analysis) pixels. */
  hull: [number, number][];
  /** Share of the bounding box the panel's pixels cover (1 = solid rectangle). */
  fill?: number;
}

export interface RawBubble {
  /** Bounding box of the bubble including its outline ring. */
  bbox: Rect;
  /** bbox-sized mask: 2 = interior (text area), 1 = outline ring, 0 = outside. */
  mask: Uint8Array;
  /** Median interior colour, used to erase the text. */
  fill: [number, number, number];
  /** Index into `panels`, or -1. */
  panel: number;
  glyphs: number;
  vertical: boolean;
}

/** XY-cut tree: the reading-order skeleton of the page. */
export type CutNode =
  | { kind: 'rows'; children: CutNode[] }
  | { kind: 'cols'; children: CutNode[] } // stored left to right
  | { kind: 'leaf'; panels: number[] };

export interface Analysis {
  width: number;
  height: number;
  paper: [number, number, number];
  darkGutters: boolean;
  kind: PageKind;
  panels: RawPanel[];
  bubbles: RawBubble[];
  tree: CutNode;
  /** Where the panels came from: the AI panel model, or gutters found in the pixels. */
  panelSource: 'model' | 'gutters';
  ms: number;
}

export interface OrderedPanel {
  index: number; // into Analysis.panels
  bubbles: number[]; // into Analysis.bubbles, in reading order
}
