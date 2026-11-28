/*
Moonshine frontend. Plain static page, no framework.
Status, read this first:
1. The realm is not deployed yet. If the deploy path changes, edit
   REALM_PATH below. It is the only place the path lives.
2. Reads use the public RPC qeval_json endpoint. The transport was
   checked live against the Onyx testnet on 2026-11-28: a BalanceOf
   call on the wugnot realm returned 1024, and a call to the
   moonshine path correctly answered package not found, since the
   realm is not deployed yet. ListTokens, GetToken and Price against
   moonshine itself still need a check after deploy.
3. Writes are a placeholder on purpose. Two web searches found no
   Adena DoContract reference to verify the call shape against, so
   sendTx logs the intended call and tells the user nothing was sent.
   Do not treat Buy, Sell, Create, Approve or Graduate as working
   until the DoContract shape is confirmed in a browser with Adena
   installed.
4. Approve also needs FACTORY_ADDRESS, the deployed realm address,
   which is only known after deploy.
*/

var REALM_PATH = "gno.land/r/moonshine/launcher";
var WUGNOT_PATH = "gno.land/r/gnoland/wugnot";
var CHAIN_ID = "onyx-1";
var RPC_URL = "https://rpc.latest.testnets.gno.land:443";
var FACTORY_ADDRESS = "";
var GRADUATION_AT = 85000;
var PRICE_SCALE = 1000000000;
var TOKEN_DECIMALS = 6;
var TOKEN_UNIT = 1000000;

var adenaFound = false;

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

