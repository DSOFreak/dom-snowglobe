# Plan: dom-snowglobe

## Goal

A Christmas world in the IO-DOM of the page, which Linux controls like a piece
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
                     __________|__________________
                     scenery.ts   aurora   snow.ts, lights, smoke, sleigh
                     on change    8 fps    up to 30 fps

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

### Scene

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
- The scene is 26 px larger than the pane on each side and can move when it is
  dragged or shaken.

## Steps

1. [x] Driver, against a stand-in for `dom_link`
2. [x] Scene with preview, pictures at many settings and sizes
3. [x] Tool and init script
4. [x] Tests in Node and in Chromium
5. [x] Switch to `dom_link` of `linux-domio`, build the complete image
6. [x] Tests with Linux, measurements
7. [ ] Integration in meta-mueller-embedded: `SRCREV`, recipe for the tool
       (README.md), `IO_DOM_SNOWGLOBE = "1"`, login message

## Tests

| Command | What |
|---|---|
| `make test` | Protocol in pieces and with garbage, scene against a fake vsock and document at all extremes, tool and init script against a fake sysfs |
| `make test-scene` | Chromium: click, drag, shake, sizes from 80x60 to 2560x1440, reduced motion, content security policy |
| `make test-linux` | The built page. With the test as the page: late connect, complete state, coalescing, flood, garbage, reconnect after close and reset, a page that does not read, parking. With the scene: `tests/driver.sh` (ranges, bad values, concurrent writers, LEDs, off and on), tool, mouse, `poll()`, removed scene, reboot, reload |

`poll()` is tested with `tests/wait-attr.c`, compiled for the guest and named by
`WAIT_ATTR`; without it that test is skipped.

## State, 17 December 2026

All tests pass with linux-domio 6005702, Linux 7.3.8, Chromium headless.
`checkpatch.pl --strict` is clean and `W=1` gives no warnings.

Sizes: the scene is 41 KB minified (17 KB with gzip), the driver with LED class
and triggers 26 KB in the kernel (9 KB compressed). The HTML file grows by 61 KB.

Cost on a desktop (Ryzen 5 3600X, RTX 3090), pane of 700x850, `tests/bench.ts`:

| | GPU | without GPU |
|---|---|---|
| Drawing per frame, median / 95 % | 0.5 / 0.8 ms | 0.7 / 1.2 ms |
| in a storm | 1.0 / 1.2 ms | 1.1 / 1.5 ms |
| Main thread while Linux is idle | 4 %, storm 6 % | 11 to 18 % |
| Shell loop in Linux, slower than with the globe off | within the noise, under 3 % | 5 to 9 % |

While Linux is busy, about 13 frames per second remain, because the emulated CPU
gives the thread back only every 20 ms.

## Limits

- `snowglobe watch` looks twice a second. The shell has no command that polls
  for POLLPRI; BusyBox's `inotifyd` would do and is not in the image.
- `snowglobe demo` restores all parameters, but sets the LEDs to 255.
- Only one page shows the globe, and there is only `globe0`.
- Not tested: Firefox and Safari, a real phone, the SMP kernel, and lockdep,
  which the wasm port does not support.
