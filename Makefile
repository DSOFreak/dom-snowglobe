# SPDX-License-Identifier: MIT
# The driver is built in the kernel tree and the scene by the page (README.md).
# This installs the command line tool and the init script, and runs the tests.
DESTDIR ?=
prefix ?= /usr/local
sysconfdir ?= /etc

ESBUILD ?= esbuild
TSC ?= tsc
# The image snowglobe26, built by meta-mueller-embedded
HTML ?= ../../meta-mueller-embedded/build/tmp/deploy/images/unkernel/snowglobe26-unkernel.html

.PHONY: all install test test-scene test-linux typecheck preview clean
all:

install:
	install -d $(DESTDIR)$(prefix)/bin $(DESTDIR)$(sysconfdir)/init.d
	install -m 0755 tools/snowglobe $(DESTDIR)$(prefix)/bin/
	install -m 0755 tools/snowglobe.init $(DESTDIR)$(sysconfdir)/init.d/snowglobe

# Node 24 or newer; nothing else is needed
test:
	node --test tests/link.test.ts tests/tool.test.ts

# In Chromium, the scene alone
test-scene: preview
	node --test tests/scene.test.ts

# In Chromium, with Linux: driver, tool and scene
test-linux:
	HTML="$(HTML)" node --test tests/linux.test.ts

typecheck:
	$(TSC) -p .

preview: build/preview.html
build/preview.html: $(wildcard page/*.ts preview/*)
	ESBUILD="$(ESBUILD)" preview/build.sh $@

clean:
	rm -rf build
