import crypto from "node:crypto";

export const MCP_PAYMENT_REQUIRED_CODE = -32042;
export const MCP_CREDENTIAL_META_KEY = "org.paymentauth/credential";
export const MCP_RECEIPT_META_KEY = "org.paymentauth/receipt";

export function b64urlEncode(input) {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(JSON.stringify(input), "utf8");
  return buf.toString("base64url");
}

export function b64urlDecodeJson(encoded) {
  if (typeof encoded !== "string" || !encoded.trim()) {
    throw new Error("Expected non-empty base64url string");
  }
  const raw = Buffer.from(encoded.trim(), "base64url").toString("utf8");
  return JSON.parse(raw);
}

export function computeChallengeId({ realm, method, intent, requestB64, expires, secretKey }) {
  const mac = crypto
    .createHmac("sha256", secretKey)
    .update(`${realm}\n${method}\n${intent}\n${requestB64}\n${expires}`)
    .digest("base64url");
  return `ch_${mac.slice(0, 32)}`;
}

export function buildChallenges(actor, options = {}) {
  const realm = options.realm || process.env.MPP_REALM || "apify-mpp-gateway.local";
  const secretKey = options.secretKey || process.env.MPP_SECRET_KEY || "dev-mpp-secret-change-in-production";
  const ttlSeconds = Number(options.ttlSeconds || 300);
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const expires = new Date((nowSec + ttlSeconds) * 1000).toISOString();
  const tempoRecipient = options.tempoRecipient || process.env.MPP_TEMPO_RECIPIENT || "0x000000000000000000000000000000000000dEaD";
  const tempoCurrency = options.tempoCurrency || process.env.MPP_TEMPO_CURRENCY || "0x20c000000000000000000000b9537d11c60E8b50";
  const tempoNetwork = options.tempoNetwork || process.env.MPP_TEMPO_NETWORK || "tempo";
  const stripeNetworkId = options.stripeNetworkId || process.env.MPP_STRIPE_NETWORK_ID || "internal";

  const tempoPayload = {
    amount: actor.mppUsdcAmount,
    currency: tempoCurrency,
    currencySymbol: "USDC",
    decimals: 6,
    network: tempoNetwork,
    recipient: tempoRecipient,
    resource: `/v1/actors/${actor.slug}/run`,
    actor: actor.fullName,
    itemsIncluded: actor.defaultItemsIncluded,
  };
  const tempoReqB64 = b64urlEncode(tempoPayload);
  const tempoChallenge = {
    id: computeChallengeId({
      realm,
      method: "tempo",
      intent: "charge",
      requestB64: tempoReqB64,
      expires,
      secretKey,
    }),
    realm,
    method: "tempo",
    intent: "charge",
    request: tempoReqB64,
    requestDecoded: tempoPayload,
    expires,
  };

  const stripePayload = {
    amount: actor.mppStripeAmount,
    currency: "usd",
    decimals: 2,
    networkId: stripeNetworkId,
    paymentMethodTypes: ["card"],
    resource: `/v1/actors/${actor.slug}/run`,
    actor: actor.fullName,
    itemsIncluded: actor.stripeBatchItemsIncluded,
    description: `${actor.title} (${actor.stripeBatchItemsIncluded} items via Apify)`,
  };
  const stripeReqB64 = b64urlEncode(stripePayload);
  const stripeChallenge = {
    id: computeChallengeId({
      realm,
      method: "stripe",
      intent: "charge",
      requestB64: stripeReqB64,
      expires,
      secretKey,
    }),
    realm,
    method: "stripe",
    intent: "charge",
    request: stripeReqB64,
    requestDecoded: stripePayload,
    expires,
  };

  return [tempoChallenge, stripeChallenge];
}

export function formatSingleChallenge(ch) {
  const parts = [
    `id="${ch.id}"`,
    `realm="${ch.realm}"`,
    `method="${ch.method}"`,
    `intent="${ch.intent}"`,
    `request="${ch.request}"`,
    `expires="${ch.expires}"`,
  ];
  return `Payment ${parts.join(", ")}`;
}

export function formatWwwAuthenticate(challenges) {
  return challenges.map(formatSingleChallenge).join(", ");
}

