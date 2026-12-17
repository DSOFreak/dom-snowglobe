#!/bin/sh
# SPDX-License-Identifier: MIT
# Bundle the preview into one HTML file: build.sh OUTPUT
set -eu
cd "$(dirname "$0")/.."
script=$("${ESBUILD:-esbuild}" preview/preview.ts --bundle --format=iife --target=es2022 --charset=utf8)
script=$(printf '%s\n' "$script" | sed 's|</script|<\\/script|g')
html=$(cat preview/preview.html)
mkdir -p "$(dirname "$1")"
printf '%s\n' "${html%%"/*SCRIPT*/"*}$script${html#*"/*SCRIPT*/"}" > "$1"
