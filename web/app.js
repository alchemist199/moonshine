/*
Moonshine frontend. Plain static page, no framework.
How it works, read this first:
1. Reads go to the public Onyx RPC. ListTokens and GetToken use the
   qeval_json endpoint, which returns full values for strings, slices
   and structs. Plain numbers like Price and a WUGNOT balance use the
   qeval endpoint instead, which answers in plain text like
   (37500000 int64), because qeval_json leaves the value out for
   plain int64 results.
2. Writes go through Adena with DoContract, the shape from the
   official Adena docs (docs.adena.app, Sign and Send a Transaction):
   adena.DoContract with one /vm.m_call message carrying caller,
   send, pkg_path, func and args. Adena sets the gas itself. Wrap
   sends GNOT with the call, so the send field carries the amount,
   for example "1000000ugnot" for 1 GNOT. Everything else sends "".
3. The realm is live on Onyx at REALM_PATH below. FACTORY_ADDRESS is
   the realm address, derived from the realm path.
4. GetToken returns the TokenInfo struct from moonshine.gno, fields
   in order: ID, Name, Symbol, Description, Image, Creator, then
   numbers. The numbers come from CurveState instead, because the
   JSON endpoint drops int64 values.
5. The chart draws the bonding curve itself, from the realm math in
   curve.gno. The curve is a constant product on the virtual
   reserves, so the price at a sold amount is
   virtualWugnot * virtualTokens * priceScale over the square of the
   tokens left. There is no trade history feed, so the chart shows
   the curve, not past trades. The small sparkline on each row is
   the same curve sampled from zero to the current sold amount.
6. Live market prices (BTC, ETH, SOL, GNOT) come from the free
   CoinGecko API, fetched in the visitor browser, no key. Each
   market card shows real 24h candles from the CoinGecko OHLC
   endpoint, falling back to a line sparkline when that call fails.
   If CoinGecko cannot be reached, the strip says so and the rest of
   the page keeps working. Nothing is invented: no 24h change,
   volume, or age is shown for Moonshine tokens, because that data
   does not exist.
7. Token numbers refresh in place every 60 seconds from the chain,
   so prices move live without wiping anything typed into a trade
   box. Market prices refresh on the same 60 second cycle.
8. The launch form uploads a picked image to catbox, tmpfiles as
   fallback, and puts the hosted URL into the Image URL field. The
   file picker only takes png, jpg, webp, and gif, at most 10 MB.
   0x0.st is not used, it answers 503 with uploads disabled.
9. MAX buttons fill a trade input with the full balance. Buy uses the
   WUGNOT balance the wallet section already reads. Sell uses the
   token balance, read through the grc20 registry: the realm keeps
   balances in its own ledger and exposes no balance read, but every
   token is registered under realm path plus symbol and the token
   object itself answers BalanceOf. Wrap uses the GNOT balance from
   the bank balances query. All three do nothing until a wallet is
   connected.
*/

var REALM_PATH = "gno.land/r/g1xqkskhu47t8u8kwmsmqym9epnrhcj9d202rzma/launcher";
var WUGNOT_PATH = "gno.land/r/gnoland/wugnot";
var CHAIN_ID = "onyx-1";
var RPC_URL = "https://rpc.latest.testnets.gno.land:443";
var FACTORY_ADDRESS = "g1xujmne88yktwl0uy5j4ur00jnlzzg3w3ax94x6";
var GRADUATION_AT = 85000;
var PRICE_SCALE = 1000000000;
var VIRTUAL_WUGNOT = 30000000;
var VIRTUAL_TOKENS = 800000000;
var SOLD_AT_GRADUATION = VIRTUAL_TOKENS - (VIRTUAL_WUGNOT * VIRTUAL_TOKENS) / (VIRTUAL_WUGNOT + GRADUATION_AT);
var TOKEN_DECIMALS = 6;
var TOKEN_UNIT = 1000000;
var WRAP_MIN = 1000;
var LIST_LIMIT = 10;
var REFRESH_MS = 60000;

var COINGECKO = "https://api.coingecko.com/api/v3";
var MARKET_COINS = [
  { id: "bitcoin", symbol: "BTC", name: "Bitcoin" },
  { id: "ethereum", symbol: "ETH", name: "Ethereum" },
  { id: "solana", symbol: "SOL", name: "Solana" },
  { id: "gno-land", symbol: "GNOT", name: "Gno.land" }
];

var PIN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6l-1 7 3 3v2H7v-2l3-3-1-7z"/><path d="M12 16v5"/></svg>';

var accountAddress = "";
var wugnotBalance = null;
var gnotBalance = null;
var sellBalances = {};
var tokens = [];
var viewMode = "list";
var activeTab = "mcap";
var pinned = {};
var expandedId = null;
var showAll = false;

function $(id) {
  return document.getElementById(id);
}

function setStatus(msg) {
  $("page-status").textContent = msg;
}

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtInt(n) {
  return Number(n).toLocaleString("en-US");
}

function trimZeros(text) {
  if (text.indexOf(".") === -1) return text;
  return text.replace(/0+$/, "").replace(/\.$/, "");
}

function fmtPrice(raw) {
  return trimZeros((Number(raw) / PRICE_SCALE).toFixed(9));
}

function fmtTokens(raw) {
  return trimZeros((Number(raw) / TOKEN_UNIT).toFixed(TOKEN_DECIMALS));
}

function fmtUsd(n) {
  if (n >= 1000) return "$" + Math.round(n).toLocaleString("en-US");
  if (n >= 1) return "$" + n.toFixed(2);
  return "$" + n.toFixed(4);
}

function fmtPct(n) {
  return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
}

function shortAddr(addr) {
  if (!addr || addr.length <= 12) return addr || "";
  return addr.slice(0, 6) + "..." + addr.slice(-4);
}

// Market cap in WUGNOT: price per whole token times whole tokens sold.
function marketCap(token, price) {
  return (price * token.sold) / PRICE_SCALE;
}

function fmtMcap(token, price) {
  var cap = marketCap(token, price);
  if (cap >= 1000000) return (cap / 1000000).toFixed(2) + "M WUGNOT";
  if (cap >= 1000) return (cap / 1000).toFixed(1) + "K WUGNOT";
  return fmtInt(Math.round(cap)) + " WUGNOT";
}

