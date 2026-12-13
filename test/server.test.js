import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert";
import {
  cache,
  server,
  resetAlertStateForTests,
  resetRateLimitsForTests
} from "../server/index.js";
import http from "node:http";
import net from "node:net";

// Need to mock fetch globally to avoid actual RescueGroups hits
describe("server cache", () => {
  let port;

  beforeEach(async () => {
    cache.clear();
    resetRateLimitsForTests();
    await new Promise((resolve) => server.listen(0, resolve));
    port = server.address().port;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    mock.restoreAll();
  });

  it("should bound the cache size to 500 entries via LRU", async () => {
    process.env.RG_API_KEY = "test-key";

    // Mock global fetch to return a fake successful response
    mock.method(global, "fetch", async (_url, _options) => {
      return {
        ok: true,
        json: async () => ({
          data: [],
          included: []
        })
      };
    });

    const makeRequest = (zip) => {
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: port,
            path: "/api/nearby-cats",
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            }
          },
          (res) => {
            let data = "";
            res.on("data", (chunk) => (data += chunk));
            res.on("end", () => resolve(JSON.parse(data)));
          }
        );
        req.on("error", reject);
        req.write(JSON.stringify({ location: { postalcode: zip } }));
        req.end();
      });
    };

    // Make requests in bounded-concurrency batches rather than all 500 (plus
    // the later 5) at once — firing hundreds of simultaneous loopback
    // connections reliably triggers OS-level connection refusals on this
    // Windows environment. A batch is small enough to stay well under
    // whatever that ceiling is, while still large enough that entries
    // within a batch land in the cache in close-to-issue-order (the exact
    // ordering the assertions below depend on).
    const BATCH_SIZE = 25;
    async function makeRequestsInBatches(zips) {
      for (let i = 0; i < zips.length; i += BATCH_SIZE) {
        await Promise.all(zips.slice(i, i + BATCH_SIZE).map(makeRequest));
        // This test is about cache eviction, not rate limiting -- all 500+
        // requests land from the same loopback IP, which the per-IP rate
        // limiter would otherwise start rejecting well before this test's
        // real target (cache-size bounding) is ever reached.
        resetRateLimitsForTests();
      }
    }

    // Make 500 requests
    await makeRequestsInBatches(Array.from({ length: 500 }, (_, i) => String(10000 + i)));

    assert.strictEqual(cache.size, 500);

    // Refresh the 0th item (zip:10000) by requesting it again
    await makeRequest("10000");

    // Now add 5 more
    await makeRequestsInBatches(Array.from({ length: 5 }, (_, i) => String(10500 + i)));

    assert.strictEqual(cache.size, 500);

    // zip:10000 (page 1, the default when no page is sent) should still be
    // there because it was refreshed
    assert.strictEqual(cache.has("zip:10000:p1"), true);

    // zip:10001 through zip:10005 should be evicted
    assert.strictEqual(cache.has("zip:10001:p1"), false);
    assert.strictEqual(cache.has("zip:10002:p1"), false);
    assert.strictEqual(cache.has("zip:10003:p1"), false);
    assert.strictEqual(cache.has("zip:10004:p1"), false);
    assert.strictEqual(cache.has("zip:10005:p1"), false);

    // zip:10006 should be there
    assert.strictEqual(cache.has("zip:10006:p1"), true);
  });
});

