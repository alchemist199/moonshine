# Gno.land bonding curve launcher research

Checked 28 Nov 2026. Sources are official docs (docs.gno.land), on chain package source on gno.land, the OpenZeppelin GnoSwap audits, and one on chain community launchpad used only as a precedent, clearly labelled as such. No project code was written. Anything marked NOT VERIFIED was not found in an official source during this research.

## 1. GRC20 token standard

### Canonical package path

The current canonical GRC20 package is `gno.land/p/nt/grc20/v0`, a pure package (`/p/`).

Source: https://gno.land/p/nt/grc20/v0$source

The docs glossary defines GRC20 as the fungible token standard for transfers, approvals, and interaction within Gno.land realms.

Source: https://docs.gno.land/resources/glossary/

Note: no dedicated GRC20 tutorial page was found on docs.gno.land. The older `p/demo/grc20` style API is not the current canonical path. Do not build on it without checking it still exists on the target network.

### Construction limits

```go
const (
    MaxNameLen   = 64
    MaxSymbolLen = 11
    MaxDecimals  = 18
)
```

Symbol characters are limited to `[A-Za-z0-9_-]` because the symbol is part of `Token.ID()`, which is emitted in events and used as a registry slug.

Source: https://gno.land/p/nt/grc20/v0$source

### Creating a token

```go
func NewToken(name, symbol string, decimals int, id seqid.ID, rlm realm) (*Token, *PrivateLedger)
```

`NewToken` binds the token to the calling realm. `rlm` must be the caller's own captured `cur`, checked with `rlm.IsCurrent()`, and the calling realm's package path becomes the token's `origRealm`. `Token.ID()` returns `origRealm + "." + symbol + "." + id`. Every successful call emits a `NewToken` event carrying the resulting `Token.ID()`.

For a realm that creates many tokens, allocate `id` from one persistent `seqid.ID` shared by every creation path:

```go
var nextTokenID seqid.ID
Token, ledger := grc20.NewToken("Foo", "FOO", 4, nextTokenID.Next(), cur)
```

A realm that creates only one token can pass `0` as the id.

Source: https://gno.land/p/nt/grc20/v0$source

### The Teller interface (the public token API)

```go
type Teller interface {
    GetName() string
    GetSymbol() string
    GetDecimals() int
    TotalSupply() int64
    BalanceOf(account address) int64
    Transfer(_ int, rlm realm, to address, amount int64) error
    Allowance(owner, spender address) int64
    Approve(_ int, rlm realm, spender address, amount int64) error
    TransferFrom(_ int, rlm realm, from, to address, amount int64) error
}
```

The write methods take `(_ int, rlm realm, ...)` and `rlm` must be the caller's own captured `cur`. Any public entry point that accepts a `Teller` from an external caller must check it with `IsCanonicalTeller` first, because a wrapper type that embeds the canonical teller is rejected by that check.

```go
func IsCanonicalTeller(t Teller) bool
```

Source: https://gno.land/p/nt/grc20/v0$source

### PrivateLedger (the mint and admin API, held only by the creating realm)

```go
func (led *PrivateLedger) Mint(addr address, amount int64) error
func (led *PrivateLedger) Burn(addr address, amount int64) error
func (led *PrivateLedger) Transfer(from, to address, amount int64) error
func (led *PrivateLedger) TransferFrom(owner, spender, to address, amount int64) error
func (led *PrivateLedger) Approve(owner, spender address, amount int64) error
func (led *PrivateLedger) SpendAllowance(owner, spender address, amount int64) error
func (ledger *PrivateLedger) CallerTeller() Teller
func (ledger *PrivateLedger) ImpersonateTeller(addr address) Teller
```

The `PrivateLedger` is never safe to expose publicly. Only the creating realm ever holds it, so a foreign realm cannot mint. `CallerTeller()` returns a teller that debits whoever crossed into the token's own realm. `Token` also offers `RealmTeller`, `RealmSubTeller`, and `ReadonlyTeller`:

