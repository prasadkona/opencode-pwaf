import { test, expect, describe, beforeEach, afterEach, mock } from "bun:test"
import {
  discoverModels,
  toOpenCodeModels,
  type DiscoveredModel,
} from "../../../src/provider/databricks/discovery"
import type { DatabricksCredentials } from "../../../src/provider/databricks/types"

/**
 * Create a mock fetch function compatible with globalThis.fetch type
 */
function createMockFetch(impl: () => Promise<Response>): typeof fetch {
  const fn = mock(impl) as unknown as typeof fetch
  ;(fn as any).preconnect = () => {}
  return fn
}

describe("discoverModels", () => {
  let originalFetch: typeof fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  const mockCredentials: DatabricksCredentials = {
    host: "https://test-workspace.cloud.databricks.com",
    getToken: async () => "test-token",
  }

  test("returns empty array when no endpoints found", async () => {
    globalThis.fetch = createMockFetch(() =>
      Promise.resolve(
        new Response(JSON.stringify({ endpoints: [] }), { status: 200 })
      )
    )

    const models = await discoverModels(mockCredentials)
    expect(models).toEqual([])
  })

  test("filters to FOUNDATION_MODEL_API endpoints only", async () => {
    globalThis.fetch = createMockFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            endpoints: [
              { name: "databricks-claude-sonnet-4", endpoint_type: "FOUNDATION_MODEL_API", task: "llm/v1/chat" },
              { name: "my-custom-model", endpoint_type: null, task: "llm/v1/chat" },
              { name: "external-model", endpoint_type: "EXTERNAL_MODEL", task: "llm/v1/chat" },
            ],
          }),
          { status: 200 }
        )
      )
    )

    const models = await discoverModels(mockCredentials, { chatOnly: true, includeExternal: false })
    
    expect(models.length).toBe(1)
    expect(models[0].id).toBe("databricks-claude-sonnet-4")
  })

  test("includes external models when requested", async () => {
    globalThis.fetch = createMockFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            endpoints: [
              { name: "databricks-claude-sonnet-4", endpoint_type: "FOUNDATION_MODEL_API", task: "llm/v1/chat" },
              { name: "external-gpt", endpoint_type: "EXTERNAL_MODEL", task: "llm/v1/chat" },
            ],
          }),
          { status: 200 }
        )
      )
    )

    const models = await discoverModels(mockCredentials, { includeExternal: true })
    
    expect(models.length).toBe(2)
  })

  test("filters to chat models only by default", async () => {
    globalThis.fetch = createMockFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            endpoints: [
              { name: "databricks-claude-sonnet-4", endpoint_type: "FOUNDATION_MODEL_API", task: "llm/v1/chat" },
              { name: "databricks-bge-large", endpoint_type: "FOUNDATION_MODEL_API", task: "llm/v1/embeddings" },
            ],
          }),
          { status: 200 }
        )
      )
    )

    const models = await discoverModels(mockCredentials)
    
    expect(models.length).toBe(1)
    expect(models[0].id).toBe("databricks-claude-sonnet-4")
  })

  test("detects model family correctly", async () => {
    globalThis.fetch = createMockFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            endpoints: [
              { name: "databricks-claude-sonnet-4", endpoint_type: "FOUNDATION_MODEL_API", task: "llm/v1/chat" },
              { name: "databricks-gpt-5", endpoint_type: "FOUNDATION_MODEL_API", task: "llm/v1/chat" },
              { name: "databricks-gemini-3-pro", endpoint_type: "FOUNDATION_MODEL_API", task: "llm/v1/chat" },
              { name: "databricks-llama-4", endpoint_type: "FOUNDATION_MODEL_API", task: "llm/v1/chat" },
            ],
          }),
          { status: 200 }
        )
      )
    )

    const models = await discoverModels(mockCredentials)
    
    const claude = models.find(m => m.id.includes("claude"))
    const gpt = models.find(m => m.id.includes("gpt"))
    const gemini = models.find(m => m.id.includes("gemini"))
    const llama = models.find(m => m.id.includes("llama"))
    
    expect(claude?.family).toBe("claude")
    expect(gpt?.family).toBe("gpt")
    expect(gemini?.family).toBe("gemini")
    expect(llama?.family).toBe("llama")
  })

  test("returns empty array on API error", async () => {
    globalThis.fetch = createMockFetch(() =>
      Promise.resolve(new Response("Unauthorized", { status: 401 }))
    )

    const models = await discoverModels(mockCredentials)
    expect(models).toEqual([])
  })

  test("returns empty array on network error", async () => {
    globalThis.fetch = createMockFetch(() => Promise.reject(new Error("Network error")))

    const models = await discoverModels(mockCredentials)
    expect(models).toEqual([])
  })

  test("formats model names correctly", async () => {
    globalThis.fetch = createMockFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            endpoints: [
              { name: "databricks-claude-sonnet-4-5", endpoint_type: "FOUNDATION_MODEL_API", task: "llm/v1/chat" },
            ],
          }),
          { status: 200 }
        )
      )
    )

    const models = await discoverModels(mockCredentials)
    
    expect(models[0].name).toBe("Claude Sonnet 4 5")
  })
})

