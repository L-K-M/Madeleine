#!/usr/bin/env bash
# Cuts a release: bumps the version in manifest.json and the README's version marker,
# commits, tags "v<version>", and with --push pushes branch + tag, which triggers
# .github/workflows/release.yml. That checks that tag and manifest agree, runs the
# checks, has Mozilla sign the extension and publishes the GitHub release.
#
#   scripts/release.sh 0.2.0          # bump, commit, tag v0.2.0
#   scripts/release.sh 0.2.0 --push   # and push, so that it's published
#   scripts/release.sh                # tag the current version as it is
#
# Usage: scripts/release.sh [X.Y.Z] [--push]
# Shared engine: https://github.com/L-K-M/release-tool (this stub only sets config).
set -euo pipefail

export RELEASE_APP_NAME="Madeleine"
export RELEASE_KIND="webext"
export RELEASE_CI_NOTE="CI (release.yml) will verify the tag, sign the extension through Mozilla Add-ons and publish the GitHub release for <tag>."
export RELEASE_INVOKED_AS="scripts/release.sh"

BIN="${LKM_RELEASE_BIN:-lkm-release}"
command -v "$BIN" >/dev/null 2>&1 || {
  echo "error: lkm-release not found. Clone https://github.com/L-K-M/release-tool and run ./install.sh" >&2
  exit 1
}
exec "$BIN" "$@"
