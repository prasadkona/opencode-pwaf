# Databricks Integration for OpenCode

Native Databricks integration providing Foundation Model API (FMAPI) access and managed MCP servers.

## Features

- **Dynamic Model Discovery**: Automatically discovers available foundation models from your Databricks workspace
- **Four Authentication Methods**: U2M OAuth, PAT, M2M OAuth, CLI Profile
- **Managed MCP Servers**: SQL, UC Functions, Vector Search, Genie
- **Enterprise-Grade**: Retry logic, timeout handling, structured logging

## Quick Start

### 1. Configure Authentication

**Option A: Interactive Login (U2M OAuth)**
```bash
opencode providers login --provider databricks
```

**Option B: Personal Access Token**
```bash
export DATABRICKS_HOST="https://your-workspace.cloud.databricks.com"
export DATABRICKS_TOKEN="dapi..."
```

**Option C: Service Principal (M2M OAuth)**
```bash
export DATABRICKS_HOST="https://your-workspace.cloud.databricks.com"
export DATABRICKS_CLIENT_ID="your-client-id"
export DATABRICKS_CLIENT_SECRET="your-secret"
```

**Option D: Databricks CLI Profile**
```bash
export DATABRICKS_CONFIG_PROFILE="your-profile"
```

### 2. List Available Models

```bash
opencode models databricks
```

Models are automatically discovered from your workspace's Foundation Model API endpoints.

### 3. Start Using

```bash
opencode run --model databricks/databricks-claude-sonnet-4
```

## Configuration

Add to `opencode.json` for additional configuration:

```json
{
  "provider": {
    "databricks": {
      "options": {
        "host": "https://your-workspace.cloud.databricks.com",
        "mcp": {
          "sql": { "enabled": true },
          "functions": [
            { "catalog": "main", "schema": "default" }
          ],
          "vectorSearch": [
            { "catalog": "ml", "schema": "vectors" }
          ],
          "genie": [
            { "spaceId": "your-space-id", "name": "My Genie" }
          ]
        }
      }
    }
  }
}
```

## MCP Servers

### Tier 1: SQL (Auto-enabled)
Execute SQL queries against Unity Catalog tables.

### Tier 2: UC Functions
Call registered Unity Catalog functions. Requires catalog/schema configuration.

### Tier 2: Vector Search
Semantic search over vector indexes. Requires catalog/schema configuration.

### Tier 2: Genie Spaces
Natural language to SQL via Genie. Requires space ID.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        OpenCode                              │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │              Databricks Provider Module               │   │
│  │                                                       │   │
│  │  auth.ts      - 4 auth methods (U2M, PAT, M2M, CLI)  │   │
│  │  provider.ts  - LLM provider via FMAPI               │   │
│  │  discovery.ts - Dynamic model discovery              │   │
│  │  mcp.ts       - MCP server configuration             │   │
│  │  utils.ts     - Retry, timeout, error handling       │   │
│  └──────────────────────────────────────────────────────┘   │
│                            │                                 │
└────────────────────────────┼─────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                   Databricks Workspace                       │
│                                                              │
│  /serving-endpoints  - Foundation Model API                  │
│  /api/2.0/mcp/sql    - SQL MCP Server                       │
│  /api/2.0/mcp/functions/{catalog}/{schema}                  │
│  /api/2.0/mcp/vector-search/{catalog}/{schema}              │
│  /api/2.0/mcp/genie/{spaceId}                               │
└─────────────────────────────────────────────────────────────┘
```

## Module Reference

### `auth.ts`
- `resolveDatabricksCredentials()` - Resolves credentials from all 4 auth paths
- `setAuthLogger()` - Configure structured logging

### `provider.ts`
- `createDatabricksOpenCodeLoader()` - Creates LLM provider for OpenCode
- `createDatabricksProvider()` - Standalone provider creation
- `setProviderLogger()` - Configure structured logging

### `discovery.ts`
- `discoverModels()` - Query workspace for available models
- `toOpenCodeModels()` - Convert to OpenCode format
- `setDiscoveryLogger()` - Configure structured logging

### `mcp.ts`
- `getDatabricksMcpConfigs()` - Generate MCP server configurations
- `setMcpLogger()` - Configure structured logging

### `utils.ts`
- `fetchWithRetry()` - HTTP with retry and timeout
- `mapDatabricksError()` - User-friendly error messages
- `validateDatabricksConfig()` - Config validation
- `normalizeHost()` - URL normalization

## Error Handling

The integration provides clear, actionable error messages:

| Error | Message |
|-------|---------|
| 401 | "Authentication failed. Run 'opencode providers login --provider databricks'..." |
| 403 | "Permission denied. Verify you have access to this workspace..." |
| 429 | "Rate limited. The request will be retried automatically." |
| 5xx | "Databricks server error. Please try again later." |

## User-Agent

All requests include a PWAF-compliant User-Agent:
```
opencode_opencode/<version>
```