function progressOf(token) {
  return Math.min(100, (token.reserve / GRADUATION_AT) * 100);
}

function toHex(text) {
  var hex = "";
  for (var i = 0; i < text.length; i += 1) {
    hex += text.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex;
}

function decodeBase64(value) {
  var bin = atob(value);
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

// One helper for every read call to the realm. It asks the public RPC
// to evaluate one realm expression and returns the raw text answer.
async function rpcQuery(path, expr) {
  var url = RPC_URL + "/abci_query?path=" +
    encodeURIComponent('"' + path + '"') + "&data=0x" + toHex(expr);
  var res = await fetch(url);
  if (!res.ok) {
    throw new Error("RPC answered " + res.status);
  }
  var json = await res.json();
  var response = (json.result && json.result.response) || {};
  var base = response.ResponseBase || response;
  if (base.Error) {
    throw new Error(cleanRealmError(base.Log || "realm call failed"));
  }
  var data = base.Data || base.data;
  if (!data) {
    throw new Error("RPC gave no value");
  }
  return decodeBase64(data);
}

// The RPC error log is a stack trace. Pull out the one human line,
// usually the trace line holding the real message after the dash.
function cleanRealmError(log) {
  var lines = String(log).split("\n");
  for (var i = 0; i < lines.length; i += 1) {
    var line = lines[i].trim();
    if (!line) continue;
    if (line.indexOf("Data:") === 0) continue;
    if (line.indexOf("Msg Traces:") === 0) continue;
    if (line.indexOf("Stack Trace:") === 0) continue;
    var dash = line.lastIndexOf(" - ");
    if (dash !== -1) line = line.slice(dash + 3);
    return line;
  }
  return "realm call failed";
}

function realmExpr(func, args) {
  return REALM_PATH + "." + func + "(" + args.join(", ") + ")";
}

function wugnotExpr(func, args) {
  return WUGNOT_PATH + "." + func + "(" + args.join(", ") + ")";
}

function quoted(value) {
  return '"' + String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

// Pull a plain JS value out of one qeval_json result node. Strings,
// slices and structs carry their value in V. Plain int64 nodes carry
// no V, so numbers are read with gnoInt instead.
function jsonValue(node) {
  if (!node || !node.V) return undefined;
  var v = node.V;
  if (v["@type"] === "/gno.StringValue") return v.value;
  if (v["@type"] === "/gno.SliceValue") {
    var list = (v.Base && v.Base.List) || [];
    var out = [];
    for (var i = 0; i < list.length; i += 1) {
      out.push(jsonValue(list[i]));
    }
    return out;
  }
  if (v["@type"] === "/gno.StructValue") {
    var fields = v.Fields || [];
    var vals = [];
    for (var j = 0; j < fields.length; j += 1) {
      vals.push(jsonValue(fields[j]));
    }
    return vals;
  }
  return v.value;
}

async function gnoJson(expr) {
  var text = await rpcQuery("vm/qeval_json", expr);
  var decoded = JSON.parse(text);
  var results = decoded.results;
  if (!results || results.length === 0) {
    throw new Error("RPC gave no result");
  }
  return jsonValue(results[0]);
}

// Read one int64. The qeval endpoint answers in plain text like
// (37500000 int64), one value per line.
async function gnoInt(expr) {
  var text = await rpcQuery("vm/qeval", expr);
  var match = text.match(/^\((-?\d+) int64\)/);
  if (!match) {
    throw new Error("RPC gave an unexpected number: " + text);
  }
  return Number(match[1]);
}

// CurveState answers three lines: sold, reserve, graduated.
async function gnoCurve(tokenId) {
  var text = await rpcQuery("vm/qeval", realmExpr("CurveState", [quoted(tokenId)]));
  var lines = text.split("\n");
  var sold = null;
  var reserve = null;
  var graduated = false;
  for (var i = 0; i < lines.length; i += 1) {
    var num = lines[i].match(/^\((-?\d+) int64\)$/);
    if (num) {
      if (sold === null) sold = Number(num[1]);
      else if (reserve === null) reserve = Number(num[1]);
      continue;
    }
    if (lines[i] === "(true bool)") graduated = true;
  }
  if (sold === null || reserve === null) {
    throw new Error("RPC gave an unexpected curve: " + text);
  }
  return { sold: sold, reserve: reserve, graduated: graduated };
}

// GNOT balance of the connected account, in ugnot. The bank balances
// query answers with a quoted coin string like "42490857ugnot", one
// entry per denom, comma separated. No ugnot entry means zero.
async function gnoBankBalance() {
  var text = await rpcQuery("bank/balances/" + accountAddress, "");
  var raw = JSON.parse(text);
  if (!raw) return 0;
  var coins = String(raw).split(",");
  for (var i = 0; i < coins.length; i += 1) {
    var coin = coins[i].trim();
    if (coin.slice(-5) === "ugnot") return parseInt(coin.slice(0, -5), 10);
  }
  return 0;
}

// Token balance of one account. The realm keeps balances in its own
// ledger and exposes no balance read, but every token is registered
// in the grc20 registry under realm path plus symbol, and the token
// object itself answers BalanceOf. Verified live on SHINE.
async function gnoTokenBalance(token, owner) {
  var key = REALM_PATH + "." + token.symbol;
  var expr = 'gno.land/r/nt/grc20reg/v0.MustGet(' + quoted(key) + ').BalanceOf(address(' + quoted(owner) + '))';
  return gnoInt(expr);
}

// Every write goes through this one function: one /vm.m_call message
// to Adena, which prompts the user to sign and broadcasts it.
// Args go in as plain strings, no quotes. Quoting them makes the realm
// look for an id with quote marks in it, which does not exist.
// (Reads are different: qeval expressions need quoted strings.)
async function sendTx(pkgPath, funcName, args, send, label) {
  if (!accountAddress) {
    setStatus("Connect your wallet first, then try again.");
    return false;
  }
  if (!window.adena) {
    $("adena-install").hidden = false;
    setStatus("Adena is not installed, so nothing was sent. Install it, then try again.");
    return false;
  }
  setStatus(label + ": waiting for your signature in Adena.");
  var res = null;
  try {
    res = await window.adena.DoContract({
      messages: [{
        type: "/vm.m_call",
        value: {
          caller: accountAddress,
          send: send || "",
          pkg_path: pkgPath,
          func: funcName,
          args: args
        }
      }]
    });
  } catch (err) {
    setStatus(label + " failed: " + err.message);
    return false;
  }
  if (res && res.code === 0 && res.status === "success") {
    var hash = res.data && res.data.hash ? res.data.hash : "";
    setStatus(label + " sent. Tx hash " + hash + ". Give it a few seconds, then Refresh.");
    setTimeout(function () {
      loadTokens();
      refreshWallet();
    }, 3000);
    return true;
  }
  var detail = res && res.message ? res.message : "Adena answered without success.";
  setStatus(label + " did not send: " + detail);
  return false;
}

async function refreshWallet() {
  if (!accountAddress) return;
  try {
    var balance = await gnoInt(wugnotExpr("BalanceOf", [quoted(accountAddress)]));
    var allowance = await gnoInt(wugnotExpr("Allowance", [quoted(accountAddress), quoted(FACTORY_ADDRESS)]));
    wugnotBalance = balance;
    $("wugnot-balance").textContent = "WUGNOT balance: " + fmtInt(balance) + ".";
    $("wugnot-allowance").textContent = "Approved for the factory: " + fmtInt(allowance) + " WUGNOT.";
    updateMaxLabels();
  } catch (err) {
    $("wugnot-balance").textContent = "Could not read your WUGNOT balance: " + err.message;
  }
  try {
    gnotBalance = await gnoBankBalance();
    updateMaxLabels();
  } catch (err) {
    // Wrap max stays blank, wrapping by hand still works.
  }
}

// Fill every MAX label on the page from the cached balances.
// A label stays blank until its balance is known.
function updateMaxLabels() {
  var buyLabels = document.querySelectorAll("[data-max-wugnot]");
  for (var i = 0; i < buyLabels.length; i += 1) {
    buyLabels[i].textContent = wugnotBalance === null ? "" : "Max: " + fmtInt(wugnotBalance) + " WUGNOT";
  }
  var wrapLabels = document.querySelectorAll("[data-max-gnot]");
  for (var j = 0; j < wrapLabels.length; j += 1) {
    wrapLabels[j].textContent = gnotBalance === null ? "" : "Max: " + fmtInt(gnotBalance) + " ugnot";
  }
  var sellLabels = document.querySelectorAll("[data-max-sell]");
  for (var k = 0; k < sellLabels.length; k += 1) {
    var id = sellLabels[k].getAttribute("data-max-sell");
    var bal = sellBalances[id];
    if (bal === undefined) continue;
    var token = null;
    for (var m = 0; m < tokens.length; m += 1) {
      if (tokens[m].id === id) token = tokens[m];
    }
    sellLabels[k].textContent = "Max: " + fmtTokens(bal) + (token ? " " + token.symbol : "");
  }
}

// Read one token balance for the connected account and refresh its
// MAX label. A failure leaves the label blank, selling by hand
// still works.
async function refreshSellMax(token) {
  if (!accountAddress) return;
  try {
    sellBalances[token.id] = await gnoTokenBalance(token, accountAddress);
    updateMaxLabels();
  } catch (err) {
    // Sell max stays blank for this token.
  }
}

async function connectWallet() {
  if (!window.adena) {
    $("adena-install").hidden = false;
    $("wallet-status").textContent = "Adena not found.";
    setStatus("Adena is not installed. Use the link to install it, then reload this page.");
    return;
  }
  $("adena-install").hidden = true;
  try {
    await window.adena.AddEstablish("Moonshine");
  } catch (err) {
    setStatus("Could not connect to Adena: " + err.message);
    return;
  }
  try {
    var res = await window.adena.GetAccount();
    var data = (res && res.data) || {};
    accountAddress = data.address || "";
    if (!accountAddress) {
      setStatus("Adena connected but gave no address.");
      return;
    }
    $("wallet-status").textContent = "Connected: " + accountAddress;
    $("connect-btn").classList.add("connected");
    $("connect-btn").textContent = shortAddr(accountAddress);
    $("connect-btn").title = "Wallet connected";
    if (data.chainId && data.chainId !== CHAIN_ID) {
      setStatus("Connected as " + accountAddress + ", but Adena is on " + data.chainId + ". Switch Adena to Onyx (onyx-1) before you sign anything.");
    } else {
      setStatus("Connected as " + accountAddress + ".");
    }
    refreshWallet();
    for (var i = 0; i < tokens.length; i += 1) refreshSellMax(tokens[i]);
  } catch (err) {
    setStatus("Connected, but reading the account failed: " + err.message);
  }
}

function tradeRow(token) {
  var wrap = document.createElement("div");
  wrap.className = "trade";
  wrap.innerHTML =
    '<p class="approve-note">Buys use WUGNOT. Approve the factory to spend your WUGNOT first, then buy.</p>' +
    '<div class="row">' +
    '<label>Buy amount, WUGNOT<input type="number" min="1" step="1" inputmode="numeric" placeholder="1000"></label>' +
    '<button type="button" class="max-buy-btn secondary">Max</button>' +
    '<button type="button" class="approve-btn secondary">Approve WUGNOT</button>' +
    '<button type="button" class="buy-btn primary">Buy</button>' +
    '</div>' +
    '<p class="max-line" data-max-wugnot></p>' +
    '<div class="row">' +
    '<label>Sell amount, whole tokens<input type="number" min="0.000001" step="any" inputmode="decimal" placeholder="100"></label>' +
    '<button type="button" class="max-sell-btn secondary">Max</button>' +
    '<button type="button" class="sell-btn primary">Sell</button>' +
    '</div>' +
    '<p class="max-line" data-max-sell="' + esc(token.id) + '"></p>' +
    (token.graduated
      ? ""
      : '<div class="row"><button type="button" class="graduate-btn secondary">Graduate</button></div>');
  var buyInput = wrap.querySelectorAll("input")[0];
  var sellInput = wrap.querySelectorAll("input")[1];

  wrap.querySelector(".max-buy-btn").addEventListener("click", function () {
    if (!accountAddress) {
      setStatus("Connect your wallet first.");
      return;
    }
    if (wugnotBalance === null) {
      setStatus("Your WUGNOT balance is still loading. Try again in a moment.");
      return;
    }
    buyInput.value = String(wugnotBalance);
  });

  wrap.querySelector(".max-sell-btn").addEventListener("click", function () {
    if (!accountAddress) {
      setStatus("Connect your wallet first.");
      return;
    }
    var bal = sellBalances[token.id];
    if (bal === undefined) {
      setStatus("Your token balance is still loading. Try again in a moment.");
      refreshSellMax(token);
      return;
    }
    sellInput.value = fmtTokens(bal);
  });

  wrap.querySelector(".approve-btn").addEventListener("click", function () {
    var amount = parseInt(buyInput.value, 10);
    if (!amount || amount <= 0) {
      setStatus("Type a buy amount first, that is the amount to approve.");
      return;
    }
    sendTx(WUGNOT_PATH, "Approve", [FACTORY_ADDRESS, String(amount)], "", "Approve");
  });

  wrap.querySelector(".buy-btn").addEventListener("click", function () {
    var amount = parseInt(buyInput.value, 10);
    if (!amount || amount <= 0) {
      setStatus("Type a whole WUGNOT amount to buy with.");
      return;
    }
    if (token.graduated) {
      setStatus("This token graduated, buys are closed.");
      return;
    }
    sendTx(REALM_PATH, "Buy", [token.id, String(amount)], "", "Buy");
  });

  wrap.querySelector(".sell-btn").addEventListener("click", function () {
    var whole = parseFloat(sellInput.value);
    if (!whole || whole <= 0) {
      setStatus("Type how many whole tokens to sell.");
      return;
    }
    if (token.graduated) {
      setStatus("This token graduated, sells are closed.");
      return;
    }
    var baseUnits = Math.round(whole * TOKEN_UNIT);
    sendTx(REALM_PATH, "Sell", [token.id, String(baseUnits)], "", "Sell");
  });

  var gradBtn = wrap.querySelector(".graduate-btn");
  if (gradBtn) {
    gradBtn.addEventListener("click", function () {
      if (token.reserve < GRADUATION_AT) {
        setStatus("The curve is not full yet, graduation needs " + fmtInt(GRADUATION_AT) + " WUGNOT collected.");
        return;
      }
      sendTx(REALM_PATH, "Graduate", [token.id], "", "Graduate");
    });
  }
  updateMaxLabels();
  refreshSellMax(token);
  return wrap;
}

// Price on the curve at a sold amount, same math as the realm.
function priceAt(sold) {
  var left = VIRTUAL_TOKENS - sold;
  return (VIRTUAL_WUGNOT * VIRTUAL_TOKENS * PRICE_SCALE) / (left * left);
}

// One small sparkline svg from a list of numbers. A thin line over a
// pale wash, no axes, no dots.
function sparkSvg(values, width, height, stroke, wash) {
  if (!values || values.length < 2) return "";
  var min = Math.min.apply(null, values);
  var max = Math.max.apply(null, values);
  if (max === min) max = min + 1;
  var points = [];
  for (var i = 0; i < values.length; i += 1) {
    var x = (i / (values.length - 1)) * width;
    var y = height - 2 - ((values[i] - min) / (max - min)) * (height - 4);
    points.push(x.toFixed(1) + "," + y.toFixed(1));
  }
  var area = "M 0," + height + " L " + points.join(" L ") + " L " + width + "," + height + " Z";
  return '<svg viewBox="0 0 ' + width + ' ' + height + '" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="' + area + '" fill="' + wash + '" />' +
    '<polyline points="' + points.join(" ") + '" fill="none" stroke="' + stroke + '" stroke-width="1.8" /></svg>';
}

// One small candlestick chart from CoinGecko OHLC rows. Each row is
// [time, open, high, low, close]. A candle is green when it closed
// up, red when it closed down. Plain SVG, no library.
function candleSvg(ohlc, width, height) {
  if (!ohlc || ohlc.length < 2) return "";
  var lo = Infinity;
  var hi = -Infinity;
  for (var i = 0; i < ohlc.length; i += 1) {
    if (ohlc[i][3] < lo) lo = ohlc[i][3];
    if (ohlc[i][2] > hi) hi = ohlc[i][2];
  }
  if (!(hi > lo)) hi = lo + 1;
  function y(price) {
    return height - 2 - ((price - lo) / (hi - lo)) * (height - 4);
  }
  var slot = width / ohlc.length;
  var bodyW = Math.max(1.5, slot * 0.6);
  var parts = [];
  for (var j = 0; j < ohlc.length; j += 1) {
    var c = ohlc[j];
    var open = c[1];
    var high = c[2];
    var low = c[3];
    var close = c[4];
    var color = close >= open ? "#00994d" : "#e5484d";
    var cx = ((j + 0.5) * slot).toFixed(1);
    var top = Math.min(y(open), y(close));
    var bottom = Math.max(y(open), y(close));
    if (bottom - top < 1) bottom = top + 1;
    parts.push('<line x1="' + cx + '" y1="' + y(high).toFixed(1) + '" x2="' + cx + '" y2="' + y(low).toFixed(1) + '" stroke="' + color + '" stroke-width="1" />');
    parts.push('<rect x="' + (Number(cx) - bodyW / 2).toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + bodyW.toFixed(1) + '" height="' + (bottom - top).toFixed(1) + '" fill="' + color + '" />');
  }
  return '<svg viewBox="0 0 ' + width + ' ' + height + '" xmlns="http://www.w3.org/2000/svg">' + parts.join("") + "</svg>";
}

// Sparkline for a token: its own bonding curve sampled from zero to
// where it sits now. The curve only rises, so the line is black on
// a pale yellow wash.
function curveSpark(token) {
  var values = [];
  var steps = 40;
  for (var i = 0; i <= steps; i += 1) {
    values.push(priceAt((token.sold * i) / steps));
  }
  return sparkSvg(values, 120, 36, "#111", "rgba(255, 212, 0, 0.25)");
}

// One inline SVG of the bonding curve for a token: price against
// tokens sold, from zero to a little past where the token is now.
// A dashed line marks where graduation is reached, a dot marks
// where the token sits today. Plain SVG, no library.
function curveChart(token) {
  var width = 560;
  var height = 220;
  var padLeft = 8;
  var padRight = 8;
  var padTop = 16;
  var padBottom = 26;
  var plotW = width - padLeft - padRight;
  var plotH = height - padTop - padBottom;
  var xMax = Math.max(token.sold * 1.15, SOLD_AT_GRADUATION * 1.6);
  var yMin = priceAt(0) * 0.98;
  var yMax = priceAt(xMax) * 1.03;
  function px(sold) {
    return padLeft + (sold / xMax) * plotW;
  }
  function py(price) {
    return padTop + (1 - (price - yMin) / (yMax - yMin)) * plotH;
  }
  var line = "";
  var area = "M " + px(0).toFixed(1) + "," + py(yMin).toFixed(1);
  var steps = 80;
  for (var i = 0; i <= steps; i += 1) {
    var s = (xMax * i) / steps;
    var x = px(s).toFixed(1);
    var yy = py(priceAt(s)).toFixed(1);
    line += x + "," + yy + " ";
    area += " L " + x + "," + yy;
  }
  area += " L " + px(xMax).toFixed(1) + "," + py(yMin).toFixed(1) + " Z";
  var gradX = px(SOLD_AT_GRADUATION).toFixed(1);
  var nowX = px(token.sold).toFixed(1);
  var nowY = py(priceAt(token.sold)).toFixed(1);
  var svg =
    '<svg viewBox="0 0 560 220" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="' + area + '" fill="#ffd400" fill-opacity="0.45" />' +
    '<polyline points="' + line.trim() + '" fill="none" stroke="#111" stroke-width="2.5" />' +
    '<line x1="' + gradX + '" y1="' + padTop + '" x2="' + gradX + '" y2="' + (padTop + plotH) + '" stroke="#111" stroke-width="1.5" stroke-dasharray="5 4" />' +
    '<text x="' + (Number(gradX) + 5) + '" y="' + (padTop + 12) + '" font-size="11" fill="#111">graduation</text>' +
    '<circle cx="' + nowX + '" cy="' + nowY + '" r="5.5" fill="#ffd400" stroke="#111" stroke-width="2" />' +
    '<text x="' + (Number(nowX) + 9) + '" y="' + (Number(nowY) - 8) + '" font-size="11" fill="#111">now</text>' +
    '<text x="' + padLeft + '" y="12" font-size="11" fill="#555">' + esc(fmtPrice(yMax)) + ' WUGNOT</text>' +
    '<text x="' + padLeft + '" y="' + (height - 8) + '" font-size="11" fill="#555">0 sold</text>' +
    '<text x="' + (width - padRight) + '" y="' + (height - 8) + '" font-size="11" fill="#555" text-anchor="end">' + esc(fmtTokens(xMax)) + ' sold</text>' +
    "</svg>";
  return '<div class="chart">' + svg +
    '<p class="chart-note">Bonding curve, price against tokens sold. This is the curve itself, not past trades.</p></div>';
}

// Live market prices from CoinGecko. One call for prices and 24h
// change, one OHLC call per coin for its 24h candles. A coin whose
// OHLC call fails falls back to the old line sparkline from the
// price history. Any single failure only drops that piece, never
// the page.
async function lineSpark(coinId, change) {
  try {
    var r = await fetch(COINGECKO + "/coins/" + coinId + "/market_chart?vs_currency=usd&days=1");
    if (!r.ok) return "";
    var data = await r.json();
    if (!data.prices) return "";
    var vals = data.prices.map(function (p) { return p[1]; });
    var step = Math.max(1, Math.floor(vals.length / 48));
    var sampled = [];
    for (var k = 0; k < vals.length; k += step) sampled.push(vals[k]);
    var color = change >= 0 ? "#00994d" : "#e5484d";
    return sparkSvg(sampled, 220, 44, color, "rgba(0, 0, 0, 0)");
  } catch (err) {
    return "";
  }
}

async function loadMarkets() {
  var strip = $("market-strip");
  try {
    var res = await fetch(COINGECKO + "/coins/markets?ids=bitcoin,ethereum,solana,gno-land&vs_currency=usd&sparkline=false");
    if (!res.ok) throw new Error("CoinGecko answered " + res.status);
    var coins = await res.json();
    var byId = {};
    for (var i = 0; i < coins.length; i += 1) byId[coins[i].id] = coins[i];
    var candles = await Promise.allSettled(MARKET_COINS.map(function (c) {
      return fetch(COINGECKO + "/coins/" + c.id + "/ohlc?vs_currency=usd&days=1").then(function (r) {
        if (!r.ok) throw new Error("ohlc failed");
        return r.json();
      });
    }));
    var html = "";
    for (var j = 0; j < MARKET_COINS.length; j += 1) {
      var coin = MARKET_COINS[j];
      var data = byId[coin.id];
      if (!data) continue;
      var change = data.price_change_percentage_24h;
      var spark = "";
      var ohlc = candles[j];
      if (ohlc.status === "fulfilled" && ohlc.value && ohlc.value.length >= 2) {
        spark = candleSvg(ohlc.value, 220, 44);
      }
      if (!spark) spark = await lineSpark(coin.id, change);
      html += '<div class="market-card">' +
        '<div class="market-top"><span class="market-name">' + esc(coin.name) + '</span><span class="market-sym">' + esc(coin.symbol) + '</span></div>' +
        '<div class="market-price">' + esc(fmtUsd(data.current_price)) + '</div>' +
        '<div class="market-pct ' + (change >= 0 ? "up" : "down") + '">' + esc(fmtPct(change)) + ' (24h)</div>' +
        '<div class="market-spark">' + spark + '</div></div>';
    }
    if (!html) throw new Error("no coins returned");
    strip.innerHTML = html;
    var now = new Date();
    $("market-updated").textContent = "Updated " +
      now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) + ".";
  } catch (err) {
    strip.innerHTML = '<p class="muted">Live prices unavailable right now. The token list below still works.</p>';
  }
}

function badgeHtml(token) {
  return token.graduated
    ? '<span class="badge graduated" data-field="badge">graduated</span>'
    : '<span class="badge" data-field="badge">live</span>';
}

function tokenImage(token) {
  return token.image ? token.image : "shine-logo.webp";
}

// The expanded detail under a row or card: stats, graduation
// progress, the full bonding curve chart, then the trade box.
function detailEl(token) {
  var detail = document.createElement("div");
  detail.className = "tdetail";
  var progress = progressOf(token);
  detail.innerHTML =
    '<div class="stats">' +
    '<div class="stat"><span class="label">Price</span><span class="value" data-field="price">' + esc(fmtPrice(token.price)) + ' WUGNOT</span></div>' +
    '<div class="stat"><span class="label">Sold</span><span class="value" data-field="sold">' + esc(fmtTokens(token.sold)) + '</span></div>' +
    '<div class="stat"><span class="label">Reserve</span><span class="value" data-field="reserve">' + esc(fmtInt(token.reserve)) + ' WUGNOT</span></div>' +
    '</div>' +
    '<div class="progress"><div class="progress-fill" data-field="progress-fill" style="width: ' + progress.toFixed(1) + '%"></div></div>' +
    '<p class="progress-text" data-field="progress-text">Graduation: ' + esc(fmtInt(token.reserve)) + ' of ' +
    esc(fmtInt(GRADUATION_AT)) + ' WUGNOT (' + progress.toFixed(1) + '%)</p>' +
    '<div data-field="curve">' + curveChart(token) + '</div>' +
    (token.description ? '<p class="token-desc">' + esc(token.description) + '</p>' : "") +
    '<p class="creator-line">Creator: ' + esc(token.creator) + '</p>';
  detail.appendChild(tradeRow(token));
  return detail;
}

function closeAllDetails() {
  var details = document.querySelectorAll(".tdetail");
  for (var i = 0; i < details.length; i += 1) details[i].hidden = true;
}

function tokenRowEl(token) {
  var row = document.createElement("div");
  row.className = "trow";
  row.setAttribute("data-token", token.id);
  row.innerHTML =
    '<button type="button" class="trow-main">' +
    '<img class="timg" src="' + esc(tokenImage(token)) + '" alt="">' +
    '<span><span class="tname">' + esc(token.name) + '<span class="ticker">' + esc(token.symbol) + '</span></span>' +
    '<span class="tsub">' + esc(shortAddr(token.creator)) + ' ' + badgeHtml(token) + '</span></span>' +
    '</button>' +
    '<span class="tcol pair">WUGNOT</span>' +
    '<span class="tcol graph" data-field="spark">' + curveSpark(token) + '</span>' +
    '<span class="mcap" data-field="mcap">' + esc(fmtMcap(token, token.price)) + '</span>' +
    '<button type="button" class="pin-btn' + (pinned[token.id] ? " pinned" : "") + '" title="Pin to top">' + PIN_SVG + '</button>';
  var detail = detailEl(token);
  detail.hidden = expandedId !== token.id;
  row.appendChild(detail);
  row.querySelector(".trow-main").addEventListener("click", function () {
    var open = detail.hidden;
    closeAllDetails();
    if (open) {
      detail.hidden = false;
      expandedId = token.id;
    } else {
      expandedId = null;
    }
  });
  row.querySelector(".pin-btn").addEventListener("click", function () {
    if (pinned[token.id]) delete pinned[token.id];
    else pinned[token.id] = true;
    renderTokens();
  });
  return row;
}

function gridCard(token) {
  var card = document.createElement("article");
  card.className = "gcard";
  card.setAttribute("data-token", token.id);
  card.innerHTML =
    '<div class="gcard-top">' +
    '<img class="timg" src="' + esc(tokenImage(token)) + '" alt="">' +
    '<div><div class="tname">' + esc(token.name) + '<span class="ticker">' + esc(token.symbol) + '</span></div>' +
    '<div class="tsub">' + esc(shortAddr(token.creator)) + ' ' + badgeHtml(token) + '</div></div>' +
    '<button type="button" class="pin-btn' + (pinned[token.id] ? " pinned" : "") + '" title="Pin to top">' + PIN_SVG + '</button></div>' +
    '<div class="gpair">Pair: WUGNOT</div>' +
    '<div class="gspark" data-field="spark">' + curveSpark(token) + '</div>' +
    '<div class="gmcap"><span class="label">Market cap</span><span class="value" data-field="mcap">' + esc(fmtMcap(token, token.price)) + '</span></div>' +
    '<div class="gstatus" data-field="status">' + (token.graduated ? "Graduated" : "Live") + '</div>';
  var detail = detailEl(token);
  detail.hidden = expandedId !== token.id;
  card.appendChild(detail);
  card.querySelector(".gcard-top").addEventListener("click", function () {
    var open = detail.hidden;
    closeAllDetails();
    if (open) {
      detail.hidden = false;
      expandedId = token.id;
    } else {
      expandedId = null;
    }
  });
  card.querySelector(".pin-btn").addEventListener("click", function (event) {
    event.stopPropagation();
    if (pinned[token.id]) delete pinned[token.id];
    else pinned[token.id] = true;
    renderTokens();
  });
  return card;
}

// Tabs are real local sorts and filters over the loaded tokens.
// Market cap and volume sort by real numbers, New reverses creation
// order, Active and Live keep ungraduated tokens only, Near
// graduation sorts by graduation progress. Pinned tokens stay first.
function visibleTokens() {
  var list = tokens.slice();
  if (activeTab === "active" || activeTab === "live") {
    list = list.filter(function (t) { return !t.graduated; });
  }
  if (activeTab === "mcap" || activeTab === "live") {
    list.sort(function (a, b) { return marketCap(b, b.price) - marketCap(a, a.price); });
  } else if (activeTab === "volume" || activeTab === "active") {
    list.sort(function (a, b) { return b.reserve - a.reserve; });
  } else if (activeTab === "new") {
    list.reverse();
  } else if (activeTab === "near") {
    list.sort(function (a, b) { return progressOf(b) - progressOf(a); });
  }
  list.sort(function (a, b) { return (pinned[b.id] ? 1 : 0) - (pinned[a.id] ? 1 : 0); });
  return list;
}

function renderTrending() {
  var track = $("trending-track");
  var top = tokens.slice().sort(function (a, b) {
    return marketCap(b, b.price) - marketCap(a, a.price);
  }).slice(0, 6);
  if (top.length === 0) {
    track.innerHTML = '<p class="muted">No tokens yet. Launch the first one.</p>';
    return;
  }
  track.innerHTML = "";
  for (var i = 0; i < top.length; i += 1) {
    (function (token, rank) {
      var card = document.createElement("button");
      card.type = "button";
      card.className = "trend-card";
      card.setAttribute("data-token", token.id);
      card.innerHTML =
        '<img class="trend-art" src="' + esc(tokenImage(token)) + '" alt="">' +
        '<div class="trend-rank"><span class="rank">#' + rank + '</span>' + esc(token.name) + '</div>' +
        '<div class="trend-mcap"><span>Market cap</span><span data-field="mcap">' + esc(fmtMcap(token, token.price)) + '</span></div>';
      card.addEventListener("click", function () {
        showToken(token.id);
      });
      track.appendChild(card);
    })(top[i], i + 1);
  }
}

function renderTokens() {
  renderTrending();
  var list = $("token-list");
  var shown = visibleTokens();
  $("token-count").textContent = shown.length + (shown.length === 1 ? " token" : " tokens");
  if (shown.length === 0) {
    list.innerHTML = '<p class="muted">No tokens match this filter.</p>';
    $("show-more-btn").hidden = true;
    return;
  }
  var slice = showAll ? shown : shown.slice(0, LIST_LIMIT);
  list.innerHTML = "";
  list.className = viewMode === "grid" ? "token-grid" : "token-list";
  $("list-head").style.display = viewMode === "grid" ? "none" : "";
  for (var i = 0; i < slice.length; i += 1) {
    list.appendChild(viewMode === "grid" ? gridCard(slice[i]) : tokenRowEl(slice[i]));
  }
  $("show-more-btn").hidden = showAll || shown.length <= LIST_LIMIT;
}

// Jump from a trending card to the token row and open its detail.
// The Market cap tab always shows every token, so switch to it first.
function showToken(id) {
  activeTab = "mcap";
  var tabBtns = document.querySelectorAll(".tab");
  for (var i = 0; i < tabBtns.length; i += 1) {
    tabBtns[i].classList.toggle("active", tabBtns[i].getAttribute("data-tab") === "mcap");
  }
  expandedId = id;
  renderTokens();
  var roots = document.querySelectorAll('[data-token]');
  for (var j = 0; j < roots.length; j += 1) {
    if (roots[j].getAttribute("data-token") === id && roots[j].classList.contains("trow")) {
      roots[j].scrollIntoView({ block: "nearest" });
    }
  }
}

function setField(root, field, text) {
  var el = root.querySelector('[data-field="' + field + '"]');
  if (el) el.textContent = text;
}

// Update every number in place from fresh chain data, without
// rebuilding the list, so anything typed into a trade box stays put.
function updateTokenNumbers() {
  var roots = document.querySelectorAll("[data-token]");
  for (var i = 0; i < tokens.length; i += 1) {
    var token = tokens[i];
    for (var j = 0; j < roots.length; j += 1) {
      if (roots[j].getAttribute("data-token") !== token.id) continue;
      var root = roots[j];
      setField(root, "mcap", fmtMcap(token, token.price));
      setField(root, "price", fmtPrice(token.price) + " WUGNOT");
      setField(root, "sold", fmtTokens(token.sold));
      setField(root, "reserve", fmtInt(token.reserve) + " WUGNOT");
      setField(root, "progress-text", "Graduation: " + fmtInt(token.reserve) + " of " +
        fmtInt(GRADUATION_AT) + " WUGNOT (" + progressOf(token).toFixed(1) + "%)");
      setField(root, "status", token.graduated ? "Graduated" : "Live");
      var fill = root.querySelector('[data-field="progress-fill"]');
      if (fill) fill.style.width = progressOf(token).toFixed(1) + "%";
      var badge = root.querySelector('[data-field="badge"]');
      if (badge) {
        badge.textContent = token.graduated ? "graduated" : "live";
        badge.classList.toggle("graduated", token.graduated);
      }
      var spark = root.querySelector('[data-field="spark"]');
      if (spark) spark.innerHTML = curveSpark(token);
      var curve = root.querySelector('[data-field="curve"]');
      if (curve) curve.innerHTML = curveChart(token);
    }
  }
}

async function fetchTokens() {
  var ids = await gnoJson(realmExpr("ListTokens", []));
  var out = [];
  if (!ids) return out;
  for (var i = 0; i < ids.length; i += 1) {
    var id = ids[i];
    var fields = await gnoJson(realmExpr("GetToken", [quoted(id)]));
    var curve = await gnoCurve(id);
    var price = await gnoInt(realmExpr("Price", [quoted(id)]));
    out.push({
      id: fields[0],
      name: fields[1],
      symbol: fields[2],
      description: fields[3],
      image: fields[4],
      creator: fields[5],
      sold: curve.sold,
      reserve: curve.reserve,
      graduated: curve.graduated,
      price: price
    });
  }
  return out;
}

async function loadTokens() {
  var list = $("token-list");
  list.innerHTML = '<p class="muted">Loading tokens.</p>';
  $("token-count").textContent = "";
  setStatus("");
  try {
    tokens = await fetchTokens();
    if (tokens.length === 0) {
      list.innerHTML = '<p class="muted">No tokens yet. Launch the first one.</p>';
      $("token-count").textContent = "0 tokens";
      renderTrending();
      return;
    }
    renderTokens();
  } catch (err) {
    list.innerHTML = '<p class="muted">Could not load tokens. Check the RPC and try Refresh.</p>';
    setStatus("Load failed: " + err.message);
  }
}

// The 60 second live refresh. If the token set is unchanged, numbers
// update in place. If a token appeared or vanished, rebuild the list.
async function refreshTokensLive() {
  try {
    var fresh = await fetchTokens();
    var same = fresh.length === tokens.length;
    if (same) {
      for (var i = 0; i < fresh.length; i += 1) {
        if (fresh[i].id !== tokens[i].id) same = false;
      }
    }
    tokens = fresh;
    if (same) updateTokenNumbers();
    else renderTokens();
  } catch (err) {
    // Keep the last good numbers, try again next minute.
  }
}

$("connect-btn").addEventListener("click", connectWallet);
$("refresh-btn").addEventListener("click", loadTokens);

$("hero-launch-btn").addEventListener("click", function () {
  $("launch-section").scrollIntoView({ behavior: "smooth" });
});
$("side-create").addEventListener("click", function () {
  $("launch-section").scrollIntoView({ behavior: "smooth" });
});
$("side-home").addEventListener("click", function () {
  window.scrollTo({ top: 0, behavior: "smooth" });
});
$("side-launches").addEventListener("click", function () {
  window.scrollTo({ top: 0, behavior: "smooth" });
});
$("trending-prev").addEventListener("click", function () {
  $("trending-track").scrollBy({ left: -440, behavior: "smooth" });
});
$("trending-next").addEventListener("click", function () {
  $("trending-track").scrollBy({ left: 440, behavior: "smooth" });
});
$("show-more-btn").addEventListener("click", function () {
  showAll = true;
  renderTokens();
});

var tabBtns = document.querySelectorAll(".tab");
for (var ti = 0; ti < tabBtns.length; ti += 1) {
  tabBtns[ti].addEventListener("click", function () {
    activeTab = this.getAttribute("data-tab");
    for (var k = 0; k < tabBtns.length; k += 1) {
      tabBtns[k].classList.toggle("active", tabBtns[k] === this);
    }
    renderTokens();
  });
}

$("pair-select").addEventListener("change", function () {
  // Every token pairs with WUGNOT, so the choice cannot hide a token.
  // The control stays for when more pairs exist.
  renderTokens();
});

$("view-list-btn").addEventListener("click", function () {
  viewMode = "list";
  $("view-list-btn").classList.add("active");
  $("view-grid-btn").classList.remove("active");
  renderTokens();
});
$("view-grid-btn").addEventListener("click", function () {
  viewMode = "grid";
  $("view-grid-btn").classList.add("active");
  $("view-list-btn").classList.remove("active");
  renderTokens();
});

var IMAGE_MAX_BYTES = 10 * 1024 * 1024;
var IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

// Show a small preview of the picked file right away. The preview
// is a local data URL, it is not sent anywhere.
function showImagePreview(file) {
  var reader = new FileReader();
  reader.onload = function () {
    var img = $("launch-image-preview");
    img.src = reader.result;
    img.hidden = false;
  };
  reader.readAsDataURL(file);
}

// Catbox answers the file URL as plain text.
async function uploadToCatbox(file) {
  var form = new FormData();
  form.append("reqtype", "fileupload");
  form.append("fileToUpload", file);
  var res = await fetch("https://catbox.moe/user/api.php", { method: "POST", body: form });
  if (!res.ok) throw new Error("catbox answered " + res.status);
  var url = (await res.text()).trim();
  if (url.indexOf("http") !== 0) throw new Error("catbox gave an unexpected answer");
  return url;
}

// Tmpfiles answers JSON with the file URL under data.url.
async function uploadToTmpfiles(file) {
  var form = new FormData();
  form.append("file", file);
  var res = await fetch("https://tmpfiles.org/api/v1/upload", { method: "POST", body: form });
  if (!res.ok) throw new Error("tmpfiles answered " + res.status);
  var data = await res.json();
  if (!data || !data.data || !data.data.url) throw new Error("tmpfiles gave an unexpected answer");
  return data.data.url;
}

// Upload the picked image and put the hosted URL into the Image URL
// field, exactly as if the user had pasted it by hand. Catbox first.
// 0x0.st was the planned fallback, but it answers 503 with uploads
// disabled, so tmpfiles is the fallback instead. Tmpfiles only keeps
// a file about an hour, so the status says so when the fallback is
// the one that worked. Either failure leaves the manual URL field
// usable, and launching without an image still works.
async function uploadImage(file) {
  if (!file.type || IMAGE_TYPES.indexOf(file.type) === -1) {
    setStatus("That file is not a png, jpg, webp, or gif image. Pick one of those, or paste an image URL instead.");
    return;
  }
  if (file.size > IMAGE_MAX_BYTES) {
    setStatus("That image is over 10 MB. Pick a smaller one, or paste an image URL instead.");
    return;
  }
  showImagePreview(file);
  var submitBtn = document.querySelector("#launch-form button[type=submit]");
  setStatus("Uploading image...");
  $("launch-image-status").textContent = "Uploading...";
  if (submitBtn) submitBtn.disabled = true;
  try {
    var url = await uploadToCatbox(file);
    $("launch-image").value = url;
    $("launch-image-status").textContent = "Uploaded.";
    setStatus("Image uploaded.");
  } catch (err) {
    try {
      var fallbackUrl = await uploadToTmpfiles(file);
      $("launch-image").value = fallbackUrl;
      $("launch-image-status").textContent = "Uploaded, link lasts about an hour.";
      setStatus("Image uploaded, but the fallback host only keeps it about an hour. Paste a permanent image URL instead if you can.");
    } catch (err2) {
      $("launch-image-status").textContent = "Upload failed.";
      setStatus("Image upload failed. Paste an image URL instead, or try again.");
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

$("launch-image-file").addEventListener("change", function () {
  var file = this.files && this.files[0];
  if (file) uploadImage(file);
});

$("launch-form").addEventListener("submit", function (event) {
  event.preventDefault();
  var name = $("launch-name").value.trim();
  var symbol = $("launch-symbol").value.trim();
  var description = $("launch-description").value.trim();
  var image = $("launch-image").value.trim();
  if (!name || !symbol) {
    setStatus("Name and symbol are both needed.");
    return;
  }
  sendTx(REALM_PATH, "Create",
    [name, symbol, description, image],
    "", "Launch");
});

$("wrap-form").addEventListener("submit", function (event) {
  event.preventDefault();
  var amount = parseInt($("wrap-amount").value, 10);
  if (!amount || amount < WRAP_MIN) {
    setStatus("Wrap at least " + WRAP_MIN + " ugnot.");
    return;
  }
  sendTx(WUGNOT_PATH, "Deposit", [], amount + "ugnot", "Wrap");
});

$("wrap-max-btn").addEventListener("click", function () {
  if (!accountAddress) {
    setStatus("Connect your wallet first.");
    return;
  }
  if (gnotBalance === null) {
    setStatus("Your GNOT balance is still loading. Try again in a moment.");
    return;
  }
  $("wrap-amount").value = String(gnotBalance);
});

$("wrap-approve-btn").addEventListener("click", function () {
  var amount = parseInt($("wrap-amount").value, 10);
  if (!amount || amount <= 0) {
    setStatus("Type an amount first, that is the amount to approve.");
    return;
  }
  sendTx(WUGNOT_PATH, "Approve", [FACTORY_ADDRESS, String(amount)], "", "Approve");
});

if (!window.adena) {
  $("adena-install").hidden = false;
}

loadTokens();
loadMarkets();
setInterval(loadMarkets, REFRESH_MS);
setInterval(refreshTokensLive, REFRESH_MS);
setInterval(refreshWallet, REFRESH_MS);
