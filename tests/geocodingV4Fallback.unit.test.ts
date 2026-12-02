import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@googlemaps/google-maps-services-js";
import { GoogleMapsTools } from "../src/services/toolclass.js";
import { BatchGeocode } from "../src/tools/maps/batchGeocode.js";
import { Geocode } from "../src/tools/maps/geocode.js";
import { ReverseGeocode } from "../src/tools/maps/reverseGeocode.js";
import { runWithContext } from "../src/utils/requestContext.js";

function createLegacyError(status: number, apiStatus?: string, errorMessage?: string) {
  const err = new Error(`Request failed with status code ${status}`) as Error & {
    response: { status: number; data: { status?: string; error_message?: string } };
  };
  err.response = {
    status,
    data: {
      ...(apiStatus ? { status: apiStatus } : {}),
      ...(errorMessage ? { error_message: errorMessage } : {}),
    },
  };
  return err;
}

const LEGACY_GEOCODE_RESPONSE = {
  data: {
    status: "OK",
    results: [
      {
        formatted_address: "4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan",
        place_id: "ChIJCewJkL2LGGAR3Qmk0vCTGkg",
        geometry: {
          location: { lat: 35.6585805, lng: 139.7454329 },
        },
      },
    ],
  },
};

const LEGACY_REVERSE_GEOCODE_RESPONSE = {
  data: {
    status: "OK",
    results: [
      {
        formatted_address: "4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan",
        place_id: "ChIJCewJkL2LGGAR3Qmk0vCTGkg",
        address_components: [
          { long_name: "Japan", short_name: "JP", types: ["country", "political"] },
          { long_name: "Tokyo", short_name: "Tokyo", types: ["administrative_area_level_1", "political"] },
        ],
      },
    ],
  },
};

const V4_GEOCODE_RESPONSE = {
  results: [
    {
      place: "places/ChIJCewJkL2LGGAR3Qmk0vCTGkg",
      placeId: "ChIJCewJkL2LGGAR3Qmk0vCTGkg",
      location: { latitude: 35.6585805, longitude: 139.7454329 },
      formattedAddress: "4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan",
      addressComponents: [
        { longText: "Japan", shortText: "JP", types: ["country", "political"], languageCode: "en" },
        {
          longText: "Tokyo",
          shortText: "Tokyo",
          types: ["administrative_area_level_1", "political"],
          languageCode: "en",
        },
      ],
    },
  ],
};

