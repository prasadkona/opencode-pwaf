import { test, expect, describe, beforeEach, afterEach, mock } from "bun:test"
import { resolveDatabricksCredentials } from "../../../src/provider/databricks"
import type { StoredOauthTokens } from "../../../src/provider/databricks"

describe("resolveDatabricksCredentials", () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    // Reset environment
    delete process.env.DATABRICKS_TOKEN
    delete process.env.DATABRICKS_HOST
    delete process.env.DATABRICKS_CLIENT_ID
    delete process.env.DATABRICKS_CLIENT_SECRET
    delete process.env.DATABRICKS_CONFIG_PROFILE
  })

  afterEach(() => {
    // Restore original environment
    Object.keys(process.env).forEach((key) => {
      if (!(key in originalEnv)) {
        delete process.env[key]
      }
    })
    Object.assign(process.env, originalEnv)
  })

  describe("Path 1: U2M OAuth (stored tokens)", () => {
    test("returns credentials from stored OAuth tokens", async () => {
      const storedOauth: StoredOauthTokens = {
        access: "test-access-token",
        refresh: "test-refresh-token",
        expires: Date.now() + 3600000, // 1 hour from now
        clientId: "databricks-cli",
        host: "https://test-workspace.cloud.databricks.com",
      }

      const credentials = await resolveDatabricksCredentials({ storedOauth })

      expect(credentials).not.toBeNull()
      expect(credentials!.host).toBe("https://test-workspace.cloud.databricks.com")

      const token = await credentials!.getToken()
      expect(token).toBe("test-access-token")
    })

    test("uses options.host over stored host", async () => {
      const storedOauth: StoredOauthTokens = {
        access: "test-access-token",
        refresh: "test-refresh-token",
        expires: Date.now() + 3600000,
        clientId: "databricks-cli",
        host: "https://stored-host.cloud.databricks.com",
      }

      const credentials = await resolveDatabricksCredentials({
        storedOauth,
        host: "https://override-host.cloud.databricks.com",
      })

      expect(credentials!.host).toBe("https://override-host.cloud.databricks.com")
    })

    test("returns null if no host is available", async () => {
      const storedOauth: StoredOauthTokens = {
        access: "test-access-token",
        refresh: "test-refresh-token",
        expires: Date.now() + 3600000,
        clientId: "databricks-cli",
        host: "",
      }

      const credentials = await resolveDatabricksCredentials({ storedOauth })
      expect(credentials).toBeNull()
    })

    test("strips trailing slash from host", async () => {
      const storedOauth: StoredOauthTokens = {
        access: "test-access-token",
        refresh: "test-refresh-token",
        expires: Date.now() + 3600000,
        clientId: "databricks-cli",
        host: "https://test-workspace.cloud.databricks.com/",
      }

      const credentials = await resolveDatabricksCredentials({ storedOauth })
      expect(credentials!.host).toBe("https://test-workspace.cloud.databricks.com")
    })
  })

  describe("Path 2: PAT (Personal Access Token)", () => {
    test("returns credentials from options.token", async () => {
      const credentials = await resolveDatabricksCredentials({
        token: "dapi-test-token",
        host: "https://test-workspace.cloud.databricks.com",
      })

      expect(credentials).not.toBeNull()
      expect(credentials!.host).toBe("https://test-workspace.cloud.databricks.com")

      const token = await credentials!.getToken()
      expect(token).toBe("dapi-test-token")
    })

    test("returns credentials from DATABRICKS_TOKEN env var", async () => {
      process.env.DATABRICKS_TOKEN = "dapi-env-token"
      process.env.DATABRICKS_HOST = "https://env-workspace.cloud.databricks.com"

      const credentials = await resolveDatabricksCredentials({})

      expect(credentials).not.toBeNull()
      expect(credentials!.host).toBe("https://env-workspace.cloud.databricks.com")

      const token = await credentials!.getToken()
      expect(token).toBe("dapi-env-token")
    })

    test("returns null if token exists but no host", async () => {
      const credentials = await resolveDatabricksCredentials({
        token: "dapi-test-token",
      })

      expect(credentials).toBeNull()
    })
  })

  describe("Priority order", () => {
    test("prioritizes storedOauth over PAT", async () => {
      process.env.DATABRICKS_TOKEN = "pat-token"
      process.env.DATABRICKS_HOST = "https://pat-host.cloud.databricks.com"

      const storedOauth: StoredOauthTokens = {
        access: "oauth-access-token",
        refresh: "oauth-refresh-token",
        expires: Date.now() + 3600000,
        clientId: "databricks-cli",
        host: "https://oauth-host.cloud.databricks.com",
      }

      const credentials = await resolveDatabricksCredentials({ storedOauth })

      expect(credentials!.host).toBe("https://oauth-host.cloud.databricks.com")
      const token = await credentials!.getToken()
      expect(token).toBe("oauth-access-token")
    })
  })
})
