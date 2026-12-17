// SPDX-License-Identifier: MIT
/*
 * wait-attr FILE [MILLISECONDS]: wait until the driver notifies a change of a
 * sysfs attribute, then print the new value. This is how a C program waits for
 * a shake without looking again and again:
 *
 *	wait-attr /sys/class/snowglobe/globe0/shakes
 *
 * Exit status 0: changed, 1: timeout, 2: error.
 */
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char **argv)
{
	struct pollfd p = { .events = POLLPRI };
	char buf[4096];
	ssize_t n;
	int ready;

	if (argc < 2 || (p.fd = open(argv[1], O_RDONLY)) < 0) {
		perror(argc < 2 ? "usage: wait-attr FILE [MILLISECONDS]" : argv[1]);
		return 2;
	}
	/* Reading arms the notification: poll() reports changes after it */
	if (read(p.fd, buf, sizeof(buf)) < 0)
		return 2;
	ready = poll(&p, 1, argc > 2 ? atoi(argv[2]) : -1);
	if (ready <= 0)
		return ready ? 2 : 1;
	n = pread(p.fd, buf, sizeof(buf), 0);
	if (n < 0 || write(STDOUT_FILENO, buf, n) != n)
		return 2;
	return 0;
}
