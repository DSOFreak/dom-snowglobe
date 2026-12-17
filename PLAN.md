# Plan: dom-snowglobe

## Goal

A snow globe in the IO-DOM of the page, which Linux controls like a piece
of hardware: a class device with attributes in sysfs, LEDs, events with
`poll()`. Pretty enough to leave running, simple enough to read the driver in an
evening. The interfaces are those of `../PLAN.md`.

## Design

    echo 80 > snow      snowglobe set snow 80      LED trigger (heartbeat)
           \                   |                      /
            sysfs attributes --+---------- led_classdev
                               |
                    state + dirty bits (spinlock)
                               |
                  one work item: connect, receive, send
                               |
                     dom_link, vsock port 7001
    ===========================|===================================
                           link.ts     lines, checked
                               |
                           scene.ts    targets, eased values, shaking
                      mode raw |  mode scene
                     __________|__________________
                     board.ts              village.ts
                       board-layout.ts       scenery.ts
                       router.ts             snow.ts
                       board-paint.ts        sprites.ts
                       segments.ts

### Driver

- **The driver owns the state.** The page is a display that can vanish. After
  each connect the driver sends everything, then only changes.
- **A store function never waits.** It checks, stores, marks and kicks the work
  item. Enabling at boot, before the page listens, costs nothing.
- **One work item instead of a thread** for connect, receive and send. A work
  item does not run concurrently with itself, so the link needs no lock. The
  kernel of unkernel also needs every kernel thread to have a park point for
  snapshots; workers have one already.
- **Dirty bits instead of a queue.** A slow page gets the newest values, and no
  writer can fill the memory.
- **One table** for the parameters (name, range, default) and one pair of
  functions. A new parameter is one line here and one in `link.ts`; a test
  compares both tables.
- **`mode` is state like the rest**, so the page never decides what it looks
  like. Reading shows the choices with brackets, `[raw] scene`, as triggers of
  LEDs and I/O schedulers do: who runs `cat mode` sees what else there is.
- **Counters go back to the page** (`count shakes 3`). The displays of the board
  show what the driver has, not what the page believes.
- **A spinlock**, because LED triggers call from timers.
- `shake` is an event, not state. Without a page it fails with `ENOTCONN`
  rather than shaking the globe minutes later.
- A page that does not read is given up after 5 s (send timeout of the socket).

### LEDs: yes

The four light chains are LED class devices, `globe0:{red,green,blue,amber}:tree`.
It costs 40 lines and little space, and all LED triggers of the kernel work on
the tree without any code here. They are a Kconfig option of their own
(`SNOWGLOBE_LEDS`), because unkernel has no LED support by default. `lights`
stays as the common dimmer. Star and windows are plain attributes: they are
scenery, not signals.

### Page

- One scene with the state, time, pointer and adaption, and two views that only
  draw (`view.ts`). A change of the mode builds the other view, fades it in over
  the old one within a second, and drops the old one.
- Canvas 2D, everything drawn in code, no libraries, no files, no `eval`.
- The main thread also runs Linux. So the static picture is painted only when
  something in it changes and is faded in by the compositor; only snow, lights,
  smoke, stars and sleigh are drawn in each frame, from prepared sprites.
- It adapts: less snow if drawing takes more than 3.5 ms, 20 instead of 30 fps
  where the browser has no GPU, at most 1.6 million pixels for what moves.
- No frames while the page is hidden or with `prefers-reduced-motion`; changes
  are still shown then.
- A value glides to its new target. Time of day takes the short way around the
  clock, through dusk and dawn.
- Fresh snow adds to `snow_cover` and falls off at a shake, so shaking has an
  effect also without falling snow.
- The view is 26 px larger than the pane on each side and can move when it is
  dragged or shaken.

### Board

- The aim is a board that could exist, with the globe as its centre: a ring of
  bare gold, a tree whose branches are traces, an LED matrix as the air. No
  display can show text except with seven segments.
- **The print explains it.** Names of files are bold, ranges are not; nobody
  needs a legend. The names have at least 10 px. `tests/link.test.ts` checks that
  every attribute is printed at every size.
- Three canvases: the board with everything off (painted once per size), the
  displays and single LEDs (drawn when they change), the LEDs in the globe (in
  each frame, only those that are lit).
- Digits show the value itself, LEDs the eased one.
- Only the button shakes; a click elsewhere is only counted. Dragging the board
  to and fro shakes it as it does the village.
- Laying the traces takes 20 to 100 ms, so while the pane is dragged to another
  size it is done less often the longer it takes.

## Steps

1. [x] Driver, against a stand-in for `dom_link`
2. [x] Scene with preview, pictures at many settings and sizes
3. [x] Tool and init script
4. [x] Tests in Node and in Chromium
5. [x] Switch to `dom_link` of `linux-domio`, build the complete image
6. [x] Tests with Linux, measurements
7. [x] Integration in meta-mueller-embedded: `SRCREV`, recipe for the tool
       (README.md), `IO_DOM_SNOWGLOBE = "1"`, login message
8. [x] `mode`, the circuit board as the default

## Tests

| Command | What |
|---|---|
| `make test` | Protocol in pieces and with garbage, both views against a fake vsock and document at all extremes, print and displays of the board at many sizes, the router, 7-segment characters, tool and init script against a fake sysfs |
| `make test-scene` | Chromium: click, drag, shake, sizes from 80x60 to 2560x1440, reduced motion, each parameter changes the board, its button, change of the mode, content security policy |
| `make test-linux` | The built page. With the test as the page: late connect, complete state, coalescing, flood, garbage, reconnect after close and reset, a page that does not read, parking. With the scene: `tests/driver.sh` (ranges, bad values, concurrent writers, LEDs, off and on), tool, mouse, `poll()`, removed scene, reboot, reload |

`poll()` is tested with `tests/wait-attr.c`, compiled for the guest and named by
`WAIT_ATTR`; without it that test is skipped.

## State, 17 December 2026

All tests pass with linux-domio 86bda12, Linux 7.3.8, Chromium headless.
`checkpatch.pl --strict` is clean and the warnings of `W=1` and `-Wextra` find
nothing in the driver.

Sizes: the page side is 79 KB minified (32 KB with gzip), of which the board is
a little less than half. The HTML file has 14.1 MB.

Cost on a desktop (Ryzen 5 3600X, RTX 3090), pane of 700x850, `tests/bench.ts`:

| | Board, GPU | Village, GPU | Board, no GPU | Village, no GPU |
|---|---|---|---|---|
| Drawing per frame, median / 95 % | 0.4 / 0.5 ms | 0.9 / 1.2 ms | 0.5 / 0.7 ms | 1.3 / 3.5 ms |
| in a storm | 0.5 / 0.7 ms | 1.0 / 1.2 ms | 0.6 / 0.7 ms | 1.2 / 1.5 ms |
| Main thread while Linux is idle | 3 %, storm 4 % | 6 % | 8 to 15 % | 15 to 21 % |
| Shell loop in Linux, slower than with the globe off | under 2 %, within the noise | the same | up to 6 % | up to 10 % |

While Linux is busy, about 13 frames per second remain, because the emulated CPU
gives the thread back only every 20 ms.

## Limits

- `snowglobe watch` looks twice a second. The shell has no command that polls
  for POLLPRI; BusyBox's `inotifyd` would do and is not in the image.
- `snowglobe demo` restores all parameters, but sets the LEDs to 255.
- Only one page shows the globe, and there is only `globe0`.
- Not tested: Firefox and Safari, a real phone, the SMP kernel, and lockdep,
  which the wasm port does not support.
