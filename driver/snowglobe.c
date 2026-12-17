// SPDX-License-Identifier: GPL-2.0-only
/*
 * snowglobe: a snow globe in the web page, controlled through sysfs.
 *
 * Copyright (C) 2026 Lucien Müller <lucien@mueller-embedded.ch>
 *
 * The "hardware" is drawn by the page (page/scene.ts), as a circuit board or as
 * a village; the attribute "mode" chooses between the two. It hangs on a
 * dom_link, a byte stream to a port of the page, as a chip would hang on a
 * UART. This driver shows it to user space as
 *
 *	/sys/class/snowglobe/globe0/	one file per parameter
 *	/sys/class/leds/globe0:COLOUR:tree/	the light chains of the tree
 *
 * The driver owns the state. A write to sysfs checks the value, stores it,
 * marks it dirty and returns; it never waits for the page. All traffic is done
 * by one work item, snowglobe_work(). It connects, receives, sends what is
 * dirty, and runs again whenever something happens:
 *
 *	write to sysfs or an LED ----+
 *	data or hang-up on the link -+--> snowglobe_kick() --> snowglobe_work()
 *	time to try again -----------+
 *
 * A work item never runs twice at the same time, so the link needs no lock.
 * After each connect everything is dirty: a page that was reloaded shows the
 * current state again.
 *
 * Protocol, lines of text. To the page:
 *
 *	snowglobe 1		first line: version of the protocol
 *	set NAME VALUE		a parameter; names and ranges as in sysfs
 *	set message TEXT	TEXT is the rest of the line, may be empty
 *	set mode raw|scene	what the globe looks like
 *	count NAME VALUE	shakes, clicks or fps as they read in sysfs; the
 *				board has a display for each
 *	led COLOUR VALUE	0..255
 *	start			the first complete state has been sent
 *	shake STRENGTH		1..100
 *
 * From the page; anything else is ignored:
 *
 *	shake STRENGTH		a visitor shook the globe
 *	click X Y		a visitor clicked, 0..1000 of width and height
 *	fps N			frames per second that the page draws
 *	mode raw|scene		a visitor moved the switch. The page changes only
 *				when "set mode" comes back
 */

#include <linux/bitmap.h>
#include <linux/ctype.h>
#include <linux/device.h>
#include <linux/dom_link.h>
#include <linux/err.h>
#include <linux/init.h>
#include <linux/kernel.h>
#include <linux/kstrtox.h>
#include <linux/leds.h>
#include <linux/module.h>
#include <linux/net.h>
#include <linux/slab.h>
#include <linux/spinlock.h>
#include <linux/string.h>
#include <linux/sysfs.h>
#include <linux/wait.h>
#include <linux/workqueue.h>
#include <net/sock.h>

#define SNOWGLOBE_PORT		7001
#define SNOWGLOBE_MESSAGE_MAX	60	/* bytes of text on the sign */
#define SNOWGLOBE_RETRY_MIN	(HZ / 2)
#define SNOWGLOBE_RETRY_MAX	(10 * HZ)
#define SNOWGLOBE_SEND_TIMEOUT	5	/* seconds until a stuck page is given up */

/* The numeric parameters; snowglobe_params[] describes them. */
enum {
	PARAM_SNOW,
	PARAM_WIND,
	PARAM_FLAKE_SIZE,
	PARAM_SPEED,
	PARAM_TIME_OF_DAY,
	PARAM_LIGHTS,
	PARAM_TWINKLE,
	PARAM_STAR,
	PARAM_WINDOWS,
	PARAM_SNOW_COVER,
	PARAM_SMOKE,
	PARAM_AURORA,
	PARAM_SANTA,
	NR_PARAMS
};

enum { LED_RED, LED_GREEN, LED_BLUE, LED_AMBER, NR_LEDS };

static const char * const snowglobe_led_colours[NR_LEDS] = {
	[LED_RED] = "red",
	[LED_GREEN] = "green",
	[LED_BLUE] = "blue",
	[LED_AMBER] = "amber",
};

