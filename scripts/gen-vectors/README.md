# PDA test vectors

`generate.mjs` writes `test/vectors/pda.json` using `@solana/kit` as the reference implementation.
`@solana/kit` is never installed in the repo or on the host: it is installed inside a throwaway
`node:22-alpine` container, and only this folder is mounted, read-only.

From the repo root (bash):

```sh
docker run --rm -v "$(pwd)/scripts/gen-vectors:/gen:ro" node:22-alpine sh -c "cd /tmp && npm init -y >/dev/null && npm i --silent @solana/kit && cp /gen/generate.mjs . && node generate.mjs" > test/vectors/pda.json
```

The PRNG seed is fixed, so PDA cases are reproducible for a given `@solana/kit` version.
The `onCurve: true` keys come from freshly generated keypairs and change on every run.