```go
func (tok *Token) RealmTeller(_ int, rlm realm) Teller
func (tok *Token) RealmSubTeller(_ int, rlm realm, slug string) Teller
func (tok *Token) ReadonlyTeller() Teller
```

`ReadonlyTeller` panics on any write. `RealmTeller` binds the teller permanently to the calling realm's address.

Source: https://gno.land/p/nt/grc20/v0$source

### Read methods on Token

```go
func (tok Token) BalanceOf(addr address) int64
func (tok Token) Allowance(owner, spender address) int64
func (tok Token) TotalSupply() int64
func (tok Token) GetName() string
func (tok Token) GetSymbol() string
func (tok Token) GetDecimals() int
func (tok *Token) ID() string
```

Source: https://gno.land/p/nt/grc20/v0$source

### Registry (discoverability)

Register a token so other realms and wallets can find it by key:

```go
grc20reg.Register(cross(cur), Token, slug)
```

The registry realm is `gno.land/r/nt/grc20reg/v0`. The registry key is `Token.ID()`. Other realms can then move the token through the registry, for example `grc20reg.Transfer(0, cur, tokenKey, to, amount)`.

Source: https://gno.land/p/nt/grc20/v0$source and https://gno.land/_/play?file=wugnot.gno&from=r%2Fgnoland%2Fwugnot

### Minimal working example: wugnot (the canonical single token realm)

The wrapped GNOT realm `gno.land/r/gnoland/wugnot` is the clearest official minimal GRC20 realm. It creates exactly one token in `init` and registers it:

```go
package wugnot

import (
    "gno.land/p/nt/grc20/v0"
    "gno.land/r/nt/grc20reg/v0"
)

var (
    Token *grc20.Token
    adm   *grc20.PrivateLedger
)

func init(cur realm) {
    Token, adm = grc20.NewToken("wrapped GNOT", "wugnot", 0, 0, cur)
    grc20reg.Register(cross(cur), Token, "")
}
```

Note the decimals are `0` here because wugnot mirrors ugnot units. A launcher token would normally use 6 decimals, matching GNS and the usual Gno convention, but that choice is a product decision, not a protocol rule.

Source: https://gno.land/_/play?file=wugnot.gno&from=r%2Fgnoland%2Fwugnot

A minimal launcher token realm follows the same shape: package level `Token` and `ledger` variables, `NewToken` in `init`, `Register` in `init`, exported crossing functions such as `Transfer`, `Approve`, `Mint`, and `Burn` that wrap the ledger or the caller teller, plus a `Render` function. This shape is assembled from the verified snippets above. No verbatim official minimal token realm tutorial file was found, so treat this as a pattern, not a quoted example.

## 2. Realm structure

### Module file and package paths

The module file is `gnomod.toml`, not `gno.mod`. Create it with:

```go
gno mod init gno.land/r/myname/myrealm
```

It writes:

```toml
module = "gno.land/r/myname/myrealm"
gno = "0.9"
```

Package path format is `gno.land/[r|p|e]/[namespace]/[name]`. `r` is a realm (stateful), `p` is a pure package (stateless library), `e` is an ephemeral package (single use `MsgRun` with a custom `main`). Pure packages cannot import realms.

Source: https://docs.gno.land/builders/getting-started/ and https://docs.gno.land/resources/glossary/

### Files

Realm code is `.gno` files next to `gnomod.toml`. Splitting into several files is a convention only. The minisocial tutorial uses `types.gno`, `posts.gno`, and `render.gno` for types, logic, and rendering.

Source: https://docs.gno.land/builders/tutorial-minisocial/

### State

Top level variables are automatically persisted to chain state after each transaction:

```go
package myrealm

import "strconv"

var count int

func Increment(_ realm) int {
    count++
    return count
}

func Render(path string) string {
    return "Count: " + strconv.Itoa(count)
}
```

Source: https://docs.gno.land/builders/getting-started/

### Render

`Render(path string) string` is called by gnoweb to display the realm in the browser. It takes the URL path and returns Markdown. A realm with no `Render` function returns an error in gnoweb.

