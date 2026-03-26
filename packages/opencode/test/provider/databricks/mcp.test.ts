import { test, expect, describe, beforeEach, mock } from "bun:test"
import { getDatabricksMcpConfigs } from "../../../src/provider/databricks"
import type { DatabricksCredentials, DatabricksMcpOptions } from "../../../src/provider/databricks"

describe("getDatabricksMcpConfigs", () => {
  const createMockCredentials = (): DatabricksCredentials => ({
    host: "https://test-workspace.cloud.databricks.com",
    getToken: mock(() => Promise.resolve("test-token")),
  })

  describe("SQL MCP (Tier 1)", () => {
    test("includes SQL MCP by default", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "1.0.0",
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries).toHaveLength(1)
      expect(entries[0]).toEqual({
        key: "databricks-sql",
        url: "https://test-workspace.cloud.databricks.com/api/2.0/mcp/sql",
        headers: {
          Authorization: "Bearer test-token",
          "User-Agent": "opencode_opencode/1.0.0",
        },
      })
    })

    test("excludes SQL MCP when explicitly disabled", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "1.0.0",
        sql: { enabled: false },
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries).toHaveLength(0)
    })

    test("includes SQL MCP when explicitly enabled", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "1.0.0",
        sql: { enabled: true },
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries.some((e) => e.key === "databricks-sql")).toBe(true)
    })
  })

  describe("UC Functions MCP (Tier 2)", () => {
    test("includes Functions MCP entries for each catalog/schema pair", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "1.0.0",
        sql: { enabled: false },
        functions: [
          { catalog: "main", schema: "default" },
          { catalog: "prod", schema: "ml" },
        ],
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries).toHaveLength(2)
      expect(entries[0].key).toBe("databricks-functions-main-default")
      expect(entries[0].url).toBe(
        "https://test-workspace.cloud.databricks.com/api/2.0/mcp/functions/main/default"
      )
      expect(entries[1].key).toBe("databricks-functions-prod-ml")
    })
  })

  describe("Vector Search MCP (Tier 2)", () => {
    test("includes Vector Search MCP entries for each catalog/schema pair", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "1.0.0",
        sql: { enabled: false },
        vectorSearch: [{ catalog: "main", schema: "embeddings" }],
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries).toHaveLength(1)
      expect(entries[0].key).toBe("databricks-vector-search-main-embeddings")
      expect(entries[0].url).toBe(
        "https://test-workspace.cloud.databricks.com/api/2.0/mcp/vector-search/main/embeddings"
      )
    })
  })

  describe("Genie MCP (Tier 2)", () => {
    test("includes Genie MCP entries for each space", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "1.0.0",
        sql: { enabled: false },
        genie: [{ spaceId: "space-123", name: "my-genie" }],
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries).toHaveLength(1)
      expect(entries[0].key).toBe("databricks-genie-my-genie")
      expect(entries[0].url).toBe(
        "https://test-workspace.cloud.databricks.com/api/2.0/mcp/genie/space-123"
      )
    })

    test("uses spaceId as key name when name is not provided", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "1.0.0",
        sql: { enabled: false },
        genie: [{ spaceId: "space-456" }],
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries[0].key).toBe("databricks-genie-space-456")
    })
  })

  describe("Headers", () => {
    test("includes Authorization header with Bearer token", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "1.0.0",
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries[0].headers.Authorization).toBe("Bearer test-token")
    })

    test("includes User-Agent header with product version", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "2.5.0",
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries[0].headers["User-Agent"]).toBe("opencode_opencode/2.5.0")
    })
  })

  describe("Combined configurations", () => {
    test("includes all configured MCPs", async () => {
      const mockCredentials = createMockCredentials()
      const options: DatabricksMcpOptions = {
        productVersion: "1.0.0",
        sql: { enabled: true },
        functions: [{ catalog: "main", schema: "default" }],
        vectorSearch: [{ catalog: "main", schema: "embeddings" }],
        genie: [{ spaceId: "space-123", name: "my-genie" }],
      }

      const entries = await getDatabricksMcpConfigs(mockCredentials, options)

      expect(entries).toHaveLength(4)
      expect(entries.map((e) => e.key)).toEqual([
        "databricks-sql",
        "databricks-functions-main-default",
        "databricks-vector-search-main-embeddings",
        "databricks-genie-my-genie",
      ])
    })
  })
})
