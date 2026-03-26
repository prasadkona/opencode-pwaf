/**
 * Type definitions for Databricks OpenCode integration.
 *
 * This module defines all interfaces used by the Databricks bridge:
 * - Credential types for authentication
 * - Loader result types for LLM integration
 * - MCP configuration types for managed MCP servers
 */

/**
 * Resolved Databricks credentials ready to produce Bearer tokens.
 * Obtained via resolveDatabricksCredentials().
 */
export interface DatabricksCredentials {
  /** Workspace host, e.g., https://myworkspace.cloud.databricks.com */
  host: string
  /** Returns a valid Bearer token, refreshing silently if near-expired */
  getToken: () => Promise<string>
}

/**
 * OAuth tokens stored in OpenCode's auth.json after a successful U2M browser login.
 * The runtime refresh flow uses these fields to obtain new tokens without re-prompting.
 */
export interface StoredOauthTokens {
  /** Current access token */
  access: string
  /** Refresh token for obtaining new access tokens */
  refresh: string
  /** Token expiry time in milliseconds since epoch */
  expires: number
  /** OAuth client ID used during login (needed for refresh requests) */
  clientId: string
  /** Workspace host (needed for refresh requests when DATABRICKS_HOST is not set) */
  host: string
}

/**
 * Result returned by createDatabricksOpenCodeLoader().
 * Shaped to plug directly into OpenCode's CUSTOM_LOADERS return value.
 */
export interface OpenCodeLoaderResult {
  /** Whether to auto-load this provider when credentials are available */
  autoload: boolean
  /** Base URL for the API endpoint */
  baseURL: string
  /** Function to get a language model instance by ID */
  getModel: (modelId: string) => unknown
}

/**
 * Options for getDatabricksMcpConfigs().
 * Mirrors the opencode.json databricks.mcp config section.
 */
export interface DatabricksMcpOptions {
  /** Product version for User-Agent header */
  productVersion: string
  /** Tier 1: SQL server (auto-enabled unless explicitly disabled) */
  sql?: { enabled?: boolean }
  /** Tier 2: UC Functions - one server per catalog/schema pair */
  functions?: Array<{ catalog: string; schema: string }>
  /** Tier 2: Vector Search - one server per catalog/schema pair */
  vectorSearch?: Array<{ catalog: string; schema: string }>
  /** Tier 2: Genie Spaces - one server per space */
  genie?: Array<{ spaceId: string; name?: string }>
}

/**
 * A single Databricks managed MCP server entry.
 * Ready to be converted into OpenCode's remote MCP config format.
 */
export interface DatabricksMcpEntry {
  /** Unique key identifying the server, e.g., "databricks-sql" */
  key: string
  /** Full Streamable HTTP endpoint URL */
  url: string
  /** HTTP headers to send on every request (includes Authorization and User-Agent) */
  headers: Record<string, string>
}
