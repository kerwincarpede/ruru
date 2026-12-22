#!/usr/bin/env bash
set -euo pipefail

NAME="Ruru Self-Signed Code Signing"
DAYS=7300

out=${1:?usage: $0 <output-dir> [--set-secrets]}
set_secrets=${2:-}

mkdir -p "$out"
chmod 700 "$out"
umask 077
if [[ -e "$out/ruru-signing.p12" ]]; then
  echo "$out/ruru-signing.p12 already exists; refusing to replace it." >&2
  exit 1
fi

password=$(openssl rand -base64 24)

openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days "$DAYS" \
  -keyout "$out/key.pem" -out "$out/cert.pem" \
  -subj "/CN=$NAME" \
  -addext "basicConstraints=critical,CA:false" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" 2>/dev/null

legacy=()
if openssl pkcs12 -help 2>&1 | grep -q -- '-legacy'; then
  legacy=(-legacy)
fi
openssl pkcs12 -export ${legacy[@]+"${legacy[@]}"} \
  -inkey "$out/key.pem" -in "$out/cert.pem" -name "$NAME" \
  -out "$out/ruru-signing.p12" -passout "pass:$password"

printf '%s\n' "$password" > "$out/ruru-signing.password"
rm "$out/key.pem"

echo "Wrote $out/ruru-signing.p12 and $out/ruru-signing.password"
openssl x509 -in "$out/cert.pem" -noout -subject -enddate -fingerprint -sha256

if [[ "$set_secrets" == "--set-secrets" ]]; then
  base64 < "$out/ruru-signing.p12" | tr -d '\n' | gh secret set MACOS_CERTIFICATE --env release
  gh secret set MACOS_CERTIFICATE_PASSWORD --env release < "$out/ruru-signing.password"
  echo "Set the release environment's MACOS_CERTIFICATE and MACOS_CERTIFICATE_PASSWORD secrets."
fi

echo "Back up the .p12 and its password; CI cannot recover them."
