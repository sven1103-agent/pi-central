#!/bin/sh
# Pi Central installer for macOS and Linux (ADR-0031).
#
#   curl -fsSL https://github.com/sven1103-agent/pi-central/releases/latest/download/install.sh | sh
#
# It downloads the signed release manifest, verifies its signature with the public key embedded
# below, downloads the archive for this machine, checks its SHA-256, and unpacks it into
#   ${PI_CENTRAL_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pi-central}/versions/<version>
# then points the `current` symlink at that version and writes a small launcher to
#   ${PI_CENTRAL_BIN_DIR:-$HOME/.local/bin}/pi-central
#
# No sudo, no npm, no Node prerequisite. Re-running it installs the latest release; after that,
# `pi-central update` applies signed updates.
set -eu

fail() {
  printf 'install.sh: %s\n' "$*" >&2
  exit 1
}

say() {
  printf '%s\n' "$*"
}

MANIFEST_URL="${PI_CENTRAL_MANIFEST_URL:-https://github.com/sven1103-agent/pi-central/releases/latest/download/manifest.json}"
DATA_DIR="${PI_CENTRAL_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pi-central}"
BIN_DIR="${PI_CENTRAL_BIN_DIR:-$HOME/.local/bin}"

case "$(uname -s)" in
  Darwin) OS="darwin" ;;
  Linux) OS="linux" ;;
  *) fail "unsupported operating system: $(uname -s) (Pi Central supports macOS and Linux)" ;;
esac
case "$(uname -m)" in
  arm64|aarch64) ARCH="arm64" ;;
  x86_64|amd64) ARCH="x64" ;;
  *) fail "unsupported architecture: $(uname -m)" ;;
esac
TARGET="${OS}-${ARCH}"

command -v tar >/dev/null 2>&1 || fail "tar is required to unpack Pi Central"
command -v openssl >/dev/null 2>&1 || fail "openssl is required to verify the release signature"
if command -v curl >/dev/null 2>&1; then
  download() { curl -fsSL "$1" -o "$2"; }
elif command -v wget >/dev/null 2>&1; then
  download() { wget -qO "$2" "$1"; }
else
  fail "curl or wget is required to download Pi Central"
fi

TMP_ROOT="${TMPDIR:-/tmp}"
[ -d "$TMP_ROOT" ] && [ -w "$TMP_ROOT" ] || TMP_ROOT="/tmp"
WORK="$(mktemp -d "${TMP_ROOT%/}/pi-central-install.XXXXXX")"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT INT TERM

PUBLIC_KEY="-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEegsaJKMuVjwVLhjz4lzWEx1CVSTR
zpuzE/jb4/EwJou3OcVjM0y45xEF9KgbJWYFOuTcwysWGdVSDlAc8IaEEg==
-----END PUBLIC KEY-----"
printf '%s\n' "$PUBLIC_KEY" > "$WORK/release-key.pem"

say "Fetching signed release manifest..."
download "$MANIFEST_URL" "$WORK/manifest.json" || fail "could not download $MANIFEST_URL"
download "$MANIFEST_URL.sig" "$WORK/manifest.json.sig" || fail "could not download $MANIFEST_URL.sig"
openssl dgst -sha256 -verify "$WORK/release-key.pem" -signature "$WORK/manifest.json.sig" "$WORK/manifest.json" >/dev/null 2>&1 \
  || fail "the release manifest signature did not verify; refusing to install anything"

version="$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' "$WORK/manifest.json" | head -n 1)"
case "$version" in
  '') fail "the signed manifest has no readable version" ;;
  *[!0-9A-Za-z.-]*) fail "the signed manifest has an invalid version: $version" ;;
esac

