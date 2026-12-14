# Web UI

The web UI is a local page over the same read-only tools as the CLI and the MCP server. Use it to browse a workspace, look at an account, and read a failed transaction without parsing logs.

## Open it

```sh
solana-dx ui
```

The command starts a small server and prints a URL such as `http://127.0.0.1:4848/?token=...`. It opens your browser unless you ask it not to.

| Option | Effect |
| --- | --- |
| `--port <n>` | Port on 127.0.0.1 (default 4848; 0 picks a free port) |
| `--workspace <dir>` | Use the Anchor workspace in `<dir>` instead of the current directory |
| `--no-open` | Print the URL and do not open a browser |

- The URL contains a one-time token generated at start. Open the exact address that was printed. A page opened without the token, or after the server restarted, shows a "Session token missing" or "session expired" message; start `solana-dx ui` again and use the new address.
- The server listens on `127.0.0.1` only, so other machines cannot reach it.
- The UI works offline. Fonts are bundled and nothing loads from the network.
- Account and transaction views need your local validator. See [Getting started](getting-started.md) to start one.

## Layout

- **Workspace tree** (left): your programs, with their instructions, accounts and errors.
- **Search box** (top): type a program name, an address or a transaction signature and press Enter.
- **Validator status**: shows whether the local validator is reachable and its version.
- **Language and theme toggles**: English or Spanish, light or dark. Both choices are remembered in the browser.
- **Narrow screens**: the workspace tree collapses behind a navigation button.

## Explorer

Select a program in the tree to see:

- **Instructions** with their arguments and accounts. Accounts whose address follows from the IDL seeds show the derived PDA automatically. A Derive form lets you fill in the seeds that cannot be known up front (for example an authority address) and shows the resulting address and bump.
- **Account types** with their size in bytes and the rent-exempt minimum. Rent comes from the validator when it runs and is marked as estimated otherwise.
- **Errors** defined in the IDL, with code and message.
- **Recent transactions** of the program, newest first, each linking to its transaction view. A filter switches between All, Successful and Failed. The old failures link still works and opens the Failed filter.

![Recent transactions for the counter program with the All, Successful and Failed filter, showing successful and failed rows](images/recent-transactions.jpg)

![The increment instruction page with its accounts and a Derive form for the counter PDA, whose seeds include the authority address](images/instruction-pda.jpg)

## Transaction view

Search for a signature, or follow a link from recent failures.

- **Status row**: success or failed, slot, time, version and fee.
- **Error card** for failed transactions: the code, the name, the message, the source (`anchor`, `idl` or native), the Anchor account that caused it, and Left and Right when the program logged them.
- **Instructions**: one row per instruction with decoded arguments and named accounts, including writable and signer flags. Each row has a thin compute meter with a tick at 90% of the limit, so an instruction close to running out of compute units stands out. Inner instructions (CPIs) are listed under their parent.
- **Events**: decoded Anchor events, each marked "via CPI" (from `emit_cpi!` inner instruction data) or "from logs".
- **Logs**: the program log, with long outputs cut and marked.

![A transaction that failed after using all its compute units, with the error card and the compute meter full](images/tx-compute-exceeded.jpg)

![A failed transaction in the dark theme, showing a ConstraintSeeds error with the account name and the Left and Right addresses](images/tx-constraint-dark.jpg)

For what these fields mean in practice, see [Use cases](use-cases.md).

## Account view

Search for an address to fetch the account from the validator. The view shows the owner, lamports, size and data, decoded with the workspace IDL, or as an SPL Token mint or token account. Zero-copy accounts are decoded with their C layout. If no IDL matches, the raw size and owner are shown without decoding.

## Keyboard use

Everything can be used without a mouse. Tab and Shift+Tab move between the tree, the search box, the toggles and the links. Enter activates links and buttons and submits the search. Focus is always visible. A skip link at the start of the page jumps to the content. Hover help also opens on focus.

## What it never does

- It never signs or sends transactions and never reads keypair files.
- It never accepts connections from other machines.
- It never sends data to a remote service.

If something does not load, see [Troubleshooting](troubleshooting.md).
