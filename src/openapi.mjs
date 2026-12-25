export function buildOpenApiSpec(catalog, baseUrl = "http://localhost:4242") {
  const paths = {
    "/health": {
      get: {
        summary: "Gateway health check",
        operationId: "getHealth",
        responses: {
          "200": {
            description: "Gateway is running",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    ok: { type: "boolean" },
                    protocol: { type: "string" },
                    actors: { type: "integer" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/actors": {
      get: {
        summary: "List Apify Actors available over MPP HTTP 402",
        operationId: "listActors",
        responses: {
          "200": {
            description: "Catalog of Apify Actors with MPP pricing and Apify Store links",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    publisher: { type: "string" },
                    verifiedAt: { type: "string" },
                    actors: { type: "array", items: { type: "object" } },
                  },
                },
              },
            },
          },
        },
      },
    },
  };

  for (const actor of catalog.actors) {
    paths[`/v1/actors/${actor.slug}/run`] = {
      post: {
        summary: `Run ${actor.title} via Apify`,
        description: `Executes Apify Actor ${actor.fullName} (${actor.storeUrl}) and returns structured dataset items. Protected by Machine Payments Protocol (HTTP 402 WWW-Authenticate: Payment) supporting Tempo USDC micropayments and Stripe Shared Payment Tokens (SPT).`,
        operationId: `run_${actor.slug.replace(/-/g, "_")}`,
        "x-payment-info": {
          offers: [
            {
              method: "tempo",
              intent: "charge",
              amount: actor.mppUsdcAmount,
              currency: "USDC",
              description: `Up to ${actor.defaultItemsIncluded} dataset items via Tempo USDC`,
            },
            {
              method: "stripe",
              intent: "charge",
              amount: actor.mppStripeAmount,
              currency: "USD",
              description: `Up to ${actor.stripeBatchItemsIncluded} dataset items via Stripe Shared Payment Token (SPT)`,
            },
          ],
        },
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                description: "Apify Actor input JSON. Defaults to sampleInput when omitted.",
                example: actor.sampleInput,
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Structured dataset rows returned from Apify with Payment-Receipt header",
            headers: {
              "Payment-Receipt": {
                description: "Base64url-encoded MPP payment receipt JSON",
                schema: { type: "string" },
              },
            },
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    actor: { type: "string" },
                    actorId: { type: "string" },
                    storeUrl: { type: "string" },
                    itemCount: { type: "integer" },
                    items: { type: "array", items: { type: "object" } },
                    receipt: { type: "object" },
                  },
                },
              },
            },
          },
          "402": {
            description: "Payment Required (IETF Payment HTTP Authentication Scheme)",
            headers: {
              "WWW-Authenticate": {
                description: "One or more Payment challenges (tempo USDC and stripe SPT)",
                schema: { type: "string" },
              },
            },
          },
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Apify MPP Gateway (HTTP 402 + Stripe SPT & Tempo USDC)",
      version: "1.0.0",
      description:
        "Machine Payments Protocol (MPP) HTTP 402 and MCP JSON-RPC -32042 gateway for benthepythondev Apify Actors. Agents can inspect /openapi.json and /v1/actors without payment, then pay per run with Tempo USDC or Stripe Shared Payment Tokens.",
      guidance:
        "Call GET /v1/actors to inspect available Apify Actors and sample inputs. POST /v1/actors/{slug}/run without Authorization to receive HTTP 402 WWW-Authenticate: Payment challenges for Tempo USDC and Stripe SPT, then retry with Authorization: Payment <base64url>.",
      contact: {
        name: "benthepythondev",
        url: catalog.publisherUrl,
      },
      license: {
        name: "MIT",
        url: "https://opensource.org/licenses/MIT",
      },
    },
    servers: [{ url: baseUrl }],
    paths,
  };
}
