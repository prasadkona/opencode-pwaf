import type { Hooks, PluginInput } from "@opencode-ai/plugin"
import { Installation } from "@/installation"
import { Config } from "@/config/config"
import { Env } from "@/env"
import { Log } from "@/util/log"

const log = Log.create({ service: "plugin.databricks" })

const PKCE_PORT = 8020
const DATABRICKS_CLIENT_ID = "databricks-cli"
const OAUTH_TIMEOUT_MS = 120_000
const REFRESH_BUFFER_MS = 5 * 60 * 1000

// HTML templates matching OpenCode's design system
const HTML_SUCCESS = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>OpenCode - Databricks Authorization Successful</title>
    <style>
      body {
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        display: flex;
        justify-content: center;
        align-items: center;
        height: 100vh;
        margin: 0;
        background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
        color: #f1ecec;
      }
      .container {
        text-align: center;
        padding: 3rem;
        background: rgba(255, 255, 255, 0.05);
        border-radius: 16px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
        backdrop-filter: blur(10px);
      }
      .icon {
        width: 64px;
        height: 64px;
        margin: 0 auto 1.5rem;
        background: #22c55e;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .icon svg {
        width: 32px;
        height: 32px;
        stroke: white;
        stroke-width: 3;
        fill: none;
      }
      h1 {
        color: #22c55e;
        margin: 0 0 0.5rem;
        font-size: 1.75rem;
        font-weight: 600;
      }
      p {
        color: #a0a0a0;
        margin: 0;
        font-size: 1rem;
      }
      .brand {
        margin-top: 2rem;
        font-size: 0.875rem;
        color: #666;
      }
    </style>
  </head>
  <body>
    <div class="container">
      <div class="icon">
        <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>
      </div>
      <h1>Authenticated</h1>
      <p>You can close this window and return to OpenCode.</p>
      <div class="brand">Databricks</div>
    </div>
    <script>
      setTimeout(() => window.close(), 2000)
    </script>
  </body>
</html>`

const HTML_ERROR = (error: string, description?: string) => `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>OpenCode - Databricks Authorization Failed</title>
    <style>
      body {
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        display: flex;
        justify-content: center;
        align-items: center;
        height: 100vh;
        margin: 0;
        background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
        color: #f1ecec;
      }
      .container {
        text-align: center;
        padding: 3rem;
        background: rgba(255, 255, 255, 0.05);
        border-radius: 16px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
        backdrop-filter: blur(10px);
        max-width: 400px;
      }
      .icon {
        width: 64px;
        height: 64px;
        margin: 0 auto 1.5rem;
        background: #ef4444;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .icon svg {
        width: 32px;
        height: 32px;
        stroke: white;
        stroke-width: 3;
        fill: none;
      }
      h1 {
        color: #ef4444;
        margin: 0 0 0.5rem;
        font-size: 1.75rem;
        font-weight: 600;
      }
      p {
        color: #a0a0a0;
        margin: 0 0 1rem;
        font-size: 1rem;
      }
      .error {
        color: #fca5a5;
        font-family: ui-monospace, monospace;
        font-size: 0.875rem;
        padding: 1rem;
        background: rgba(239, 68, 68, 0.1);
        border: 1px solid rgba(239, 68, 68, 0.2);
        border-radius: 8px;
        word-break: break-word;
      }
      .brand {
        margin-top: 2rem;
        font-size: 0.875rem;
        color: #666;
      }
    </style>
  </head>
  <body>
    <div class="container">
      <div class="icon">
        <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
      </div>
      <h1>Authorization Failed</h1>
      <p>An error occurred during authorization.</p>
      <div class="error">${error}${description ? `: ${description}` : ""}</div>
      <div class="brand">Databricks</div>
    </div>
  </body>
</html>`

function generateCodeVerifier(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "")
}

async function sha256Base64url(plain: string): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(plain)
  const digest = await crypto.subtle.digest("SHA-256", data)
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "")
}

function normalizeHost(raw: string): string {
  const h = raw.trim()
  return (h.startsWith("http") ? h : `https://${h}`).replace(/\/$/, "")
}

async function getDefaultHost(): Promise<string> {
  const cfg = await Config.get()
  const configHost = (cfg.provider?.databricks?.options as { host?: string })?.host
  return configHost ?? Env.get("DATABRICKS_HOST") ?? ""
}

// OAuth server state
let oauthServer: ReturnType<typeof Bun.serve> | null = null
let oauthResolve: ((result: OAuthResult) => void) | null = null
let oauthTimer: ReturnType<typeof setTimeout> | null = null

