#!/bin/busybox sh
# Agave 4.5 refuses 0.0.0.0 as bind address: bind to the container IP instead.
# Host access is limited by publishing the ports on 127.0.0.1 only.
set -eu
IP="$(/bin/busybox hostname -i | /bin/busybox awk '{print $1}')"
exec /usr/local/bin/solana-test-validator \
  --ledger /ledger \
  --reset \
  --bind-address "$IP" \
  --rpc-port 8899 \
  --limit-blockstore-size "${BLOCKSTORE_SHREDS:-50000}" \
  --log \
  "$@"