/* What the page draws; the state is the same. */
enum { MODE_RAW, MODE_SCENE, NR_MODES };

static const char * const snowglobe_modes[NR_MODES] = {
	[MODE_RAW] = "raw",
	[MODE_SCENE] = "scene",
};

/* Set by the page, read-only in sysfs. */
enum { COUNT_SHAKES, COUNT_CLICKS, COUNT_FPS, NR_COUNTS };

static const char * const snowglobe_counts[NR_COUNTS] = {
	[COUNT_SHAKES] = "shakes",
	[COUNT_CLICKS] = "clicks",
	[COUNT_FPS] = "fps",
};

/* What has to be sent: one bit for each parameter, LED, counter and the rest. */
enum {
	DIRTY_LEDS = NR_PARAMS,
	DIRTY_COUNTS = DIRTY_LEDS + NR_LEDS,
	DIRTY_MESSAGE = DIRTY_COUNTS + NR_COUNTS,
	DIRTY_MODE,
	NR_DIRTY
};

struct snowglobe_led {
	struct led_classdev cdev;
	char name[24];
	u8 brightness;			/* under snowglobe.lock */
	bool registered;
};

struct snowglobe {
	struct device dev;
	struct delayed_work work;

	/*
	 * Protects the state below. A spinlock, because LED triggers set the
	 * brightness from timers and interrupts.
	 */
	spinlock_t lock;
	bool enabled;
	bool connected;
	int mode;
	int value[NR_PARAMS];
	struct snowglobe_led led[NR_LEDS];
	char message[SNOWGLOBE_MESSAGE_MAX + 1];
	int shake;			/* strength to send, 0: none */
	bool greet;			/* the page has not got "start" yet */
	DECLARE_BITMAP(dirty, NR_DIRTY);
	unsigned int count[NR_COUNTS];

	/* Only used by the work item. */
	struct dom_link *link;
	wait_queue_entry_t wait;
	unsigned long retry;		/* pause before the next attempt, jiffies */
	char tx[1024];			/* holds a complete state */
	char rx[128];
	char line[64];			/* the line being received */
	size_t line_len;
};

static struct snowglobe *globe0;

static inline struct snowglobe *to_snowglobe(struct device *dev)
{
	return container_of(dev, struct snowglobe, dev);
}

/* Run the work item now. Works in any context. */
static void snowglobe_kick(struct snowglobe *g)
{
	mod_delayed_work(system_long_wq, &g->work, 0);
}

/*
 * Something changed: send it if there is a link. Without one it is sent with
 * everything else after the next connect. Called with the lock held, so that
 * snowglobe_connect() cannot miss the bit.
 */
static void snowglobe_mark(struct snowglobe *g, unsigned int bit)
{
	lockdep_assert_held(&g->lock);
	__set_bit(bit, g->dirty);
	if (g->connected)
		snowglobe_kick(g);
}

/* ------------------------------------------------------------------------
 * Numeric parameters: one table, one show and one store function.
 */

struct snowglobe_param {
	struct device_attribute attr;
	int min, max, def;
};

static ssize_t param_show(struct device *dev, struct device_attribute *attr, char *buf);
static ssize_t param_store(struct device *dev, struct device_attribute *attr,
			   const char *buf, size_t count);

#define PARAM(_name, _min, _max, _def) {				\
	.attr = __ATTR(_name, 0644, param_show, param_store),		\
	.min = (_min), .max = (_max), .def = (_def),			\
}