Source: https://docs.gno.land/builders/getting-started/ and https://docs.gno.land/builders/tutorial-minisocial/

### Public vs internal functions

A function whose first parameter is `realm` is a crossing function. Only exported (capitalised) crossing functions are callable from outside the realm by transaction, and gnoweb's Actions tab introspects exactly those functions and builds a call form plus a `gnokey` command for each. Unexported functions and functions without a `realm` first parameter are internal. A realm can only write to global variables declared in its own package.

Source: https://docs.gno.land/builders/getting-started/ and https://docs.gno.land/resources/gno-interrealm-v2/

### Calling other realms and packages

A realm calls another realm by importing its package path and calling its exported crossing function with `cross(cur)`:

```go
counter.Increment(cross)
```

Inside a test the same shape is `Increment(cross(cur))`. From `gnokey` the crossing happens automatically. The interrealm spec defines three package categories and two execution contexts: realm context (who is acting, from `unsafe.CurrentRealm()` and `unsafe.PreviousRealm()`) and realm storage context (who has write authority). An explicit `cross(cur)` call shifts both to the callee. Implicit borrows can shift storage context without shifting realm context, which is why token code must check `rlm.IsCurrent()`.

Source: https://docs.gno.land/resources/gno-testing/ and https://docs.gno.land/resources/gno-interrealm-v2/

### Caller identity

To get the caller inside a crossing function, use `chain/runtime/unsafe`, for example `unsafe.PreviousRealm().Address()`. `time.Now()` returns the timestamp of the block the transaction is included in, not system time.

Source: https://docs.gno.land/builders/tutorial-minisocial/

### Errors and reverts

Returning an error does NOT revert state changes. Return early and modify state only after security checks pass. To discard state changes, use `panic()`.

Source: https://docs.gno.land/builders/tutorial-minisocial/

### Storage cost

Every byte of code and state a package adds locks 100 ugnot as a storage deposit. A deploy that added 3187 bytes locked 318700 ugnot in the docs example. A realm write locks 100 ugnot per byte, refundable when the data is deleted.

Source: https://docs.gno.land/builders/getting-started/

### Deploy

Deploy is one `addpkg` transaction per package directory:

```go
gnokey maketx addpkg -pkgpath "gno.land/r/<your-g1-addr>/myrealm" -pkgdir . -gas-fee 5000ugnot -gas-wanted 5000000 -chainid <chain-id> -remote https://rpc.latest.testnets.gno.land:443 alice
```

The simplest namespace is the deployer's own address, `gno.land/r/<your-g1-addr>/...`, which needs no registration. A named namespace must be registered on chain first. A failed package can be diagnosed at `https://gpas.latest.testnets.gno.land` by exact package path. Gas price floor is 1 ugnot per 1000 gas.

Source: https://docs.gno.land/builders/getting-started/

## 3. How to run tests

### Install

```sh
curl -fsSL https://raw.githubusercontent.com/gnolang/gno/master/misc/install.sh | sh
gno version && gnokey version && gnodev -h
```

Binaries land in `$HOME/.gno/bin`. Building from source needs Go 1.25 or newer, Git, and Make, via `git clone https://github.com/gnolang/gno.git` then `make install`.

Source: https://docs.gno.land/builders/getting-started/ and https://docs.gno.land/builders/install/

### Unit tests with gno test

`gno test` runs a package's `_test.gno` files, like `go test`. All tests run against a mocked GnoVM, with no real chain, and state changes stay in memory for that one command. Imports resolve from the local gno installation, not from a chain.

```sh
gno test .
gno test ./...
gno test . -v
```

Verbose output shows each test, for example `=== RUN TestIncrement` then a PASS line for TestIncrement with a 0.00s duration.

Source: https://docs.gno.land/resources/gno-testing/ and https://docs.gno.land/builders/getting-started/

### Test file shape

Test files end in `_test.gno` and live beside the realm code. Test functions are named `TestXxx` and take `(cur realm, t *testing.T)`:

