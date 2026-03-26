/**
 * Dynamic model discovery for Databricks Foundation Model API.
 *
 * Queries the Databricks serving-endpoints API to discover available
 * foundation models and their capabilities.
 */

import type { DatabricksCredentials } from "./types"
import { fetchWithRetry, normalizeHost, type Logger } from "./utils"

const DISCOVERY_TIMEOUT_MS = 15000
const DISCOVERY_MAX_RETRIES = 2

/**
 * Discovered model information
 */
export interface DiscoveredModel {
  /** Model endpoint name (e.g., "databricks-claude-sonnet-4") */
  id: string
  /** Human-readable name */
  name: string
  /** Task type (e.g., "llm/v1/chat") */
  task: string
  /** Endpoint type */
  endpointType: "FOUNDATION_MODEL_API" | "EXTERNAL_MODEL" | "CUSTOM"
  /** Model family for grouping (e.g., "claude", "gpt", "gemini") */
  family?: string
}

/**
 * Serving endpoint response from Databricks API
 */
interface ServingEndpoint {
  name: string
  endpoint_type?: string
  task?: string
  state?: {
    ready?: string
    config_update?: string
  }
}

interface ServingEndpointsResponse {
  endpoints?: ServingEndpoint[]
}

/**
 * Create a no-op logger
 */
function createNoopLogger(): Logger {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
  }
}

/**
 * Global discovery logger
 */
let discoveryLogger: Logger = createNoopLogger()

/**
 * Set the logger for discovery operations
 */
export function setDiscoveryLogger(logger: Logger): void {
  discoveryLogger = logger
}

/**
 * Discover available foundation models from Databricks workspace.
 *
 * @param credentials - Resolved Databricks credentials
 * @param options - Discovery options
 * @returns Array of discovered models
 */
export async function discoverModels(
  credentials: DatabricksCredentials,
  options: {
    /** Include only chat models (llm/v1/chat) */
    chatOnly?: boolean
    /** Include external models */
    includeExternal?: boolean
    /** Custom logger */
    logger?: Logger
  } = {}
): Promise<DiscoveredModel[]> {
  const {
    chatOnly = true,
    includeExternal = false,
    logger = discoveryLogger,
  } = options

  const host = normalizeHost(credentials.host)
  
  logger.info("Discovering models", { host: host.split(".")[0] + "..." })

  try {
    const token = await credentials.getToken()
    
    const response = await fetchWithRetry(
      `${host}/api/2.0/serving-endpoints`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      },
      { maxRetries: DISCOVERY_MAX_RETRIES, timeoutMs: DISCOVERY_TIMEOUT_MS },
      logger
    )

    if (!response.ok) {
      logger.error("Model discovery failed", { status: response.status })
      return []
    }

    const data = (await response.json()) as ServingEndpointsResponse
    const endpoints = data.endpoints ?? []

    logger.info("Found endpoints", { total: endpoints.length })

    const models: DiscoveredModel[] = []

    for (const endpoint of endpoints) {
      // Filter by endpoint type
      const endpointType = endpoint.endpoint_type as DiscoveredModel["endpointType"] | undefined
      
      if (endpointType === "FOUNDATION_MODEL_API") {
        // Always include FMAPI models
      } else if (endpointType === "EXTERNAL_MODEL" && includeExternal) {
        // Include external if requested
      } else {
        continue
      }

      // Filter by task type if chatOnly
      if (chatOnly && endpoint.task !== "llm/v1/chat") {
        continue
      }

      // Check if endpoint is ready
      if (endpoint.state?.ready !== "READY" && endpoint.state?.ready !== undefined) {
        continue
      }

      const model: DiscoveredModel = {
        id: endpoint.name,
        name: formatModelName(endpoint.name),
        task: endpoint.task ?? "llm/v1/chat",
        endpointType: endpointType ?? "CUSTOM",
        family: detectModelFamily(endpoint.name),
      }

      models.push(model)
    }

    // Sort by family and name
    models.sort((a, b) => {
      // Priority order for families
      const familyOrder = ["gpt", "claude", "gemini", "llama", "other"]
      const aOrder = familyOrder.indexOf(a.family ?? "other")
      const bOrder = familyOrder.indexOf(b.family ?? "other")
      if (aOrder !== bOrder) return aOrder - bOrder
      return a.id.localeCompare(b.id)
    })

    logger.info("Discovered models", { 
      count: models.length,
      families: [...new Set(models.map(m => m.family))].filter(Boolean),
    })

    return models
  } catch (error) {
    logger.error("Model discovery error", {
      error: error instanceof Error ? error.message : String(error),
    })
    return []
  }
}

/**
 * Format endpoint name into human-readable model name
 */
