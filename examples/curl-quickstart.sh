#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://localhost:4242}"

echo "=== 1. Health ==="
curl -sS "${BASE_URL}/health"
echo ""

echo "=== 2. OpenAPI 3.1 discovery (with x-payment-info) ==="
curl -sS "${BASE_URL}/openapi.json" | head -c 400
echo ""

echo "=== 3. Inspect HTTP 402 WWW-Authenticate: Payment headers ==="
curl -sS -i -X POST "${BASE_URL}/v1/actors/google-maps-business-scraper/run" \
  -H "Content-Type: application/json" \
  -d '{"searchQuery":"coffee shops in Austin, TX","maxResults":10}' | head -n 20
