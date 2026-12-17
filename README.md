# dom-snowglobe

A snow globe in a web page, controlled from Linux through a real kernel driver.
It looks like a circuit board with LEDs and 7-segment displays, or like a village
in the mountains. Linux runs in the same page, compiled to WebAssembly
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

`mode` is `raw` after boot and `reset`: a circuit board. Each part shows the
state of the driver, and the name of its file is printed beside it, with its
range. On a small pane the ranges, reference designators and passive parts go
first, the names stay.

| Part | Shows |
|---|---|
| White LED matrix in the globe | `snow` (how many flakes), `wind` (drift), `speed`, `flake_size` (LEDs per flake), `snow_cover` (rows lit at the bottom, and the roof) |
| Tree | `lights`, `twinkle`; the four colours are the light chains `globe0:{red,green,blue,amber}:tree` |
| LED on the tree, in the house | `star`, `windows` |
| LEDs over the chimney | `smoke`; they lean with the wind |
| Two outer arcs, inner arc | `aurora`; `santa`, a light that runs across now and then |
| Red 7-segment displays | `message` (runs if it is too long), `time_of_day` as hh:mm, `wind`, `snow`, `speed`, `flake_size` |
| Green 7-segment displays | `shakes`, `clicks`, `fps`, as the driver has counted them; the last digits |
| LEDs `red green blue amber` | brightness of each light chain |
| LEDs `enable`, `connected`, `rx`, `tx` | the link: the driver keeps it only while enabled; `rx` and `tx` flash with each line |
| Button | `shake`, with strength 60 |
| Jumper | `mode` |

`time_of_day` also sets the light in the room. The traces are laid by a small
maze router (`router.ts`) for each size of the pane: two layers, 45 degrees, no
crossings.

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

8. **`board.ts`** now wants more flakes. It adds some above the globe and moves
   all by gravity and wind. Each flake lights the LEDs of the matrix that are
   near it; for each LED that is on, a small picture is copied to a canvas. In
   the village, `snow.ts` does the same with real flakes.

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
