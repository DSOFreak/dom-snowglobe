# dom-snowglobe

A snow globe in a web page, controlled from Linux through a real kernel driver.
It shows its values on a circuit board with LEDs and displays, or looks like a
village in the mountains. Linux runs in the same page, compiled to WebAssembly
(meta-mueller-embedded); the link between them is `linux-domio`.

    # cd /sys/class/snowglobe/globe0
    # echo 80 > snow
    # echo -60 > wind
    # echo "Hoi zäme" > message
    # echo heartbeat > /sys/class/leds/globe0:red:tree/trigger
    # echo scene > mode

| Directory | Contents |
|---|---|
| `driver/` | Linux driver (GPL-2.0-only), Kconfig, Makefile, options, description of the sysfs interface in `ABI/` |
| `page/` | The scene (TypeScript, MIT): `scene.ts` exports `attachSnowglobe()` |
| `tools/` | `snowglobe`, a command line tool in shell, and an init script |
| `preview/` | The scene without Linux, with sliders |
| `tests/` | Tests, see below |

## The board

`mode` is `raw` after boot and `reset`: a circuit board as a debug interface. It
shows which values come from Linux, as they are: no effects, nothing moves, it is
drawn when a value changes. Each file of the driver has one part that suits its
type, with its name and range printed beside it.

| Type | Part | Files |
|---|---|---|
| bit | LED | `enable`, `connected`, `santa`, `mode` (lit: raw) |
| LED device | LED with that brightness | `globe0:{red,green,blue,amber}:tree` |
| integer | red 7-segment display | `snow`, `wind`, `flake_size`, `speed`, `time_of_day` (minutes), `lights`, `twinkle`, `star`, `windows`, `snow_cover`, `smoke`, `aurora` |
| integer counted in the page | green 7-segment display | `shakes`, `clicks`, `fps`, as the driver has them |
| string | dot matrix display, 3 lines of 20 characters | `message` |
| trigger | button | `shake`, with strength 60 |

The ribbon cable comes from the terminal, where Linux is. The LEDs at its
connector flash with each line on the link: `rx` from Linux, `tx` to Linux. The
switch beside the board is for `mode`: it sends `mode scene` to the driver and
moves when the driver answers, so Linux decides. The address on the board is a
link, and the QR code holds it too.

On a small pane the ranges and the QR code are left out, the names stay. `fps` is 0 here,
because a board that stands still needs no frames.

## From `echo` to a snowflake

What happens after `echo 80 > /sys/class/snowglobe/globe0/snow`:

1. **The shell** opens the file and calls `write(fd, "80\n", 3)`. The file
   exists because the driver has registered a device whose class has
   *attribute groups* (`snowglobe_groups`). There is nothing on a disk: sysfs
   turns the file into two functions of the driver, one to show, one to store.

2. **`param_store()`** gets the text. `container_of()` leads from the attribute
   to its entry in `snowglobe_params[]`, the one table with names, ranges and
   defaults. `kstrtoint()` parses, the range is checked; if something is wrong,
   the function returns `-EINVAL`, and that is what `write()` and so `echo`
   report. Nothing has changed then.

3. If all is well, it takes the **spinlock**, stores 80 and sets a bit in
   `dirty`. Then it kicks the **work item** and returns. The shell goes on,
   within microseconds. It does not matter whether a page is there.

   It is a spinlock and not a mutex because of the light chains: an LED trigger
   calls `snowglobe_led_set()` from a timer, where sleeping is forbidden.

4. **`snowglobe_work()`** runs a moment later in a kernel worker, where waiting
   is allowed. `snowglobe_collect()` takes the lock, writes a line for each
   dirty bit into a buffer and clears the bits. After unlocking, it sends
   `set snow 80\n`. If the value has changed three times in the meantime, only
   the last one is sent: the driver transmits state, not history.

5. **`dom_link_send()`** writes to a kernel socket of the family `AF_VSOCK`,
   which connects a virtual machine with its host. The host here is the page.

6. **`link.ts`** gets bytes, cuts them into lines and checks each again: the
   name must be known, the number in range. The page trusts the kernel as little
   as the kernel trusts the page.

7. **`scene.ts`** shows 80 on the display at once and notes it as the
   *target*. In each frame, every value moves a bit towards its target, so the
   snow gets heavier within a second.