static struct snowglobe_param snowglobe_params[NR_PARAMS] = {
	/*				       min   max   default */
	[PARAM_SNOW]		= PARAM(snow,		 0,  100,   45),
	[PARAM_WIND]		= PARAM(wind,	      -100,  100,   12),
	[PARAM_FLAKE_SIZE]	= PARAM(flake_size,	 1,   10,    4),
	[PARAM_SPEED]		= PARAM(speed,		 0,  400,  100),
	[PARAM_TIME_OF_DAY]	= PARAM(time_of_day,	 0, 1439, 1260),
	[PARAM_LIGHTS]		= PARAM(lights,		 0,  100,  100),
	[PARAM_TWINKLE]		= PARAM(twinkle,	 0,  100,   60),
	[PARAM_STAR]		= PARAM(star,		 0,  100,  100),
	[PARAM_WINDOWS]		= PARAM(windows,	 0,  100,  100),
	[PARAM_SNOW_COVER]	= PARAM(snow_cover,	 0,  100,   70),
	[PARAM_SMOKE]		= PARAM(smoke,		 0,  100,   50),
	[PARAM_AURORA]		= PARAM(aurora,		 0,  100,   60),
	[PARAM_SANTA]		= PARAM(santa,		 0,    1,    1),
};

static const char snowglobe_default_message[] = "Merry Christmas";

static ssize_t param_show(struct device *dev, struct device_attribute *attr, char *buf)
{
	const struct snowglobe_param *p = container_of(attr, struct snowglobe_param, attr);
	struct snowglobe *g = to_snowglobe(dev);

	return sysfs_emit(buf, "%d\n", READ_ONCE(g->value[p - snowglobe_params]));
}

static ssize_t param_store(struct device *dev, struct device_attribute *attr,
			   const char *buf, size_t count)
{
	const struct snowglobe_param *p = container_of(attr, struct snowglobe_param, attr);
	struct snowglobe *g = to_snowglobe(dev);
	unsigned int i = p - snowglobe_params;
	int value;

	/* Base 10: with base 0 a time of "0800" would be bad octal */
	if (kstrtoint(buf, 10, &value) || value < p->min || value > p->max)
		return -EINVAL;

	guard(spinlock_irqsave)(&g->lock);
	if (g->value[i] != value) {
		WRITE_ONCE(g->value[i], value);
		snowglobe_mark(g, i);
	}
	return count;
}

/* ------------------------------------------------------------------------
 * The other attributes
 */

static ssize_t enable_show(struct device *dev, struct device_attribute *attr, char *buf)
{
	return sysfs_emit(buf, "%d\n", READ_ONCE(to_snowglobe(dev)->enabled));
}

static ssize_t enable_store(struct device *dev, struct device_attribute *attr,
			    const char *buf, size_t count)
{
	struct snowglobe *g = to_snowglobe(dev);
	bool enable;

	if (kstrtobool(buf, &enable))
		return -EINVAL;

	scoped_guard(spinlock_irqsave, &g->lock)
		g->enabled = enable;
	/* Also without a change: "1" again skips the pause before a retry */
	snowglobe_kick(g);
	return count;
}
static DEVICE_ATTR_RW(enable);

static ssize_t message_show(struct device *dev, struct device_attribute *attr, char *buf)
{
	struct snowglobe *g = to_snowglobe(dev);

	guard(spinlock_irqsave)(&g->lock);
	return sysfs_emit(buf, "%s\n", g->message);
}

static ssize_t message_store(struct device *dev, struct device_attribute *attr,
			     const char *buf, size_t count)
{
	struct snowglobe *g = to_snowglobe(dev);
	size_t len = count, i;

	if (len && buf[len - 1] == '\n')
		len--;
	if (len > SNOWGLOBE_MESSAGE_MAX)
		return -EINVAL;
	/*
	 * A newline would end the line of the protocol. Bytes from 0x80 are
	 * UTF-8, which the page decodes; iscntrl() would take them as Latin-1.
	 */
	for (i = 0; i < len; i++)
		if (isascii(buf[i]) && iscntrl(buf[i]))
			return -EINVAL;

	guard(spinlock_irqsave)(&g->lock);
	memcpy(g->message, buf, len);
	g->message[len] = '\0';
	snowglobe_mark(g, DIRTY_MESSAGE);
	return count;
}
static DEVICE_ATTR_RW(message);

/* All choices, the current one in brackets, as the triggers of LEDs do. */
static ssize_t mode_show(struct device *dev, struct device_attribute *attr, char *buf)
{
	int mode = READ_ONCE(to_snowglobe(dev)->mode);
	int i, len = 0;

	for (i = 0; i < NR_MODES; i++)
		len += sysfs_emit_at(buf, len, i == mode ? "%s[%s]" : "%s%s",
				     i ? " " : "", snowglobe_modes[i]);
	return len + sysfs_emit_at(buf, len, "\n");
}

