export async function runApifyActor(actor, input, options = {}) {
  const token = options.apifyToken || process.env.APIFY_TOKEN;
  if (!token) {
    throw new Error("APIFY_TOKEN is required to execute live Apify Actor runs.");
  }
  const timeoutSecs = Number(options.timeoutSecs || 60);
  const maxItems = Number(options.maxItems || actor.defaultItemsIncluded || 20);
  const url = new URL(`https://api.apify.com/v2/acts/${actor.actorId}/run-sync-get-dataset-items`);
  url.searchParams.set("timeout", String(timeoutSecs));
  url.searchParams.set("limit", String(maxItems));

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input && Object.keys(input).length ? input : actor.sampleInput),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Apify API HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  const items = JSON.parse(text);
  return {
    actor: actor.fullName,
    actorId: actor.actorId,
    storeUrl: actor.storeUrl,
    itemCount: Array.isArray(items) ? items.length : 0,
    items,
  };
}
