import assert from "node:assert/strict";
import test from "node:test";

import { createGatewayServer } from "../src/http_server.mjs";
import {
  b64urlDecodeJson,
  createTestCredential,
  encodeAuthorizationHeader,
  parseWwwAuthenticate,
} from "../src/mpp.mjs";

const SECRET = "test-mpp-secret-2026";
const REALM = "test.apify-mpp.local";

async function withServer(options, fn) {
  const server = createGatewayServer({
    secretKey: SECRET,
    realm: REALM,
    allowTestProofs: true,
    executeActor: async (actor, input, opts) => ({
      actor: actor.fullName,
      actorId: actor.actorId,
      storeUrl: actor.storeUrl,
      itemCount: 2,
      maxItemsUsed: opts.maxItems,
      items: [
        { id: "row-1", query: input.searchQuery || "default" },
        { id: "row-2", query: input.searchQuery || "default" },
      ],
    }),
    ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

test("discovery endpoints (/health, /openapi.json, /v1/actors, /llms.txt) return HTTP 200 without payment", async () => {
  await withServer({}, async (base) => {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.actors, 10);

    const specRes = await fetch(`${base}/openapi.json`);
    assert.equal(specRes.status, 200);
    const spec = await specRes.json();
    assert.equal(spec.openapi, "3.1.0");
    assert.ok(spec.info.guidance);
    const gmPath = spec.paths["/v1/actors/google-maps-business-scraper/run"].post;
    assert.ok(gmPath["x-payment-info"]);
    assert.equal(gmPath["x-payment-info"].offers.length, 2);
    assert.deepEqual(
      gmPath["x-payment-info"].offers.map((o) => o.method),
      ["tempo", "stripe"]
    );

    const actorsRes = await fetch(`${base}/v1/actors`);
    assert.equal(actorsRes.status, 200);
    const actorsJson = await actorsRes.json();
    assert.equal(actorsJson.actors.length, 10);

    const llmsRes = await fetch(`${base}/llms.txt`);
    assert.equal(llmsRes.status, 200);
    assert.match(await llmsRes.text(), /Apify MPP Gateway/);
  });
});

test("unpaid POST returns HTTP 402 with Tempo USDC and Stripe SPT WWW-Authenticate: Payment challenges", async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/v1/actors/google-maps-business-scraper/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ searchQuery: "plumbers in Austin, TX" }),
    });
    assert.equal(res.status, 402);
    const wwwAuth = res.headers.get("www-authenticate");
    assert.ok(wwwAuth);
    const parsed = parseWwwAuthenticate(wwwAuth);
    assert.equal(parsed.length, 2);
    const tempo = parsed.find((c) => c.method === "tempo");
    const stripe = parsed.find((c) => c.method === "stripe");
    assert.equal(tempo.realm, REALM);
    assert.equal(tempo.intent, "charge");
    assert.equal(tempo.requestDecoded.amount, "0.100000");
    assert.equal(stripe.requestDecoded.amount, "0.50");
    assert.equal(stripe.requestDecoded.currency, "usd");
  });
});

test("valid Tempo USDC and Stripe SPT credentials return HTTP 200 with Payment-Receipt and block replay", async () => {
  await withServer({}, async (base) => {
    const unpaid = await fetch(`${base}/v1/actors/zillow-scraper/run`, { method: "POST" });
    assert.equal(unpaid.status, 402);
    const challenges = parseWwwAuthenticate(unpaid.headers.get("www-authenticate"));

    for (const method of ["tempo", "stripe"]) {
      const ch = challenges.find((c) => c.method === method);
      const cred = createTestCredential(ch, SECRET, `agent:${method}`);
      const paid = await fetch(`${base}/v1/actors/zillow-scraper/run`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: encodeAuthorizationHeader(cred),
        },
        body: JSON.stringify({ location: "Austin, TX" }),
      });
      assert.equal(paid.status, 200);
      const receiptHeader = paid.headers.get("payment-receipt");
      assert.ok(receiptHeader);
      const receipt = b64urlDecodeJson(receiptHeader);
      assert.equal(receipt.status, "success");
      assert.equal(receipt.method, method);
      assert.equal(receipt.challengeId, ch.id);
      const body = await paid.json();
      assert.equal(body.actor, "benthepythondev/zillow-scraper");
      assert.equal(body.itemCount, 2);

      // Replaying the exact same credential must be rejected with HTTP 402
      const replay = await fetch(`${base}/v1/actors/zillow-scraper/run`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: encodeAuthorizationHeader(cred),
        },
        body: JSON.stringify({ location: "Austin, TX" }),
      });
      assert.equal(replay.status, 402);
      const replayBody = await replay.json();
      assert.equal(replayBody.error, "challenge_replayed");
    }
  });
});

test("tampered challenge binding or wrong resource is rejected with HTTP 402", async () => {
  await withServer({}, async (base) => {
    const unpaid = await fetch(`${base}/v1/actors/reddit-scraper/run`, { method: "POST" });
    const challenges = parseWwwAuthenticate(unpaid.headers.get("www-authenticate"));
    const tempo = challenges.find((c) => c.method === "tempo");
    const cred = createTestCredential(tempo, SECRET);

    // Using reddit-scraper challenge against zillow-scraper must fail resource binding
    const wrongResource = await fetch(`${base}/v1/actors/zillow-scraper/run`, {
      method: "POST",
      headers: { Authorization: encodeAuthorizationHeader(cred) },
    });
    assert.equal(wrongResource.status, 402);
    assert.equal((await wrongResource.json()).error, "resource_mismatch");

    // Tampering with challenge ID must fail HMAC binding
    cred.challenge.id = "ch_tampered_id_0000000000000000000000";
    const tampered = await fetch(`${base}/v1/actors/reddit-scraper/run`, {
      method: "POST",
      headers: { Authorization: encodeAuthorizationHeader(cred) },
    });
    assert.equal(tampered.status, 402);
    assert.equal((await tampered.json()).error, "invalid_challenge_binding");
  });
});
