import { test, expect, describe, beforeEach, afterEach, mock, spyOn } from "bun:test"
import {
  sleep,
  fetchWithRetry,
  mapDatabricksError,
  validateDatabricksConfig,
  normalizeHost,
  DatabricksError,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RETRIES,
} from "../../../src/provider/databricks/utils"

/**
 * Create a mock fetch function compatible with globalThis.fetch type
 */
function createMockFetch(impl: (...args: any[]) => Promise<Response | never>): typeof fetch {
  const fn = mock(impl) as unknown as typeof fetch
  ;(fn as any).preconnect = () => {}
  return fn
}

describe("sleep", () => {
  test("resolves after specified milliseconds", async () => {
    const start = Date.now()
    await sleep(50)
    const elapsed = Date.now() - start
    expect(elapsed).toBeGreaterThanOrEqual(45) // Allow some variance
    expect(elapsed).toBeLessThan(150)
  })
})

describe("mapDatabricksError", () => {
  test("returns correct message for 401", () => {
    const result = mapDatabricksError(401)
    expect(result).toContain("Authentication failed")
    expect(result).toContain("opencode providers login")
  })

  test("returns correct message for 403", () => {
    const result = mapDatabricksError(403)
    expect(result).toContain("Permission denied")
  })

  test("returns correct message for 404", () => {
    const result = mapDatabricksError(404)
    expect(result).toContain("not found")
  })

  test("returns correct message for 429", () => {
    const result = mapDatabricksError(429)
    expect(result).toContain("Rate limited")
  })

  test("returns correct message for 500", () => {
    const result = mapDatabricksError(500)
    expect(result).toContain("server error")
  })

  test("returns correct message for 502", () => {
    const result = mapDatabricksError(502)
    expect(result).toContain("Bad gateway")
  })

  test("returns correct message for 503", () => {
    const result = mapDatabricksError(503)
    expect(result).toContain("Service unavailable")
  })

  test("returns correct message for 504", () => {
    const result = mapDatabricksError(504)
    expect(result).toContain("Gateway timeout")
  })

  test("returns generic message for unknown status", () => {
    const result = mapDatabricksError(418)
    expect(result).toContain("418")
  })

  test("includes error detail from body.error.message", () => {
    const body = { error: { message: "Detailed error info" } }
    const result = mapDatabricksError(500, body)
    expect(result).toContain("Detailed error info")
  })

  test("includes error detail from body.message", () => {
    const body = { message: "Another error detail" }
    const result = mapDatabricksError(500, body)
    expect(result).toContain("Another error detail")
  })

  test("includes error detail from body.error_description", () => {
    const body = { error_description: "OAuth error detail" }
    const result = mapDatabricksError(401, body)
    expect(result).toContain("OAuth error detail")
  })
})

describe("DatabricksError", () => {
  test("creates error with all properties", () => {
    const error = new DatabricksError("Test message", 401, "AUTH_FAILED", { extra: "data" })
    expect(error.message).toBe("Test message")
    expect(error.status).toBe(401)
    expect(error.code).toBe("AUTH_FAILED")
    expect(error.details).toEqual({ extra: "data" })
    expect(error.name).toBe("DatabricksError")
  })

  test("creates error with default code", () => {
    const error = new DatabricksError("Test", 500)
    expect(error.code).toBe("DATABRICKS_ERROR")
  })

  test("is instance of Error", () => {
    const error = new DatabricksError("Test", 500)
    expect(error instanceof Error).toBe(true)
    expect(error instanceof DatabricksError).toBe(true)
  })
})