function pick(obj, upper, lower) {
  if (obj[upper] !== undefined) return obj[upper];
  return obj[lower];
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
// to evaluate one realm expression and returns the parsed JSON value.
// The RPC answers result.response.ResponseBase, with Data holding a
// base64 JSON object shaped like {"results":[{"T":{"value": ...}}]}.
async function gnoCall(expr) {
  var url = RPC_URL + "/abci_query?path=" +
    encodeURIComponent('"vm/qeval_json"') + "&data=0x" + toHex(expr);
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
  var data = base.Data || base.data || response.value;
  if (!data) {
    throw new Error("RPC gave no value");
  }
  var decoded = JSON.parse(decodeBase64(data));
  var results = decoded.results;
  if (!results || results.length === 0 || !results[0].T) {
    throw new Error("RPC gave no result");
  }
  var value = results[0].T.value;
  if (value === undefined) value = results[0].T.Value;
  if (typeof value === "string") {
    var trimmed = value.trim();
    if (trimmed.charAt(0) === "{" || trimmed.charAt(0) === "[") {
      return JSON.parse(trimmed);
    }
    if (/^-?\d+$/.test(trimmed)) {
      return Number(trimmed);
    }
    return value;
  }
  return value;
}

// The RPC error log is a stack trace. Pull out the one human line,
// usually the trace line holding the real message after the dash.
function cleanRealmError(log) {
  var lines = String(log).split("\n");
  for (var i = 0; i < lines.length; i += 1) {
    var line = lines[i].trim();
    if (!line) continue;
    if (line.charAt(0) === "-" && line.charAt(1) === "-") continue;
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

function quoted(value) {
  return '"' + String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

// Writes go through this one function. It is a placeholder, see the
// note at the top of this file. It never sends a transaction.
function sendTx(pkgPath, funcName, args, label) {
  if (!window.adena) {
    $("adena-install").hidden = false;
    setStatus("Adena is not installed, so nothing was sent. Install it, then try again.");
    return;
  }
  if (pkgPath === WUGNOT_PATH && !FACTORY_ADDRESS) {
    setStatus("Approve needs the factory realm address, which is only known after deploy. Nothing was sent.");
    return;
  }
  var call = pkgPath + "." + funcName + "(" + args.join(", ") + ")";
  console.log("Moonshine tx, not sent, placeholder:", call);
  setStatus(label + " is ready but not wired yet. The Adena DoContract call shape is still unverified, so nothing was sent. Intended call: " + call + ".");
}

async function connectWallet() {
  if (!window.adena) {
    $("adena-install").hidden = false;
    $("wallet-status").textContent = "Adena not found.";
    setStatus("Adena is not installed. Use the link to install it, then reload this page.");
    return;
  }
  adenaFound = true;
  $("adena-install").hidden = true;
  $("wallet-status").textContent = "Adena found.";
  try {
    await window.adena.AddChain({ chainId: CHAIN_ID });
    setStatus("Adena found and the Onyx chain request was sent. Signing is still a placeholder, see the note at the top of app.js.");
  } catch (err) {
    setStatus("Adena found, but adding the Onyx chain did not confirm. The chain object shape is unverified. Signing is still a placeholder.");
  }
  $("connect-btn").textContent = "Adena found";
}

function tradeRow(token, graduated) {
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
    (graduated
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
    sendTx(WUGNOT_PATH, "Approve", [FACTORY_ADDRESS, String(amount)], "Approve");
  });

  wrap.querySelector(".buy-btn").addEventListener("click", function () {
    var amount = parseInt(buyInput.value, 10);
    if (!amount || amount <= 0) {
      setStatus("Type a whole WUGNOT amount to buy with.");
      return;
    }
    if (graduated) {
      setStatus("This token graduated, buys are closed.");
      return;
    }
    sendTx(REALM_PATH, "Buy", [quoted(token.id), String(amount)], "Buy");
  });

  wrap.querySelector(".sell-btn").addEventListener("click", function () {
    var whole = parseFloat(sellInput.value);
    if (!whole || whole <= 0) {
      setStatus("Type how many whole tokens to sell.");
      return;
    }
    if (graduated) {
      setStatus("This token graduated, sells are closed.");
      return;
    }
    var baseUnits = Math.round(whole * TOKEN_UNIT);
    sendTx(REALM_PATH, "Sell", [quoted(token.id), String(baseUnits)], "Sell");
  });

  var gradBtn = wrap.querySelector(".graduate-btn");
  if (gradBtn) {
    gradBtn.addEventListener("click", function () {
      if (token.reserve < GRADUATION_AT) {
        setStatus("The curve is not full yet, graduation needs " + fmtInt(GRADUATION_AT) + " WUGNOT collected.");
        return;
      }
      sendTx(REALM_PATH, "Graduate", [quoted(token.id)], "Graduate");
    });
  }
  return wrap;
}

function tokenCard(token, price) {
  var card = document.createElement("article");
  card.className = "token";
  var progress = Math.min(100, (token.reserve / GRADUATION_AT) * 100);
  var badge = token.graduated
    ? '<span class="badge graduated">graduated</span>'
    : '<span class="badge">live</span>';
  var image = token.image
    ? '<img src="' + esc(token.image) + '" alt="">'
    : "";
  card.innerHTML =
    "<h3>" + esc(token.symbol) + badge + "</h3>" +
    "<p>" + esc(token.name) + " &middot; " + esc(token.id) + "</p>" +
    image +
    (token.description ? "<p>" + esc(token.description) + "</p>" : "") +
    '<p class="meta"><span>Price: ' + esc(fmtPrice(price)) + ' WUGNOT</span>' +
    "<span>Sold: " + esc(fmtTokens(token.sold)) + "</span>" +
    "<span>Reserve: " + esc(fmtInt(token.reserve)) + " WUGNOT</span></p>" +
    "<p class=\"meta\">Graduation: " + esc(fmtInt(token.reserve)) + " of " +
    esc(fmtInt(GRADUATION_AT)) + " WUGNOT (" + progress.toFixed(1) + "%)</p>" +
    '<p class="meta">Creator: ' + esc(token.creator) + "</p>";
  card.appendChild(tradeRow(token, token.graduated));
  return card;
}

async function loadTokens() {
  var list = $("token-list");
  var count = $("token-count");
  list.innerHTML = "<p>Loading tokens.</p>";
  count.textContent = "";
  setStatus("");
  try {
    var ids = await gnoCall(realmExpr("ListTokens", []));
    if (!ids || ids.length === 0) {
      list.innerHTML = "<p>No tokens yet. Launch the first one.</p>";
      count.textContent = "0 tokens";
      return;
    }
    list.innerHTML = "";
    count.textContent = ids.length + (ids.length === 1 ? " token" : " tokens");
    for (var i = 0; i < ids.length; i += 1) {
      var id = ids[i];
      var info = await gnoCall(realmExpr("GetToken", [quoted(id)]));
      var price = await gnoCall(realmExpr("Price", [quoted(id)]));
      var token = {
        id: pick(info, "ID", "id"),
        name: pick(info, "Name", "name"),
        symbol: pick(info, "Symbol", "symbol"),
        description: pick(info, "Description", "description"),
        image: pick(info, "Image", "image"),
        creator: pick(info, "Creator", "creator"),
        sold: pick(info, "Sold", "sold"),
        reserve: pick(info, "Reserve", "reserve"),
        graduated: pick(info, "Graduated", "graduated")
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
    [quoted(name), quoted(symbol), quoted(description), quoted(image)],
    "Launch");
});

if (!window.adena) {
  $("adena-install").hidden = false;
}

loadTokens();
