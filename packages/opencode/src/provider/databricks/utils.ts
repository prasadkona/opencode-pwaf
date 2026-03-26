/**
 * Enterprise-grade utilities for Databricks integration
 * Provides retry logic, timeout handling, error mapping, and config validation
 */

import type { DatabricksMcpOptions } from "./types"

// Configuration constants
export const DEFAULT_TIMEOUT_MS = 30000
export const DEFAULT_MAX_RETRIES = 3
export const RETRY_STATUS_CODES = [429, 500, 502, 503, 504]

// Error messages for common HTTP status codes
const ERROR_MESSAGES: Record<number, string> = {
  400: "Bad request. Check your request parameters.",
  401: "Authentication failed. Run 'opencode providers login --provider databricks' or check your credentials.",
  403: "Permission denied. Verify you have access to this workspace and resource.",
  404: "Resource not found. Check your model endpoint name or MCP server URL.",
  429: "Rate limited. The request will be retried automatically.",
  500: "Databricks server error. Please try again later.",
  502: "Bad gateway. Databricks service may be temporarily unavailable.",
  503: "Service unavailable. Databricks is experiencing issues.",
  504: "Gateway timeout. The request took too long to process.",
}

/**
 * Sleep for a specified number of milliseconds
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Configuration for fetchWithRetry
 */
export interface FetchRetryConfig {
  maxRetries?: number
  timeoutMs?: number
  retryOnNetworkError?: boolean
}

/**
 * Logger interface for structured logging
 */
export interface Logger {
  info: (message: string, context?: Record<string, unknown>) => void
  warn: (message: string, context?: Record<string, unknown>) => void
  error: (message: string, context?: Record<string, unknown>) => void
}

/**
 * Default no-op logger
 */
const noopLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
}

/**
 * Fetch with retry logic, exponential backoff, and timeout handling
 * 
 * Features:
 * - Automatic retries on 429, 5xx errors
 * - Exponential backoff with jitter
 * - Request timeout handling
 * - Respects Retry-After header
 */
export async function fetchWithRetry(
  url: string,
  options: RequestInit,
  config: FetchRetryConfig = {},
  logger: Logger = noopLogger
): Promise<Response> {
  const {
    maxRetries = DEFAULT_MAX_RETRIES,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retryOnNetworkError = true,
  } = config

  let lastError: Error | null = null

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const startTime = Date.now()
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      })
      const latencyMs = Date.now() - startTime

      // Check if we should retry based on status code
      if (RETRY_STATUS_CODES.includes(response.status) && attempt < maxRetries) {
        const retryAfterHeader = response.headers.get("Retry-After")
        const retryAfterSeconds = retryAfterHeader ? parseInt(retryAfterHeader, 10) : 0
        const baseDelay = Math.pow(2, attempt) * 1000
        const jitter = Math.random() * 500
        const delay = retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : baseDelay + jitter

        logger.warn("Retrying request due to status code", {
          attempt: attempt + 1,
          maxRetries,
          status: response.status,
          delayMs: Math.round(delay),
          url: sanitizeUrl(url),
        })

        await sleep(delay)
        continue
      }

      // Log successful request
      if (response.ok) {
        logger.info("Request completed", {
          status: response.status,
          latencyMs,
          url: sanitizeUrl(url),
        })
      }

      return response
    } catch (error: unknown) {
      clearTimeout(timeoutId)
      const err = error as Error

      // Handle timeout
      if (err.name === "AbortError") {
        lastError = new Error(`Request timed out after ${timeoutMs}ms`)
        logger.error("Request timeout", {
          attempt: attempt + 1,
          timeoutMs,
          url: sanitizeUrl(url),
        })

        if (attempt < maxRetries) {
          const delay = Math.pow(2, attempt) * 1000
          await sleep(delay)
          continue
        }
        throw lastError
      }

      // Handle network errors
      if (retryOnNetworkError && attempt < maxRetries) {
        lastError = err
        const delay = Math.pow(2, attempt) * 1000
        logger.warn("Retrying after network error", {
          attempt: attempt + 1,
          maxRetries,
          error: err.message,
          delayMs: delay,
          url: sanitizeUrl(url),
        })
        await sleep(delay)
        continue
      }

      throw err
    } finally {
      clearTimeout(timeoutId)
    }
  }

  // Should not reach here, but just in case
  throw lastError || new Error("Request failed after all retries")
}

/**
 * Map HTTP status codes to user-friendly error messages
 */