static ssize_t mode_store(struct device *dev, struct device_attribute *attr,
			  const char *buf, size_t count)
{
	struct snowglobe *g = to_snowglobe(dev);
	int mode = sysfs_match_string(snowglobe_modes, buf);

	if (mode < 0)
		return mode;

	guard(spinlock_irqsave)(&g->lock);
	if (g->mode != mode) {
		WRITE_ONCE(g->mode, mode);
		snowglobe_mark(g, DIRTY_MODE);
	}
	return count;
}
static DEVICE_ATTR_RW(mode);

static ssize_t shake_store(struct device *dev, struct device_attribute *attr,
			   const char *buf, size_t count)
{
	struct snowglobe *g = to_snowglobe(dev);
	int strength;

	if (kstrtoint(buf, 10, &strength) || strength < 1 || strength > 100)
		return -EINVAL;

	guard(spinlock_irqsave)(&g->lock);
	if (!g->connected)
		return -ENOTCONN;	/* an event, not state: too late later */
	g->shake = max(g->shake, strength);
	snowglobe_kick(g);
	return count;
}
static DEVICE_ATTR_WO(shake);

/* Called with the lock held, or before the device is visible. */
static void snowglobe_set_defaults(struct snowglobe *g)
{
	int i;

	for (i = 0; i < NR_PARAMS; i++)
		WRITE_ONCE(g->value[i], snowglobe_params[i].def);
	strscpy(g->message, snowglobe_default_message);
	WRITE_ONCE(g->mode, MODE_RAW);
}

static ssize_t reset_store(struct device *dev, struct device_attribute *attr,
			   const char *buf, size_t count)
{
	struct snowglobe *g = to_snowglobe(dev);
	bool reset;

	if (kstrtobool(buf, &reset) || !reset)
		return -EINVAL;

	guard(spinlock_irqsave)(&g->lock);
	snowglobe_set_defaults(g);
	bitmap_set(g->dirty, 0, NR_PARAMS);
	__set_bit(DIRTY_MODE, g->dirty);
	snowglobe_mark(g, DIRTY_MESSAGE);
	return count;
}
static DEVICE_ATTR_WO(reset);

static ssize_t connected_show(struct device *dev, struct device_attribute *attr, char *buf)
{
	return sysfs_emit(buf, "%d\n", READ_ONCE(to_snowglobe(dev)->connected));
}
static DEVICE_ATTR_RO(connected);

static ssize_t shakes_show(struct device *dev, struct device_attribute *attr, char *buf)
{
	return sysfs_emit(buf, "%u\n", READ_ONCE(to_snowglobe(dev)->count[COUNT_SHAKES]));
}
static DEVICE_ATTR_RO(shakes);

static ssize_t clicks_show(struct device *dev, struct device_attribute *attr, char *buf)
{
	return sysfs_emit(buf, "%u\n", READ_ONCE(to_snowglobe(dev)->count[COUNT_CLICKS]));
}
static DEVICE_ATTR_RO(clicks);

static ssize_t fps_show(struct device *dev, struct device_attribute *attr, char *buf)
{
	return sysfs_emit(buf, "%u\n", READ_ONCE(to_snowglobe(dev)->count[COUNT_FPS]));
}
static DEVICE_ATTR_RO(fps);

static struct attribute *snowglobe_control_attrs[] = {
	&dev_attr_enable.attr,
	&dev_attr_mode.attr,
	&dev_attr_message.attr,
	&dev_attr_shake.attr,
	&dev_attr_reset.attr,
	&dev_attr_connected.attr,
	&dev_attr_shakes.attr,
	&dev_attr_clicks.attr,
	&dev_attr_fps.attr,
	NULL
};

static const struct attribute_group snowglobe_control_group = {
	.attrs = snowglobe_control_attrs,
};

