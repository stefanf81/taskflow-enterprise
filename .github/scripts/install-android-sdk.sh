#!/usr/bin/env bash
# Android SDK packages the native builds need on top of the runner image's:
# the compile SDK, build tools, the NDK version React Native pins, and the
# CMake that the libraries' native builds (react-native-screens, …) request
# (AGP otherwise installs it mid-build on every run).
set -euo pipefail
SDKMANAGER="${ANDROID_HOME}/cmdline-tools/latest/bin/sdkmanager"
if [[ ! -x "${SDKMANAGER}" ]]; then
  SDKMANAGER="$(command -v sdkmanager)"
fi

set +o pipefail
yes | "${SDKMANAGER}" --licenses >/dev/null
set -o pipefail
"${SDKMANAGER}" --install \
  'platforms;android-37.0' \
  'build-tools;37.0.0' \
  'ndk;27.1.12297006' \
  'cmake;3.22.1'