function formatModelName(endpointName: string): string {
  // Remove "databricks-" prefix
  let name = endpointName.replace(/^databricks-/, "")
  
  // Capitalize and format
  name = name
    .split("-")
    .map(part => {
      // Keep version numbers as-is
      if (/^\d/.test(part)) return part
      // Capitalize first letter
      return part.charAt(0).toUpperCase() + part.slice(1)
    })
    .join(" ")

  return name
}

/**
 * Detect model family from endpoint name
 */
function detectModelFamily(endpointName: string): string {
  const name = endpointName.toLowerCase()
  
  if (name.includes("claude") || name.includes("anthropic")) return "claude"
  if (name.includes("gpt") || name.includes("openai")) return "gpt"
  if (name.includes("gemini") || name.includes("gemma")) return "gemini"
  if (name.includes("llama") || name.includes("meta-llama")) return "llama"
  if (name.includes("qwen")) return "qwen"
  if (name.includes("mistral")) return "mistral"
  
  return "other"
}

/**
 * Input/output modality capabilities
 */
interface ModalityCapabilities {
  text: boolean
  audio: boolean
  image: boolean
  video: boolean
  pdf: boolean
}

/**
 * Full capabilities object for OpenCode models
 */
interface ModelCapabilities {
  temperature: boolean
  reasoning: boolean
  attachment: boolean
  toolcall: boolean
  input: ModalityCapabilities
  output: ModalityCapabilities
  interleaved: boolean | { field: "reasoning_content" | "reasoning_details" }
}

/**
 * Convert discovered models to OpenCode model format
 */
export function toOpenCodeModels(
  models: DiscoveredModel[]
): Record<string, {
  id: string
  name: string
  api: { id: string; npm: string }
  capabilities: ModelCapabilities
  limit: {
    context: number
    output: number
  }
}> {
  const result: Record<string, any> = {}

  for (const model of models) {
    // Estimate context/output limits based on model family
    const limits = getModelLimits(model)
    const capabilities = getModelCapabilities(model)

    result[model.id] = {
      id: model.id,
      name: model.name,
      api: {
        id: model.id,
        npm: "@ai-sdk/openai-compatible",
      },
      capabilities,
      limit: limits,
    }
  }

  return result
}

/**
 * Get estimated model limits based on family
 */
function getModelLimits(model: DiscoveredModel): { context: number; output: number } {
  const name = model.id.toLowerCase()
  
  // Claude models
  if (name.includes("claude")) {
    if (name.includes("opus")) return { context: 200000, output: 8192 }
    if (name.includes("sonnet")) return { context: 200000, output: 8192 }
    if (name.includes("haiku")) return { context: 200000, output: 4096 }
  }
  
  // GPT models
  if (name.includes("gpt-5")) {
    if (name.includes("nano")) return { context: 128000, output: 4096 }
    if (name.includes("mini")) return { context: 128000, output: 8192 }
    return { context: 128000, output: 16384 }
  }
  
  // Gemini models
  if (name.includes("gemini")) {
    if (name.includes("flash")) return { context: 1000000, output: 8192 }
    if (name.includes("pro")) return { context: 2000000, output: 8192 }
  }
  
  // Llama models
  if (name.includes("llama")) {
    if (name.includes("405b")) return { context: 128000, output: 4096 }
    if (name.includes("70b")) return { context: 128000, output: 4096 }
    return { context: 128000, output: 4096 }
  }
  
  // Default
  return { context: 128000, output: 4096 }
}

/**
 * Get model capabilities based on family
 */
function getModelCapabilities(model: DiscoveredModel): ModelCapabilities {
  const name = model.id.toLowerCase()
  
  // Default input/output modalities
  const defaultModality: ModalityCapabilities = {
    text: true,
    audio: false,
    image: false,
    video: false,
    pdf: false,
  }
  
  // Most modern models support these
  const base: ModelCapabilities = {
    temperature: true,
    reasoning: false,
    attachment: false,
    toolcall: true,
    input: { ...defaultModality },
    output: { ...defaultModality },
    interleaved: false,
  }
  
  // Claude models - support attachments and reasoning for some
  if (name.includes("claude")) {
    base.attachment = true
    base.input.image = true
    base.input.pdf = true
    if (name.includes("sonnet-4") || name.includes("opus-4")) {
      base.reasoning = true
      base.interleaved = { field: "reasoning_content" }
    }
  }
  
  // GPT models - support attachments
  if (name.includes("gpt-5")) {
    base.attachment = true
    base.input.image = true
    if (!name.includes("nano") && !name.includes("mini")) {
      base.reasoning = true
    }
  }
  
  // Gemini models - support attachments
  if (name.includes("gemini")) {
    base.attachment = true
    base.input.image = true
    base.input.video = true
    base.input.pdf = true
  }
  
  return base
}
