# ADR-002: Minimal validator image published to GHCR

Issue: [#16](https://github.com/habibjassir/solana-dx-mcp/issues/16) · PR: [#19](https://github.com/habibjassir/solana-dx-mcp/pull/19)

## Context
`solana-test-validator` does not run natively on Windows. Developers need a local validator that is small, matches the official release and never sees their keypairs. Measured on Agave 4.5.0: the release is 233 MB unpacked, `solana-test-validator` alone is 75 MB and needs only glibc and libstdc++. Agave 4.5 requires `io_uring`, which Docker's default seccomp profile blocks, and refuses `0.0.0.0` as bind address.

## Options
| Option | Pros | Cons |
|---|---|---|
| `debian-slim` + full release | Every CLI available | ~350 MB image, mostly unused binaries |
| **`distroless/cc` + `solana-test-validator` + static `busybox`** | 144 MB measured, official binary, small attack surface | No shell tools beyond busybox |
| Community images | Nothing to maintain | Unknown provenance |

## Decision
Build `distroless/cc-debian12:nonroot` with only `solana-test-validator`, extracted from the official Agave release after verifying a pinned SHA-256, plus a static `busybox` used only to read the container IP at start. Run with a seccomp profile equal to Docker's default plus the three `io_uring` syscalls, ports bound to `127.0.0.1`, `--reset` and a blockstore limit. A manual GitHub Actions workflow builds and publishes the image to GHCR; nothing is built on developer machines. Workspace programs are mounted as individual read-only `.so` files, never the `target/deploy` directory.

## Consequences
- Updating Agave = new version and checksum in one PR, then a workflow run.
- Linux ARM64 has no official Agave build: Apple Silicon runs the image emulated or installs Agave natively.
