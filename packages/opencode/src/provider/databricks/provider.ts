/**
 * Databricks LLM provider for OpenCode.
 *
 * Creates an OpenAI-compatible provider that connects to Databricks Foundation Model API.
 * Handles authentication via the credentials object and sets proper User-Agent headers.
 *
 * Uses @ai-sdk/openai-compatible which provides a generic OpenAI-compatible wrapper
 * that works with any OpenAI-compatible API endpoint, including Databricks FMAPI.
 *
 * Features:
 * - Automatic retry on 429 and 5xx errors
 * - Request timeout handling (60s default for LLM calls)
 * - Structured logging
 * - User-friendly error messages
 *
 * This module is runtime-agnostic and works with both Bun and Node.js.
 */

import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { DatabricksCredentials, OpenCodeLoaderResult } from "./types"
import {
  fetchWithRetry,
  mapDatabricksError,
  DatabricksError,
  normalizeHost,
  RETRY_STATUS_CODES,
  type Logger,
} from "./utils"

const LLM_TIMEOUT_MS = 60000
const LLM_MAX_RETRIES = 2

/**
 * Provider-specific logger interface
 */
interface ProviderLogger extends Logger {
  info: (message: string, context?: Record<string, unknown>) => void
  warn: (message: string, context?: Record<string, unknown>) => void
  error: (message: string, context?: Record<string, unknown>) => void
}

/**
 * Create a default logger that does nothing
 */
function createNoopLogger(): ProviderLogger {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
  }
}

/**
 * Global provider logger (can be set via setProviderLogger)
 */
let providerLogger: ProviderLogger = createNoopLogger()

/**
 * Set the logger for provider operations
 */
export function setProviderLogger(logger: ProviderLogger): void {
  providerLogger = logger
}

/**
 * Configuration for the Databricks provider
 */
export interface DatabricksProviderConfig {
  timeoutMs?: number
  maxRetries?: number
  logger?: ProviderLogger
}

/**
 * Creates an OpenCode-compatible loader for Databricks LLM.
 *
 * @param credentials - Resolved Databricks credentials with host and getToken()
 * @param productVersion - Product version for User-Agent header (e.g., "1.0.0")
 * @param config - Optional configuration for timeout, retries, and logging
 * @returns Loader result compatible with OpenCode's CUSTOM_LOADERS
 */
export function createDatabricksOpenCodeLoader(
  credentials: DatabricksCredentials,
  productVersion: string,
  config: DatabricksProviderConfig = {},
): OpenCodeLoaderResult {
  const {
    timeoutMs = LLM_TIMEOUT_MS,
    maxRetries = LLM_MAX_RETRIES,
    logger = providerLogger,
  } = config

  const baseURL = `${normalizeHost(credentials.host)}/serving-endpoints`

  logger.info("Creating Databricks LLM provider", {
    host: credentials.host.split(".")[0] + "...",
    productVersion,
  })

  const provider = createOpenAICompatible({
    name: "databricks",
    baseURL,
    fetch: createEnhancedFetch(credentials, productVersion, {
      timeoutMs,
      maxRetries,
      logger,
    }) as typeof fetch,
  })

  return {
    autoload: true,
    baseURL,
    getModel: (modelId: string) => {
      logger.info("Getting model", { model: modelId })
      return provider.languageModel(modelId)
    },
  }
}

/**
 * Creates a standalone Databricks provider for direct use.
 *
 * @param credentials - Resolved Databricks credentials
 * @param productVersion - Product version for User-Agent header
 * @param config - Optional configuration
 * @returns OpenAI-compatible provider instance
 */
export function createDatabricksProvider(
  credentials: DatabricksCredentials,
  productVersion: string,
  config: DatabricksProviderConfig = {},
) {
  const { logger = providerLogger } = config
  const baseURL = `${normalizeHost(credentials.host)}/serving-endpoints`

  logger.info("Creating standalone Databricks provider", {
    host: credentials.host.split(".")[0] + "...",
  })

  return createOpenAICompatible({
    name: "databricks",
    baseURL,
    fetch: createEnhancedFetch(credentials, productVersion, {
      timeoutMs: LLM_TIMEOUT_MS,
      maxRetries: LLM_MAX_RETRIES,
      logger,
    }) as typeof fetch,
  })
}

/**
 * Fetch function type (compatible with @ai-sdk/openai-compatible)
 */
type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/**
 * Create an enhanced fetch function with retry, timeout, and logging
 */
function createEnhancedFetch(
  credentials: DatabricksCredentials,
  productVersion: string,
  config: {
    timeoutMs: number
    maxRetries: number
    logger: ProviderLogger
  },
): FetchFn {
  const { timeoutMs, maxRetries, logger } = config

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const method = init?.method || "GET"
    const startTime = Date.now()

    try {
      const token = await credentials.getToken()
      const headers = new Headers((init?.headers as Record<string, string>) ?? {})
      headers.set("Authorization", `Bearer ${token}`)
      headers.set("User-Agent", `opencode_opencode/${productVersion}`)

      logger.info("FMAPI request", {
        method,
        endpoint: sanitizeEndpoint(url),
      })

      const response = await fetchWithRetry(
        url,
        { ...init, headers },
        { maxRetries, timeoutMs },
        logger
      )

      const latencyMs = Date.now() - startTime

      if (!response.ok) {
        const body = await response.clone().json().catch(() => ({}))
        const errorMessage = mapDatabricksError(response.status, body)

        logger.error("FMAPI error", {
          status: response.status,
          latencyMs,
          endpoint: sanitizeEndpoint(url),
          error: errorMessage,
        })

        if (!RETRY_STATUS_CODES.includes(response.status)) {
          throw new DatabricksError(
            errorMessage,
            response.status,
            "FMAPI_ERROR",
            body
          )
        }
      } else {
        logger.info("FMAPI response", {
          status: response.status,
          latencyMs,
          endpoint: sanitizeEndpoint(url),
        })
      }

      return response
    } catch (error) {
      const latencyMs = Date.now() - startTime

      if (error instanceof DatabricksError) {
        throw error
      }

      const errorMessage = error instanceof Error ? error.message : String(error)
      logger.error("FMAPI request failed", {
        latencyMs,
        endpoint: sanitizeEndpoint(url),
        error: errorMessage,
      })

      throw new DatabricksError(
        `Databricks FMAPI request failed: ${errorMessage}`,
        0,
        "FMAPI_REQUEST_FAILED"
      )
    }
  }
}

/**
 * Sanitize endpoint URL for logging (extract model name from path)
 */
function sanitizeEndpoint(url: string): string {
  try {
    const parsed = new URL(url)
    const pathParts = parsed.pathname.split("/")
    const endpointsIdx = pathParts.indexOf("serving-endpoints")
    if (endpointsIdx >= 0 && pathParts[endpointsIdx + 1]) {
      return pathParts[endpointsIdx + 1]
    }
    return parsed.pathname
  } catch {
    return url.split("/serving-endpoints/")[1]?.split("/")[0] || "unknown"
  }
}
