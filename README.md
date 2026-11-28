# Moonshine

Home brewed tokens on a bonding curve. Moonshine is a token launcher for
Gno.land: anyone can launch a memecoin in one transaction, people buy it
while it is cheap on a bonding curve, and once the curve fills the token
graduates toward a GnoSwap pool.

Built for the Gnome Tavern Hackathon on DoraHacks. Submission deadline is
18 December 2026.

## How it works

One factory realm holds every token. Each launch creates a real GRC20
token (6 decimals, 1 billion fixed supply). 800 million sit on the curve
for sale, 200 million are reserved for the graduation pool.

The curve is a constant product on virtual reserves, the same idea as
pump.fun. The opening price is about 0.0000375 WUGNOT per token. Buys push
the price up, sells push it down. No oracle, the price comes from the
reserves only.

Fees on each buy: 1 percent to the token creator, 1 percent kept by the
realm for graduation costs. The rest goes into the curve.

When the curve has collected 85,000 WUGNOT, anyone can call Graduate.
Buys and sells stop, the pool reserve plus the collected WUGNOT move to
escrow, ready for a GnoSwap pool.

The curve takes WUGNOT, not raw GNOT. Wrap GNOT to WUGNOT once in the
wugnot realm, approve the factory to spend it, then trade. The existing
launchpad on Gno.land does the same thing, and it keeps the money flow
as plain token calls, which is what makes it testable.

## Repo layout

- `realm/` is the factory realm. `curve.gno` is the pricing math,
  `moonshine.gno` is the realm, `moonshine_test.gno` has the unit tests,
  `filetests/` has an end to end golden test that runs the real flow
  against the wugnot realm.
- `web/` is a plain static frontend. Open `index.html`, connect Adena,
  launch and trade.
- `research.md` is what was verified from official sources, and what was
  not. `design.md` is the design the code follows.

## Run the tests

You need the gno toolchain. Install it from the official repo
(github.com/gnolang/gno), Go 1.25 or newer, then `go install
./gnovm/cmd/gno` and `go install ./contribs/gnodev` from the checkout.

`gno test` resolves `gno.land/...` imports from a local checkout, so run
the tests from a copy of the realm inside the checkout:

```sh
cp -r realm /path/to/gno/examples/gno.land/r/moonshine/launcher
cd /path/to/gno/examples/gno.land/r/moonshine/launcher
gno test -v .
```

Running `gno test` directly in `realm/` does not work yet: it tries to
fetch the dependencies from the mainnet RPC, which fails outside the
checkout. That is a tooling quirk, not a code problem. Delete the copy
afterwards, the checkout stays untouched.

Current result: 9 unit tests plus 1 filetest, all passing. The filetest
runs the whole flow: create, wrap, approve, buy 10,000 WUGNOT for
261,247 tokens, sell half back for 4,900, buy again, graduate to escrow
with 200,000,000 tokens and 102,900 WUGNOT.

## Try it locally

```sh
cd realm
gnodev .
```

Open http://localhost:8888. The devtest account is preloaded, so no
faucet is needed. Chain id is `dev`.

## Deploy to testnet

Testnet is Onyx, chain id `onyx-1`. Get test GNOT at faucet.gno.land.
Install the Adena wallet, then deploy from the realm directory:

```sh
gnokey maketx addpkg -pkgpath "gno.land/r/<your-g1-address>/moonshine" \
  -pkgdir . -gas-fee 5000ugnot -gas-wanted 5000000 \
  -chainid onyx-1 -remote https://rpc.latest.testnets.gno.land:443 <keyname>
```

After deploy, set the realm path in `web/app.js` (one constant at the
top) so the frontend points at your deployment.

## Graduation to GnoSwap, honest status

Graduate stops at escrow in this version. GnoSwap is real, pool creation
costs 100 GNS, and another launchpad on Gno.land already lists graduated
tokens there. What is still unverified: the exact CreatePool signature,
whether GnoSwap runs on the Onyx testnet, whether testnet GNS exists,
and whether a realm can call pool creation directly. The escrow holds
everything a pool needs, so wiring that call in is a small step once
those four facts are checked on chain. The launcher works end to end
without it.

## Submission draft

See SUBMISSION.md for the short description and the checklist for the
DoraHacks form.