/* Filled from snowglobe_params[] by snowglobe_init() */
static struct attribute *snowglobe_param_attrs[NR_PARAMS + 1];

static const struct attribute_group snowglobe_param_group = {
	.attrs = snowglobe_param_attrs,
};

/*
 * Groups of the class: the driver core creates the files before it announces
 * the device to user space, and removes them with it.
 */
static const struct attribute_group *snowglobe_groups[] = {
	&snowglobe_control_group,
	&snowglobe_param_group,
	NULL
};

/* ------------------------------------------------------------------------
 * The light chains as LEDs, so that every LED trigger of the kernel works
 */

#if IS_ENABLED(CONFIG_SNOWGLOBE_LEDS)
/* May be called from a timer or an interrupt: store, mark, done. */
static void snowglobe_led_set(struct led_classdev *cdev, enum led_brightness brightness)
{
	struct snowglobe_led *led = container_of(cdev, struct snowglobe_led, cdev);
	struct snowglobe *g = dev_get_drvdata(cdev->dev->parent);

	guard(spinlock_irqsave)(&g->lock);
	if (led->brightness != brightness) {
		led->brightness = brightness;
		snowglobe_mark(g, DIRTY_LEDS + (led - g->led));
	}
}

static void snowglobe_leds_register(struct snowglobe *g)
{
	int i, err;

	for (i = 0; i < NR_LEDS; i++) {
		struct snowglobe_led *led = &g->led[i];

		snprintf(led->name, sizeof(led->name), "%s:%s:tree",
			 dev_name(&g->dev), snowglobe_led_colours[i]);
		led->cdev.name = led->name;
		led->cdev.max_brightness = LED_FULL;
		led->cdev.brightness = led->brightness;
		led->cdev.brightness_set = snowglobe_led_set;
		err = led_classdev_register(&g->dev, &led->cdev);
		if (err)	/* the globe works without them */
			dev_warn(&g->dev, "no LED %s: %d\n", led->name, err);
		led->registered = !err;
	}
}

static void snowglobe_leds_unregister(struct snowglobe *g)
{
	int i;

	for (i = 0; i < NR_LEDS; i++)
		if (g->led[i].registered)
			led_classdev_unregister(&g->led[i].cdev);
}
#else
static void snowglobe_leds_register(struct snowglobe *g) { }
static void snowglobe_leds_unregister(struct snowglobe *g) { }
#endif

/* ------------------------------------------------------------------------
 * From the page
 */

/* Called with the lock held. */
static void snowglobe_count(struct snowglobe *g, unsigned int i, unsigned int value)
{
	if (g->count[i] == value)
		return;
	WRITE_ONCE(g->count[i], value);
	/* Not snowglobe_mark(): the work item sends after it has received */
	__set_bit(DIRTY_COUNTS + i, g->dirty);
}

static void snowglobe_handle_line(struct snowglobe *g, const char *line)
{
	const char *notify = NULL;
	unsigned int a, b;
	char end;
	int mode;

	/* %c at the end matches only if something follows the numbers */
	scoped_guard(spinlock_irqsave, &g->lock) {
		if (sscanf(line, "shake %3u%c", &a, &end) == 1 && a >= 1 && a <= 100) {
			snowglobe_count(g, COUNT_SHAKES, g->count[COUNT_SHAKES] + 1);
			notify = "shakes";
		} else if (sscanf(line, "click %4u %4u%c", &a, &b, &end) == 2 &&
			   a <= 1000 && b <= 1000) {
			snowglobe_count(g, COUNT_CLICKS, g->count[COUNT_CLICKS] + 1);
			notify = "clicks";
		} else if (sscanf(line, "fps %3u%c", &a, &end) == 1) {
			snowglobe_count(g, COUNT_FPS, a);
		} else if (strstarts(line, "mode ")) {
			mode = match_string(snowglobe_modes, NR_MODES,
					    line + strlen("mode "));
			if (mode >= 0 && mode != g->mode) {
				WRITE_ONCE(g->mode, mode);
				__set_bit(DIRTY_MODE, g->dirty);
				notify = "mode";
			}
		}
	}
	if (notify)
		sysfs_notify(&g->dev.kobj, NULL, notify);
}

