#!/bin/sh
printf '%s\n' "$*" >> "$FAKE_NPM_DIR/log"
command=$1
shift
root=$PWD
names=
while [ $# -gt 0 ]; do
	case $1 in
		--prefix) root=$2; shift ;;
		-*) ;;
		*) names="$names $1" ;;
	esac
	shift
done
version=$(cat "$FAKE_NPM_DIR/version")
case $command in
	view) printf '"%s"\n' "$version" ;;
	root) printf '%s\n' "$FAKE_NPM_DIR/global" ;;
	install)
		for spec in $names; do
			name=${spec%@*}
			[ -n "$name" ] || name=$spec
			mkdir -p "$root/node_modules/$name/extensions"
			rm -f "$root/node_modules/$name/package.json"
			printf '{"name":"%s","version":"%s"}' "$name" "$version" > "$root/node_modules/$name/package.json"
			printf 'export default () => {}\n' > "$root/node_modules/$name/extensions/main.ts"
		done
		printf '{"changed":true}' > "$root/package-lock.json"
		;;
	uninstall)
		for name in $names; do rm -rf "$root/node_modules/$name"; done
		;;
esac
if [ -e "$FAKE_NPM_DIR/slow" ]; then exec sleep 30; fi
if [ -e "$FAKE_NPM_DIR/fail" ]; then echo "npm ERR! broken" >&2; exit 3; fi
exit 0
