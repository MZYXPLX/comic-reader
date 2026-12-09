import { analyzePage, toGray } from './analyze';
import { findPanels } from './panelModel';
import type { Analysis, Rect } from './types';

interface Req { id: number; w: number; h: number; buffer: ArrayBuffer; useModel: boolean }

const ctx = self as unknown as {
  onmessage: (e: MessageEvent<Req>) => void;
  postMessage: (msg: unknown, transfer: Transferable[]) => void;
};

let modelError: string | null = null;

ctx.onmessage = async (e) => {
  const { id, w, h, buffer, useModel } = e.data;
  try {
    const rgba = new Uint8ClampedArray(buffer);
    let modelPanels: Rect[] | null = null;
    let modelMs = 0;
    if (useModel && !modelError) {
      const t0 = performance.now();
      try {
        modelPanels = await findPanels(rgba, w, h);
      } catch (err) {
        // No model (offline, blocked download, unsupported browser): carry on with gutters only.
        modelError = String(err);
        console.warn('Panel model unavailable, using gutters instead:', err);
      }
      modelMs = performance.now() - t0;
    }
    const analysis: Analysis = analyzePage({ w, h, gray: toGray(rgba, w, h), rgba, modelPanels });
    analysis.ms += Math.round(modelMs);
    ctx.postMessage({ id, analysis, modelError }, analysis.bubbles.map((b) => b.mask.buffer));
  } catch (err) {
    ctx.postMessage({ id, error: String(err) }, []);
  }
};