/* Read what there is, without waiting. Returns 0, or -errno if the link is dead. */
static int snowglobe_receive(struct snowglobe *g)
{
	ssize_t n, i;

	while ((n = dom_link_recv(g->link, g->rx, sizeof(g->rx), MSG_DONTWAIT)) > 0) {
		for (i = 0; i < n; i++) {
			if (g->rx[i] != '\n') {
				/* Too long: count on, so that it is dropped */
				if (g->line_len < sizeof(g->line))
					g->line[g->line_len++] = g->rx[i];
				continue;
			}
			if (g->line_len < sizeof(g->line)) {
				g->line[g->line_len] = '\0';
				snowglobe_handle_line(g, g->line);
			}
			g->line_len = 0;
		}
		cond_resched();
	}
	if (n == 0)
		return -EPIPE;		/* closed by the page */
	return n == -EAGAIN ? 0 : n;
}

/* ------------------------------------------------------------------------
 * To the page
 */

/* Put everything that is dirty into g->tx and return its length. */
static size_t snowglobe_collect(struct snowglobe *g)
{
	const size_t size = sizeof(g->tx);
	char *buf = g->tx;
	size_t len = 0;
	unsigned int i;

	guard(spinlock_irqsave)(&g->lock);
	if (g->greet)
		len += scnprintf(buf + len, size - len, "snowglobe 1\n");

	for_each_set_bit(i, g->dirty, NR_DIRTY) {
		if (i < NR_PARAMS)
			len += scnprintf(buf + len, size - len, "set %s %d\n",
					 snowglobe_params[i].attr.attr.name, g->value[i]);
		else if (i == DIRTY_MESSAGE)
			len += scnprintf(buf + len, size - len, "set message %s\n",
					 g->message);
		else if (i == DIRTY_MODE)
			len += scnprintf(buf + len, size - len, "set mode %s\n",
					 snowglobe_modes[g->mode]);
		else if (i >= DIRTY_COUNTS)
			len += scnprintf(buf + len, size - len, "count %s %u\n",
					 snowglobe_counts[i - DIRTY_COUNTS],
					 g->count[i - DIRTY_COUNTS]);
		else
			len += scnprintf(buf + len, size - len, "led %s %u\n",
					 snowglobe_led_colours[i - DIRTY_LEDS],
					 g->led[i - DIRTY_LEDS].brightness);
	}
	bitmap_zero(g->dirty, NR_DIRTY);

	if (g->greet)
		len += scnprintf(buf + len, size - len, "start\n");
	g->greet = false;

	if (g->shake)
		len += scnprintf(buf + len, size - len, "shake %d\n", g->shake);
	g->shake = 0;
	return len;
}

static int snowglobe_transmit(struct snowglobe *g)
{
	size_t len = snowglobe_collect(g);

	return len ? dom_link_send(g->link, g->tx, len) : 0;
}

/* ------------------------------------------------------------------------
 * The link
 */

/* The socket woke its waiters: data, or the end. Called in atomic context. */
static int snowglobe_wake(wait_queue_entry_t *wait, unsigned int mode, int sync, void *key)
{
	snowglobe_kick(container_of(wait, struct snowglobe, wait));
	return 0;
}

static int snowglobe_connect(struct snowglobe *g)
{
	struct dom_link *link = dom_link_connect(SNOWGLOBE_PORT);
	struct sock *sk;

	if (IS_ERR(link))
		return PTR_ERR(link);

	g->link = link;
	g->line_len = 0;
	sk = dom_link_socket(link)->sk;
	sock_set_sndtimeo(sk, SNOWGLOBE_SEND_TIMEOUT);
	init_waitqueue_func_entry(&g->wait, snowglobe_wake);
	add_wait_queue(sk_sleep(sk), &g->wait);

	scoped_guard(spinlock_irqsave, &g->lock) {
		g->connected = true;
		g->greet = true;
		g->shake = 0;
		bitmap_fill(g->dirty, NR_DIRTY);
	}
	sysfs_notify(&g->dev.kobj, NULL, "connected");
	dev_dbg(&g->dev, "connected\n");
	return 0;
}

