# UI performance

- Rule: Use `ProductProblems` near-visible/focused/revealed card mounting with height placeholders; queue scrollbar reads through `scheduleMeasurement` in `src/scroll.tsx`, completing all reads before writes. Why: 86 problems produced 1,029 elements; scrollbar layout reads cost 82 ms self time ([measurement](https://github.com/Kosinkadink/comfy-vibe-station/issues/2192)). Check: browser DOM counts while opening, scrolling to the last card and reopening; a performance profile checks layout cost and read/write batching.