```go
package myrealm

import "testing"

func TestIncrement(cur realm, t *testing.T) {
    val := Increment(cross(cur))
    if val != 1 {
        t.Fatalf("expected 1, got %d", val)
    }
}
```

Crossing functions under test are called with `cross(cur)`. Do not define `init()` in a test file, it is reserved for other test types. Use a differently named helper such as `initialize()` instead.

Source: https://docs.gno.land/builders/getting-started/ and https://docs.gno.land/resources/gno-testing/

### Example tests

`gno test` also supports Go style example tests. The function takes no arguments, begins with `Example`, lives in a `_test.gno` file, and its printed output is compared to the `// Output:` comment:

```go
func ExampleRender() {
    count = 10
    fmt.Println(Render(""))
    // Output:
    // Count: 10
}
```

Source: https://docs.gno.land/resources/gno-testing/

### Filetests (golden tests for realms)

Filetests execute a `main` function and compare actual output against expected output in comment directives. They use the `*_filetest.gno` suffix and live in a `filetests/` subdirectory of the realm package. They are primarily an internal tool and their API is not guaranteed as stable as standard `gno test`.

```go
// PKGPATH: gno.land/r/demo/counter_test
// SEND: 1000000ugnot
package counter_test

import "gno.land/r/demo/counter"

func main() {
    counter.Increment(cross)
    println(counter.Render(""))
}

// Output:
// 1
```

Run only filetests with `gno test -run "_filetest.gno" .` and update expected values with the update golden tests flag. Input directives include `PKGPATH`, `MAXALLOC`, and `SEND`. Output directives include `Output`, `Error`, `Realm`, `Events`, `Gas`, and `Storage`.

Source: https://docs.gno.land/resources/gno-testing/

### gno run

`gno run` evaluates one expression against package code, for example `gno run -expr "println(Add(2, 3))" .` which prints `5`. It works with pure packages and plain non crossing functions. To exercise realm functions that take a `realm` argument, use `gno test` or a filetest instead.

Source: https://docs.gno.land/resources/gno-testing/

### Local dev node with gnodev

`gnodev` is a local Gno.land node bundled with gnoweb, built for a fast edit, save, reload loop. Run it from a package directory that has a `gnomod.toml`:

```sh
gnodev .
```

It deploys the working directory package automatically with no `addpkg` step, watches `.gno` files and reloads the node on every save, replaying prior transactions to preserve state. Open `http://localhost:8888` to browse the realm. The `devtest` account is preloaded with funds, so no faucet is needed. Defaults for `gnokey` against the local node are remote `127.0.0.1:26657` and chain id `dev`. Two modes exist: `gnodev local` (default, interactive controls, unsafe reset and reload endpoints) and `gnodev staging` (server use, no interactive mode, JSON logs). Pass several directories, such as `gnodev ./realmA ./realmB`, to deploy and hot reload them together.

Source: https://docs.gno.land/resources/gnodev/ and https://docs.gno.land/builders/getting-started/

### Format and lint

Run these from the package directory before every commit:

```sh
gno fmt ./...
gno lint ./...
gno test ./...
```

Source: https://docs.gno.land/builders/getting-started/

## 4. Testnet details

### Current testnet: Onyx (Test17)

Onyx / Test17 uses chain ID `onyx-1` and RPC `https://rpc.onyx.testnets.gno.land:443`. Mainnet uses chain ID `gnoland-1` and RPC `https://rpc.gno.land:443`. Local dev uses chain ID `dev` and RPC `http://localhost:26657`.

`https://rpc.latest.testnets.gno.land:443` always points at the current testnet, today Onyx (`onyx-1`).

Onyx launched 2026-09-28, runs mainnet's code, is upgraded whenever mainnet is, has a faucet and open transfers, and carries mainnet's package set, namespaces, and governance seed. State is fully persisted across coordinated upgrades. Mainnet (`gnoland-1`) launched 2026-09-12 as a fresh chain, not a hardfork, and has no faucet. Staging has been down since 2026-07-10 and its endpoints answer 503. Pearl (Test16, `pearl-1`) is retired.

