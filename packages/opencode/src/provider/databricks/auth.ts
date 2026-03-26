/**
 * Databricks credential resolution for OpenCode.
 *
 * Supports four authentication paths:
 * 1. U2M OAuth: Tokens stored in opencode's auth.json via browser login
 * 2. PAT: Personal Access Token from DATABRICKS_TOKEN env var
 * 3. M2M OAuth: Client credentials from DATABRICKS_CLIENT_ID + SECRET
 * 4. CLI Profile: Uses Databricks CLI for token management
 *
 * This module is runtime-agnostic and works with both Bun and Node.js.
 */

import type { DatabricksCredentials, StoredOauthTokens } from "./types"
import {
  fetchWithRetry,
  mapDatabricksError,
  normalizeHost,
  DatabricksError,
  DEFAULT_TIMEOUT_MS,
  type Logger,
} from "./utils"

const REFRESH_BUFFER_MS = 5 * 60 * 1000
const TOKEN_TIMEOUT_MS = 15000

/**
 * Auth-specific logger interface
 */
interface AuthLogger extends Logger {
  info: (message: string, context?: Record<string, unknown>) => void
  warn: (message: string, context?: Record<string, unknown>) => void
  error: (message: string, context?: Record<string, unknown>) => void
}

/**
 * Create a default logger that does nothing (for backwards compatibility)
 */
function createNoopLogger(): AuthLogger {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
  }
}

/**
 * Global auth logger (can be set via setAuthLogger)
 */
let authLogger: AuthLogger = createNoopLogger()

/**
 * Set the logger for auth operations (useful for debugging)
 */
export function setAuthLogger(logger: AuthLogger): void {
  authLogger = logger
}

/**
 * Runtime-agnostic environment variable access.
 */
function getEnv(key: string): string | undefined {
  // @ts-ignore - Bun global may not exist
  if (typeof Bun !== "undefined" && Bun.env) {
    // @ts-ignore
    return Bun.env[key]
  }
  // Node.js / other runtimes
  if (typeof process !== "undefined" && process.env) {
    return process.env[key]
  }
  return undefined
}

/**
 * Runtime-agnostic command execution.
 * Returns stdout and exit code.
 */
async function execCommand(cmd: string[]): Promise<{ code: number; stdout: string }> {
  // @ts-ignore - Bun global may not exist
  if (typeof Bun !== "undefined" && typeof Bun.spawn === "function") {
    // Bun runtime
    // @ts-ignore
    const proc = Bun.spawn(cmd, {
      stdout: "pipe",
      stderr: "pipe",
    })
    const stdout = await new Response(proc.stdout).text()
    const code = await proc.exited
    return { code, stdout }
  }

  // Node.js runtime
  const { exec } = await import("child_process")
  const { promisify } = await import("util")
  const execAsync = promisify(exec)

  try {
    const { stdout } = await execAsync(cmd.join(" "))
    return { code: 0, stdout }
  } catch (err: any) {
    return { code: err.code ?? 1, stdout: err.stdout ?? "" }
  }
}

