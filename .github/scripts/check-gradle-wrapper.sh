#!/usr/bin/env bash
set -euo pipefail

properties=gradle/wrapper/gradle-wrapper.properties
distribution=$(sed -n 's/^distributionUrl=//p' "$properties")
distribution=${distribution//\\:/:}
pinned=$(sed -n 's/^distributionSha256Sum=//p' "$properties")

if [[ ! "$distribution" =~ ^https://services\.gradle\.org/distributions/gradle-[0-9]+(\.[0-9]+)+(-[a-zA-Z0-9.-]+)?-(bin|all)\.zip$ ||
      ! "$pinned" =~ ^[0-9a-f]{64}$ ]]; then
  echo '::error::The Gradle wrapper requires an official HTTPS distribution URL and a SHA-256 pin.'
  exit 1
fi

if ! published=$(curl --fail --silent --show-error --location --retry 2 --max-time 20 --proto '=https' --proto-redir '=https' "$distribution.sha256"); then
  echo '::error::Could not retrieve the official Gradle distribution checksum.'
  exit 1
fi

if [[ "$published" != "$pinned" ]]; then
  echo '::error::Gradle distributionSha256Sum does not match the official checksum for distributionUrl. Update both together.'
  exit 1
fi

echo 'Gradle distribution URL and checksum agree.'
