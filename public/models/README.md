# Models

## inkwell-panels.onnx

- **What:** comic panel detector, YOLOv8-nano, exported to ONNX. Input `[1, 3, 640, 640]` (RGB, 0-1,
  letterboxed with grey 114); output `[1, 5, 8400]` (centre x, centre y, width, height, panel score).
- **Source:** Inkwell panel models by cedarrapidsboy,
  https://huggingface.co/cedarrapidsboy/inkwell-panel-models (file `best.onnx`, unchanged).
- **Licence: AGPL-3.0.** The model is a fine-tune of Ultralytics YOLOv8, which is AGPL-3.0.
- **What that means here:** using it yourself is fine. If the app is distributed or offered to
  others over a network with this model in it, the app's complete source must be made available
  under AGPL-3.0. To avoid that, either buy an Ultralytics enterprise licence or replace this file
  with a model trained on a permissively licensed architecture (for example YOLOX or RT-DETR,
  Apache-2.0). `src/cv/panelModel.ts` is the only code that depends on the model's format.
