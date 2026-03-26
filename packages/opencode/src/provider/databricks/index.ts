/**
 * Databricks Integration Module
 *
 * Native Databricks integration for OpenCode providing:
 * - Credential resolution (PAT, M2M OAuth, U2M OAuth, CLI profile)
 * - LLM provider via Databricks Foundation Model API (FMAPI)
 * - MCP server configurations for SQL, UC Functions, Vector Search, and Genie
 *
 * @example
 * ```typescript
 * import {
 *   resolveDatabricksCredentials,
 *   createDatabricksOpenCodeLoader,
 *   getDatabricksMcpConfigs,
 * } from "./databricks"
 *
 * // Resolve credentials from environment or stored OAuth tokens
 * const credentials = await resolveDatabricksCredentials({
 *   host: "https://myworkspace.cloud.databricks.com",
 * })
 *
 * if (credentials) {
 *   // Create LLM provider
 *   const loader = createDatabricksOpenCodeLoader(credentials, "1.0.0")
 *
 *   // Get MCP server configs
 *   const mcpEntries = await getDatabricksMcpConfigs(credentials, {
 *     productVersion: "1.0.0",
 *     sql: { enabled: true },
 *   })
 * }
 * ```
 */

export { resolveDatabricksCredentials, setAuthLogger } from "./auth"
export {
  createDatabricksOpenCodeLoader,
  createDatabricksProvider,
  setProviderLogger,
} from "./provider"
export type { DatabricksProviderConfig } from "./provider"
export { getDatabricksMcpConfigs, setMcpLogger } from "./mcp"
export type { McpConfigOptions } from "./mcp"
export {
  discoverModels,
  toOpenCodeModels,
  setDiscoveryLogger,
} from "./discovery"
export type { DiscoveredModel } from "./discovery"
export {
  fetchWithRetry,
  sleep,
  mapDatabricksError,
  validateDatabricksConfig,
  normalizeHost,
  DatabricksError,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RETRIES,
} from "./utils"
export type {
  DatabricksCredentials,
  StoredOauthTokens,
  OpenCodeLoaderResult,
  DatabricksMcpOptions,
  DatabricksMcpEntry,
} from "./types"
export type { FetchRetryConfig, Logger } from "./utils"