Source: https://docs.gno.land/resources/gnoland-networks/ and https://docs.gno.land/builders/getting-started/

### Faucet and testnet GNOT

Go to `faucet.gno.land`, paste a `g1...` address, pick the current testnet, and submit. Tokens arrive in seconds. The faucet is rate limited per address, so wait out the cooldown if a re-request is rejected. Confirm receipt with:

```sh
gnokey query bank/balances/<your-g1-addr> -remote https://rpc.latest.testnets.gno.land:443
```

The balance is shown in `ugnot`. 1 GNOT equals 1,000,000 ugnot. Deploys cost gas and lock a storage deposit, both paid in `ugnot`.

Source: https://docs.gno.land/builders/getting-started/ and https://docs.gno.land/resources/glossary/

### Adena wallet

Adena is a browser extension wallet designed specifically for Gno.land networks. It is non custodial, open source, and made by Onbloc Co., Ltd. Install it from the Chrome Web Store or Firefox Add-ons. In docs, Adena is the wallet used to call realm functions from gnoweb's Actions tab and to deploy from the Playground.

Source: https://docs.gno.land/resources/glossary/, https://docs.gno.land/builders/getting-started/, https://chromewebstore.google.com/detail/adena/oefglhbffgfkcpboeackfgdagmlnihnh, https://addons.mozilla.org/en-US/firefox/addon/adena/

### Keys

Create a local key with `gnokey add alice`, which prints a 24 word mnemonic, then list keys with `gnokey list` to see the derived `g1...` address. Keys created this way are development only. Do not reuse the mnemonic for real funds.

Source: https://docs.gno.land/builders/getting-started/

## 5. GnoSwap

### What it is (verified)

GnoSwap is a concentrated liquidity AMM built on Gno.land, modelled on Uniswap V3, with a singleton pool architecture: all pools live inside one `pool` realm, unlike the Uniswap V3 factory pattern that deploys separate contracts per pool. The `pool` realm manages internal state of all pools, swaps, mint and burn of liquidity, and fee tracking per position. The `position` realm manages NFT based position ownership. Swaps can go directly through the pool or through a router that supports single and multi hop routing up to three hops, split routes, and native GNOT wrapping and unwrapping.

Fee tiers are 0.01 percent (tick spacing 1), 0.05 percent (tick spacing 10), 0.3 percent (tick spacing 60), and 1 percent (tick spacing 200).

Pool creation requires a fee of 100 GNS tokens.

Source: https://www.openzeppelin.com/news/gnoswap-audit and https://www.openzeppelin.com/news/gnoswap-extended-audit

OpenZeppelin audited the `gnoswap-labs/gnoswap` repository at commit `f5cb397` (11 Aug to 12 Sep 2025) and again at commit `10f01f0` (10 Nov to 5 Dec 2025, extended audit). DeFiLlama lists GnoSwap TVL at $343,146 as of 28 Nov 2026.

Source: https://www.openzeppelin.com/news/gnoswap-audit, https://www.openzeppelin.com/news/gnoswap-extended-audit, https://defillama.com/protocol/gnoswap

### On chain paths (verified in live source)

GnoSwap realms and packages visible on mainnet gno.land include:

- `gno.land/r/gnoswap/pool` (imported by the DCA implementation, so it exists as a realm path)
- `gno.land/r/gnoswap/order/dca` (DCA order realm)
- `gno.land/r/gnoswap/order/limit` (limit order realm)
- `gno.land/p/gnoswap/order/dca/v1` (DCA building blocks)
- `gno.land/p/gnoswap/order/limit/v1` (limit order building blocks)

Source: https://gno.land/r/gnoswap/order/dca$source, https://gno.land/r/gnoswap/order/limit$source, https://gno.land/p/gnoswap/order/dca/v1$source

### Graduation feasibility: plausible, with a working precedent, but not officially documented