describe("validateDatabricksConfig", () => {
  test("accepts valid config with HTTPS host", () => {
    expect(() =>
      validateDatabricksConfig({
        host: "https://test-workspace.cloud.databricks.com",
      })
    ).not.toThrow()
  })

  test("throws for HTTP host", () => {
    expect(() =>
      validateDatabricksConfig({
        host: "http://test-workspace.cloud.databricks.com",
      })
    ).toThrow("must use HTTPS")
  })

  test("throws for host with API path", () => {
    expect(() =>
      validateDatabricksConfig({
        host: "https://test.cloud.databricks.com/api/2.0/something",
      })
    ).toThrow("workspace URL only")
  })

  test("throws for host with serving-endpoints path", () => {
    expect(() =>
      validateDatabricksConfig({
        host: "https://test.cloud.databricks.com/serving-endpoints/model",
      })
    ).toThrow("workspace URL only")
  })

  test("validates UC Functions - requires catalog", () => {
    expect(() =>
      validateDatabricksConfig({
        mcp: {
          productVersion: "1.0.0",
          functions: [{ catalog: "", schema: "test" }],
        },
      })
    ).toThrow("missing 'catalog'")
  })

  test("validates UC Functions - requires schema", () => {
    expect(() =>
      validateDatabricksConfig({
        mcp: {
          productVersion: "1.0.0",
          functions: [{ catalog: "main", schema: "" }],
        },
      })
    ).toThrow("missing 'schema'")
  })

  test("validates Vector Search - requires catalog", () => {
    expect(() =>
      validateDatabricksConfig({
        mcp: {
          productVersion: "1.0.0",
          vectorSearch: [{ catalog: "", schema: "test" }],
        },
      })
    ).toThrow("missing 'catalog'")
  })

  test("validates Vector Search - requires schema", () => {
    expect(() =>
      validateDatabricksConfig({
        mcp: {
          productVersion: "1.0.0",
          vectorSearch: [{ catalog: "main", schema: "" }],
        },
      })
    ).toThrow("missing 'schema'")
  })

  test("validates Genie - requires spaceId", () => {
    expect(() =>
      validateDatabricksConfig({
        mcp: {
          productVersion: "1.0.0",
          genie: [{ spaceId: "" }],
        },
      })
    ).toThrow("missing 'spaceId'")
  })

  test("accepts valid complete config", () => {
    expect(() =>
      validateDatabricksConfig({
        host: "https://test.cloud.databricks.com",
        mcp: {
          productVersion: "1.0.0",
          sql: { enabled: true },
          functions: [{ catalog: "main", schema: "default" }],
          vectorSearch: [{ catalog: "ml", schema: "vectors" }],
          genie: [{ spaceId: "space-123", name: "My Space" }],
        },
      })
    ).not.toThrow()
  })

  test("accepts empty config", () => {
    expect(() => validateDatabricksConfig({})).not.toThrow()
  })
})

describe("normalizeHost", () => {
  test("returns unchanged for valid https URL", () => {
    const result = normalizeHost("https://test.cloud.databricks.com")
    expect(result).toBe("https://test.cloud.databricks.com")
  })

  test("adds https:// if missing", () => {
    const result = normalizeHost("test.cloud.databricks.com")
    expect(result).toBe("https://test.cloud.databricks.com")
  })

  test("removes trailing slash", () => {
    const result = normalizeHost("https://test.cloud.databricks.com/")
    expect(result).toBe("https://test.cloud.databricks.com")
  })

  test("removes multiple trailing slashes", () => {
    const result = normalizeHost("https://test.cloud.databricks.com///")
    expect(result).toBe("https://test.cloud.databricks.com")
  })

  test("removes path components", () => {
    const result = normalizeHost("https://test.cloud.databricks.com/api/something")
    expect(result).toBe("https://test.cloud.databricks.com")
  })

  test("trims whitespace", () => {
    const result = normalizeHost("  https://test.cloud.databricks.com  ")
    expect(result).toBe("https://test.cloud.databricks.com")
  })

  test("handles http:// prefix (keeps as is after normalization)", () => {
    const result = normalizeHost("http://localhost:8080")
    expect(result).toBe("http://localhost:8080")
  })
})

