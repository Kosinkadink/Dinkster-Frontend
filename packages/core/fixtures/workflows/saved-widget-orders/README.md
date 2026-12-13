# Source-saved widget order workflows

These JSON files are unchanged downloads from ComfyUI's `Comfy.ExportWorkflow` command, running [ComfyUI 9e7bef501473f86a55fa6a2a6b8eb651e0f1ceac](https://github.com/Comfy-Org/ComfyUI/commit/9e7bef501473f86a55fa6a2a6b8eb651e0f1ceac) (December 3, 2026) on CPU with its declared frontend package 1.60.3. Each workflow has one affected node with ordinary, distinct widget values and incoming and outgoing wires. Composite includes both literal resize_source values; the original-size variant is loaded, edited and exported through ComfyUI itself. Model merge neighbors supply MODEL ports for import testing; no weights or execution are required.

Playwright creates registered nodes through `LiteGraph.createNode`, assigns their live widgets by name, connects their live ports, and invokes `app.extensionManager.command.execute('Comfy.ExportWorkflow')`. Chromium downloads the workflow produced by ComfyUI's own exporter. The fixtures are not assembled from value lists. `Comfy.PromptFilename` is disabled only to avoid an export filename dialog.

The source definitions establish the order:

- [nodes_mask.py](https://github.com/Comfy-Org/ComfyUI/blob/9e7bef501473f86a55fa6a2a6b8eb651e0f1ceac/comfy_extras/nodes_mask.py): ImageCompositeMasked saves x, y, resize_source; FeatherMask saves left, top, right, bottom; GrowMask saves expand, tapered_corners.
- [nodes_video.py](https://github.com/Comfy-Org/ComfyUI/blob/9e7bef501473f86a55fa6a2a6b8eb651e0f1ceac/comfy_extras/nodes_video.py): SaveWEBM saves filename_prefix, codec, fps, crf.
- [nodes_model_merging.py](https://github.com/Comfy-Org/ComfyUI/blob/9e7bef501473f86a55fa6a2a6b8eb651e0f1ceac/comfy_extras/nodes_model_merging.py): ModelMergeBlocks saves input, middle, out.
- [nodes_model_merging_model_specific.py](https://github.com/Comfy-Org/ComfyUI/blob/9e7bef501473f86a55fa6a2a6b8eb651e0f1ceac/comfy_extras/nodes_model_merging_model_specific.py): the 17 family-specific nodes save the ratio prefixes in their INPUT_TYPES insertion order. ModelMergeSD2 uses ModelMergeSD1's definition. Each prefix is kept as its own field, including trailing dots.
- [nodes_minimax_h3.py](https://github.com/Comfy-Org/ComfyUI/blob/9e7bef501473f86a55fa6a2a6b8eb651e0f1ceac/comfy_extras/nodes_minimax_h3.py): ModelMergeMiniMaxH3 saves the ratio prefixes in its define_schema input order.

The reference exporter writes both positional and named widget values. The named map supplies independent field expectations for the positional stream. The public importer regression checks the original downloads and positional-only test copies that remove the redundant named maps without altering a positional value or wire. `sha256.json` records each original file's byte hash and each clone's hash after JavaScript `JSON.stringify`, with no trailing newline. ImageCropToMask is excluded.