No official GnoSwap integration guide, pool creation tutorial, or testnet app URL was found in this research. The exact `CreatePool` function signature, its parameters, the initial price mechanism, and whether a realm (as opposed to an externally owned account) can call it directly are NOT VERIFIED. Do not write graduation code against an assumed signature.

What is verified is a live precedent. The community launchpad `gnomi/pad` on mainnet gno.land runs exactly this flow: create a token, run a GRC20 plus WUGNOT bonding curve, graduate, then list on GnoSwap. Its own docs describe the flow in four steps: CreateWithVenue, then the GRC20 plus WUGNOT curve, then Graduate, then an internal CPMM, and after that a GnoSwap listing with a retry path (RetryList and RetryListGnoswap, using escrowed GNS plus WUGNOT inventory). It uses fee tier 3000 (0.3 percent), tick spacing 60, min tick -887272, max tick 887272, and a GNS list fee escrow of 100,000,000 base units, which is 100 GNS at 6 decimals, matching `gnspool.GetPoolCreationFee()`. The creator must transfer at least that much free GNS to the pad before create, and the fee is locked per launch until the GnoSwap listing consumes it, or refunded by `ClaimListFee`. The pad notes that a GnoSwap listing can fail and be retried (`RetryList` / `RetryListGnoswap`), and that its default listing venue is a different DEX, with GnoSwap as a settable alternative. This is a third party community realm, not GnoSwap official documentation, and its comments reference older testnets (Sapphire, Pearl), so its current behaviour on Onyx must be rechecked on chain before reuse.

Source: https://gno.land/r/g1n4pl5uc4yt5r96m9w6fmdznx3x0jyg8l6arhmt/gnomi/pad$source

Implication for the launcher design, stated as design reasoning rather than verified fact: graduation needs three things held by the launcher realm at graduation time, the raised WUGNOT for liquidity, the unsold token supply for the pool, and 100 GNS for the pool creation fee, plus a retry path because listing can fail. The bonding curve should therefore collect WUGNOT, not raw ugnot, since the pad precedent shows curve collateral as WUGNOT and no realm self wrap at graduation.

### NOT VERIFIED for GnoSwap

- Official GnoSwap docs site or testnet app URL. No such URL was returned by search.
- Whether GnoSwap is deployed on the Onyx testnet, and at which paths if so.
- The exact `CreatePool` signature and its arguments (tokens, fee tier, tick spacing, initial sqrt price, liquidity amounts).
- How a token gets listed in the GnoSwap UI, if listing is more than creating a pool.
- Whether testnet GNS exists and how to obtain it on Onyx.
- Whether a realm can call pool creation directly, or whether an externally owned account must submit the pool creation transaction.

## 6. Factory pattern

### No official factory tutorial

No official factory pattern example, and no dedicated `grc20factory` package page, was found in docs.gno.land or in gno.land search results. The string `grc20factory` appears only in passing in the `grc20` package docs, as one of the places a `*Token` pointer is published. Do not assume a `grc20factory` API exists or guess its functions.

Source: https://gno.land/p/nt/grc20/v0$source

### The factory pattern that the standard actually supports

One realm can create many tokens. Each call to `grc20.NewToken` with a fresh id from a persistent `seqid.ID` creates a distinct token whose `origRealm` is the factory realm. No new realm is deployed per token. The factory realm keeps every token's `PrivateLedger` in its own state, keyed by token id or symbol, and exposes one set of `Create`, `Buy`, `Sell`, and `Graduate` crossing functions that operate on the selected token's ledger. This is the pattern the `NewToken` documentation explicitly describes for realms that create multiple tokens.

Source: https://gno.land/p/nt/grc20/v0$source

### What was NOT verified

There is no verified API for a realm to deploy a new realm at runtime from inside realm code. Gno's own docs show deployment only as an external `gnokey maketx addpkg` transaction. The pad precedent reinforces the constraint: its source notes that Gno cannot dynamically import by path string, and adding a new DEX venue means a new case plus a new pad version. A pump.fun style design that deploys one realm per token therefore has no verified on chain mechanism in Gno. The supported design is one factory realm holding many token ledgers.