describe("server routing and behavior", () => {
  let port;

  beforeEach(async () => {
    cache.clear();
    resetRateLimitsForTests();
    await new Promise((resolve) => server.listen(0, resolve));
    port = server.address().port;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    mock.restoreAll();
  });

  const request = (options, body = null) => {
    return new Promise((resolve, reject) => {
      const req = http.request({ ...options, hostname: "127.0.0.1", port }, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ res, data }));
      });
      req.on("error", reject);
      if (body !== null) {
        req.write(body);
      }
      req.end();
    });
  };

  it("POST /api/nearby-cats with valid body returns 200 with expected shape and CORS headers", async () => {
    process.env.RG_API_KEY = "test-key";
    mock.method(global, "fetch", async () => ({
      ok: true,
      json: async () => ({ data: [], included: [] })
    }));

    const { res, data } = await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "12345" } })
    );

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.headers["access-control-allow-origin"], "*");
    assert.strictEqual(res.headers["access-control-allow-methods"], "POST, OPTIONS");
    assert.strictEqual(res.headers["access-control-allow-headers"], "Content-Type");

    const body = JSON.parse(data);
    assert.strictEqual(body.cached, false);
    assert.deepStrictEqual(body.cards, []);
  });

  it("A second identical request within CACHE_MS returns the cached result (cached: true)", async () => {
    process.env.RG_API_KEY = "test-key";
    let fetchCalls = 0;
    mock.method(global, "fetch", async () => {
      fetchCalls++;
      return {
        ok: true,
        json: async () => ({ data: [], included: [] })
      };
    });

    const bodyStr = JSON.stringify({ location: { postalcode: "12345" } });

    // First request
    const req1 = await request({ path: "/api/nearby-cats", method: "POST" }, bodyStr);
    assert.strictEqual(req1.res.statusCode, 200);
    const body1 = JSON.parse(req1.data);
    assert.strictEqual(body1.cached, false);
    assert.strictEqual(fetchCalls, 4); // RADIUS_STEPS triggers 4 fetches if no results

    // Second request
    const req2 = await request({ path: "/api/nearby-cats", method: "POST" }, bodyStr);
    assert.strictEqual(req2.res.statusCode, 200);
    const body2 = JSON.parse(req2.data);
    assert.strictEqual(body2.cached, true);
    assert.strictEqual(fetchCalls, 4); // Still 4 fetches
  });

  it("OPTIONS returns 204 with the correct CORS headers", async () => {
    const { res, data } = await request({ path: "/api/nearby-cats", method: "OPTIONS" });
    assert.strictEqual(res.statusCode, 204);
    assert.strictEqual(res.headers["access-control-allow-origin"], "*");
    assert.strictEqual(res.headers["access-control-allow-methods"], "POST, OPTIONS");
    assert.strictEqual(res.headers["access-control-allow-headers"], "Content-Type");
    assert.strictEqual(data, ""); // 204 should have no body
  });

  it("GET /api/nearby-cats returns 405 with an Allow header", async () => {
    const { res, data } = await request({ path: "/api/nearby-cats", method: "GET" });
    assert.strictEqual(res.statusCode, 405);
    assert.strictEqual(res.headers["allow"], "POST");
    const body = JSON.parse(data);
    assert.strictEqual(body.error, "Method Not Allowed");
  });

  it("An unknown path returns 404", async () => {
    const { res, data } = await request({ path: "/api/unknown", method: "POST" });
    assert.strictEqual(res.statusCode, 404);
    const body = JSON.parse(data);
    assert.strictEqual(body.error, "Not found");
  });

  it("GET /healthz returns 200 with status ok", async () => {
    const { res, data } = await request({ path: "/healthz", method: "GET" });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(data);
    assert.strictEqual(body.status, "ok");
  });

  it("GET /healthz reports null sha when NF_DEPLOYMENT_SHA is unset, as in local dev", async () => {
    delete process.env.NF_DEPLOYMENT_SHA;
    const { data } = await request({ path: "/healthz", method: "GET" });
    const body = JSON.parse(data);
    assert.strictEqual(body.sha, null);
  });

  it("GET /healthz reports NF_DEPLOYMENT_SHA when Northflank has injected it, so a post-deploy check can confirm the new code is live", async () => {
    process.env.NF_DEPLOYMENT_SHA = "abc1234";
    try {
      const { data } = await request({ path: "/healthz", method: "GET" });
      const body = JSON.parse(data);
      assert.strictEqual(body.sha, "abc1234");
    } finally {
      delete process.env.NF_DEPLOYMENT_SHA;
    }
  });

  it("POST /healthz returns 405 with an Allow header", async () => {
    const { res, data } = await request({ path: "/healthz", method: "POST" });
    assert.strictEqual(res.statusCode, 405);
    assert.strictEqual(res.headers["allow"], "GET");
    const body = JSON.parse(data);
    assert.strictEqual(body.error, "Method Not Allowed");
  });

  it("An oversized body is rejected (413) without hanging", async () => {
    const errorSpy = mock.method(console, "error", () => {});
    const bigBody = "x".repeat(16385);
    const { res, data } = await request({ path: "/api/nearby-cats", method: "POST" }, bigBody);
    assert.strictEqual(res.statusCode, 413);
    const body = JSON.parse(data);
    assert.strictEqual(body.error, "Payload too large");
    assert.strictEqual(errorSpy.mock.callCount(), 1);
    // The body was abandoned mid-read, so the connection isn't safe to
    // reuse for a next request.
    assert.strictEqual(res.headers.connection, "close");
  });

  it("A request whose body never finishes arriving times out with a real 408, not a bare connection reset", async () => {
    const errorSpy = mock.method(console, "error", () => {});
    const originalTimeoutMs = process.env.REQUEST_BODY_TIMEOUT_MS;
    process.env.REQUEST_BODY_TIMEOUT_MS = "50";
    try {
      // A raw socket, not the http.request-based `request()` helper above —
      // that helper always calls req.end(), which completes the body. This
      // deliberately writes a partial body and never ends it, so the
      // request genuinely stalls and the server's own timeout has to fire.
      const { statusCode, headers, body } = await new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1", () => {
          socket.write(
            "POST /api/nearby-cats HTTP/1.1\r\n" +
              "Host: 127.0.0.1\r\n" +
              "Content-Type: application/json\r\n" +
              "Content-Length: 100\r\n" +
              "\r\n" +
              '{"location":'
          );
        });
        let raw = "";
        socket.on("data", (chunk) => {
          raw += chunk.toString();
        });
        socket.on("close", () => {
          const [statusLine, ...rest] = raw.split("\r\n\r\n")[0].split("\r\n");
          const statusCode = Number(statusLine.split(" ")[1]);
          const headers = Object.fromEntries(
            rest.map((line) => {
              const [key, ...valueParts] = line.split(":");
              return [key.toLowerCase(), valueParts.join(":").trim()];
            })
          );
          const chunkedBody = raw.split("\r\n\r\n")[1] || "";
          const body = chunkedBody.split("\r\n")[1] || ""; // skip the chunk-size line
          resolve({ statusCode, headers, body });
        });
        socket.on("error", reject);
      });

      assert.strictEqual(statusCode, 408);
      assert.strictEqual(headers.connection, "close");
      assert.deepStrictEqual(JSON.parse(body), { error: "Request timeout" });
      assert.strictEqual(errorSpy.mock.callCount(), 1);
    } finally {
      if (originalTimeoutMs === undefined) delete process.env.REQUEST_BODY_TIMEOUT_MS;
      else process.env.REQUEST_BODY_TIMEOUT_MS = originalTimeoutMs;
    }
  });

  it("Malformed JSON body returns 400, not 502", async () => {
    const errorSpy = mock.method(console, "error", () => {});
    const { res, data } = await request(
      { path: "/api/nearby-cats", method: "POST" },
      "{ location: "
    );
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(data);
    assert.match(body.error, /Expected property name or '}'/);
    assert.strictEqual(errorSpy.mock.callCount(), 1);
  });

  it("A location that fails validateLocation() returns 400 with the validation message", async () => {
    const errorSpy = mock.method(console, "error", () => {});
    const { res, data } = await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "123" } }) // Invalid length
    );
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(data);
    assert.strictEqual(
      body.error,
      "Provide a five-digit postal code or valid latitude and longitude."
    );
    assert.strictEqual(errorSpy.mock.callCount(), 1);
  });

  it("allows requests under the per-IP limit, then rejects further ones with 429", async () => {
    mock.method(console, "error", () => {});
    // An invalid ZIP is a cheap, fast 400 -- rate limiting is checked before
    // the body is even parsed, so what the request would otherwise return
    // doesn't matter here.
    const badBody = JSON.stringify({ location: { postalcode: "123" } });
    for (let i = 0; i < 30; i++) {
      const { res } = await request({ path: "/api/nearby-cats", method: "POST" }, badBody);
      assert.strictEqual(
        res.statusCode,
        400,
        `request ${i + 1} of 30 should not be rate-limited yet`
      );
    }
    const { res, data } = await request({ path: "/api/nearby-cats", method: "POST" }, badBody);
    assert.strictEqual(res.statusCode, 429);
    assert.ok(Number(res.headers["retry-after"]) > 0);
    assert.strictEqual(
      res.headers.connection,
      "close",
      "the unread body makes the connection unsafe to reuse"
    );
    assert.deepStrictEqual(JSON.parse(data), {
      error: "Too many requests. Please try again later."
    });
  });

  it("scopes the rate limit per client IP (via X-Forwarded-For), not globally", async () => {
    mock.method(console, "error", () => {});
    const badBody = JSON.stringify({ location: { postalcode: "123" } });
    for (let i = 0; i < 30; i++) {
      await request(
        { path: "/api/nearby-cats", method: "POST", headers: { "X-Forwarded-For": "1.2.3.4" } },
        badBody
      );
    }
    const limited = await request(
      { path: "/api/nearby-cats", method: "POST", headers: { "X-Forwarded-For": "1.2.3.4" } },
      badBody
    );
    assert.strictEqual(limited.res.statusCode, 429);

    const otherIp = await request(
      { path: "/api/nearby-cats", method: "POST", headers: { "X-Forwarded-For": "5.6.7.8" } },
      badBody
    );
    assert.strictEqual(
      otherIp.res.statusCode,
      400,
      "a different client IP must not be affected by another IP's rate limit"
    );
  });

  it("does not rate-limit OPTIONS preflight or /healthz once /api/nearby-cats is limited", async () => {
    mock.method(console, "error", () => {});
    const badBody = JSON.stringify({ location: { postalcode: "123" } });
    for (let i = 0; i < 31; i++) {
      await request({ path: "/api/nearby-cats", method: "POST" }, badBody);
    }
    const optionsRes = await request({ path: "/api/nearby-cats", method: "OPTIONS" });
    assert.strictEqual(optionsRes.res.statusCode, 204);
    const healthRes = await request({ path: "/healthz", method: "GET" });
    assert.strictEqual(healthRes.res.statusCode, 200);
  });

  it("Different page numbers for the same location are cached independently", async () => {
    process.env.RG_API_KEY = "test-key";
    let fetchCalls = 0;
    mock.method(global, "fetch", async () => {
      fetchCalls++;
      return { ok: true, json: async () => ({ data: [], included: [] }) };
    });

    const page1 = await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "12345" }, page: 1 })
    );
    assert.strictEqual(JSON.parse(page1.data).cached, false);
    assert.strictEqual(fetchCalls, 4); // RADIUS_STEPS triggers 4 fetches if no results

    const page2 = await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "12345" }, page: 2 })
    );
    assert.strictEqual(
      JSON.parse(page2.data).cached,
      false,
      "a different page must not reuse page 1's cache entry"
    );
    assert.strictEqual(fetchCalls, 8);

    // Re-requesting page 1 within CACHE_MS should still hit its own entry
    const page1Again = await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "12345" }, page: 1 })
    );
    assert.strictEqual(JSON.parse(page1Again.data).cached, true);
    assert.strictEqual(fetchCalls, 8);
  });

  it("Forwards the requested page number to the RescueGroups API", async () => {
    process.env.RG_API_KEY = "test-key";
    const pagesRequested = [];
    mock.method(global, "fetch", async (url) => {
      pagesRequested.push(new URL(url).searchParams.get("page"));
      return { ok: true, json: async () => ({ data: [], included: [] }) };
    });

    await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "54321" }, page: 3 })
    );
    assert.deepEqual(pagesRequested, ["3", "3", "3", "3"]);
  });

  it("An omitted or invalid page defaults to page 1", async () => {
    process.env.RG_API_KEY = "test-key";
    const pagesRequested = [];
    mock.method(global, "fetch", async (url) => {
      pagesRequested.push(new URL(url).searchParams.get("page"));
      return { ok: true, json: async () => ({ data: [], included: [] }) };
    });

    await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "54322" }, page: -5 })
    );
    assert.deepEqual(pagesRequested, ["1", "1", "1", "1"]);
  });

  it("Mock findNearbyCats failing returns 502 with the generic error message", async () => {
    process.env.RG_API_KEY = "test-key";
    mock.method(global, "fetch", async () => {
      throw new Error("Raw upstream crash");
    });
    const errorSpy = mock.method(console, "error", () => {});

    const { res, data } = await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "12345" } })
    );

    assert.strictEqual(res.statusCode, 502);
    const body = JSON.parse(data);
    assert.strictEqual(body.error, "Unable to refresh nearby cats right now.");
    assert.strictEqual(errorSpy.mock.callCount(), 1);
    const [label, logPayload] = errorSpy.mock.calls[0].arguments;
    assert.strictEqual(label, "[tabby-server]");
    assert.strictEqual(logPayload.status, 502);
    assert.strictEqual(logPayload.message, "Raw upstream crash");
  });

  it("RescueGroups rejecting an unrecognized ZIP returns 400 with the real detail, not a generic 502", async () => {
    process.env.RG_API_KEY = "test-key";
    mock.method(global, "fetch", async () => ({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => ({ errors: [{ detail: "97703 is not a recognized postalcode" }] })
    }));
    const errorSpy = mock.method(console, "error", () => {});

    const { res, data } = await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "97703" } })
    );

    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(data);
    assert.strictEqual(body.error, "RescueGroups HTTP 400: 97703 is not a recognized postalcode");
    assert.strictEqual(errorSpy.mock.callCount(), 1);
    const [, logPayload] = errorSpy.mock.calls[0].arguments;
    assert.strictEqual(logPayload.status, 400);
  });
});

