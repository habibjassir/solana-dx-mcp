# solana-dx-validator image

Minimal image that runs `solana-test-validator` from the official Agave release, used by `solana-dx validator`. Published as `ghcr.io/habibjassir/solana-dx-validator:<agave version>` (and `:latest`) by the `validator-image` workflow. Design: [ADR-002](../../docs/decisions/002-validator-image.md).

## Contents

- `gcr.io/distroless/cc-debian12:nonroot` (glibc, libstdc++, runs as uid 65532).
- `solana-test-validator` only, extracted from `solana-release-x86_64-unknown-linux-gnu.tar.bz2` after checking the pinned SHA-256.
- A static `busybox`, used only by `entrypoint.sh` to read the container IP (Agave 4.5 refuses `0.0.0.0` as bind address).

Base images are pinned by digest. The ledger lives in `/ledger` and is reset on every start; the blockstore is capped with `BLOCKSTORE_SHREDS` (default 50000). Ports: 8899 (RPC), 8900 (WebSocket), 9900 (faucet). Linux amd64 only: there is no official Agave build for Linux ARM64.

## Container hardening

`solana-dx validator` runs the container with `--cap-drop ALL`, `--security-opt no-new-privileges` and the seccomp profile below. Workspace programs are bind-mounted one `.so` file at a time with `--mount type=bind,source=<file>,target=/programs/<name>.so,readonly`; paths containing `,`, `=` or a `:` (other than a Windows drive letter) are skipped with a message.

## seccomp profile

Agave 4.5 needs `io_uring`, which Docker's default seccomp profile blocks. `seccomp.json` is Docker's default profile with only `io_uring_setup`, `io_uring_enter` and `io_uring_register` added to the allowed syscalls. Source (Docker Engine 29.10.1, `github.com/moby/profiles/seccomp` v0.3.0):

https://raw.githubusercontent.com/moby/moby/docker-v29.10.1/vendor/github.com/moby/profiles/seccomp/default.json

To refresh it, take the same file at the tag of the current Docker Engine and add the three syscalls again to the first `SCMP_ACT_ALLOW` list.

## Updating Agave

1. Change `AGAVE_VERSION` (both `ARG` lines) and `AGAVE_SHA256` in the `Dockerfile` in one PR.
2. Update `DEFAULT_VALIDATOR_IMAGE` in `src/cli/validator.ts`. The workflow reads the tag from the `Dockerfile`.
3. Pushes to `develop` or `main` that touch `docker/validator/` only build and smoke-test the image. After merging, run the `validator-image` workflow manually on `develop` or `main` with `push: true` to publish `:<version>` and `:latest`.

## Running by hand

```sh
docker build -t solana-dx-validator:dev docker/validator
docker run --rm --init \
  -p 127.0.0.1:8899:8899 -p 127.0.0.1:8900:8900 -p 127.0.0.1:9900:9900 \
  --security-opt seccomp=/absolute/path/to/docker/validator/seccomp.json \
  solana-dx-validator:dev
```

Arguments after the image name are passed to `solana-test-validator`.
