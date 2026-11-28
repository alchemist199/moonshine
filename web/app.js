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
   the curve, not past trades.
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

var accountAddress = "";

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
    $("wugnot-balance").textContent = "WUGNOT balance: " + fmtInt(balance) + ".";
    $("wugnot-allowance").textContent = "Approved for the factory: " + fmtInt(allowance) + " WUGNOT.";
  } catch (err) {
    $("wugnot-balance").textContent = "Could not read your WUGNOT balance: " + err.message;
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
    $("connect-btn").textContent = "Wallet connected";
    if (data.chainId && data.chainId !== CHAIN_ID) {
      setStatus("Connected as " + accountAddress + ", but Adena is on " + data.chainId + ". Switch Adena to Onyx (onyx-1) before you sign anything.");
    } else {
      setStatus("Connected as " + accountAddress + ".");
    }
    refreshWallet();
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
    '<button type="button" class="approve-btn secondary">Approve WUGNOT</button>' +
    '<button type="button" class="buy-btn">Buy</button>' +
    '</div>' +
    '<div class="row">' +
    '<label>Sell amount, whole tokens<input type="number" min="0.000001" step="any" inputmode="decimal" placeholder="100"></label>' +
    '<button type="button" class="sell-btn">Sell</button>' +
    '</div>' +
    (token.graduated
      ? ""
      : '<div class="row"><button type="button" class="graduate-btn secondary">Graduate</button></div>');
  var buyInput = wrap.querySelectorAll("input")[0];
  var sellInput = wrap.querySelectorAll("input")[1];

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
  return wrap;
}

// Price on the curve at a sold amount, same math as the realm.
function priceAt(sold) {
  var left = VIRTUAL_TOKENS - sold;
  return (VIRTUAL_WUGNOT * VIRTUAL_TOKENS * PRICE_SCALE) / (left * left);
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

function tokenCard(token, price) {
  var card = document.createElement("article");
  card.className = "token";
  var progress = Math.min(100, (token.reserve / GRADUATION_AT) * 100);
  var badge = token.graduated
    ? '<span class="badge graduated">graduated</span>'
    : '<span class="badge">live</span>';
  var image = token.image
    ? '<img class="token-logo" src="' + esc(token.image) + '" alt="">'
    : '<img class="token-logo" src="shine-logo.webp" alt="">';
  card.innerHTML =
    '<div class="token-top">' + image +
    "<div><h3>" + esc(token.symbol) + badge + "</h3>" +
    "<p class=\"token-id\">" + esc(token.id) + "</p></div></div>" +
    "<p>" + esc(token.name) + "</p>" +
    (token.description ? "<p class=\"token-desc\">" + esc(token.description) + "</p>" : "") +
    '<div class="stats">' +
    '<div class="stat"><span class="label">Price</span><span class="value">' + esc(fmtPrice(price)) + " WUGNOT</span></div>" +
    '<div class="stat"><span class="label">Sold</span><span class="value">' + esc(fmtTokens(token.sold)) + "</span></div>" +
    '<div class="stat"><span class="label">Reserve</span><span class="value">' + esc(fmtInt(token.reserve)) + " WUGNOT</span></div>" +
    "</div>" +
    '<div class="progress"><div class="progress-fill" style="width: ' + progress.toFixed(1) + '%"></div></div>' +
    "<p class=\"progress-text\">Graduation: " + esc(fmtInt(token.reserve)) + " of " +
    esc(fmtInt(GRADUATION_AT)) + " WUGNOT (" + progress.toFixed(1) + "%)</p>" +
    curveChart(token) +
    '<p class="creator-line">Creator: ' + esc(token.creator) + "</p>";
  card.appendChild(tradeRow(token));
  return card;
}

async function loadTokens() {
  var list = $("token-list");
  var count = $("token-count");
  list.innerHTML = "<p>Loading tokens.</p>";
  count.textContent = "";
  setStatus("");
  try {
    var ids = await gnoJson(realmExpr("ListTokens", []));
    if (!ids || ids.length === 0) {
      list.innerHTML = "<p>No tokens yet. Launch the first one.</p>";
      count.textContent = "0 tokens";
      return;
    }
    list.innerHTML = "";
    count.textContent = ids.length + (ids.length === 1 ? " token" : " tokens");
    for (var i = 0; i < ids.length; i += 1) {
      var id = ids[i];
      var fields = await gnoJson(realmExpr("GetToken", [quoted(id)]));
      var curve = await gnoCurve(id);
      var price = await gnoInt(realmExpr("Price", [quoted(id)]));
      var token = {
        id: fields[0],
        name: fields[1],
        symbol: fields[2],
        description: fields[3],
        image: fields[4],
        creator: fields[5],
        sold: curve.sold,
        reserve: curve.reserve,
        graduated: curve.graduated
      };
      list.appendChild(tokenCard(token, price));
    }
  } catch (err) {
    list.innerHTML = "<p>Could not load tokens. Check the RPC and try Refresh.</p>";
    setStatus("Load failed: " + err.message);
  }
}

$("connect-btn").addEventListener("click", connectWallet);
$("refresh-btn").addEventListener("click", loadTokens);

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