type OAuthResult =
  | { type: "success"; access: string; refresh: string; expires: number; enterpriseUrl: string }
  | { type: "failed" }

function stopOAuthServer() {
  if (oauthTimer) {
    clearTimeout(oauthTimer)
    oauthTimer = null
  }
  if (oauthServer) {
    oauthServer.stop(true)
    oauthServer = null
  }
  oauthResolve = null
}

function startOAuthServer(
  host: string,
  state: string,
  verifier: string,
  redirectUri: string,
): Promise<OAuthResult> {
  stopOAuthServer()

  return new Promise<OAuthResult>((resolve) => {
    oauthResolve = resolve

    oauthTimer = setTimeout(() => {
      log.warn("OAuth callback timeout")
      stopOAuthServer()
      resolve({ type: "failed" })
    }, OAUTH_TIMEOUT_MS)

    try {
      oauthServer = Bun.serve({
        port: PKCE_PORT,
        async fetch(req) {
          const url = new URL(req.url)

          if (url.pathname === "/health") {
            return new Response("OK", { status: 200 })
          }

          if (url.pathname !== "/") {
            return new Response("Not found", { status: 404 })
          }

          const code = url.searchParams.get("code")
          const returnedState = url.searchParams.get("state")
          const error = url.searchParams.get("error")
          const errorDesc = url.searchParams.get("error_description")

          if (error) {
            log.warn("OAuth error from provider", { error, description: errorDesc })
            resolve({ type: "failed" })
            setTimeout(() => stopOAuthServer(), 1000)
            return new Response(HTML_ERROR(error, errorDesc ?? undefined), {
              headers: { "Content-Type": "text/html" },
            })
          }

          if (!code || returnedState !== state) {
            log.warn("OAuth callback invalid state or missing code")
            resolve({ type: "failed" })
            setTimeout(() => stopOAuthServer(), 1000)
            return new Response(HTML_ERROR("Invalid state", "Authorization failed - please try again"), {
              status: 400,
              headers: { "Content-Type": "text/html" },
            })
          }

          try {
            const tokenRes = await fetch(`${host}/oidc/v1/token`, {
              method: "POST",
              headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": `opencode_opencode/${Installation.VERSION}`,
              },
              body: new URLSearchParams({
                grant_type: "authorization_code",
                code,
                redirect_uri: redirectUri,
                client_id: DATABRICKS_CLIENT_ID,
                code_verifier: verifier,
              }).toString(),
            })

            if (!tokenRes.ok) {
              log.error("Token exchange failed", { status: tokenRes.status })
              resolve({ type: "failed" })
              setTimeout(() => stopOAuthServer(), 1000)
              return new Response(HTML_ERROR("Token exchange failed", `Status: ${tokenRes.status}`), {
                status: 500,
                headers: { "Content-Type": "text/html" },
              })
            }

            const tokens = (await tokenRes.json()) as {
              access_token: string
              refresh_token?: string
              expires_in?: number
            }

            log.info("Databricks OAuth successful")

            const result: OAuthResult = {
              type: "success",
              access: tokens.access_token,
              refresh: tokens.refresh_token ?? "",
              expires: Date.now() + (tokens.expires_in ?? 3600) * 1000,
              enterpriseUrl: host,
            }

            // Resolve first, then schedule server stop after response is sent
            resolve(result)
            setTimeout(() => stopOAuthServer(), 1000)

            return new Response(HTML_SUCCESS, {
              headers: { "Content-Type": "text/html" },
            })
          } catch (err) {
            log.error("Token exchange error", { error: err })
            resolve({ type: "failed" })
            setTimeout(() => stopOAuthServer(), 1000)
            return new Response(HTML_ERROR("Internal error", "Token exchange failed"), {
              status: 500,
              headers: { "Content-Type": "text/html" },
            })
          }
        },
      })
      log.info("OAuth callback server started", { port: PKCE_PORT })
    } catch (err) {
      log.error("Failed to start OAuth server", { error: err })
      resolve({ type: "failed" })
    }
  })
}

