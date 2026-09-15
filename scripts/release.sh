#!/usr/bin/env bash
# One-command release: bump, verify, publish, then prove the tarball is installable.
#
#   npm run release            # patch bump
#   npm run release minor      # minor bump
#   npm run release 0.5.0      # explicit version
#
# 2FA: export NPM_OTP=123456 (authenticator code), or use an Automation token in
# ~/.npmrc, which skips the OTP prompt entirely.
set -euo pipefail

BUMP="${1:-patch}"
REGISTRY="https://registry.npmjs.org"
NAME="$(node -p "require('./package.json').name")"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "release: working tree is dirty — commit or stash first" >&2
  exit 1
fi

npm run clean
npm run build
npm test

VERSION="$(npm version "$BUMP" --no-git-tag-version | tail -1 | tr -d 'v')"
echo "release: publishing $NAME@$VERSION"

OTP_ARGS=()
[[ -n "${NPM_OTP:-}" ]] && OTP_ARGS=(--otp "$NPM_OTP")

if ! npm publish --access public --ignore-scripts --registry "$REGISTRY" "${OTP_ARGS[@]}"; then
  echo "release: publish failed — version stays at $VERSION locally, nothing tagged" >&2
  exit 1
fi

# Proof: npm reports success before the tarball is fetchable through the CDN, and
# an interrupted publish can leave metadata with no blob. Poll until a real
# install would work.
TARBALL="$REGISTRY/${NAME}/-/$(basename "$NAME")-$VERSION.tgz"
for attempt in $(seq 1 30); do
  STATUS="$(curl -s -o /dev/null -w '%{http_code}' "$TARBALL")"
  if [[ "$STATUS" == "200" ]]; then
    echo "release: tarball live after ${attempt} check(s)"
    git commit -am "$VERSION" --no-verify
    git tag "v$VERSION"
    echo "release: $NAME@$VERSION published, committed, tagged v$VERSION"
    exit 0
  fi
  echo "release: tarball $STATUS — waiting (${attempt}/30)"
  sleep 10
done

echo "release: published $VERSION but tarball never became fetchable — check npmjs status" >&2
exit 1