### Closest working precedents (community, not official)

- `gnomi/pad` and `gnomi/padv2`, a self contained meme launchpad realm on mainnet gno.land: `Create` (with venue and GNS escrow), GRC20 plus WUGNOT bonding curve, `Buy`, `Sell`, `Graduate`, then GnoSwap or zdex listing. Total supply 1,000,000,000, curve supply 800,000,000, pool seed 200,000,000 in its constants. Fee 1.20 percent total, split 40 percent creator, 40 percent protocol, 20 percent LP remainder. Treat its economics as that project's choices, not a standard.

Source: https://gno.land/r/g1n4pl5uc4yt5r96m9w6fmdznx3x0jyg8l6arhmt/gnomi/pad$source and https://gno.land/r/g1n4pl5uc4yt5r96m9w6fmdznx3x0jyg8l6arhmt/gnomi/padv2$source

- `grc20wrap` (`gno.land/p/nym-moultest123/x/grc20wrap/v0`): builds derived GRC20 tokens on top of existing ones with `Vault` and `Basket`, using `grc20wrap.NewVault` and `grc20wrap.NewBasket`. It shows the multi token composition pattern, but it is a wrapper, not a launcher factory.

Source: https://onyx.testnets.gno.land/p/nym-moultest123/x/grc20wrap/v0$source

## 7. Design implications for the launcher (reasoning, not verified fact)

- Build one factory realm, not one realm per token. The GRC20 standard and the absence of runtime realm deployment both point this way.
- Use `gno.land/p/nt/grc20/v0` and register every token in `gno.land/r/nt/grc20reg/v0` so wallets and other realms can discover it.
- Collect WUGNOT on the bonding curve, following the pad precedent, so graduation liquidity is already in wrapped form.
- Budget 100 GNS per graduation for the GnoSwap pool creation fee, plus a retry path for failed listings.
- Keep the curve math in int64. GRC20 amounts are int64, and the standard caps decimals at 18 and minting against overflow with `ErrMintOverflow`.
- Test locally first with `gno test` and `gnodev`, then deploy to Onyx (`onyx-1`) with faucet ugnot before touching mainnet.
- Recheck before building: the GnoSwap `CreatePool` signature and its Onyx deployment, testnet GNS availability, and whether the pad precedent still lists on GnoSwap from Onyx. These are the three open questions that decide whether graduation can be fully automated on chain.

## Sources consulted

- https://docs.gno.land/builders/getting-started/
- https://docs.gno.land/builders/tutorial-minisocial/
- https://docs.gno.land/builders/install/
- https://docs.gno.land/resources/gno-testing/
- https://docs.gno.land/resources/gnodev/
- https://docs.gno.land/resources/gnoland-networks/
- https://docs.gno.land/resources/glossary/
- https://docs.gno.land/resources/gno-interrealm-v2/
- https://gno.land/p/nt/grc20/v0$source
- https://gno.land/_/play?file=wugnot.gno&from=r%2Fgnoland%2Fwugnot
- https://gno.land/r/gnoswap/order/dca$source
- https://gno.land/r/gnoswap/order/limit$source
- https://gno.land/p/gnoswap/order/dca/v1$source
- https://www.openzeppelin.com/news/gnoswap-audit
- https://www.openzeppelin.com/news/gnoswap-extended-audit
- https://defillama.com/protocol/gnoswap
- https://gno.land/r/g1n4pl5uc4yt5r96m9w6fmdznx3x0jyg8l6arhmt/gnomi/pad$source
- https://gno.land/r/g1n4pl5uc4yt5r96m9w6fmdznx3x0jyg8l6arhmt/gnomi/padv2$source
- https://onyx.testnets.gno.land/p/nym-moultest123/x/grc20wrap/v0$source
- https://chromewebstore.google.com/detail/adena/oefglhbffgfkcpboeackfgdagmlnihnh
- https://addons.mozilla.org/en-US/firefox/addon/adena/
