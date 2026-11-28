# Submission draft for DoraHacks

## Project name

Moonshine

## Short description

Moonshine is a bonding curve token launcher for Gno.land. Anyone can
launch a memecoin in one transaction. Each token is a real GRC20 with a
fixed 1 billion supply, priced by a constant product bonding curve in
WUGNOT. Buyers get in early while it is cheap, creators earn 1 percent
of every buy, and once the curve collects 85,000 WUGNOT the token
graduates, with its pool reserve and collected WUGNOT held in escrow for
a GnoSwap pool. One factory realm holds every token, no new realm per
token, no oracle, no off chain parts.

## What to submit

- Live deployment on the Onyx testnet, realm path
  `gno.land/r/<your-g1-address>/moonshine`
- Public repo link, this repo
- Demo video, record a full flow: launch a token, buy, sell, graduate

## Checklist

- [ ] Deploy the realm to Onyx with gnokey (needs your Adena wallet)
- [ ] Set the realm path in web/app.js to the deployed path
- [ ] Host the frontend somewhere public, or record the demo against
      localhost with gnodev
- [ ] Record the demo video: create, buy, sell, graduate
- [ ] Push this repo to public GitHub
- [ ] Fill in the DoraHacks form with the description above

## Notes

- Do not use a "Gno" prefix anywhere, the rules forbid it.
- Graduation stops at escrow in this version. The demo should show the
  escrow state after graduating, and say the GnoSwap pool step follows
  once the pool creation call is verified on testnet.
- Testnet GNS for the pool creation fee is still unverified. Check
  whether it exists on Onyx before promising the pool step in the video.
