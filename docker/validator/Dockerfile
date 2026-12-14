# syntax=docker/dockerfile:1
# Minimal solana-test-validator image (ADR-002): distroless/cc + the official Agave binary + static busybox.
# Base images are pinned by multi-arch index digest; update the tag comment together with the digest.

# debian:bookworm-slim
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS fetch
ARG AGAVE_VERSION=v4.5.0
ARG AGAVE_SHA256=cac2dbc6ac279d0742baa5750d6ce09fded5fbac18409afce862ff97b56ceb5f
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends curl bzip2 ca-certificates >/dev/null \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/r.tar.bz2 "https://github.com/anza-xyz/agave/releases/download/${AGAVE_VERSION}/solana-release-x86_64-unknown-linux-gnu.tar.bz2" \
 && echo "${AGAVE_SHA256}  /tmp/r.tar.bz2" | sha256sum -c - \
 && tar xjf /tmp/r.tar.bz2 -C /tmp solana-release/bin/solana-test-validator \
 && rm /tmp/r.tar.bz2 \
 && mkdir -p /ledger

# busybox:musl (static binary, used only to read the container IP at start)
FROM busybox:musl@sha256:80e38f9a1b39188b8bdb28879178edb322a4402b081a9aedda1924609decd6f6 AS bb

# gcr.io/distroless/cc-debian12:nonroot (glibc + libstdc++, runs as uid 65532)
FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
ARG AGAVE_VERSION=v4.5.0
LABEL org.opencontainers.image.source="https://github.com/habibjassir/solana-dx-mcp" \
      org.opencontainers.image.title="solana-dx-validator" \
      org.opencontainers.image.description="Minimal solana-test-validator (official Agave release) for local development with solana-dx." \
      org.opencontainers.image.version="${AGAVE_VERSION}" \
      org.opencontainers.image.licenses="Apache-2.0"
COPY --from=bb /bin/busybox /bin/busybox
COPY --from=fetch /tmp/solana-release/bin/solana-test-validator /usr/local/bin/solana-test-validator
COPY --from=fetch --chown=65532:65532 /ledger /ledger
COPY --chmod=755 entrypoint.sh /entrypoint.sh
# RPC, WebSocket, faucet
EXPOSE 8899 8900 9900
ENTRYPOINT ["/entrypoint.sh"]