block="$(awk -v header="    \"$TARGET\": {" 'index($0, header) == 1 { found = 1 } found { print } found && /^    }/ { exit }' "$WORK/manifest.json")"
[ -n "$block" ] || fail "the signed release has no artifact for $TARGET"
file="$(printf '%s\n' "$block" | sed -n 's/^      "file": "\([^"]*\)",$/\1/p' | head -n 1)"
url="$(printf '%s\n' "$block" | sed -n 's/^      "url": "\([^"]*\)",$/\1/p' | head -n 1)"
sha="$(printf '%s\n' "$block" | sed -n 's/^      "sha256": "\([^"]*\)",$/\1/p' | head -n 1)"
size="$(printf '%s\n' "$block" | sed -n 's/^      "size": \([0-9][0-9]*\)$/\1/p' | head -n 1)"
case "$file" in ''|*/*|*\\*) fail "the manifest names an invalid artifact filename" ;; esac
case "$url" in https://*) ;; *) fail "the manifest artifact URL is not https" ;; esac
case "$sha" in '') fail "the manifest has no SHA-256 for $TARGET" ;; esac
[ "${#sha}" -eq 64 ] || fail "the manifest SHA-256 for $TARGET is malformed"

say "Downloading Pi Central $version for $TARGET..."
download "$url" "$WORK/$file" || fail "could not download $url"
actual_size="$(wc -c < "$WORK/$file" | tr -d ' ')"
[ "$actual_size" = "$size" ] || fail "downloaded archive is $actual_size bytes, expected $size"

if command -v shasum >/dev/null 2>&1; then
  actual_sha="$(shasum -a 256 "$WORK/$file" | awk '{print $1}')"
elif command -v sha256sum >/dev/null 2>&1; then
  actual_sha="$(sha256sum "$WORK/$file" | awk '{print $1}')"
else
  fail "shasum or sha256sum is required to verify the download"
fi
[ "$actual_sha" = "$sha" ] || fail "the downloaded archive does not match the SHA-256 in the signed manifest"

mkdir -p "$WORK/unpack"
tar -xzf "$WORK/$file" -C "$WORK/unpack" || fail "could not unpack the release archive"
EXTRACTED="$WORK/unpack/pi-central"
[ -f "$EXTRACTED/package.json" ] || fail "the archive has no pi-central/package.json"
[ -f "$EXTRACTED/bin/pi-central.js" ] || fail "the archive has no pi-central/bin/pi-central.js"
[ -x "$EXTRACTED/runtime/bin/node" ] || chmod 755 "$EXTRACTED/runtime/bin/node" 2>/dev/null || true
[ -f "$EXTRACTED/runtime/bin/node" ] || fail "the archive has no bundled Node runtime"
[ -f "$EXTRACTED/dist/ui/index.html" ] || fail "the archive has no built UI"
pkg_version="$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' "$EXTRACTED/package.json" | head -n 1)"
[ "$pkg_version" = "$version" ] || fail "the archive contains version $pkg_version, expected $version"
chmod 755 "$EXTRACTED/runtime/bin/node" "$EXTRACTED/bin/pi-central.js"

mkdir -p "$DATA_DIR/versions" "$BIN_DIR"
CURRENT_TARGET=""
if [ -L "$DATA_DIR/current" ]; then
  CURRENT_TARGET="$(readlink "$DATA_DIR/current" 2>/dev/null || true)"
fi
if [ "$CURRENT_TARGET" = "versions/$version" ] && [ -d "$DATA_DIR/versions/$version" ]; then
  say "Pi Central $version is already the current version."
else
  VERSION_DIR="$DATA_DIR/versions/$version"
  if [ -e "$VERSION_DIR" ]; then
    mv "$VERSION_DIR" "$WORK/previous-same-version" || fail "could not move the existing $VERSION_DIR aside"
  fi
  if ! mv "$EXTRACTED" "$VERSION_DIR"; then
    [ -e "$WORK/previous-same-version" ] && mv "$WORK/previous-same-version" "$VERSION_DIR" || true
    fail "could not install $VERSION_DIR"
  fi
  ln -sfn "versions/$version" "$DATA_DIR/current" || fail "could not switch $DATA_DIR/current to $version"
fi

escaped_data_dir="$(printf '%s' "$DATA_DIR" | sed "s/'/'\\\\''/g")"
LAUNCHER="$BIN_DIR/pi-central"
cat > "$LAUNCHER" <<EOF
#!/bin/sh
# Generated by Pi Central's install.sh; it runs the version selected by current.
exec '$escaped_data_dir/current/runtime/bin/node' '$escaped_data_dir/current/bin/pi-central.js' "\$@"
EOF
chmod 755 "$LAUNCHER"

say ""
say "Installed Pi Central $version into $DATA_DIR"
say "Launcher: $LAUNCHER"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) say "Add $BIN_DIR to your PATH:  export PATH=\"$BIN_DIR:\$PATH\"" ;;
esac
command -v pi >/dev/null 2>&1 || say "Note: 'pi' is not on PATH yet; Pi Central supervises Pi, so install Pi before starting a session."
command -v box >/dev/null 2>&1 || command -v safehouse >/dev/null 2>&1 || say "Note: no sandbox backend (box or safehouse) was found on PATH; configure one before starting sessions."
say "Start it with: pi-central"
say "Update later with: pi-central update"
