import { corsHeadersForRequest, createInMemoryRateLimiter, readJsonBody, trustedClientIp } from "../_shared/httpSecurity.ts";

function assertEqual(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`Expected ${String(expected)}, received ${String(actual)}`);
}

Deno.test("CORS allows the published app and rejects unrelated origins", () => {
  const allowed = corsHeadersForRequest(new Request("https://api.example.test", {
    headers: { origin: "https://gold-keeper-safari.lovable.app" },
  }));
  assertEqual(allowed.get("Access-Control-Allow-Origin"), "https://gold-keeper-safari.lovable.app");

  const blocked = corsHeadersForRequest(new Request("https://api.example.test", {
    headers: { origin: "https://unrelated.example" },
  }));
  assertEqual(blocked.get("Access-Control-Allow-Origin"), null);
});

Deno.test("trusted IP prefers the edge address and the final forwarded address", () => {
  const edge = new Request("https://api.example.test", {
    headers: { "cf-connecting-ip": "198.51.100.10", "x-forwarded-for": "203.0.113.8, 198.51.100.9" },
  });
  assertEqual(trustedClientIp(edge), "198.51.100.10");

  const forwarded = new Request("https://api.example.test", {
    headers: { "x-forwarded-for": "203.0.113.8, 198.51.100.9" },
  });
  assertEqual(trustedClientIp(forwarded), "198.51.100.9");
});

Deno.test("request bodies are parsed within the configured byte limit", async () => {
  const valid = new Request("https://api.example.test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ok: true }),
  });
  const parsed = await readJsonBody(valid, 64);
  assertEqual(parsed.ok, true);

  const oversized = new Request("https://api.example.test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ value: "long" }),
  });
  assertEqual((await readJsonBody(oversized, 4)).ok, false);
});

Deno.test("best-effort limits block excess requests and reset after the window", () => {
  const allow = createInMemoryRateLimiter(2, 1000, 2);
  assertEqual(allow("client", 100), true);
  assertEqual(allow("client", 200), true);
  assertEqual(allow("client", 300), false);
  assertEqual(allow("client", 1100), true);
});