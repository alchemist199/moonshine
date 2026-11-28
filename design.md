# Moonshine, a bonding curve token launcher for Gno.land

Working name: Moonshine. No "Gno" prefix, fits the tavern theme, and it says
what the thing is for: home brewed tokens. Final name stays with the user.

## What it is

Moonshine lets anyone launch a memecoin on Gno.land in one transaction.
Each launch creates a real GRC20 token and a bonding curve that prices it.
People buy early while it is cheap, the price climbs as more is bought,
and once the curve fills the token graduates to a GnoSwap pool.

One factory realm holds every token. Gno has no verified way for a realm to
deploy a new realm at runtime, and the GRC20 standard explicitly supports one
realm creating many tokens, so that is the shape. See research.md.

## How the curve works

Constant product on virtual reserves, the same idea pump.fun uses.

- Total supply per token: 1,000,000,000 units, 6 decimals.
- Curve supply: 800,000,000 units sit on the curve for sale.
- Pool reserve: 200,000,000 units are set aside for the graduation pool.
- Virtual reserves start at 30,000,000 virtual WUGNOT and 800,000,000
  virtual tokens, so the opening price is about 0.0000375 WUGNOT per token.
- Buy: the buyer pays WUGNOT, the curve mints tokens to the buyer, the
  WUGNOT stays in the curve.
- Sell: the seller burns tokens, the curve pays back WUGNOT.
- Price comes from the reserves only: price = wugnot reserve / token
  reserve. No oracle, nothing off chain.
- Creator fee: 1 percent of each buy, in WUGNOT, to the token creator.
  Protocol fee: 1 percent, kept in the realm for graduation costs.
- Graduation: when the curve has collected 85,000 WUGNOT, the token
  graduates. Buys and sells stop, the pool reserve plus the collected
  WUGNOT move to a graduation escrow, ready for a GnoSwap pool.

All money math is int64. GRC20 amounts are int64, and the curve never
mints past its fixed supply, so overflow is bounded by construction.

## Why WUGNOT and not raw GNOT

The curve collects wrapped GNOT, not native coins. A realm moves GRC20
tokens with plain function calls, which unit tests can exercise. Native
coin movement through a realm is harder to test and harder to reason
about. The existing launchpad on Gno.land does the same thing. Users wrap
GNOT to WUGNOT once in the wugnot realm, then trade on Moonshine.

## Public functions (factory realm)

- Create(name, symbol, description, image) : creates the token, mints the
  full supply to the factory, registers it in the GRC20 registry, returns
  the token id. The caller becomes the creator and earns the creator fee.
- Buy(tokenID, maxPay) : buys tokens with WUGNOT. The buyer must approve
  the factory to spend their WUGNOT first. Fails if the token graduated.
- Sell(tokenID, amount) : sells tokens back to the curve for WUGNOT.
  Fails if the token graduated.
- Graduate(tokenID) : anyone can call it once the curve is full. Locks
  the token, moves the pool reserve and the collected WUGNOT to escrow.
- GetToken(tokenID), ListTokens(), Price(tokenID), CurveState(tokenID) :
  read only views for the frontend.
- Render(path) : a plain text page for gnoweb listing live tokens.

## Graduation to GnoSwap, honest status

Graduation to a live GnoSwap pool is a goal, not a promise in this version.
What is verified: GnoSwap exists, it charges 100 GNS to create a pool, and
another launchpad on Gno.land already lists graduated tokens there. What is
NOT verified: the exact CreatePool signature, whether GnoSwap is deployed
on the Onyx testnet, whether testnet GNS exists, and whether a realm can
call pool creation directly. Moonshine therefore holds the graduation funds
in escrow and exposes them through a clear GraduationEscrow view, so the
pool creation step can be wired in once those four facts are checked on
chain. The launcher works end to end without it: create, buy, sell,
graduate to escrow.

## Testing

- `gno test ./...` in the realm directory. Tests cover the curve math
  (buy and sell amounts, price movement, rounding), the factory (create,
  duplicate symbol, fees, graduation threshold, buy and sell after
  graduation rejected), and the ledger (supply caps, no mint past supply).
- Local dev: `gnodev .` in the realm directory, then open
  http://localhost:8888.
- Testnet: Onyx, chain id onyx-1. Faucet at faucet.gno.land. Deploy is
  a normal `gnokey maketx addpkg`. See README.md.

## Files

- realm/ : the factory realm, gnomod.toml, moonshine.gno, curve.gno,
  moonshine_test.gno
- web/ : static frontend, talks to the realm through Adena and gnoweb
- research.md : what was verified and what was not
- README.md : how to use it, test it, deploy it
