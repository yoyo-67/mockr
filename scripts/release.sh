#!/usr/bin/env bash
# One-command release: verify, publish, then prove the tarball is installable.
#
#   npm run release            # patch bump
#   npm run release minor      # minor bump
#   npm run release 0.5.0      # explicit version
#
# Resumable: if package.json already names a version the registry doesn't have
# (a previous run died after bumping), that version is published as-is.
#
# 2FA: export NPM_OTP=123456, or use a granular token with direct-publish
# access in ~/.npmrc, which skips the prompt entirely.
set -euo pipefail

BUMP="${1:-patch}"
REGISTRY="https://registry.npmjs.org"
NAME="$(node -p "require('./package.json').name")"
BASENAME="$(basename "$NAME")"

# A pending version bump from an aborted run is the one dirty state that is fine.
DIRTY="$(git status --porcelain | grep -v -E ' (package\.json|package-lock\.json)$' || true)"
if [[ -n "$DIRTY" ]]; then
  echo "release: working tree is dirty — commit or stash first:" >&2
  echo "$DIRTY" >&2
  exit 1
fi

published_version() {
  npm view "$NAME@$1" version --registry "$REGISTRY" 2>/dev/null || true
}

npm run clean
npm run build
npm test

CURRENT="$(node -p "require('./package.json').version")"
if [[ -z "$(published_version "$CURRENT")" ]]; then
  echo "release: $CURRENT is not on the registry — publishing it as-is (no bump)"
  VERSION="$CURRENT"
else
  VERSION="$(npm version "$BUMP" --no-git-tag-version | tail -1 | tr -d 'v')"
fi
echo "release: publishing $NAME@$VERSION"

PUBLISH_LOG="$(mktemp)"
if [[ -n "${NPM_OTP:-}" ]]; then
  npm publish --access public --ignore-scripts --registry "$REGISTRY" --otp "$NPM_OTP" 2>&1 | tee "$PUBLISH_LOG" || true
else
  npm publish --access public --ignore-scripts --registry "$REGISTRY" 2>&1 | tee "$PUBLISH_LOG" || true
fi

# A granular token with stage access lands the version in npm's staging area
# instead of publishing it. Nothing local can promote it — say so plainly.
if grep -q 'previously staged version' "$PUBLISH_LOG"; then
  echo "release: $VERSION is STAGED, not published." >&2
  echo "release: confirm it at https://www.npmjs.com/settings/$(node -p "require('./package.json').name.split('/')[0].replace('@','')")/staged-packages" >&2
  echo "release: then re-run 'npm run release' to verify and tag." >&2
  exit 1
fi

# Proof: npm reports success before the CDN serves the tarball, and an
# interrupted publish can leave metadata with no blob at all. Poll until a real
# install would work.
TARBALL="$REGISTRY/$NAME/-/$BASENAME-$VERSION.tgz"
for attempt in $(seq 1 30); do
  STATUS="$(curl -s -o /dev/null -w '%{http_code}' "$TARBALL")"
  if [[ "$STATUS" == "200" ]]; then
    echo "release: tarball live after $attempt check(s)"
    git commit -am "$VERSION" --no-verify
    git tag "v$VERSION"
    echo "release: $NAME@$VERSION published, committed, tagged v$VERSION"
    exit 0
  fi
  echo "release: tarball $STATUS — waiting ($attempt/30)"
  sleep 10
done

echo "release: published $VERSION but the tarball never became fetchable — check npm status" >&2
exit 1