describe("toOpenCodeModels", () => {
  test("converts discovered models to OpenCode format", () => {
    const discovered: DiscoveredModel[] = [
      {
        id: "databricks-claude-sonnet-4",
        name: "Claude Sonnet 4",
        task: "llm/v1/chat",
        endpointType: "FOUNDATION_MODEL_API",
        family: "claude",
      },
    ]

    const result = toOpenCodeModels(discovered)

    expect(result["databricks-claude-sonnet-4"]).toBeDefined()
    expect(result["databricks-claude-sonnet-4"].id).toBe("databricks-claude-sonnet-4")
    expect(result["databricks-claude-sonnet-4"].name).toBe("Claude Sonnet 4")
    expect(result["databricks-claude-sonnet-4"].api.npm).toBe("@ai-sdk/openai-compatible")
  })

  test("sets correct limits for Claude models", () => {
    const discovered: DiscoveredModel[] = [
      { id: "databricks-claude-opus-4", name: "Claude Opus", task: "llm/v1/chat", endpointType: "FOUNDATION_MODEL_API", family: "claude" },
      { id: "databricks-claude-sonnet-4", name: "Claude Sonnet", task: "llm/v1/chat", endpointType: "FOUNDATION_MODEL_API", family: "claude" },
      { id: "databricks-claude-haiku-4", name: "Claude Haiku", task: "llm/v1/chat", endpointType: "FOUNDATION_MODEL_API", family: "claude" },
    ]

    const result = toOpenCodeModels(discovered)

    expect(result["databricks-claude-opus-4"].limit.context).toBe(200000)
    expect(result["databricks-claude-opus-4"].limit.output).toBe(8192)
    expect(result["databricks-claude-haiku-4"].limit.output).toBe(4096)
  })

  test("sets correct capabilities for models", () => {
    const discovered: DiscoveredModel[] = [
      { id: "databricks-claude-sonnet-4", name: "Claude Sonnet", task: "llm/v1/chat", endpointType: "FOUNDATION_MODEL_API", family: "claude" },
      { id: "databricks-gpt-5-nano", name: "GPT 5 Nano", task: "llm/v1/chat", endpointType: "FOUNDATION_MODEL_API", family: "gpt" },
    ]

    const result = toOpenCodeModels(discovered)

    // Claude supports attachments and reasoning
    expect(result["databricks-claude-sonnet-4"].capabilities.attachment).toBe(true)
    expect(result["databricks-claude-sonnet-4"].capabilities.reasoning).toBe(true)
    expect(result["databricks-claude-sonnet-4"].capabilities.toolcall).toBe(true)

    // GPT nano doesn't support reasoning
    expect(result["databricks-gpt-5-nano"].capabilities.reasoning).toBe(false)
  })

  test("handles empty input", () => {
    const result = toOpenCodeModels([])
    expect(result).toEqual({})
  })
})