test("geocode uses legacy Geocoding API when it succeeds without calling v4", async () => {
  const originalFetch = globalThis.fetch;
  const originalGeocode = Client.prototype.geocode;
  let fetchCalled = false;

  Client.prototype.geocode = (async () => LEGACY_GEOCODE_RESPONSE) as unknown as typeof Client.prototype.geocode;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error("v4 fetch should not be called when legacy succeeds");
  }) as unknown as typeof globalThis.fetch;

  try {
    const tools = new GoogleMapsTools("test-standard-key");
    const result = await tools.geocode("Tokyo Tower");

    assert.equal(fetchCalled, false);
    assert.deepEqual(result, {
      location: { lat: 35.6585805, lng: 139.7454329 },
      formatted_address: "4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan",
      place_id: "ChIJCewJkL2LGGAR3Qmk0vCTGkg",
    });
  } finally {
    Client.prototype.geocode = originalGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("geocode falls back to Geocoding API v4 on HTTP 403 and preserves output shape", async () => {
  const originalFetch = globalThis.fetch;
  const originalGeocode = Client.prototype.geocode;
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};

  Client.prototype.geocode = (async () => {
    throw createLegacyError(403, "REQUEST_DENIED", "This API key is not authorized to use this service or API.");
  }) as unknown as typeof Client.prototype.geocode;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    return new Response(JSON.stringify(V4_GEOCODE_RESPONSE), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof globalThis.fetch;

  try {
    const tools = new GoogleMapsTools("test-demo-key");
    const result = await tools.geocode("Unit 3/42 Collins St #5, Tokyo");

    const parsedUrl = new URL(capturedUrl);
    assert.equal(parsedUrl.origin + parsedUrl.pathname, "https://geocode.googleapis.com/v4/geocode/address");
    assert.equal(parsedUrl.searchParams.get("addressQuery"), "Unit 3/42 Collins St #5, Tokyo");
    assert.equal(parsedUrl.searchParams.get("languageCode"), "en");
    assert.equal(capturedHeaders["X-Goog-Api-Key"], "test-demo-key");

    assert.deepEqual(result, {
      location: { lat: 35.6585805, lng: 139.7454329 },
      formatted_address: "4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan",
      place_id: "ChIJCewJkL2LGGAR3Qmk0vCTGkg",
    });
  } finally {
    Client.prototype.geocode = originalGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("geocode falls back on REQUEST_DENIED and derives place_id from place resource when placeId is omitted", async () => {
  const originalFetch = globalThis.fetch;
  const originalGeocode = Client.prototype.geocode;

  Client.prototype.geocode = (async () => {
    throw createLegacyError(200, "REQUEST_DENIED");
  }) as unknown as typeof Client.prototype.geocode;

  globalThis.fetch = (async () => {
    return new Response(
      JSON.stringify({
        results: [
          {
            place: "places/ChIJFallbackPlaceId",
            location: {},
            formattedAddress: "Null Island",
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as unknown as typeof globalThis.fetch;

  try {
    const tools = new GoogleMapsTools("test-demo-key");
    const result = await tools.geocode("Null Island");

    assert.deepEqual(result, {
      location: { lat: 0, lng: 0 },
      formatted_address: "Null Island",
      place_id: "ChIJFallbackPlaceId",
    });
  } finally {
    Client.prototype.geocode = originalGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("geocode reuses Geocoding API v4 on subsequent calls for the same instance", async () => {
  const originalFetch = globalThis.fetch;
  const originalGeocode = Client.prototype.geocode;
  let legacyCalls = 0;
  let v4Calls = 0;

  Client.prototype.geocode = (async () => {
    legacyCalls += 1;
    throw createLegacyError(403, "REQUEST_DENIED");
  }) as unknown as typeof Client.prototype.geocode;

  globalThis.fetch = (async () => {
    v4Calls += 1;
    return new Response(JSON.stringify(V4_GEOCODE_RESPONSE), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof globalThis.fetch;

  try {
    const tools = new GoogleMapsTools("test-demo-key");
    await tools.geocode("Tokyo Tower");
    await tools.geocode("Shibuya Station");

    assert.equal(legacyCalls, 1);
    assert.equal(v4Calls, 2);
  } finally {
    Client.prototype.geocode = originalGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("geocode does not fall back to v4 on non-403 legacy errors", async () => {
  const originalFetch = globalThis.fetch;
  const originalGeocode = Client.prototype.geocode;
  let fetchCalled = false;

  Client.prototype.geocode = (async () => {
    throw createLegacyError(429, "OVER_QUERY_LIMIT");
  }) as unknown as typeof Client.prototype.geocode;

  globalThis.fetch = (async () => {
    fetchCalled = true;
    return new Response(JSON.stringify(V4_GEOCODE_RESPONSE), { status: 200 });
  }) as unknown as typeof globalThis.fetch;

  try {
    const tools = new GoogleMapsTools("test-standard-key");
    await assert.rejects(
      async () => {
        await tools.geocode("Tokyo Tower");
      },
      (err: Error) => {
        assert.equal(err.message.includes("quota exceeded"), true);
        return true;
      }
    );
    assert.equal(fetchCalled, false);
  } finally {
    Client.prototype.geocode = originalGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("geocode reports a clean error without double-wrapping when both legacy and v4 return 403", async () => {
  const originalFetch = globalThis.fetch;
  const originalGeocode = Client.prototype.geocode;

  Client.prototype.geocode = (async () => {
    throw createLegacyError(403, "REQUEST_DENIED");
  }) as unknown as typeof Client.prototype.geocode;

  globalThis.fetch = (async () => {
    return new Response(
      JSON.stringify({
        error: {
          code: 403,
          message: "Permission denied on the service.",
          status: "PERMISSION_DENIED",
        },
      }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }) as unknown as typeof globalThis.fetch;

  try {
    const tools = new GoogleMapsTools("invalid-key");
    await assert.rejects(
      async () => {
        await tools.geocode("Tokyo Tower");
      },
      (err: Error) => {
        const prefixCount = err.message.split('Failed to geocode address "Tokyo Tower":').length - 1;
        assert.equal(prefixCount, 1);
        assert.equal(err.message.includes("Permission denied on the service."), true);
        return true;
      }
    );
  } finally {
    Client.prototype.geocode = originalGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("reverseGeocode uses legacy API when it succeeds without calling v4", async () => {
  const originalFetch = globalThis.fetch;
  const originalReverseGeocode = Client.prototype.reverseGeocode;
  let fetchCalled = false;

  Client.prototype.reverseGeocode = (async () =>
    LEGACY_REVERSE_GEOCODE_RESPONSE) as unknown as typeof Client.prototype.reverseGeocode;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error("v4 fetch should not be called when legacy succeeds");
  }) as unknown as typeof globalThis.fetch;

  try {
    const tools = new GoogleMapsTools("test-standard-key");
    const result = await tools.reverseGeocode(35.6585805, 139.7454329);

    assert.equal(fetchCalled, false);
    assert.deepEqual(result, {
      formatted_address: "4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan",
      place_id: "ChIJCewJkL2LGGAR3Qmk0vCTGkg",
      address_components: [
        { long_name: "Japan", short_name: "JP", types: ["country", "political"] },
        { long_name: "Tokyo", short_name: "Tokyo", types: ["administrative_area_level_1", "political"] },
      ],
    });
  } finally {
    Client.prototype.reverseGeocode = originalReverseGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("reverseGeocode falls back to Geocoding API v4 on HTTP 403 and maps addressComponents", async () => {
  const originalFetch = globalThis.fetch;
  const originalReverseGeocode = Client.prototype.reverseGeocode;
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};

  Client.prototype.reverseGeocode = (async () => {
    throw createLegacyError(403, "REQUEST_DENIED");
  }) as unknown as typeof Client.prototype.reverseGeocode;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    return new Response(JSON.stringify(V4_GEOCODE_RESPONSE), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof globalThis.fetch;

  try {
    const tools = new GoogleMapsTools("test-demo-key");
    const result = await tools.reverseGeocode(35.6585805, 139.7454329);

    const parsedUrl = new URL(capturedUrl);
    assert.equal(parsedUrl.origin + parsedUrl.pathname, "https://geocode.googleapis.com/v4/geocode/location");
    assert.equal(parsedUrl.searchParams.get("location.latitude"), "35.6585805");
    assert.equal(parsedUrl.searchParams.get("location.longitude"), "139.7454329");
    assert.equal(parsedUrl.searchParams.get("languageCode"), "en");
    assert.equal(capturedHeaders["X-Goog-Api-Key"], "test-demo-key");

    assert.deepEqual(result, {
      formatted_address: "4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan",
      place_id: "ChIJCewJkL2LGGAR3Qmk0vCTGkg",
      address_components: [
        { long_name: "Japan", short_name: "JP", types: ["country", "political"] },
        { long_name: "Tokyo", short_name: "Tokyo", types: ["administrative_area_level_1", "political"] },
      ],
    });
  } finally {
    Client.prototype.reverseGeocode = originalReverseGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("reverseGeocode handles empty v4 response cleanly", async () => {
  const originalFetch = globalThis.fetch;
  const originalReverseGeocode = Client.prototype.reverseGeocode;

  Client.prototype.reverseGeocode = (async () => {
    throw createLegacyError(403, "REQUEST_DENIED");
  }) as unknown as typeof Client.prototype.reverseGeocode;

  globalThis.fetch = (async () => {
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof globalThis.fetch;

  try {
    const tools = new GoogleMapsTools("test-demo-key");
    await assert.rejects(
      async () => {
        await tools.reverseGeocode(0, 0);
      },
      (err: Error) => {
        assert.equal(err.message.includes("No address found for coordinates: (0, 0)"), true);
        return true;
      }
    );
  } finally {
    Client.prototype.reverseGeocode = originalReverseGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("MCP geocode, reverse_geocode, and batch_geocode tools work via v4 fallback on 403", async () => {
  const originalFetch = globalThis.fetch;
  const originalGeocode = Client.prototype.geocode;
  const originalReverseGeocode = Client.prototype.reverseGeocode;

  Client.prototype.geocode = (async () => {
    throw createLegacyError(403, "REQUEST_DENIED");
  }) as unknown as typeof Client.prototype.geocode;
  Client.prototype.reverseGeocode = (async () => {
    throw createLegacyError(403, "REQUEST_DENIED");
  }) as unknown as typeof Client.prototype.reverseGeocode;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/v4/geocode/address") {
      const query = url.searchParams.get("addressQuery");
      if (query === "Tokyo Tower") {
        return new Response(JSON.stringify(V4_GEOCODE_RESPONSE), { status: 200 });
      }
      if (query === "Taipei 101") {
        return new Response(
          JSON.stringify({
            results: [
              {
                placeId: "ChIJH56c2S2rQjQRphD9VCSXNoI",
                location: { latitude: 25.0339639, longitude: 121.5644722 },
                formattedAddress: "No. 7, Section 5, Xinyi Rd, Xinyi District, Taipei City, Taiwan 110",
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }
    if (url.pathname === "/v4/geocode/location") {
      return new Response(JSON.stringify(V4_GEOCODE_RESPONSE), { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  }) as unknown as typeof globalThis.fetch;

  try {
    await runWithContext({ apiKey: "test-demo-key" }, async () => {
      // 1. maps_geocode
      const geocodeToolResult = await Geocode.ACTION({ address: "Tokyo Tower" });
      assert.equal(geocodeToolResult.isError, false);
      assert.deepEqual(JSON.parse(geocodeToolResult.content[0].text), {
        location: { lat: 35.6585805, lng: 139.7454329 },
        formatted_address: "4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan",
        place_id: "ChIJCewJkL2LGGAR3Qmk0vCTGkg",
      });

      // 2. maps_reverse_geocode
      const reverseToolResult = await ReverseGeocode.ACTION({ latitude: 35.6585805, longitude: 139.7454329 });
      assert.equal(reverseToolResult.isError, false);
      assert.deepEqual(JSON.parse(reverseToolResult.content[0].text), {
        formatted_address: "4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan",
        place_id: "ChIJCewJkL2LGGAR3Qmk0vCTGkg",
        address_components: [
          { long_name: "Japan", short_name: "JP", types: ["country", "political"] },
          { long_name: "Tokyo", short_name: "Tokyo", types: ["administrative_area_level_1", "political"] },
        ],
      });

      // 3. maps_batch_geocode (2 valid + 1 not found)
      const batchToolResult = await BatchGeocode.ACTION({
        addresses: ["Tokyo Tower", "Taipei 101", "Nonexistent Address"],
      });
      assert.equal(batchToolResult.isError, false);
      const batchParsed = JSON.parse(batchToolResult.content[0].text);
      assert.equal(batchParsed.total, 3);
      assert.equal(batchParsed.succeeded, 2);
      assert.equal(batchParsed.failed, 1);
      assert.equal(batchParsed.results[0].success, true);
      assert.equal(batchParsed.results[0].data.location.lat, 35.6585805);
      assert.equal(batchParsed.results[1].success, true);
      assert.equal(batchParsed.results[1].data.location.lat, 25.0339639);
      assert.equal(batchParsed.results[2].success, false);
      assert.equal(batchParsed.results[2].error.includes('No location found for address: "Nonexistent Address"'), true);
    });
  } finally {
    Client.prototype.geocode = originalGeocode;
    Client.prototype.reverseGeocode = originalReverseGeocode;
    globalThis.fetch = originalFetch;
  }
});

test("MCP batch_geocode preserves legacy API behavior when legacy succeeds", async () => {
  const originalFetch = globalThis.fetch;
  const originalGeocode = Client.prototype.geocode;
  let fetchCalled = false;

  Client.prototype.geocode = (async () => LEGACY_GEOCODE_RESPONSE) as unknown as typeof Client.prototype.geocode;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error("v4 fetch should not be called when legacy succeeds");
  }) as unknown as typeof globalThis.fetch;

  try {
    await runWithContext({ apiKey: "test-standard-key" }, async () => {
      const batchToolResult = await BatchGeocode.ACTION({ addresses: ["Tokyo Tower"] });
      assert.equal(batchToolResult.isError, false);
      const batchParsed = JSON.parse(batchToolResult.content[0].text);
      assert.equal(batchParsed.total, 1);
      assert.equal(batchParsed.succeeded, 1);
      assert.equal(batchParsed.failed, 0);
      assert.equal(batchParsed.results[0].data.place_id, "ChIJCewJkL2LGGAR3Qmk0vCTGkg");
    });
    assert.equal(fetchCalled, false);
  } finally {
    Client.prototype.geocode = originalGeocode;
    globalThis.fetch = originalFetch;
  }
});
