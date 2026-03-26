/**
 * Databricks MCP server configuration for OpenCode.
 *
 * Generates MCP server configurations for Databricks managed MCP servers:
 * - SQL (Tier 1): Execute queries against Unity Catalog - auto-enabled
 * - Unity Catalog Functions (Tier 2): Call registered UC functions
 * - Vector Search (Tier 2): Semantic search over vector indexes
 * - Genie (Tier 2): Natural language to SQL via Genie spaces
 *
 * Features:
 * - Configuration validation before generating entries
 * - Structured logging for observability
 * - Normalized host URLs
 *
 * This module is runtime-agnostic and works with both Bun and Node.js.
 */

import type { DatabricksCredentials, DatabricksMcpOptions, DatabricksMcpEntry } from "./types"
import { validateDatabricksConfig, normalizeHost, type Logger } from "./utils"

/**
 * MCP-specific logger interface
 */
interface McpLogger extends Logger {
  info: (message: string, context?: Record<string, unknown>) => void
  warn: (message: string, context?: Record<string, unknown>) => void
  error: (message: string, context?: Record<string, unknown>) => void
}

/**
 * Create a default logger that does nothing
 */
function createNoopLogger(): McpLogger {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
  }
}

/**
 * Global MCP logger (can be set via setMcpLogger)
 */
let mcpLogger: McpLogger = createNoopLogger()

/**
 * Set the logger for MCP operations
 */
export function setMcpLogger(logger: McpLogger): void {
  mcpLogger = logger
}

/**
 * Configuration options for MCP config generation
 */
export interface McpConfigOptions extends DatabricksMcpOptions {
  /**
   * Skip validation of MCP options (not recommended)
   */
  skipValidation?: boolean
  
  /**
   * Custom logger for MCP operations
   */
  logger?: McpLogger
}

/**
 * Generates MCP server entries for all configured Databricks MCP servers.
 *
 * @param credentials - Resolved Databricks credentials
 * @param options - MCP configuration from opencode.json
 * @returns Array of MCP server entries ready for OpenCode's MCP manager
 *
 * @throws {Error} If configuration is invalid (unless skipValidation is true)
 */
export async function getDatabricksMcpConfigs(
  credentials: DatabricksCredentials,
  options: McpConfigOptions,
): Promise<DatabricksMcpEntry[]> {
  const logger = options.logger ?? mcpLogger
  const host = normalizeHost(credentials.host)

  logger.info("Generating MCP configurations", {
    host: host.split(".")[0] + "...",
    sqlEnabled: options.sql?.enabled !== false,
    functionsCount: options.functions?.length ?? 0,
    vectorSearchCount: options.vectorSearch?.length ?? 0,
    genieCount: options.genie?.length ?? 0,
  })

  // Validate configuration unless explicitly skipped
  if (!options.skipValidation) {
    try {
      validateDatabricksConfig({ host, mcp: options })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.error("MCP configuration validation failed", { error: message })
      throw error
    }
  }

  const entries: DatabricksMcpEntry[] = []
  
  // Get fresh token
  let token: string
  try {
    token = await credentials.getToken()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error("Failed to get token for MCP", { error: message })
    throw new Error(`Failed to authenticate for MCP servers: ${message}`)
  }

  const userAgent = `opencode_opencode/${options.productVersion}`

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "User-Agent": userAgent,
  }

  // Tier 1: SQL MCP - always enabled by default unless explicitly disabled
  if (options.sql?.enabled !== false) {
    const entry: DatabricksMcpEntry = {
      key: "databricks-sql",
      url: `${host}/api/2.0/mcp/sql`,
      headers,
    }
    entries.push(entry)
    logger.info("Added SQL MCP server", { key: entry.key })
  }

  // Tier 2: Unity Catalog Functions MCP - one entry per catalog/schema pair
  if (options.functions?.length) {
    for (const fn of options.functions) {
      if (!fn.catalog || !fn.schema) {
        logger.warn("Skipping invalid UC Functions entry", { 
          catalog: fn.catalog,
          schema: fn.schema,
        })
        continue
      }
      
      const key = `databricks-functions-${fn.catalog}-${fn.schema}`
      const entry: DatabricksMcpEntry = {
        key,
        url: `${host}/api/2.0/mcp/functions/${encodeURIComponent(fn.catalog)}/${encodeURIComponent(fn.schema)}`,
        headers,
      }
      entries.push(entry)
      logger.info("Added UC Functions MCP server", { 
        key,
        catalog: fn.catalog,
        schema: fn.schema,
      })
    }
  }

  // Tier 2: Vector Search MCP - one entry per catalog/schema pair
  if (options.vectorSearch?.length) {
    for (const vs of options.vectorSearch) {
      if (!vs.catalog || !vs.schema) {
        logger.warn("Skipping invalid Vector Search entry", {
          catalog: vs.catalog,
          schema: vs.schema,
        })
        continue
      }
      
      const key = `databricks-vector-search-${vs.catalog}-${vs.schema}`
      const entry: DatabricksMcpEntry = {
        key,
        url: `${host}/api/2.0/mcp/vector-search/${encodeURIComponent(vs.catalog)}/${encodeURIComponent(vs.schema)}`,
        headers,
      }
      entries.push(entry)
      logger.info("Added Vector Search MCP server", {
        key,
        catalog: vs.catalog,
        schema: vs.schema,
      })
    }
  }

  // Tier 2: Genie Spaces MCP - one entry per space
  if (options.genie?.length) {
    for (const g of options.genie) {
      if (!g.spaceId) {
        logger.warn("Skipping invalid Genie entry", { spaceId: g.spaceId })
        continue
      }
      
      const name = g.name ?? g.spaceId
      const key = `databricks-genie-${sanitizeKeyPart(name)}`
      const entry: DatabricksMcpEntry = {
        key,
        url: `${host}/api/2.0/mcp/genie/${encodeURIComponent(g.spaceId)}`,
        headers,
      }
      entries.push(entry)
      logger.info("Added Genie MCP server", {
        key,
        spaceId: g.spaceId,
        name: g.name,
      })
    }
  }

  logger.info("MCP configuration complete", {
    totalServers: entries.length,
    types: getEntryTypes(entries),
  })

  return entries
}

/**
 * Sanitize a string for use in MCP server keys
 */
function sanitizeKeyPart(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
}

/**
 * Get a summary of entry types
 */
function getEntryTypes(entries: DatabricksMcpEntry[]): string[] {
  const types = new Set<string>()
  for (const entry of entries) {
    if (entry.key.startsWith("databricks-sql")) types.add("sql")
    else if (entry.key.startsWith("databricks-functions")) types.add("functions")
    else if (entry.key.startsWith("databricks-vector-search")) types.add("vectorSearch")
    else if (entry.key.startsWith("databricks-genie")) types.add("genie")
  }
  return Array.from(types)
}