export function parseWwwAuthenticate(headerValue) {
  if (!headerValue || typeof headerValue !== "string") return [];
  const segments = headerValue.split(/(?:^|,\s*)Payment\s+/).filter(Boolean);
  const out = [];
  for (const seg of segments) {
    const params = {};
    const re = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
    let m;
    while ((m = re.exec(seg)) !== null) {
      params[m[1]] = m[2];
    }
    if (params.id && params.method && params.request) {
      let requestDecoded = null;
      try {
        requestDecoded = b64urlDecodeJson(params.request);
      } catch {
        requestDecoded = null;
      }
      out.push({ ...params, requestDecoded });
    }
  }
  return out;
}

export function encodeAuthorizationHeader(credential) {
  return `Payment ${b64urlEncode(credential)}`;
}

export function parseAuthorizationHeader(headerValue) {
  if (!headerValue || typeof headerValue !== "string") return null;
  const trimmed = headerValue.trim();
  if (!trimmed.toLowerCase().startsWith("payment ")) return null;
  const token = trimmed.slice(8).trim();
  return b64urlDecodeJson(token);
}

export function createReceipt({ challenge, method, reference, amount, currency, settledAt }) {
  return {
    status: "success",
    challengeId: challenge.id,
    method,
    reference,
    amount,
    currency,
    timestamp: settledAt || new Date().toISOString(),
  };
}

export function encodeReceiptHeader(receipt) {
  return b64urlEncode(receipt);
}

export function createTestCredential(challenge, secretKey, payer = "agent:local-test") {
  const payload =
    challenge.method === "stripe"
      ? {
          spt: `spt_test_${crypto.createHmac("sha256", secretKey).update(challenge.id).digest("hex").slice(0, 24)}`,
          payer,
        }
      : {
          txHash: `0x${crypto.createHmac("sha256", secretKey).update(challenge.id).digest("hex")}`,
          payer,
        };
  const proof = crypto
    .createHmac("sha256", secretKey)
    .update(`proof:${challenge.id}:${JSON.stringify(payload)}`)
    .digest("base64url");
  return {
    challenge: {
      id: challenge.id,
      realm: challenge.realm,
      method: challenge.method,
      intent: challenge.intent,
      request: challenge.request,
      expires: challenge.expires,
    },
    source: payer,
    payload: { ...payload, testProof: proof },
  };
}

export class ReplayGuard {
  constructor(maxEntries = 10000) {
    this.seen = new Map();
    this.maxEntries = maxEntries;
  }

  consume(challengeId, expiresMs) {
    const now = Date.now();
    if (this.seen.size >= this.maxEntries) {
      for (const [k, exp] of this.seen.entries()) {
        if (exp <= now) this.seen.delete(k);
      }
    }
    if (this.seen.has(challengeId)) {
      return false;
    }
    this.seen.set(challengeId, expiresMs);
    return true;
  }
}

