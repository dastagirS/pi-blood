#!/bin/sh
exec wasm-ld "$@" --allow-undefined
