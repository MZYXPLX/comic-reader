// Finds panels with a small AI model (YOLOv8-nano, ONNX) running in the browser.
//
// Model: Inkwell panel detector, https://huggingface.co/cedarrapidsboy/inkwell-panel-models
// Licence: AGPL-3.0 (it is a fine-tune of Ultralytics YOLOv8). See public/models/README.md.
//
// The model returns rectangles only. analyzePage turns them into panels and keeps doing the rest
// (bubbles, reading order, cut-outs) itself.
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { choosePanels, MIN_SCORE, type ModelBox } from './panelBoxes';

export type { ModelBox };

const SIZE = 640; // the model's input size
const MODEL_URL = `${import.meta.env.BASE_URL}models/inkwell-panels.onnx`;

ort.env.wasm.wasmPaths = { wasm: wasmUrl };
ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which the app doesn't set up

let session: Promise<ort.InferenceSession> | null = null;

function load(): Promise<ort.InferenceSession> {
  session ??= ort.InferenceSession.create(MODEL_URL, { executionProviders: ['wasm'] }).catch((err) => {
    session = null; // allow a retry on the next page
    throw err;
  });
  return session;
}

/**
 * Panel rectangles for a page, in page pixels, best first. An empty list means the model sees
 * no panels (a cover, a splash page, an ad): the page is one picture.
 */
export async function findPanels(rgba: Uint8ClampedArray, w: number, h: number): Promise<ModelBox[]> {
  const s = await load();
  // Letterbox: scale the long side to 640 and pad with the grey YOLO models are trained with.
  const k = SIZE / Math.max(w, h);
  const sw = Math.round(w * k), sh = Math.round(h * k);
  const ox = Math.floor((SIZE - sw) / 2), oy = Math.floor((SIZE - sh) / 2);
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = 'rgb(114,114,114)';
  ctx.fillRect(0, 0, SIZE, SIZE);
  const bmp = await createImageBitmap(new ImageData(new Uint8ClampedArray(rgba), w, h));
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, ox, oy, sw, sh);
  bmp.close();
  const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const plane = SIZE * SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    input[i] = px[i * 4] / 255;
    input[plane + i] = px[i * 4 + 1] / 255;
    input[2 * plane + i] = px[i * 4 + 2] / 255;
  }
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
  const y = out[s.outputNames[0]];
  const [, rows, n] = y.dims; // [1, 4 + classes, candidates]: centre x, centre y, width, height, class scores
  const d = y.data as Float32Array;
  const boxes: ModelBox[] = [];
  for (let i = 0; i < n; i++) {
    let score = 0;
    for (let r = 4; r < rows; r++) score = Math.max(score, d[r * n + i]);
    if (score < MIN_SCORE) continue;
    const cx = d[i], cy = d[n + i], bw = d[2 * n + i], bh = d[3 * n + i];
    const x0 = Math.max(0, (cx - bw / 2 - ox) / k), y0 = Math.max(0, (cy - bh / 2 - oy) / k);
    const x1 = Math.min(w, (cx + bw / 2 - ox) / k), y1 = Math.min(h, (cy + bh / 2 - oy) / k);
    if (x1 > x0 && y1 > y0) boxes.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, score });
  }
  return choosePanels(boxes);
}

