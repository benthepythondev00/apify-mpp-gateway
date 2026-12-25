#!/usr/bin/env node
/**
 * Self-contained local demo of the full MPP HTTP 402 lifecycle:
 *   1. GET /openapi.json (no payment required)
 *   2. POST /v1/actors/google-maps-business-scraper/run -> HTTP 402 + WWW-Authenticate: Payment
 *   3. Parse Tempo USDC and Stripe SPT challenges
 *   4. Retry with Authorization: Payment <base64url> -> HTTP 200 + Payment-Receipt
 */
import { createGatewayServer } from "../src/http_server.mjs";
import {
  b64urlDecodeJson,
  createTestCredential,
  encodeAuthorizationHeader,
  parseWwwAuthenticate,
} from "../src/mpp.mjs";

const secretKey = "demo-secret-key";
const server = createGatewayServer({
  secretKey,
  allowTestProofs: true,
  executeActor: async (actor, input) => ({
    actor: actor.fullName,
    actorId: actor.actorId,
    storeUrl: actor.storeUrl,
    itemCount: 1,
    items: [{ name: "Demo Coffee Co.", city: "Austin, TX", inputEcho: input }],
  }),
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;

try {
  const challengeRes = await fetch(`${base}/v1/actors/google-maps-business-scraper/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ searchQuery: "coffee shops in Austin, TX", maxResults: 5 }),
  });
  console.log("Step 1 status:", challengeRes.status);
  const wwwAuth = challengeRes.headers.get("www-authenticate");
  const challenges = parseWwwAuthenticate(wwwAuth);
  console.log("Parsed challenges:", challenges.map((c) => `${c.method} (${c.requestDecoded.amount} ${c.requestDecoded.currencySymbol || c.requestDecoded.currency})`));

  const tempoChallenge = challenges.find((c) => c.method === "tempo");
  const cred = createTestCredential(tempoChallenge, secretKey, "agent:demo");

  const paidRes = await fetch(`${base}/v1/actors/google-maps-business-scraper/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: encodeAuthorizationHeader(cred),
    },
    body: JSON.stringify({ searchQuery: "coffee shops in Austin, TX", maxResults: 5 }),
  });
  console.log("Step 2 status:", paidRes.status);
  console.log("Decoded Payment-Receipt:", b64urlDecodeJson(paidRes.headers.get("payment-receipt")));
  console.log("Body:", await paidRes.json());
} finally {
  server.close();
}