describe("fetchWithRetry", () => {
  let originalFetch: typeof fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test("returns response on success", async () => {
    const mockResponse = new Response(JSON.stringify({ success: true }), { status: 200 })
    globalThis.fetch = createMockFetch(() => Promise.resolve(mockResponse))

    const response = await fetchWithRetry("https://test.com/api", { method: "GET" })

    expect(response.ok).toBe(true)
    expect(await response.json()).toEqual({ success: true })
  })

  test("retries on 429 status", async () => {
    let callCount = 0
    globalThis.fetch = createMockFetch(() => {
      callCount++
      if (callCount < 2) {
        return Promise.resolve(new Response("Rate limited", { status: 429 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }))
    })

    const response = await fetchWithRetry(
      "https://test.com/api",
      { method: "GET" },
      { maxRetries: 3, timeoutMs: 10000 }
    )

    expect(response.ok).toBe(true)
    expect(callCount).toBe(2)
  })

  test("retries on 500 status", async () => {
    let callCount = 0
    globalThis.fetch = createMockFetch(() => {
      callCount++
      if (callCount < 2) {
        return Promise.resolve(new Response("Server error", { status: 500 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }))
    })

    const response = await fetchWithRetry(
      "https://test.com/api",
      { method: "GET" },
      { maxRetries: 3, timeoutMs: 10000 }
    )

    expect(response.ok).toBe(true)
    expect(callCount).toBe(2)
  })

  test("does not retry on 401 status", async () => {
    let callCount = 0
    globalThis.fetch = createMockFetch(() => {
      callCount++
      return Promise.resolve(new Response("Unauthorized", { status: 401 }))
    })

    const response = await fetchWithRetry(
      "https://test.com/api",
      { method: "GET" },
      { maxRetries: 3, timeoutMs: 10000 }
    )

    expect(response.status).toBe(401)
    expect(callCount).toBe(1)
  })

  test("does not retry on 404 status", async () => {
    let callCount = 0
    globalThis.fetch = createMockFetch(() => {
      callCount++
      return Promise.resolve(new Response("Not found", { status: 404 }))
    })

    const response = await fetchWithRetry(
      "https://test.com/api",
      { method: "GET" },
      { maxRetries: 3, timeoutMs: 10000 }
    )

    expect(response.status).toBe(404)
    expect(callCount).toBe(1)
  })

  test("respects maxRetries limit", async () => {
    let callCount = 0
    globalThis.fetch = createMockFetch(() => {
      callCount++
      return Promise.resolve(new Response("Server error", { status: 500 }))
    })

    const response = await fetchWithRetry(
      "https://test.com/api",
      { method: "GET" },
      { maxRetries: 2, timeoutMs: 10000 }
    )

    expect(response.status).toBe(500)
    expect(callCount).toBe(3) // initial + 2 retries
  })

  test("retries on network error", async () => {
    let callCount = 0
    globalThis.fetch = createMockFetch(() => {
      callCount++
      if (callCount < 2) {
        return Promise.reject(new Error("Network error"))
      }
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }))
    })

    const response = await fetchWithRetry(
      "https://test.com/api",
      { method: "GET" },
      { maxRetries: 3, timeoutMs: 10000, retryOnNetworkError: true }
    )

    expect(response.ok).toBe(true)
    expect(callCount).toBe(2)
  })

  test("throws after max retries on persistent network error", async () => {
    globalThis.fetch = createMockFetch(() => Promise.reject(new Error("Network error")))

    await expect(
      fetchWithRetry(
        "https://test.com/api",
        { method: "GET" },
        { maxRetries: 1, timeoutMs: 10000, retryOnNetworkError: true }
      )
    ).rejects.toThrow("Network error")
  })
})

describe("Constants", () => {
  test("DEFAULT_TIMEOUT_MS is reasonable", () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(30000)
  })

  test("DEFAULT_MAX_RETRIES is reasonable", () => {
    expect(DEFAULT_MAX_RETRIES).toBe(3)
  })
})
