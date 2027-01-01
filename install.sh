#!/bin/sh

set -eu

REPO="kerwincarpede/ruru"

say() { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

[ "$(uname -s)" = "Linux" ] || fail "this script installs Ruru on Linux, the only system it ships for."

case "$(uname -m)" in
  x86_64 | amd64) ;;
  *) fail "unsupported CPU: $(uname -m). Ruru ships for x86_64 only." ;;
esac

if have curl; then
  fetch() { curl -fsSL "$1"; }
  download() { curl -fL --progress-bar -o "$2" "$1"; }
elif have wget; then
  fetch() { wget -qO- "$1"; }
  download() { wget -q --show-progress -O "$2" "$1"; }
else
  fail "curl or wget is required."
fi

as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif have sudo; then
    sudo "$@"
  else
    fail "run this as root or install sudo."
  fi
}

newest() { printf '%s\n' "$@" | sort -V | tail -n 1; }

installed_version() {
  case "$format" in
    deb) dpkg-query -W -f='${db:Status-Abbrev}${Version}' ruru 2>/dev/null | sed -n 's/^.i *//p' ;;
    rpm) rpm -q --qf '%{VERSION}\n' ruru 2>/dev/null | grep '^[0-9]' ;;
  esac || true
}

format="${RURU_FORMAT:-}"
if [ -z "$format" ]; then
  if have apt-get && have dpkg; then
    format=deb
  elif have dnf || have zypper; then
    format=rpm
  else
    format=appimage
  fi
fi

case "$format" in
  deb | rpm | appimage) ;;
  *) fail "RURU_FORMAT must be deb, rpm or appimage." ;;
esac

if [ -n "${RURU_VERSION:-}" ]; then
  release_url="https://api.github.com/repos/$REPO/releases/tags/v${RURU_VERSION#v}"
else
  release_url="https://api.github.com/repos/$REPO/releases/latest"
fi

say "Finding the release..."
release=$(fetch "$release_url") || fail "could not read the release from GitHub."
urls=$(printf '%s\n' "$release" | grep -o '"browser_download_url": *"[^"]*"' | sed 's/.*"\(https[^"]*\)"/\1/')

case "$format" in
  deb) pattern='_amd64\.deb$' ;;
  rpm) pattern='\.x86_64\.rpm$' ;;
  appimage) pattern='_amd64\.AppImage$' ;;
esac

url=$(printf '%s\n' "$urls" | grep "$pattern" | head -n 1 || true)
[ -n "$url" ] || fail "no $format installer in that release."

version=${url%/*}
version=${version##*/v}
if [ -z "${RURU_VERSION:-}" ]; then
  installed=$(installed_version)
  if [ -n "$installed" ] && [ "$installed" != "$version" ] && [ "$(newest "$installed" "$version")" = "$installed" ]; then
    say "Ruru $installed is already installed, and it is newer than $version. Nothing was changed."
    say "To go back to $version, run this again with RURU_VERSION=$version."
    exit 0
  fi
fi

tmp=$(mktemp -d)
new_app=""
trap 'rm -rf "$tmp"; [ -z "$new_app" ] || rm -f "$new_app"' EXIT
trap 'exit 1' INT TERM
file="$tmp/$(basename "$url")"

say "Downloading $(basename "$url")..."
download "$url" "$file"

case "$format" in
  deb)
    say "Installing with apt (you may be asked for your password)..."
    as_root apt-get install -y ${RURU_VERSION:+--allow-downgrades} "$file"
    ;;
  rpm)
    say "Installing the package (you may be asked for your password)..."
    if have dnf; then
      as_root dnf install -y "$file"
    else
      as_root zypper --non-interactive --no-gpg-checks install ${RURU_VERSION:+--oldpackage} "$file"
    fi
    ;;
  appimage)
    bin_dir="${XDG_BIN_HOME:-$HOME/.local/bin}"
    app_dir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
    mkdir -p "$bin_dir" "$app_dir"
    new_app="$bin_dir/.ruru.AppImage.$$"
    cp "$file" "$new_app"
    chmod +x "$new_app"
    mv -f "$new_app" "$bin_dir/ruru.AppImage"
    exec_path=$(printf '%s' "$bin_dir/ruru.AppImage" | sed -e 's/[\\"`$]/\\&/g' -e 's/\\/\\\\/g' -e 's/%/%%/g')
    cat >"$app_dir/ruru.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Ruru
Comment=A camera wall for Frigate
Exec="$exec_path"
Terminal=false
Categories=AudioVideo;Video;
EOF
    say "Installed to $bin_dir/ruru.AppImage."
    case ":$PATH:" in
      *":$bin_dir:"*) ;;
      *) say "Add $bin_dir to your PATH to run it as 'ruru.AppImage'." ;;
    esac
    if ! have fusermount && ! have fusermount3; then
      say "AppImages need FUSE. On Ubuntu run: sudo apt install libfuse2t64 (or libfuse2 on 22.04 and earlier)."
    fi
    ;;
esac

say "Ruru is installed. Open it from your app menu."
