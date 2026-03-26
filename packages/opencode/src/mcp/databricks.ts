import { z } from "zod"
import { Config } from "../config/config"
import { Auth } from "../auth"
import { Env } from "../env"
import { Installation } from "../installation"
import { Log } from "../util/log"
import { resolveDatabricksCredentials, getDatabricksMcpConfigs } from "../provider/databricks"
import type { StoredOauthTokens, DatabricksMcpOptions } from "../provider/databricks"

const log = Log.create({ service: "mcp.databricks" })

interface DatabricksMcpRemoteEntry {
  key: string
  mcp: z.infer<typeof Config.McpRemote>
}

/**
 * Resolves Databricks credentials and returns McpRemote entries for all
 * enabled Databricks managed MCP servers. Returns an empty array when no
 * credentials or host can be found.
 *
 * SQL is Tier 1 (auto-enabled). UC Functions, Vector Search, and Genie are
 * Tier 2 (require explicit config in opencode.json under provider.databricks.options.mcp).
 *
 * User-supplied mcp config entries take precedence over these auto-generated
 * entries (callers should skip entries whose key already exists in config.mcp).
 */
export async function getDatabricksMcpEntries(): Promise<DatabricksMcpRemoteEntry[]> {
  log.info("getDatabricksMcpEntries called")
  const cfg = await Config.get()

  // Get Databricks config from provider.databricks.options (schema-compliant location)
  const providerOptions = cfg.provider?.databricks?.options as DatabricksProviderOptions | undefined

  // Get stored OAuth tokens from OpenCode's auth store (for U2M browser login)
  const storedAuth = await Auth.get("databricks")
  let storedOauth: StoredOauthTokens | undefined
  if (storedAuth?.type === "oauth") {
    const oauth = storedAuth as any
    storedOauth = {
      access: oauth.access,
      refresh: oauth.refresh,
      expires: oauth.expires,
      clientId: "databricks-cli",
      host: oauth.enterpriseUrl,
    }
  }

  // Resolve credentials using bridge package (handles all 4 auth paths)
  const credentials = await resolveDatabricksCredentials({
    storedOauth,
    host: providerOptions?.host ?? Env.get("DATABRICKS_HOST"),
    token: Env.get("DATABRICKS_TOKEN"),
    clientId: Env.get("DATABRICKS_CLIENT_ID"),
    clientSecret: Env.get("DATABRICKS_CLIENT_SECRET"),
  })

  if (!credentials) {
    log.info("skipping Databricks MCP auto-setup: no credentials found")
    return []
  }

  log.info("Databricks credentials resolved", { host: credentials.host })

  // Build MCP options from config
  const mcpOptions: DatabricksMcpOptions = {
    productVersion: Installation.VERSION,
    sql: providerOptions?.mcp?.sql,
    functions: providerOptions?.mcp?.functions,
    vectorSearch: providerOptions?.mcp?.vectorSearch,
    genie: providerOptions?.mcp?.genie,
  }

  // Get MCP configs using bridge package
  const entries = await getDatabricksMcpConfigs(credentials, mcpOptions)
  log.info("Databricks MCP entries generated", { count: entries.length, keys: entries.map(e => e.key) })

  // Convert bridge McpServerEntry format to OpenCode McpRemote format
  return entries.map((entry) => ({
    key: entry.key,
    mcp: {
      type: "remote" as const,
      url: entry.url,
      headers: entry.headers,
      oauth: false,
    },
  }))
}

// Type for provider.databricks.options in opencode.json
interface DatabricksProviderOptions {
  host?: string
  mcp?: {
    sql?: { enabled?: boolean }
    functions?: Array<{ catalog: string; schema: string }>
    vectorSearch?: Array<{ catalog: string; schema: string }>
    genie?: Array<{ spaceId: string; name?: string }>
  }
}
