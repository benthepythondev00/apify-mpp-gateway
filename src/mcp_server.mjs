#!/usr/bin/env node
import readline from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runApifyActor } from "./apify.mjs";
import { loadCatalog } from "./http_server.mjs";
import {
  MCP_CREDENTIAL_META_KEY,
  MCP_RECEIPT_META_KEY,
  ReplayGuard,
  buildChallenges,
  buildMcpPaymentRequiredError,
  verifyCredential,
} from "./mpp.mjs";

const SERVER_INFO = {
  name: "apify-mpp-gateway",
  version: "1.0.0",
};

export function createMcpHandler(options = {}) {
  const catalog = options.catalog || loadCatalog();
  const actorsBySlug = new Map(catalog.actors.map((a) => [a.slug, a]));
  const replayGuard = options.replayGuard || new ReplayGuard();
  const secretKey = options.secretKey || process.env.MPP_SECRET_KEY || "dev-mpp-secret-change-in-production";
  const realm = options.realm || process.env.MPP_REALM || "apify-mpp-gateway.local";
  const executeActor = options.executeActor || runApifyActor;

  const tools = [
    {
      name: "list_actors",
      description: "List the 10 verified benthepythondev Apify Actors with live PAY_PER_EVENT rates and MPP Stripe/USDC pricing (free, no payment required).",
      inputSchema: {
        type: "object",
        properties: {
          category: { type: "string", description: "Optional category filter (e.g. Real Estate, Social Media, Local Leads)." },
        },
      },
    },
    {
      name: "estimate_actor_cost",
      description: "Estimate run cost for an Apify Actor comparing Apify PPE, Tempo USDC MPP charge, and Stripe SPT MPP batch (free, no payment required).",
      inputSchema: {
        type: "object",
        properties: {
          slug: { type: "string", description: "Actor slug from list_actors (e.g. google-maps-business-scraper)." },
          items: { type: "integer", description: "Number of dataset items to estimate.", default: 50 },
        },
        required: ["slug"],
      },
    },
    {
      name: "run_actor",
      description: "Run an Apify Actor over MPP JSON-RPC. Returns error -32042 with HTTP 402 payment challenges (Tempo USDC and Stripe SPT) until retried with _meta['org.paymentauth/credential'].",
      inputSchema: {
        type: "object",
        properties: {
          slug: { type: "string", description: "Actor slug (e.g. google-maps-business-scraper, zillow-scraper, reddit-scraper)." },
          input: { type: "object", description: "Apify Actor input object. Defaults to catalog sampleInput when omitted." },
        },
        required: ["slug"],
      },
    },
  ];

  return async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return null;
    const id = msg.id ?? null;

    if (msg.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (msg.method === "notifications/initialized") {
      return null;
    }

    if (msg.method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools } };
    }

    if (msg.method === "tools/call") {
      const params = msg.params || {};
      const name = params.name;
      const args = params.arguments || {};

      if (name === "list_actors") {
        const cat = args.category ? String(args.category).toLowerCase() : null;
        const rows = catalog.actors
          .filter((a) => !cat || a.category.toLowerCase() === cat)
          .map((a) => ({
            slug: a.slug,
            fullName: a.fullName,
            title: a.title,
            category: a.category,
            storeUrl: a.storeUrl,
            mppUsdcAmount: a.mppUsdcAmount,
            mppStripeAmount: a.mppStripeAmount,
          }));
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify({ verifiedAt: catalog.verifiedAt, actors: rows }, null, 2) }] },
        };
      }

      if (name === "estimate_actor_cost") {
        const actor = actorsBySlug.get(String(args.slug || ""));
        if (!actor) {
          return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown actor slug: ${args.slug}` } };
        }
        const items = Math.max(1, Number(args.items || actor.defaultItemsIncluded));
        const apifyEstimateUsd = Number((actor.apifyStartUsd + items * actor.apifyItemUsd).toFixed(5));
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    actor: actor.fullName,
                    storeUrl: actor.storeUrl,
                    items,
                    apifyPayPerEventUsd: apifyEstimateUsd,
                    mppTempoUsdcPerRun: `${actor.mppUsdcAmount} USDC (up to ${actor.defaultItemsIncluded} items)`,
                    mppStripeSptPerBatch: `$${actor.mppStripeAmount} USD (up to ${actor.stripeBatchItemsIncluded} items)`,
                  },
                  null,
                  2
                ),
              },
            ],
          },
        };
      }

      if (name === "run_actor") {
        const actor = actorsBySlug.get(String(args.slug || ""));
        if (!actor) {
          return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown actor slug: ${args.slug}` } };
        }
        const meta = params._meta || {};
        const credential = meta[MCP_CREDENTIAL_META_KEY];
        if (!credential) {
          const challenges = buildChallenges(actor, { realm, secretKey, nowMs: options.nowMs });
          return buildMcpPaymentRequiredError(id, challenges, actor);
        }

        const verification = await verifyCredential(credential, {
          realm,
          secretKey,
          expectedResource: `/v1/actors/${actor.slug}/run`,
          replayGuard,
          allowTestProofs: options.allowTestProofs,
          railVerifier: options.railVerifier,
          nowMs: options.nowMs,
        });
        if (!verification.ok) {
          const challenges = buildChallenges(actor, { realm, secretKey, nowMs: options.nowMs });
          const err = buildMcpPaymentRequiredError(id, challenges, actor);
          err.error.data.verificationError = verification.error;
          err.error.data.verificationMessage = verification.message;
          return err;
        }

        const result = await executeActor(actor, args.input || actor.sampleInput, {
          maxItems: verification.request.itemsIncluded || actor.defaultItemsIncluded,
          apifyToken: options.apifyToken,
        });

        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            _meta: {
              [MCP_RECEIPT_META_KEY]: verification.receipt,
            },
          },
        };
      }

      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } };
    }

    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unsupported method: ${msg.method}` } };
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const handle = createMcpHandler();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      const reply = await handle(msg);
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    } catch (err) {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: err.message } })}\n`
      );
    }
  });
}