export async function verifyCredential(credential, options = {}) {
  const secretKey = options.secretKey || process.env.MPP_SECRET_KEY || "dev-mpp-secret-change-in-production";
  const expectedRealm = options.realm || process.env.MPP_REALM || "apify-mpp-gateway.local";
  const expectedResource = options.expectedResource || null;
  const nowMs = options.nowMs ?? Date.now();
  const allowTestProofs = options.allowTestProofs ?? process.env.MPP_ALLOW_TEST_PROOFS === "1";
  const replayGuard = options.replayGuard || null;

  if (!credential || typeof credential !== "object" || !credential.challenge || !credential.payload) {
    return { ok: false, error: "malformed_credential", message: "Credential must include challenge and payload." };
  }

  const ch = credential.challenge;
  if (ch.realm !== expectedRealm) {
    return { ok: false, error: "realm_mismatch", message: `Expected realm ${expectedRealm}.` };
  }
  const expiresMs = Date.parse(ch.expires || "");
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return { ok: false, error: "challenge_expired", message: "Payment challenge has expired." };
  }

  const expectedId = computeChallengeId({
    realm: ch.realm,
    method: ch.method,
    intent: ch.intent,
    requestB64: ch.request,
    expires: ch.expires,
    secretKey,
  });
  const a = Buffer.from(String(ch.id || ""));
  const b = Buffer.from(expectedId);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: "invalid_challenge_binding", message: "Challenge ID does not match bound parameters." };
  }

  let decodedReq;
  try {
    decodedReq = b64urlDecodeJson(ch.request);
  } catch {
    return { ok: false, error: "invalid_request_encoding", message: "Challenge request is not valid base64url JSON." };
  }

  if (expectedResource && decodedReq.resource !== expectedResource) {
    return {
      ok: false,
      error: "resource_mismatch",
      message: `Challenge bound to ${decodedReq.resource}, not ${expectedResource}.`,
    };
  }

  if (replayGuard && !replayGuard.consume(ch.id, expiresMs)) {
    return { ok: false, error: "challenge_replayed", message: "Payment challenge has already been redeemed." };
  }

  const payload = credential.payload;

  // Test-proof rail for offline CI / local development (opt-in via allowTestProofs)
  if (allowTestProofs && typeof payload.testProof === "string") {
    const { testProof, ...rest } = payload;
    const expectedProof = crypto
      .createHmac("sha256", secretKey)
      .update(`proof:${ch.id}:${JSON.stringify(rest)}`)
      .digest("base64url");
    const pa = Buffer.from(testProof);
    const pb = Buffer.from(expectedProof);
    if (pa.length === pb.length && crypto.timingSafeEqual(pa, pb)) {
      const reference = ch.method === "stripe" ? rest.spt : rest.txHash;
      return {
        ok: true,
        mode: "test_proof",
        request: decodedReq,
        receipt: createReceipt({
          challenge: ch,
          method: ch.method,
          reference,
          amount: decodedReq.amount,
          currency: decodedReq.currencySymbol || decodedReq.currency,
        }),
      };
    }
    return { ok: false, error: "invalid_test_proof", message: "Test proof signature mismatch." };
  }

  // Pluggable custom rail verifier (e.g., Stripe PaymentIntent API or Tempo RPC verifier)
  if (typeof options.railVerifier === "function") {
    const verdict = await options.railVerifier({ challenge: ch, request: decodedReq, payload });
    if (!verdict || !verdict.ok) {
      return {
        ok: false,
        error: verdict?.error || "rail_verification_failed",
        message: verdict?.message || "Payment rail verification failed.",
      };
    }
    return {
      ok: true,
      mode: "live_rail",
      request: decodedReq,
      receipt: createReceipt({
        challenge: ch,
        method: ch.method,
        reference: verdict.reference,
        amount: decodedReq.amount,
        currency: decodedReq.currencySymbol || decodedReq.currency,
      }),
    };
  }

  // Live Stripe SPT verification when STRIPE_SECRET_KEY is configured
  if (ch.method === "stripe" && process.env.STRIPE_SECRET_KEY && typeof payload.spt === "string") {
    const amountCents = Math.round(Number(decodedReq.amount) * 100);
    const body = new URLSearchParams({
      amount: String(amountCents),
      currency: String(decodedReq.currency || "usd").toLowerCase(),
      confirm: "true",
      shared_payment_granted_token: payload.spt,
      "metadata[mpp_challenge_id]": ch.id,
      "metadata[apify_actor]": String(decodedReq.actor || ""),
    });
    const res = await fetch("https://api.stripe.com/v1/payment_intents", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": ch.id,
      },
      body,
    });
    const data = await res.json();
    if (!res.ok || data.status !== "succeeded") {
      return {
        ok: false,
        error: "stripe_charge_failed",
        message: data?.error?.message || `Stripe status: ${data?.status || res.status}`,
      };
    }
    return {
      ok: true,
      mode: "stripe_spt",
      request: decodedReq,
      receipt: createReceipt({
        challenge: ch,
        method: "stripe",
        reference: data.id,
        amount: decodedReq.amount,
        currency: "USD",
      }),
    };
  }

  return {
    ok: false,
    error: "verifier_not_configured",
    message: `No live verifier configured for method "${ch.method}". Set STRIPE_SECRET_KEY, pass railVerifier, or enable MPP_ALLOW_TEST_PROOFS=1 for local tests.`,
  };
}

export function buildMcpPaymentRequiredError(requestId, challenges, actor) {
  return {
    jsonrpc: "2.0",
    id: requestId ?? null,
    error: {
      code: MCP_PAYMENT_REQUIRED_CODE,
      message: `Payment required to run ${actor.fullName}. Retry tools/call with _meta["${MCP_CREDENTIAL_META_KEY}"].`,
      data: {
        httpStatus: 402,
        actor: actor.fullName,
        storeUrl: actor.storeUrl,
        challenges: challenges.map(({ requestDecoded, ...wire }) => ({
          ...wire,
          details: requestDecoded,
        })),
      },
    },
  };
}
