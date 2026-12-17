#!/bin/sh
# SPDX-License-Identifier: MIT
# Tests of the driver, run in the guest while the page shows the globe.
# tests/linux.test.ts copies it there; it prints one line per test.

G=/sys/class/snowglobe/globe0
failed=0

ok() { echo "ok - $1"; }
bad() { echo "FAILED - $1"; failed=$((failed + 1)); }
# is NAME EXPECTED ACTUAL
is() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: expected '$2', got '$3'"; fi; }
get() { cat "$G/$1"; }
# put NAME VALUE: prints the error of the write, or nothing (echo, because the
# printf of BusyBox says nothing)
put() { (echo "$2" > "$G/$1") 2>&1 | sed 's/.*: //'; }

INVALID="Invalid argument"

echo 1 > $G/enable
for _ in 1 2 3 4 5 6 7 8 9 10; do [ "$(get connected)" = 1 ] && break; sleep 0.3; done
is "connected" 1 "$(get connected)"

# The range of each parameter: both ends are taken, one more is not
for range in snow:0:100 wind:-100:100 flake_size:1:10 speed:0:400 time_of_day:0:1439 \
	lights:0:100 twinkle:0:100 star:0:100 windows:0:100 snow_cover:0:100 \
	smoke:0:100 aurora:0:100 santa:0:1; do
	name=${range%%:*} rest=${range#*:}
	min=${rest%:*} max=${rest#*:}
	is "$name mode" "-rw-r--r--" "$(ls -l $G/$name | cut -c1-10)"
	is "$name takes $min" "" "$(put $name $min)"
	is "$name reads $min" "$min" "$(get $name)"
	is "$name takes $max" "" "$(put $name $max)"
	for value in $((min - 1)) $((max + 1)) "" x 1x 0x1 1.5 "1 2" 99999999999999999999; do
		is "$name refuses '$value'" "$INVALID" "$(put $name "$value")"
	done
	is "$name is unchanged" "$max" "$(get $name)"
done

is "mode" "-rw-r--r--" "$(ls -l $G/mode | cut -c1-10)"
is "mode takes scene" "" "$(put mode scene)"
is "mode reads scene" "raw [scene]" "$(get mode)"
for value in "" x rawx ra "raw scene" "[raw]" 0; do is "mode refuses '$value'" "$INVALID" "$(put mode "$value")"; done
is "mode is unchanged" "raw [scene]" "$(get mode)"

is "enable refuses 2" "$INVALID" "$(put enable 2)"
is "enable is unchanged" 1 "$(get enable)"

is "message" "" "$(put message 'Grüezi & 50 % <b>"$x"</b>')"
is "message reads back" 'Grüezi & 50 % <b>"$x"</b>' "$(get message)"
s60=123456789012345678901234567890123456789012345678901234567890
is "message of 60 bytes" "" "$(put message $s60)"
is "message of 61 bytes is refused" "$INVALID" "$(put message ${s60}1)"
is "message of two lines is refused" "$INVALID" "$(put message "$(printf 'a\nset snow 1')")"
is "message with an escape is refused" "$INVALID" "$(put message "$(printf 'a\033[2J')")"
is "message is unchanged" $s60 "$(get message)"
is "empty message" "" "$(put message "")"
is "empty message reads back" "" "$(get message)"

for value in 0 101 -5 x ""; do is "shake refuses '$value'" "$INVALID" "$(put shake "$value")"; done
is "shake" "" "$(put shake 10)"
is "shake is write-only" "--w-------" "$(ls -l $G/shake | cut -c1-10)"
is "reset is write-only" "--w-------" "$(ls -l $G/reset | cut -c1-10)"
for name in connected shakes clicks fps; do
	is "$name is read-only" "-r--r--r--" "$(ls -l $G/$name | cut -c1-10)"
done

is "reset refuses 0" "$INVALID" "$(put reset 0)"
is "reset" "" "$(put reset 1)"
is "reset returns to raw" "[raw] scene" "$(get mode)"
is "reset sets the defaults" "45 12 4 100 1260 Merry Christmas" \
	"$(get snow) $(get wind) $(get flake_size) $(get speed) $(get time_of_day) $(get message)"

# Many writers at once: in the end each value is one that was written
for writer in 1 2 3 4; do
	(for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
		echo $((writer * 20 + i % 5)) > $G/snow
		echo "writer $writer line $i" > $G/message
		echo $((i % 100)) > $G/wind
		cat $G/message $G/snow > /dev/null
	done) &
done
wait
case $(get message) in
"writer "[1-4]" line "20) ok "concurrent writers" ;;
*) bad "concurrent writers: $(get message)" ;;
esac
is "still connected" 1 "$(get connected)"
echo 1 > $G/reset

# The light chains
L=/sys/class/leds/globe0
for colour in red green blue amber; do
	is "LED $colour" 255 "$(cat $L:$colour:tree/brightness)"
done
echo 70 > $L:red:tree/brightness
is "LED brightness" 70 "$(cat $L:red:tree/brightness)"
echo timer > $L:green:tree/trigger
sleep 1
grep -q '\[timer\]' $L:green:tree/trigger && ok "LED trigger" || bad "LED trigger"
echo none > $L:green:tree/trigger
echo 255 > $L:green:tree/brightness
echo 255 > $L:red:tree/brightness

# Off: the link goes away, the values stay
echo 33 > $G/snow
echo 0 > $G/enable
sleep 0.5
is "off" "0 0" "$(get connected) $(get fps)"
is "shake while off" "Transport endpoint is not connected" "$(put shake 10)"
is "value while off" "" "$(put wind -20)"
echo 1 > $G/enable
sleep 1
is "on again" "1 33 -20" "$(get connected) $(get snow) $(get wind)"
# Fast switching must not lose the last state
for i in 1 2 3 4 5 6 7 8 9 10; do echo 0 > $G/enable; echo 1 > $G/enable; done
sleep 1
is "fast switching" "1 1" "$(get enable) $(get connected)"
echo 1 > $G/reset

echo "driver.sh: $failed failed"