describe("POST /api/validate-cats (issue #79)", () => {
  let port;

  beforeEach(async () => {
    cache.clear();
    resetRateLimitsForTests();
    resetAlertStateForTests();
    await new Promise((resolve) => server.listen(0, resolve));
    port = server.address().port;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    mock.restoreAll();
  });

  const request = (options, body = null) =>
    new Promise((resolve, reject) => {
      const req = http.request({ ...options, hostname: "127.0.0.1", port }, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ res, data }));
      });
      req.on("error", reject);
      if (body !== null) req.write(body);
      req.end();
    });
  const validate = (ids) =>
    request({ path: "/api/validate-cats", method: "POST" }, JSON.stringify({ ids }));

  it("returns the ids RescueGroups still lists as available, with CORS headers", async () => {
    process.env.RG_API_KEY = "test-key";
    const fetchSpy = mock.method(global, "fetch", async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "101" }] })
    }));

    const { res, data } = await validate(["101", "202"]);

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(JSON.parse(data), { availableIds: ["101"] });
    assert.ok(res.headers["access-control-allow-origin"]);
    assert.strictEqual(fetchSpy.mock.callCount(), 1, "one RescueGroups request per call");
    const [url, options] = fetchSpy.mock.calls[0].arguments;
    assert.match(url, /available\/cats\/haspic/);
    assert.deepStrictEqual(JSON.parse(options.body).data.filters, [
      { fieldName: "animals.id", operation: "equal", criteria: ["101", "202"] }
    ]);
  });

  it("is never served from the response cache, and does not populate it", async () => {
    process.env.RG_API_KEY = "test-key";
    const fetchSpy = mock.method(global, "fetch", async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [] })
    }));

    await validate(["101"]);
    await validate(["101"]);

    assert.strictEqual(fetchSpy.mock.callCount(), 2, "availability is only useful fresh");
    assert.strictEqual(cache.size, 0);
  });

  it("returns 405 with an Allow header for a non-POST method", async () => {
    const { res } = await request({ path: "/api/validate-cats", method: "GET" });
    assert.strictEqual(res.statusCode, 405);
    assert.strictEqual(res.headers.allow, "POST");
  });

  it("answers the OPTIONS preflight", async () => {
    const { res } = await request({ path: "/api/validate-cats", method: "OPTIONS" });
    assert.strictEqual(res.statusCode, 204);
  });

  it("rejects invalid ids with a 400 and never calls RescueGroups", async () => {
    process.env.RG_API_KEY = "test-key";
    mock.method(console, "error", () => {});
    const fetchSpy = mock.method(global, "fetch", async () => ({
      ok: true,
      json: async () => ({ data: [] })
    }));

    for (const ids of [
      undefined,
      "101",
      [],
      ["abc"],
      ["101", null],
      Array.from({ length: 101 }, (_, i) => String(i + 1))
    ]) {
      const { res, data } = await validate(ids);
      assert.strictEqual(
        res.statusCode,
        400,
        `ids=${JSON.stringify(ids)?.slice(0, 40)} should be a 400`
      );
      assert.strictEqual(JSON.parse(data).error, "Provide 1 to 100 numeric animal ids.");
    }
    assert.strictEqual(fetchSpy.mock.callCount(), 0);
  });

  it("returns 400 for a malformed JSON body, and for a body that is JSON null", async () => {
    mock.method(console, "error", () => {});
    const malformed = await request({ path: "/api/validate-cats", method: "POST" }, "{not json");
    assert.strictEqual(malformed.res.statusCode, 400);
    const nullBody = await request({ path: "/api/validate-cats", method: "POST" }, "null");
    assert.strictEqual(nullBody.res.statusCode, 400);
  });

  it("returns 502 with the generic message when RescueGroups fails", async () => {
    process.env.RG_API_KEY = "test-key";
    mock.method(global, "fetch", async () => {
      throw new Error("Raw upstream crash");
    });
    const errorSpy = mock.method(console, "error", () => {});

    const { res, data } = await validate(["101"]);

    assert.strictEqual(res.statusCode, 502);
    assert.strictEqual(JSON.parse(data).error, "Unable to refresh nearby cats right now.");
    assert.strictEqual(errorSpy.mock.calls[0].arguments[1].message, "Raw upstream crash");
  });

  it("shares the per-IP rate limit with /api/nearby-cats", async () => {
    mock.method(console, "error", () => {});
    const badNearby = JSON.stringify({ location: { postalcode: "123" } });
    for (let i = 0; i < 15; i++)
      await request({ path: "/api/nearby-cats", method: "POST" }, badNearby);
    for (let i = 0; i < 15; i++) {
      const { res } = await validate(["abc"]);
      assert.strictEqual(res.statusCode, 400, `request ${i + 16} of 30 is still within the limit`);
    }

    const { res } = await validate(["abc"]);
    assert.strictEqual(res.statusCode, 429);
    const nearby = await request({ path: "/api/nearby-cats", method: "POST" }, badNearby);
    assert.strictEqual(nearby.res.statusCode, 429, "one shared budget, not one per route");
  });

  it("still 404s a path that only starts with the route name", async () => {
    const { res } = await request({ path: "/api/validate-cats/extra", method: "POST" }, "{}");
    assert.strictEqual(res.statusCode, 404);
  });
});

