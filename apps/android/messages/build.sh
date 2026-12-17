#!/bin/sh
set -eu
cd "$(dirname "$0")"
if ! command -v go >/dev/null 2>&1 && [ -x "$HOME/.local/share/joshos-go/go/bin/go" ]; then
  export PATH="$HOME/.local/share/joshos-go/go/bin:$PATH"
fi
ndk=${ANDROID_NDK_HOME:-"$ANDROID_HOME/ndk/27.1.12297006"}
case "$(uname -s)" in
  Linux) host=linux-x86_64 ;;
  Darwin) host=darwin-x86_64 ;;
  *) echo "Build on Linux or macOS" >&2; exit 1 ;;
esac
export GOOS=android GOARCH=arm64 CGO_ENABLED=1
export CC="$ndk/toolchains/llvm/prebuilt/$host/bin/aarch64-linux-android33-clang"
export CGO_LDFLAGS="-Wl,-z,max-page-size=16384"
out=../app/build/googleMessages/arm64-v8a
mkdir -p "$out"
go build -trimpath -buildmode=c-shared -ldflags="-s -w" -o "$out/libmessages.so" .