export async function resolveDatabricksCredentials(options: {
  storedOauth?: StoredOauthTokens
  host?: string
  token?: string
  clientId?: string
  clientSecret?: string
}): Promise<DatabricksCredentials | null> {
  // Path 1: U2M tokens from opencode auth.json
  if (options.storedOauth) {
    authLogger.info("Resolving credentials", { method: "u2m" })
    const { access, refresh, expires, clientId, host: storedHost } = options.storedOauth
    const resolvedHost = normalizeHost(options.host ?? storedHost ?? "")

    if (!resolvedHost) {
      authLogger.error("U2M auth failed: no host available", {})
      return null
    }

    return {
      host: resolvedHost,
      getToken: async () => {
        const remainingMs = expires - Date.now()
        if (remainingMs < REFRESH_BUFFER_MS && refresh && clientId && resolvedHost) {
          authLogger.info("Token near expiry, refreshing", { 
            expiresInMs: remainingMs,
            method: "u2m"
          })
          
          try {
            const res = await fetchWithRetry(
              `${resolvedHost}/oidc/v1/token`,
              {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(refresh)}&client_id=${encodeURIComponent(clientId)}`,
              },
              { maxRetries: 2, timeoutMs: TOKEN_TIMEOUT_MS },
              authLogger
            )
            
            if (!res.ok) {
              const body = await res.json().catch(() => ({}))
              const errorMessage = mapDatabricksError(res.status, body)
              authLogger.error("Token refresh failed", { status: res.status, method: "u2m" })
              throw new DatabricksError(
                `Token refresh failed: ${errorMessage}`,
                res.status,
                "TOKEN_REFRESH_FAILED"
              )
            }
            
            const { access_token } = (await res.json()) as { access_token: string }
            authLogger.info("Token refreshed successfully", { method: "u2m" })
            return access_token
          } catch (error) {
            if (error instanceof DatabricksError) throw error
            authLogger.error("Token refresh error", { 
              error: error instanceof Error ? error.message : String(error),
              method: "u2m"
            })
            throw error
          }
        }
        return access
      },
    }
  }

  // Path 2: PAT from options or env var
  const envToken = options.token ?? getEnv("DATABRICKS_TOKEN")
  if (envToken) {
    authLogger.info("Resolving credentials", { method: "pat" })
    const host = normalizeHost(options.host ?? getEnv("DATABRICKS_HOST") ?? "")
    if (!host) {
      authLogger.error("PAT auth failed: no host configured", {})
      authLogger.error("Set DATABRICKS_HOST environment variable or configure host in opencode.json", {})
      return null
    }
    authLogger.info("PAT credentials resolved", { host: host.split(".")[0] + "..." })
    return {
      host,
      getToken: async () => envToken,
    }
  }

  // Path 3: M2M OAuth client credentials
  const clientId = options.clientId ?? getEnv("DATABRICKS_CLIENT_ID")
  const clientSecret = options.clientSecret ?? getEnv("DATABRICKS_CLIENT_SECRET")
  if (clientId && clientSecret) {
    authLogger.info("Resolving credentials", { method: "m2m" })
    const host = normalizeHost(options.host ?? getEnv("DATABRICKS_HOST") ?? "")
    if (!host) {
      authLogger.error("M2M auth failed: no host configured", {})
      return null
    }

    let cachedToken: string | undefined
    let cachedExpiry = 0

    return {
      host,
      getToken: async () => {
        if (cachedToken && Date.now() < cachedExpiry - REFRESH_BUFFER_MS) {
          return cachedToken
        }
        
        authLogger.info("Requesting M2M token", { method: "m2m" })
        
        try {
          const res = await fetchWithRetry(
            `${host}/oidc/v1/token`,
            {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({
                grant_type: "client_credentials",
                client_id: clientId,
                client_secret: clientSecret,
                scope: "all-apis",
              }).toString(),
            },
            { maxRetries: 2, timeoutMs: TOKEN_TIMEOUT_MS },
            authLogger
          )
          
          if (!res.ok) {
            const body = await res.json().catch(() => ({}))
            const errorMessage = mapDatabricksError(res.status, body)
            authLogger.error("M2M token request failed", { status: res.status })
            throw new DatabricksError(
              `Databricks M2M token request failed: ${errorMessage}`,
              res.status,
              "M2M_TOKEN_FAILED"
            )
          }
          
          const { access_token, expires_in } = (await res.json()) as {
            access_token: string
            expires_in?: number
          }
          cachedToken = access_token
          cachedExpiry = Date.now() + (expires_in ?? 3600) * 1000
          authLogger.info("M2M token obtained", { expiresInMs: (expires_in ?? 3600) * 1000 })
          return cachedToken
        } catch (error) {
          if (error instanceof DatabricksError) throw error
          authLogger.error("M2M token error", { 
            error: error instanceof Error ? error.message : String(error)
          })
          throw error
        }
      },
    }
  }

  // Path 4: CLI profile
  const profile = getEnv("DATABRICKS_CONFIG_PROFILE") ?? "DEFAULT"
  authLogger.info("Resolving credentials", { method: "cli", profile })
  
  try {
    const { code, stdout } = await execCommand(["databricks", "auth", "token", "--profile", profile])
    if (code !== 0) {
      authLogger.warn("CLI profile auth failed", { profile, exitCode: code })
      return null
    }

    const parsed = JSON.parse(stdout) as { access_token?: string }
    if (!parsed.access_token) {
      authLogger.warn("CLI profile returned no token", { profile })
      return null
    }

    let host = normalizeHost(options.host ?? getEnv("DATABRICKS_HOST") ?? "")
    if (!host) {
      try {
        const { code: envCode, stdout: envStdout } = await execCommand([
          "databricks",
          "auth",
          "env",
          "--profile",
          profile,
        ])
        if (envCode === 0) {
          const envData = JSON.parse(envStdout) as { env?: { DATABRICKS_HOST?: string } }
          host = normalizeHost(envData.env?.DATABRICKS_HOST ?? "")
        }
      } catch {
        authLogger.error("Failed to get host from CLI profile", { profile })
        return null
      }
    }

    if (!host) {
      authLogger.error("No host found in CLI profile", { profile })
      return null
    }

    authLogger.info("CLI profile credentials resolved", { profile, host: host.split(".")[0] + "..." })
    
    return {
      host,
      getToken: async () => {
        const { code, stdout } = await execCommand(["databricks", "auth", "token", "--profile", profile])
        if (code !== 0) {
          authLogger.error("Failed to get token from CLI", { profile, exitCode: code })
          throw new DatabricksError(
            `Failed to get token from Databricks CLI profile '${profile}'. ` +
            `Run 'databricks auth login --profile ${profile}' to authenticate.`,
            401,
            "CLI_AUTH_FAILED"
          )
        }
        const data = JSON.parse(stdout) as { access_token: string }
        return data.access_token
      },
    }
  } catch (error) {
    authLogger.warn("CLI profile not available", { 
      profile, 
      error: error instanceof Error ? error.message : String(error) 
    })
  }

  authLogger.warn("No valid credentials found", {})
  return null
}
