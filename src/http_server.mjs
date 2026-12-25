#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runApifyActor } from "./apify.mjs";
import {
  ReplayGuard,
  buildChallenges,
  encodeReceiptHeader,
  formatWwwAuthenticate,
  parseAuthorizationHeader,
  verifyCredential,
} from "./mpp.mjs";
import { buildOpenApiSpec } from "./openapi.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

export function loadCatalog(catalogPath = path.join(REPO_ROOT, "catalog.json")) {
  return JSON.parse(fs.readFileSync(catalogPath, "utf8"));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

export function createGatewayServer(options = {}) {
  const catalog = options.catalog || loadCatalog();
  const actorsBySlug = new Map(catalog.actors.map((a) => [a.slug, a]));
  const replayGuard = options.replayGuard || new ReplayGuard();
  const secretKey = options.secretKey || process.env.MPP_SECRET_KEY || "dev-mpp-secret-change-in-production";
  const realm = options.realm || process.env.MPP_REALM || "apify-mpp-gateway.local";
  const baseUrl = options.baseUrl || process.env.MPP_BASE_URL || "http://localhost:4242";
  const executeActor = options.executeActor || runApifyActor;
  const llmsPath = path.join(REPO_ROOT, "llms.txt");

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", baseUrl);
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/health") {
      return sendJson(res, 200, {
        ok: true,
        protocol: "MPP/draft-httpauth-payment",
        rails: ["tempo", "stripe"],
        actors: catalog.actors.length,
        verifiedAt: catalog.verifiedAt,
      });
    }

    if (req.method === "GET" && pathname === "/openapi.json") {
      return sendJson(res, 200, buildOpenApiSpec(catalog, baseUrl));
    }

    if (req.method === "GET" && pathname === "/llms.txt") {
      const content = fs.existsSync(llmsPath) ? fs.readFileSync(llmsPath, "utf8") : "# Apify MPP Gateway\n";
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end(content);
    }

    if (req.method === "GET" && pathname === "/v1/actors") {
      return sendJson(res, 200, {
        publisher: catalog.publisher,
        publisherUrl: catalog.publisherUrl,
        verifiedAt: catalog.verifiedAt,
        actors: catalog.actors,
      });
    }

    const runMatch = pathname.match(/^\/v1\/actors\/([a-z0-9-]+)\/run$/);
    if (req.method === "POST" && runMatch) {
      const slug = runMatch[1];
      const actor = actorsBySlug.get(slug);
      if (!actor) {
        return sendJson(res, 404, { error: "actor_not_found", slug });
      }

      const authHeader = req.headers.authorization;
      if (!authHeader) {
        const challenges = buildChallenges(actor, {
          realm,
          secretKey,
          ttlSeconds: options.ttlSeconds,
          nowMs: options.nowMs,
        });
        return sendJson(
          res,
          402,
          {
            error: "payment_required",
            protocol: "MPP",
            actor: actor.fullName,
            storeUrl: actor.storeUrl,
            challenges: challenges.map(({ requestDecoded, ...wire }) => ({
              ...wire,
              details: requestDecoded,
            })),
          },
          { "WWW-Authenticate": formatWwwAuthenticate(challenges) }
        );
      }

      let credential;
      try {
        credential = parseAuthorizationHeader(authHeader);
      } catch (err) {
        return sendJson(res, 400, { error: "invalid_authorization_header", message: err.message });
      }
      if (!credential) {
        return sendJson(res, 400, { error: "invalid_authorization_scheme", message: "Expected Authorization: Payment <base64url>." });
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
        const freshChallenges = buildChallenges(actor, { realm, secretKey, nowMs: options.nowMs });
        return sendJson(
          res,
          402,
          {
            error: verification.error,
            message: verification.message,
            challenges: freshChallenges.map(({ requestDecoded, ...wire }) => ({
              ...wire,
              details: requestDecoded,
            })),
          },
          { "WWW-Authenticate": formatWwwAuthenticate(freshChallenges) }
        );
      }

      let input = {};
      try {
        input = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { error: "invalid_json_body", message: err.message });
      }

      try {
        const maxItems = verification.request.itemsIncluded || actor.defaultItemsIncluded;
        const result = await executeActor(actor, input, { maxItems, apifyToken: options.apifyToken });
        const receiptHeader = encodeReceiptHeader(verification.receipt);
        return sendJson(
          res,
          200,
          { ...result, receipt: verification.receipt },
          { "Payment-Receipt": receiptHeader }
        );
      } catch (err) {
        return sendJson(res, 502, { error: "upstream_apify_error", message: err.message });
      }
    }

    return sendJson(res, 404, { error: "not_found", path: pathname });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4242);
  const server = createGatewayServer({ baseUrl: process.env.MPP_BASE_URL || `http://localhost:${port}` });
  server.listen(port, () => {
    console.log(`Apify MPP Gateway listening on http://localhost:${port} (OpenAPI: /openapi.json)`);
  });
}
