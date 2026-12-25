import assert from "node:assert/strict";
import test from "node:test";

import { createMcpHandler } from "../src/mcp_server.mjs";
import {
  MCP_CREDENTIAL_META_KEY,
  MCP_PAYMENT_REQUIRED_CODE,
  MCP_RECEIPT_META_KEY,
  createTestCredential,
} from "../src/mpp.mjs";

const SECRET = "mcp-test-secret-2026";
const REALM = "mcp.apify-mpp.local";

test("MCP tools/list exposes list_actors, estimate_actor_cost, and run_actor", async () => {
  const handle = createMcpHandler({ secretKey: SECRET, realm: REALM });
  const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.equal(init.result.serverInfo.name, "apify-mpp-gateway");

  const list = await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = list.result.tools.map((t) => t.name);
  assert.deepEqual(names, ["list_actors", "estimate_actor_cost", "run_actor"]);
});

test("MCP run_actor returns -32042 challenge then succeeds with _meta credential and receipt", async () => {
  const handle = createMcpHandler({
    secretKey: SECRET,
    realm: REALM,
    allowTestProofs: true,
    executeActor: async (actor) => ({
      actor: actor.fullName,
      actorId: actor.actorId,
      storeUrl: actor.storeUrl,
      itemCount: 1,
      items: [{ title: "Sample Bestseller", asin: "B000DEMO01" }],
    }),
  });

  // Step 1: Unpaid call returns JSON-RPC -32042 with httpStatus 402
  const unpaid = await handle({
    jsonrpc: "2.0",
    id: 10,
    method: "tools/call",
    params: {
      name: "run_actor",
      arguments: { slug: "amazon-bestsellers-scraper" },
    },
  });
  assert.equal(unpaid.error.code, MCP_PAYMENT_REQUIRED_CODE);
  assert.equal(unpaid.error.data.httpStatus, 402);
  assert.equal(unpaid.error.data.challenges.length, 2);

  // Step 2: Retry with _meta["org.paymentauth/credential"]
  const stripeChallenge = unpaid.error.data.challenges.find((c) => c.method === "stripe");
  const cred = createTestCredential(stripeChallenge, SECRET, "mcp:test-agent");
  const paid = await handle({
    jsonrpc: "2.0",
    id: 11,
    method: "tools/call",
    params: {
      name: "run_actor",
      arguments: { slug: "amazon-bestsellers-scraper" },
      _meta: {
        [MCP_CREDENTIAL_META_KEY]: cred,
      },
    },
  });
  assert.equal(paid.error, undefined);
  assert.ok(paid.result._meta[MCP_RECEIPT_META_KEY]);
  assert.equal(paid.result._meta[MCP_RECEIPT_META_KEY].method, "stripe");
  assert.equal(paid.result._meta[MCP_RECEIPT_META_KEY].status, "success");
  const payload = JSON.parse(paid.result.content[0].text);
  assert.equal(payload.actor, "benthepythondev/amazon-bestsellers-scraper");
  assert.equal(payload.itemCount, 1);
});