8. **`snow.ts`** now wants more flakes. It adds some above the village and moves
   all by gravity and wind; each is a small picture copied to a canvas. On the
   circuit board, `board.ts` writes 80 on a display, and that is all.

And back: a visitor grabs the globe and shakes it, or presses the button on the board. `scene.ts` sends `shake 70`,
the socket wakes the driver's wait queue entry (`snowglobe_wake()`, in atomic
context, so it only kicks the work item), `snowglobe_receive()` parses the line,
counts, sends `count shakes 1` back for the display, and calls `sysfs_notify()`. A program that sleeps in `poll()` on
`shakes` wakes up. `tests/wait-attr.c` shows how such a program looks.

The whole link is text, described at the top of `driver/snowglobe.c`. Either end
can be replaced by a few lines: `preview/preview.ts` plays the driver,
`tests/linux.test.ts` ("the driver alone") plays the page.

## Where the state lives

In the driver, only there. The page can vanish at any time (reload, crash). The
link then breaks, the driver tries to connect again after 0.5 s, 1 s, 2 s and so
on up to 10 s, and begins with everything it knows:

    snowglobe 1
    set snow 80
    ...
    led amber 255
    count shakes 3
    ...
    set message Merry Christmas
    set mode raw
    start

`start` tells the page that the state is complete, so it appears at once as it
should and does not fade through the defaults. The first connect at boot is the
same case: `echo 1 > enable` in the init script never waits.

## Files in sysfs

`driver/ABI/testing/sysfs-class-snowglobe` describes them in the format of the
kernel. In short:

- `mode`: `raw` or `scene`; reads as `[raw] scene`, like the trigger of an LED
- `snow wind flake_size speed time_of_day lights twinkle star windows
  snow_cover smoke aurora santa message`: the world, read and write
- `enable`: on and off; `reset`: defaults; `shake`: 1 to 100
- `connected shakes clicks fps`: from the page, read-only; the first three
  with `poll()`
- `/sys/class/leds/globe0:{red,green,blue,amber}:tree/`: the light chains, with
  all LED triggers: `heartbeat`, `activity` (CPU load), `timer`, `pattern`

## The tool

`snowglobe help` lists its commands. It only reads and writes these files:

    snowglobe                         all values
    snowglobe mode scene              the village; mode raw: the board
    snowglobe set wind 40 time_of_day 17:30
    snowglobe message Frohe Weihnachten
    snowglobe led all activity        the tree shows the load
    snowglobe watch echo "Hey!"       runs a command at each shake
    snowglobe demo                    a tour of both modes

## Build

The driver is made for `drivers/dom/` in a kernel with `linux-domio`:

- `driver/snowglobe.c` goes to `drivers/dom/`
- `driver/Kconfig.snowglobe` and `driver/Makefile.snowglobe` are appended to the
  `Kconfig` and `Makefile` there
- `driver/snowglobe.config` has the options

`page/scene.ts` is bundled with the page, for example by esbuild. It has no
dependencies and loads nothing. `make install` installs tool and init script and
honours `DESTDIR`, `prefix` and `sysconfdir`.

In meta-mueller-embedded, `IO_DOM_SNOWGLOBE = "1"` does this for driver and scene. The
recipe for the tool:

    SUMMARY = "Control the snow globe in the web page"
    LICENSE = "MIT"
    LIC_FILES_CHKSUM = "file://LICENSE-MIT;md5=18b23d941ed7af7468f50ae555c14a25"

    require recipes-dom/dom-app.inc
    SRCREV = "..."

    inherit update-rc.d
    INITSCRIPT_NAME = "snowglobe"
    INITSCRIPT_PARAMS = "defaults 90 10"

## Preview and tests

They need Node 24 or newer and Chromium; the preview also esbuild (`ESBUILD=`).

    make preview      build/preview.html, open it in a browser
    make test         protocol, scene and tool, without a browser (a second)
    make test-scene   the scene in Chromium: mouse, sizes, reduced motion
    make test-linux HTML=.../mueller-embedded-dom-image.html
                      driver, tool and scene with the real kernel
    node tests/shoot.ts build/preview.html DIR          pictures of many settings
    node tests/bench.ts .../mueller-embedded-dom-image.html     what it costs

`BUSYBOX=/path/to/busybox make test` runs the tool in the shell of the target.