export function mapDatabricksError(status: number, body?: unknown): string {
  const baseMessage = ERROR_MESSAGES[status] || `Request failed with status ${status}`
  
  // Extract detail from response body
  let detail = ""
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>
    if (b.error && typeof b.error === "object") {
      const errorObj = b.error as Record<string, unknown>
      detail = (errorObj.message as string) || ""
    } else if (b.message) {
      detail = b.message as string
    } else if (b.error_description) {
      detail = b.error_description as string
    }
  }

  return detail ? `${baseMessage} Details: ${detail}` : baseMessage
}

/**
 * Create a DatabricksError with additional context
 */
export class DatabricksError extends Error {
  public readonly status: number
  public readonly code: string
  public readonly details?: unknown

  constructor(message: string, status: number, code: string = "DATABRICKS_ERROR", details?: unknown) {
    super(message)
    this.name = "DatabricksError"
    this.status = status
    this.code = code
    this.details = details
  }
}

/**
 * Validate Databricks configuration options
 * Throws descriptive errors for invalid configuration
 */
export function validateDatabricksConfig(config: {
  host?: string
  mcp?: DatabricksMcpOptions
}): void {
  // Validate host
  if (config.host) {
    if (!config.host.startsWith("https://")) {
      throw new Error(
        `Databricks host must use HTTPS. Got: ${config.host}. ` +
        `Use format: https://your-workspace.cloud.databricks.com`
      )
    }
    
    // Check for common mistakes
    if (config.host.includes("/api/") || config.host.includes("/serving-endpoints")) {
      throw new Error(
        `Databricks host should be the workspace URL only, not an API endpoint. ` +
        `Remove the path and use just: ${config.host.split("/api/")[0].split("/serving-endpoints")[0]}`
      )
    }
  }

  // Validate MCP configuration
  if (config.mcp) {
    validateMcpConfig(config.mcp)
  }
}

/**
 * Validate MCP-specific configuration
 */
function validateMcpConfig(mcp: DatabricksMcpOptions): void {
  // Validate UC Functions config
  if (mcp.functions && Array.isArray(mcp.functions)) {
    for (let i = 0; i < mcp.functions.length; i++) {
      const fn = mcp.functions[i]
      if (!fn.catalog) {
        throw new Error(
          `UC Functions MCP entry ${i + 1} is missing 'catalog'. ` +
          `Each function entry requires both catalog and schema.`
        )
      }
      if (!fn.schema) {
        throw new Error(
          `UC Functions MCP entry ${i + 1} is missing 'schema'. ` +
          `Each function entry requires both catalog and schema.`
        )
      }
    }
  }

  // Validate Vector Search config
  if (mcp.vectorSearch && Array.isArray(mcp.vectorSearch)) {
    for (let i = 0; i < mcp.vectorSearch.length; i++) {
      const vs = mcp.vectorSearch[i]
      if (!vs.catalog) {
        throw new Error(
          `Vector Search MCP entry ${i + 1} is missing 'catalog'. ` +
          `Each vector search entry requires both catalog and schema.`
        )
      }
      if (!vs.schema) {
        throw new Error(
          `Vector Search MCP entry ${i + 1} is missing 'schema'. ` +
          `Each vector search entry requires both catalog and schema.`
        )
      }
    }
  }

  // Validate Genie config
  if (mcp.genie && Array.isArray(mcp.genie)) {
    for (let i = 0; i < mcp.genie.length; i++) {
      const g = mcp.genie[i]
      if (!g.spaceId) {
        throw new Error(
          `Genie MCP entry ${i + 1} is missing 'spaceId'. ` +
          `Each Genie entry requires a spaceId.`
        )
      }
    }
  }
}

/**
 * Sanitize URL for logging (remove sensitive query params)
 */
function sanitizeUrl(url: string): string {
  try {
    const parsed = new URL(url)
    // Keep only the path, remove query params that might contain tokens
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    // If URL parsing fails, return a safe version
    return url.split("?")[0]
  }
}

/**
 * Normalize a Databricks host URL
 * - Ensures https://
 * - Removes trailing slashes
 * - Removes any path components
 * - Returns empty string for empty/invalid input
 */
export function normalizeHost(host: string): string {
  let normalized = host.trim()
  
  // Return empty for empty input
  if (!normalized) {
    return ""
  }
  
  // Ensure https://
  if (!normalized.startsWith("https://") && !normalized.startsWith("http://")) {
    normalized = `https://${normalized}`
  }
  
  // Remove trailing slashes
  while (normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1)
  }
  
  // Remove any path components (keep only origin)
  try {
    const url = new URL(normalized)
    // Check if we have a valid hostname (not just protocol)
    if (!url.hostname) {
      return ""
    }
    return url.origin
  } catch {
    return ""
  }
}
