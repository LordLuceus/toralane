#!/bin/sh
# A release tag must match the newest entry in src/core/release-notes.json: the app takes its
# version from that entry and shows its changes as "What's new". Used by the Release workflow.
#
#   scripts/check-release-notes.sh v0.2.0
#
# A pre-release tag such as v0.2.0-rc.1 matches the entry for 0.2.0.
set -eu

tag=${1:?Usage: check-release-notes.sh <tag>}
cd "$(dirname "$0")/.."
newest=$(node -p "JSON.parse(require('node:fs').readFileSync('src/core/release-notes.json', 'utf8'))[0].version")

case "$tag" in
"v$newest" | "v$newest"-*)
  echo "The release notes have an entry for $tag."
  exit 0
  ;;
esac
echo "The newest entry in src/core/release-notes.json is $newest, but the tag is $tag." >&2
echo "Add an entry for this version at the top of that file (or tag v$newest), then publish the release again." >&2
exit 1
