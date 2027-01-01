#!/bin/sh
set -e

# Chrome wraps the extension in a folder. Firefox expects manifest.json at the root.
browser=${1-}
case "$#:$browser" in
  1:chrome)
    archive_dir=.
    archive_entry=markdown-viewer
    ;;
  1:firefox)
    archive_dir=markdown-viewer
    archive_entry=.
    ;;
  *)
    echo "Usage: sh build/package.sh {chrome|firefox}" >&2
    exit 2
    ;;
esac

unset CDPATH
cd "$(dirname "$0")/.."
work=$(mktemp -d "$PWD/build/.package.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
rm -f markdown-viewer.zip
mkdir "$work/build" "$work/themes" "$work/vendor"

# Keep each dependency tree private to this run, even if a build exits before cleanup.
build_component() (
  component=$1
  shift
  cp -R "build/$component" "$work/build/"
  cd "$work/build"
  # A child shell does not inherit errexit. Its final cleanup could mask a failure.
  sh -e "$component/build.sh" "$@" || {
    status=$?
    echo "Failed to build $component (exit $status)" >&2
    exit "$status"
  }
)

for component in bootstrap csso markdown-it marked mathjax mdc mermaid mithril panzoom prism remark; do
  build_component "$component"
done
build_component themes "$browser"

package=$work/markdown-viewer
mkdir "$package"
cp -R background content icons options popup LICENSE "$package/"
cp "manifest.$browser.json" "$package/manifest.json"
mv "$work/themes" "$work/vendor" "$package/"
(
  cd "$work/$archive_dir"
  zip -r "$work/markdown-viewer.zip" "$archive_entry"
)

# Only replace the unpacked extension once packaging has succeeded.
rm -rf themes vendor
mv "$package/themes" "$package/vendor" "$package/manifest.json" .
mv "$work/markdown-viewer.zip" .