export async function DatabricksAuthPlugin(_input: PluginInput): Promise<Hooks> {
  return {
    auth: {
      provider: "databricks",

      async loader(getAuth, _provider) {
        const info = await getAuth()
        if (!info || info.type !== "oauth") return {}

        const host = ((info as any).enterpriseUrl ?? Env.get("DATABRICKS_HOST") ?? "").replace(/\/$/, "")
        if (!host) return {}

        const getToken = async (): Promise<string> => {
          if (info.expires && Date.now() > info.expires - REFRESH_BUFFER_MS && info.refresh && host) {
            try {
              log.info("Refreshing Databricks access token")
              const res = await fetch(`${host}/oidc/v1/token`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/x-www-form-urlencoded",
                  "User-Agent": `opencode_opencode/${Installation.VERSION}`,
                },
                body: new URLSearchParams({
                  grant_type: "refresh_token",
                  refresh_token: info.refresh,
                  client_id: DATABRICKS_CLIENT_ID,
                }).toString(),
              })
              if (res.ok) {
                const { access_token } = (await res.json()) as { access_token: string }
                return access_token
              }
              log.warn("Token refresh failed", { status: res.status })
            } catch (err) {
              log.warn("Token refresh error", { error: err })
            }
          }
          return info.access
        }

        return {
          baseURL: `${host}/serving-endpoints`,
          async fetch(url: RequestInfo | URL, init?: RequestInit) {
            const headers = new Headers(init?.headers as Record<string, string> | undefined)
            headers.set("Authorization", `Bearer ${await getToken()}`)
            headers.set("User-Agent", `opencode_opencode/${Installation.VERSION}`)
            return fetch(url, { ...init, headers })
          },
        }
      },

      methods: [
        {
          type: "oauth",
          label: "Sign in with Databricks (browser)",
          prompts: [
            {
              type: "text",
              key: "host",
              message: "Databricks workspace URL",
              placeholder: "https://myworkspace.cloud.databricks.com",
              validate: (value) => {
                if (!value) return "Workspace URL is required"
                try {
                  new URL(value.startsWith("http") ? value : `https://${value}`)
                  return undefined
                } catch {
                  return "Please enter a valid workspace URL"
                }
              },
            },
          ],
          async authorize(inputs = {}) {
            const host = normalizeHost(inputs.host ?? "")
            const verifier = generateCodeVerifier()
            const challenge = await sha256Base64url(verifier)
            const redirectUri = `http://localhost:${PKCE_PORT}`
            const state = crypto.randomUUID()

            const callbackPromise = startOAuthServer(host, state, verifier, redirectUri)

            // Wait for server to be ready by polling health endpoint
            for (let i = 0; i < 20; i++) {
              try {
                const res = await fetch(`http://localhost:${PKCE_PORT}/health`, { signal: AbortSignal.timeout(500) })
                if (res.ok) break
              } catch {
                // Server not ready yet
              }
              await new Promise((r) => setTimeout(r, 100))
            }

            const authUrl = new URL(`${host}/oidc/v1/authorize`)
            authUrl.searchParams.set("client_id", DATABRICKS_CLIENT_ID)
            authUrl.searchParams.set("redirect_uri", redirectUri)
            authUrl.searchParams.set("response_type", "code")
            authUrl.searchParams.set("scope", "all-apis offline_access")
            authUrl.searchParams.set("state", state)
            authUrl.searchParams.set("code_challenge", challenge)
            authUrl.searchParams.set("code_challenge_method", "S256")

            return {
              url: authUrl.toString(),
              instructions: `Sign in to ${host} in your browser`,
              method: "auto" as const,
              async callback() {
                const result = await callbackPromise
                if (result.type === "success") {
                  return {
                    type: "success" as const,
                    access: result.access,
                    refresh: result.refresh,
                    expires: result.expires,
                    enterpriseUrl: result.enterpriseUrl,
                  } as any
                }
                return { type: "failed" as const }
              },
            }
          },
        },
        {
          type: "oauth",
          label: "Personal Access Token (PAT)",
          prompts: [
            {
              type: "text",
              key: "host",
              message: "Databricks workspace URL",
              placeholder: "https://myworkspace.cloud.databricks.com",
              validate: (value) => (!value ? "Workspace URL is required" : undefined),
            },
            {
              type: "text",
              key: "token",
              message: "Personal Access Token",
              placeholder: "dapi...",
              validate: (value) => (!value ? "Token is required" : undefined),
            },
          ],
          async authorize(inputs = {}) {
            const host = normalizeHost(inputs.host ?? "")
            const pat = inputs.token ?? ""

            try {
              const res = await fetch(`${host}/api/2.0/token/list`, {
                method: "GET",
                headers: {
                  Authorization: `Bearer ${pat}`,
                  "User-Agent": `opencode_opencode/${Installation.VERSION}`,
                },
              })

              if (!res.ok) {
                log.warn("PAT validation failed", { status: res.status })
                return { type: "failed" as const }
              }

              log.info("Databricks PAT authentication successful")
              return {
                type: "success" as const,
                access: pat,
                refresh: "",
                expires: 0,
                enterpriseUrl: host,
              } as any
            } catch (err) {
              log.error("PAT validation error", { error: err })
              return { type: "failed" as const }
            }
          },
        },
      ],
    },
  }
}
