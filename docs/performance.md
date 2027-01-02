# Frontend performance index

Start with the first result the user was waiting for. An edit can commit immediately while its picture waits behind a worker task. A fast frame counter can miss that entire wait.

## Find the expensive stage

For installed refresh, reload the normal project URL. Verify the served bundle and the [startup route](../packages/app/src/shell-route.ts) on both builds. A direct engine proxy can bypass the `home` role and its startup reads. Report that control separately. Time navigation to toolbar, then to an uncovered canvas showing the saved graph, then to composited previews. An empty canvas, decoded images or a draw into a cached tile alone cannot establish completion.

For interaction, compare browser animation callbacks with painted canvas cadence during a continuous gesture. Then measure individual clicks from the original event timestamp through the first visible copy of the changed result. Fast panning can coexist with a slow release. Callback duration omits input waiting in the queue; neither cadence nor a synthetic display proves physical presentation.

| Symptom | What to separate | Where to check |
| --- | --- | --- |
| Slow launch or recovery | Navigation, shell, catalog ready, first usable graph, then background settlement. Compare cold, warm and reconnect requests, decoded bytes, cache hits and retries. | [Startup discovery](../packages/e2e/tests/startup-discovery.spec.ts), [backend readiness](../packages/app/test/backends.test.ts), [catalog reuse](../packages/app/test/node-catalog.test.ts) |
| Slow open or switching tabs | Import and upgrades, schema preparation, type solves, first displayed scene and offscreen work. Record root and nested counts separately. | [Open and edit counters](../packages/app/test/size-counts.test.ts), [worker snapshots](../packages/app/src/workflow-worker-snapshot.ts) |
| Preview stalls or repeated reads | Separate discovery, authorization, transfer, decode, first picture and first motion. Compare fresh, revisited, folded and reconnected views. | [Transfer evidence](#count-requests-and-bytes-separately), [Trim and Crop checks](#trim-and-crop-playback-and-scrubbing) |
| Late edit, fast page | Timestamp original input, command acceptance, scene submission, worker start/end (including read retries), scene application and first changed frame. Inspect the task already running when input arrived. | [Thread dispatch](../packages/app/src/workflow-thread.ts), [worker execution](../packages/app/src/workflow-thread-server.ts), [scene tests](../packages/app/test/scene-overlays.test.ts) |
| Clicks disappear or values skip | Count presses, accepted transitions, distinct values copied to the visible canvas and individual Undo entries. A new scene may arrive between press and release. | [Interaction tests](../packages/canvas/test/interaction.test.ts), [numeric edits](canvas-rendering.md#numeric-edits-and-comparison-diagnostics), [browser controls](../packages/e2e/tests/canvas-work-counts.spec.ts) |
| Slow pan, zoom, drag or fold | Separate callback work from frame spacing and input latency. Count tile rebuilds, bitmap transfers and redraws outside the changed area. | [Renderer and counters](canvas-rendering.md), [paint tests](../packages/canvas/test/renderer-paint.test.ts), [pixel equivalence](../packages/ui/test/canvas-equivalence.spec.ts) |

## Quick checks bound work

From the frontend root after `pnpm install --frozen-lockfile`, choose the relevant check. The browser cases use synthetic or recorded data. Use two free consecutive ports for the visual config. See [testing](testing.md) for native startup with the matching engine and packs.

```sh
pnpm --filter @dinkster/core exec vitest run test/elaborate.test.ts
pnpm --filter @dinkster/ui build:assets
pnpm --filter @dinkster/app exec vitest run test/size-counts.test.ts test/scene-overlays.test.ts test/backends.test.ts
pnpm --filter @dinkster/client exec vitest run test/dinkster-connection.test.ts test/media-resolver.test.ts test/values.test.ts
pnpm --filter @dinkster/app exec vitest run test/node-previews.test.ts test/video-preview.test.ts
pnpm --filter @dinkster/app exec vitest run --config vitest.component.config.ts test/VideoPreview.dom.test.tsx test/InNodeMediaSpaces.dom.test.tsx test/AssetsBody.dom.test.tsx
pnpm --filter @dinkster/e2e exec playwright install chromium firefox
DINKSTER_E2E_PORT=49831 DINKSTER_NATIVE_BACKEND=http://127.0.0.1:9 pnpm --filter @dinkster/e2e exec playwright test --config=playwright.visual.config.ts canvas-edit-cost.spec.ts canvas-work-counts.spec.ts --workers=1
```

The [visual job](../packages/e2e/playwright.visual.config.ts) runs [dense edits](../packages/e2e/tests/canvas-edit-cost.spec.ts) once in Chromium. It checks repeated partial Run hover, placement, paste, wiring, connected insertion from either end, Undo and five-link Delete/restore. The measured main-thread path allows zero scene builds, node layouts or type solves and at most 20 interface requests (zero on hover). The fixture has 120 root nodes, 15 open frames, 180 nested nodes, a closed definition, a 24-consumer branch and an undone adjustment. It uses a [recorded catalog](../packages/core/fixtures/recorded-edits-catalog.json).

The [core comparison test](../packages/core/test/elaborate.test.ts) bounds shared-branch reads and rejects an unequal late sibling. The [app size tests](../packages/app/test/size-counts.test.ts) count work beyond the browser main thread. Delete followed by Undo must restore a node with fresh hidden-field validation in one displayed pass. The [worker scheduling tests](../packages/app/test/scene-overlays.test.ts) keep queued background work behind a displayed scene waiting for answers and check that cancellation releases it. Selection previews and offscreen pictures must remain cancellable between edits while explicit Run validation proceeds. These checks do not bound work already running when the edit arrives.

Check the individual exceptions: the [imported animation](../packages/core/fixtures/workflows/minimax-h3-animation.json) still expects failures for interface requests and wiring indexes. A green suite does not establish those limits on nested graphs.

## Manual benchmarks measure time

After the setup above, leave port 49226 free. The [benchmark config](../packages/e2e/playwright.canvas.config.ts) builds a test-mode editor and runs Chromium and Firefox serially. Keep this out of the PR path.

```sh
pnpm --filter @dinkster/e2e exec playwright test --config=playwright.canvas.config.ts
```

The same dense test discards one warmup round and measures five rounds at 1740x1080. It measures from the first relevant input event to the next animation frame after the renderer sees the changed scene or highlight, then records the worst frame interval over 650 ms. This bounds canvas paint, not monitor presentation. Connected placement starts at the placement click; time wire release to palette and search separately. Delete/restore only run in the work-count case.

The [fixed Linux references](../packages/e2e/tests/canvas-edit-cost.spec.ts) include placement/paste/wire medians of 57/66/67 ms in Chromium and 107/80/122 ms in Firefox. Each median (paint and gap separately) must stay within 1.5 times its reference plus 17 ms. Recheck misses on an idle host against the same base. Never replace the references with the run under test.

For camera work, [continuous gestures](../scripts/canvas-performance/measure.mjs) and [discrete actions](../scripts/canvas-performance/discrete.mjs) need a separately served editor and the [display setup](../scripts/canvas-performance/lib.mjs). Imported workloads require the test bridge. The [cross-renderer comparison](../packages/e2e/bench/compare.mjs) also needs ComfyUI. Report refresh caps, GPU or software raster, viewport, pixel ratio and zoom. The [4.2 ms canvas budget](../packages/canvas/AGENTS.md) covers application callback work, not the refresh interval.

## Count requests and bytes separately

Repeat the same action with cold caches, a warm engine and fresh browser, then the same browser. Count starts, cancellations, completed bodies and server work per endpoint. Record transferred bytes separately from decoded body size. Check the server or browser network trace for cache hits and partial responses. These samples have different scopes; missing totals are unknown.

| Original observation | Calls | Bytes and limits |
| --- | --- | --- |
| [LAN catalog #1835](https://github.com/Kosinkadink/Dinkster-Frontend/pull/1835) | Cold: three real plus one provisional became one real. Separate simulated recovery: project/blueprint/catalog reads fell from 19/19/1 to 1/1/1. | Cold decoded bytes fell from 7,039,952 to 1,757,230. No matched warm wire total. |
| [Trim/Crop outputs #3171](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3171), synthetic Chromium | Cold folded: five to zero. Expand normally, then warm refold: zero additional reads. | No new response bodies on either fixed fold. Original and expanded sizes unreported. |
| [Indexed steps #2882](https://github.com/Kosinkadink/Dinkster-Frontend/pull/2882), Firefox 151, native engine, 320x180 WebM at 30 fps | One PNG URL per indexed step, including back/forward. | Resource Timing: about 15 KB first visit, zero transferred on revisit. |
| [Pan returns #2910](https://github.com/Kosinkadink/Dinkster-Frontend/pull/2910), Chrome, two Trim editors and their outputs, five cycles per MP4 | Eight or nine requests per four-picture return on both builds. | Warm disk hits transferred zero bytes. No cold total. Retained pixels improved return time without reducing requests. |
| [Lightweight playback #3051](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3051), Firefox, three cropped loops under inference load | Four 206 reads from the completed preview, zero original ranges. | 299,039 bytes is the representation size, not the sum delivered. No cold control. |
| [Completed video #3092](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3092), LAN, 25-minute 1080p source, seek to 20:00 | Cold: four discovery reads, four ranges and one inspection poster. Warm: two discovery reads and four ranges reported. | Single runs without byte totals. The one-byte selection probe is only one range. |
| [Throttled streaming #3020](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3020), Chromium with real supervisor and engine | Initial playback, then range seek to 19 s. No total count reported. | First frame after 115,151 of 9,290,191 bytes. No warm comparison. |

Share automatic catalog refreshes across startup, readiness and reconnect. Reuse identical data but refresh changed capabilities even at the same epoch. [Mount snapshots and batched locations](https://github.com/Kosinkadink/Dinkster-Frontend/pull/1833) avoid polling. [Coalesce same-query refreshes](https://github.com/Kosinkadink/Dinkster-Frontend/pull/2947) into one trailing read; changing scope must retire old answers. [Twenty parallel readers](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3010) used one request per operation, scope and rendition. Cancel one reader, then the last: only the latter should stop the [shared decoder](https://github.com/Kosinkadink/Dinkster/pull/1982).

Use [advertised thumbnails](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3032) for incidental images. The [engine](https://github.com/Kosinkadink/Dinkster/pull/2046) can return one batch member. Check original dimensions, selection, copy and download separately. A smaller payload alone cannot establish faster interaction. Keep [rendition caching](media-inspection.md) bounded; never cache interrupted bodies.

## Trim and Crop playback and scrubbing

Check motion in Trim, its Preview, downstream Crop and its output. In [Frontend #3214](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3214), Chromium 149 received HTTP 200 for every window of an 18 s HEVC clip cut from 7 to 17 s. AAC ended at 13.6 s. The next silent window omitted the track. Preview played, but Trim stopped at 8.10 s on the source clock and Crop at 0.13 s on the cut clock. With only the frontend fix they reached 15.97 s and 9.76 s respectively.

- For a failed required playback window, retry with the player's full incoming rendition, preserving the clock and crop. The [player tests](../packages/app/test/VideoPreview.dom.test.tsx) allow 120 s and reject 120.1 s of incoming video. A 10 s cut cannot qualify a 25-minute input. A failed optional stream returns to the working original. Test paused frame reads separately.
- [Engine #2225](https://github.com/Kosinkadink/Dinkster/pull/2225) keeps the existing audio layout and sample rate through silence. Video-only input stays video-only. With AAC ending at 889.6 s on a 25-minute HEVC source, all four views looped from 886 to 894 s. Trim used four-second windows without a full retry.

Neither recovery case reports total requests or bytes. For first play, repeat play and reconnect, replay the same seek and loop. Count window, range, exact-frame and fallback requests and transferred bytes separately, including cancellations. Repeat folded and offscreen, then return. The [transfer samples](#count-requests-and-bytes-separately) cover individual actions, not a matched three-way comparison. A cached picture can hide new requests.

### Check which picture arrived

Reuse only within the same source, edits, range, output selection, playhead and access scope. Test each change independently, including a different picture with the same dimensions and timestamp. A late answer must neither replace the current picture nor seed its cache. Check [source replacement](../packages/app/test/node-previews.test.ts) and [out-of-order responses](../packages/client/test/values.test.ts).

- **Fold and pan.** [Folded Trim/Crop outputs](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3187) may reuse an exact decoded still, not a warm player. [Folded video posters](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3301) wait for execution to finish. Reverse a pan, then move far away and wait for expiry. [Nearby reuse](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3182) allows three hidden editors and two videos behind visible demand. Check for idle draws, reads and retained controls. [Cold strip painting #3183](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3183) moved work off-thread; four mixed pairs on an RTX 3060 reduced Firefox time beyond 50 ms from 447 to 240 ms, yet gap count rose from 16 to 17.
- **Scrub and release.** A [14-tick Chromium Crop drag](https://github.com/Kosinkadink/Dinkster-Frontend/pull/2821) made zero exact frame reads while held and one on release. Native pictures may lag while seeking. Check settled pixels and timestamps against a known variable-rate clip. Cancel a Trim edge drag without committing. [Supersede settled seeks](https://github.com/Kosinkadink/Dinkster-Frontend/pull/2923) without starving continuous samples or moving the ruler backwards. Check stepping from the latest target and [source versus cut-relative clocks](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3206).
- **Change source during a read.** Delay the old answer, replace the file, edit the cut or crop and switch principal. Check [preview precedence](in-node-preview.md), pixels and dimensions after both answers arrive. An unchanged scan should preserve playback. [Five inputs on reconnect](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3046) needed one [access batch](https://github.com/Kosinkadink/Dinkster/pull/2052) instead of ten digest GETs. Revoke the last grant and verify the old picture disappears and the next range fails.
- **Seek across reconnect.** Check [completed ranges](https://github.com/Kosinkadink/Dinkster/pull/2036) for 206 and correct offsets, invalid ranges for 416 and [result streams](https://github.com/Kosinkadink/Dinkster/pull/2075) for stale fingerprints. [Saved playback](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3097) must not buffer a whole original when Range is ignored. Restart an isolated engine mid-transfer. Check catalog completion, restored position and play/pause intent, and that fully buffered players stay intact. See [player tests](../packages/app/test/VideoPreview.dom.test.tsx) and [live stepping](../packages/e2e/tests/video-frame-stepping-live.spec.ts).

## What earlier regressions taught us

These are matched observations from individual changes, not current release guarantees. Compare within a row only.

| Case and evidence | Measured change | What to preserve |
| --- | --- | --- |
| [Reconnect #3296](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3296), Firefox 162, isolated CPU stack, 110 nodes, seven synthetic WebM clips | Six suspended transfers occupied HTTP connections. Catalog wait fell from 17 seconds to within one sampling second. | Check HTTP requests even when the socket reconnects. Release incomplete streams and verify playback, pause and seek. This did not prove a browser crash. |
| [Wheel zoom #1837](https://github.com/Kosinkadink/Dinkster-Frontend/pull/1837), RTX 4070 Ti Vulkan, selected single node, 2560x1440 | Median interval fell from 66.7 to 16.7 ms. | Avoid bitmap transfers during zoom. Retain stationary tiles during drag, then check final pixels against a fresh draw. |
| [Placement and paste #3299](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3299), production Firefox 162, 107 root nodes, 15 graphs, 630 types, no media, five trials | Click/shortcut to frame medians fell from 3560/1819 to 158/188 ms. | Shared declaration branches multiplied recursive comparisons. Compare both object identities per comparison, including [retained frames](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3311). |
| [Run hover #3294](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3294), Firefox 162, 138 root nodes, seven playing synthetic videos, five hovers | Median hover to highlight submission fell from 229 to 0-1 ms. | Reuse the worker's partial Run closure. Validate again when queuing. Submission time excludes paint. |
| [Numeric steps #3320](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3320), Linux Firefox 151, offline test build, 202 nodes plus a disconnected field, 630 types, synthetic file facts, six ten-click bursts each way at 100 ms spacing | Distinct paints rose from 56/120 to 118/120. Longest gap between changed values fell from 680 to 189 ms. | Preserve each edit. Keep speculative work cancellable between steps. Single-click results were mixed. |
| [Section folds #3318](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3318), windowed Firefox, two offline large graphs, 12 before and eight after per graph | Median press to frame fell from 278 to 145 and 421 to 239 ms. | Separate [command geometry](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3317) from tile damage. Re-hit the same control across scene replacement and verify rapid alternation. |

## Keep the boundaries intact

- [Loading and browsing](../packages/app/AGENTS.md): share immutable [client reads](../packages/client/AGENTS.md), keep workflow summaries off the main thread, page large lists and [batch DOM measurements](../packages/ui/AGENTS.md). Check idle traffic and first usable results separately from full hydration. See [import and search](https://github.com/Kosinkadink/Dinkster-Frontend/pull/1820) and [idle polling](https://github.com/Kosinkadink/Dinkster-Frontend/pull/1833).
- [Workflow workers](https://github.com/Kosinkadink/Dinkster-Frontend/pull/2626): keep one worker per lineage plus separate command preparation. Preserve schema identities, decode deltas in order even after cancellation, and never evict valid schemas with a placeholder catalog. Display priority orders queued work; it cannot interrupt running JavaScript. A long round trip alone does not establish CPU cost or a blocked frame.
- [Incremental edits](https://github.com/Kosinkadink/Dinkster-Frontend/pull/2402): reuse [prepared declarations and connectivity](../packages/core/AGENTS.md). Check the affected wired component and enclosing instances. Test an isolated insertion and a real fanout crossing subgraph boundaries. Preserve frame growth, endpoint identity, selection and one-step Undo. [Wire targets](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3319) depend on direction, full anchor type, acceptance and locale; rebuild results from current entries.
- [Connected placement](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3315): adding a new consumer to an already connected fixed output can skip speculative layout. Keep full checks for dynamic ports, first connections, existing sinks and frame shell drops. Coalesce pending scenes per pane before dispatch.
- [Video facts](https://github.com/Kosinkadink/Dinkster-Frontend/pull/3303): repeated producer walks can dominate live recipes and previews even after schema comparisons are cheap. Reuse top-level answers only within one evaluation and occurrence. Retain file dependencies, recursive cycle checks and fresh reads on retry. See the [media work guard](../packages/app/test/media-before-run.test.ts).

## Coverage gaps and updates

The recorded catalog cannot catch every new pack declaration. Vary editor and pack revisions independently. Include an asymmetric shared subtree, a media-heavy graph and a small control when relevant. The dense benchmark has no wall-time gate for cold startup, a single long worker task, palette opening or rapid Delete/Undo. Try the next action while work is still running, without an artificial settle delay. For steppers, follow text through bitmap copies to the visible canvas as in [#550](https://github.com/Kosinkadink/Dinkster-Frontend/pull/550). Check held input and release separately.

With a fix, update the affected entry and link the test or PR. Record build and catalog revisions, browser and host, graph shape and media state, timing endpoints, sample count, before/after and what still fails. Keep private workflows and raw traces out of Git. Prefer a bounded work or correctness assertion that fails on the old path; keep longer timing sweeps manual. Change a budget only with an independently measured reference and an explanation of the tradeoff.