static void snowglobe_disconnect(struct snowglobe *g)
{
	if (!g->link)
		return;

	scoped_guard(spinlock_irqsave, &g->lock) {
		g->connected = false;
		g->count[COUNT_FPS] = 0;
	}
	remove_wait_queue(sk_sleep(dom_link_socket(g->link)->sk), &g->wait);
	dom_link_close(g->link);
	g->link = NULL;
	sysfs_notify(&g->dev.kobj, NULL, "connected");
	dev_dbg(&g->dev, "disconnected\n");
}

static void snowglobe_work(struct work_struct *work)
{
	struct snowglobe *g = container_of(to_delayed_work(work), struct snowglobe, work);
	int err = 0;

	if (!READ_ONCE(g->enabled)) {
		snowglobe_disconnect(g);
		g->retry = SNOWGLOBE_RETRY_MIN;
		return;
	}

	if (!g->link)
		err = snowglobe_connect(g);
	if (!err)
		err = snowglobe_receive(g);
	if (!err)
		err = snowglobe_transmit(g);
	if (!err) {
		g->retry = SNOWGLOBE_RETRY_MIN;
		return;
	}

	/*
	 * Nobody listens (yet), or the page went away. Try again, less and less
	 * often. queue_, not mod_: a kick that came meanwhile stays in front.
	 */
	snowglobe_disconnect(g);
	queue_delayed_work(system_long_wq, &g->work, g->retry);
	g->retry = min(2 * g->retry, SNOWGLOBE_RETRY_MAX);
}

/* ------------------------------------------------------------------------
 * Device and class
 */

static void snowglobe_release(struct device *dev)
{
	kfree(to_snowglobe(dev));
}

static const struct class snowglobe_class = {
	.name = "snowglobe",
	.dev_groups = snowglobe_groups,
	.dev_release = snowglobe_release,
};

static int __init snowglobe_init(void)
{
	struct snowglobe *g;
	int i, err;

	for (i = 0; i < NR_PARAMS; i++)
		snowglobe_param_attrs[i] = &snowglobe_params[i].attr.attr;

	err = class_register(&snowglobe_class);
	if (err)
		return err;

	g = kzalloc_obj(*g);
	if (!g) {
		err = -ENOMEM;
		goto err_class;
	}
	spin_lock_init(&g->lock);
	INIT_DELAYED_WORK(&g->work, snowglobe_work);
	g->retry = SNOWGLOBE_RETRY_MIN;
	snowglobe_set_defaults(g);
	for (i = 0; i < NR_LEDS; i++)
		g->led[i].brightness = LED_FULL;

	device_initialize(&g->dev);
	g->dev.class = &snowglobe_class;
	dev_set_drvdata(&g->dev, g);
	err = dev_set_name(&g->dev, "globe0");
	if (!err)
		err = device_add(&g->dev);
	if (err)
		goto err_device;

	snowglobe_leds_register(g);
	globe0 = g;
	dev_info(&g->dev, "snow globe on port %d of the page\n", SNOWGLOBE_PORT);
	return 0;

err_device:
	put_device(&g->dev);		/* frees g */
err_class:
	class_unregister(&snowglobe_class);
	return err;
}
module_init(snowglobe_init);

static void __exit snowglobe_exit(void)
{
	struct snowglobe *g = globe0;

	/* First everything that can start the work item, then the work item */
	snowglobe_leds_unregister(g);
	device_del(&g->dev);
	disable_delayed_work_sync(&g->work);
	snowglobe_disconnect(g);
	put_device(&g->dev);
	class_unregister(&snowglobe_class);
}
module_exit(snowglobe_exit);

MODULE_DESCRIPTION("Snow globe in the web page");
MODULE_AUTHOR("Lucien Müller <lucien@mueller-embedded.ch>");
MODULE_LICENSE("GPL");