describe("upstream failure alerting", () => {
  let port;
  const webhookUrl = "https://discord.com/api/webhooks/test/token";

  beforeEach(async () => {
    cache.clear();
    resetRateLimitsForTests();
    resetAlertStateForTests();
    process.env.RG_API_KEY = "test-key";
    await new Promise((resolve) => server.listen(0, resolve));
    port = server.address().port;
  });

  afterEach(async () => {
    delete process.env.ALERT_WEBHOOK_URL;
    await new Promise((resolve) => server.close(resolve));
    mock.restoreAll();
  });

  const request = (options, body = null) => {
    return new Promise((resolve, reject) => {
      const req = http.request({ ...options, hostname: "127.0.0.1", port }, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ res, data }));
      });
      req.on("error", reject);
      if (body !== null) req.write(body);
      req.end();
    });
  };

  it("does not alert when ALERT_WEBHOOK_URL is unset, even well past the threshold", async () => {
    let fetchCallCount = 0;
    mock.method(global, "fetch", async () => {
      fetchCallCount++;
      throw new Error("fetch failed");
    });
    for (let i = 0; i < 8; i++) {
      await request(
        { path: "/api/nearby-cats", method: "POST" },
        JSON.stringify({ location: { postalcode: String(20000 + i) } })
      );
    }
    // Exactly one fetch per request (the RescueGroups call) — no extra calls
    // sneaking in for a webhook alert that should never fire when unset.
    assert.equal(
      fetchCallCount,
      8,
      "no ALERT_WEBHOOK_URL means alerting is a no-op, not an extra fetch call"
    );
  });

  it("does not alert below the threshold (4 failures)", async () => {
    process.env.ALERT_WEBHOOK_URL = webhookUrl;
    let webhookCallCount = 0;
    mock.method(global, "fetch", async (url) => {
      if (typeof url === "string" && url.startsWith(webhookUrl)) {
        webhookCallCount++;
        return { ok: true, json: async () => ({}) };
      }
      throw new Error("fetch failed");
    });
    for (let i = 0; i < 4; i++) {
      await request(
        { path: "/api/nearby-cats", method: "POST" },
        JSON.stringify({ location: { postalcode: String(30000 + i) } })
      );
    }
    assert.equal(webhookCallCount, 0);
  });

  it("alerts exactly once when 5 failures land within the window", async () => {
    process.env.ALERT_WEBHOOK_URL = webhookUrl;
    let webhookCallCount = 0;
    let lastBody = null;
    mock.method(global, "fetch", async (url, opts) => {
      if (typeof url === "string" && url.startsWith(webhookUrl)) {
        webhookCallCount++;
        lastBody = JSON.parse(opts.body);
        return { ok: true, json: async () => ({}) };
      }
      throw new Error("fetch failed");
    });
    for (let i = 0; i < 5; i++) {
      await request(
        { path: "/api/nearby-cats", method: "POST" },
        JSON.stringify({ location: { postalcode: String(40000 + i) } })
      );
    }
    assert.equal(
      webhookCallCount,
      1,
      "the 5th failure should cross the threshold and fire exactly one alert"
    );
    assert.ok(lastBody.content.includes("5 upstream failures"));
    assert.ok(lastBody.content.includes("fetch failed"));

    // A 6th failure right after should NOT re-alert (cooldown).
    await request(
      { path: "/api/nearby-cats", method: "POST" },
      JSON.stringify({ location: { postalcode: "49999" } })
    );
    assert.equal(
      webhookCallCount,
      1,
      "the cooldown should suppress a second alert immediately after the first"
    );
  });

  it("does not count routine 4xx validation errors toward the alert threshold", async () => {
    process.env.ALERT_WEBHOOK_URL = webhookUrl;
    let webhookCallCount = 0;
    mock.method(global, "fetch", async (url) => {
      if (typeof url === "string" && url.startsWith(webhookUrl)) {
        webhookCallCount++;
        return { ok: true, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({ data: [], included: [] }) };
    });
    // Invalid ZIPs never even reach fetch — they fail validation with 400.
    for (let i = 0; i < 8; i++) {
      await request(
        { path: "/api/nearby-cats", method: "POST" },
        JSON.stringify({ location: { postalcode: "12" } })
      );
    }
    assert.equal(
      webhookCallCount,
      0,
      "4xx validation failures are not upstream failures and must not trigger an alert"
    );
  });

  it("a webhook call failing does not affect the client-facing response", async () => {
    process.env.ALERT_WEBHOOK_URL = webhookUrl;
    mock.method(global, "fetch", async (url) => {
      if (typeof url === "string" && url.startsWith(webhookUrl))
        throw new Error("webhook unreachable");
      throw new Error("fetch failed");
    });
    let lastRes;
    for (let i = 0; i < 5; i++) {
      const { res } = await request(
        { path: "/api/nearby-cats", method: "POST" },
        JSON.stringify({ location: { postalcode: String(50000 + i) } })
      );
      lastRes = res;
    }
    assert.strictEqual(
      lastRes.statusCode,
      502,
      "the real request still gets its normal error response even if the alert webhook itself fails"
    );
  });
});
