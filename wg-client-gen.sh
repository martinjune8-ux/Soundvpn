#!/usr/bin/env bash
set -euo pipefail
CLIENT_NAME="$1"
SERVER_PUBKEY="$2"
SERVER_ENDPOINT="$3"
ALLOWED_IPS="$4"
SERVER_PORT="$5"
CLIENT_ADDRESS="$6"

OUT_DIR="/usr/src/app/data"
mkdir -p "${OUT_DIR}"

# generate keys
PRIVATE_KEY=$(wg genkey)
PUBLIC_KEY=$(echo "${PRIVATE_KEY}" | wg pubkey)
PRESHARED=$(wg genpsk 2>/dev/null || true)

cat > "${OUT_DIR}/${CLIENT_NAME}.conf" <<EOF
[Interface]
PrivateKey = ${PRIVATE_KEY}
Address = ${CLIENT_ADDRESS}
DNS = 1.1.1.1

[Peer]
PublicKey = ${SERVER_PUBKEY}
PresharedKey = ${PRESHARED}
Endpoint = ${SERVER_ENDPOINT}:${SERVER_PORT}
AllowedIPs = 0.0.0.0/0, ::/0
PersistentKeepalive = 25
EOF

echo "${OUT_DIR}/${CLIENT_NAME}.conf"
