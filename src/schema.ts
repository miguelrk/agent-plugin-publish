import { z } from 'zod'

export const PLUGIN_SCHEMA_URL = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
export const MCP_SCHEMA_URL = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'
export const MCP_REGISTRY_SCHEMA_URL =
  'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json'
export const PUBLISHER_EXTENSION_KEY = 'dev.agent-plugin-publish'

export const TARGET_IDS = ['mcp-registry', 'claude', 'cursor', 'openai', 'github', 'grok'] as const

export type TargetId = (typeof TARGET_IDS)[number]

const PLUGIN_NAME_RE = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/
const CWD_RE = /^(?:\.\/|\$\{PLUGIN_ROOT\}(?:\/|$)|\$\{PLUGIN_DATA\}(?:\/|$))/
const RESERVED_ENV_KEYS = new Set(['PLUGIN_ROOT', 'PLUGIN_DATA'])

export const PluginAuthorSchema = z
  .object({
    name: z.string().min(1).optional(),
    email: z.string().min(1).optional(),
    url: z.string().url().optional(),
  })
  .strict()

export const PublisherExtensionSchema = z
  .object({
    targets: z.array(z.enum(TARGET_IDS)).optional(),
    mcpRegistry: z
      .object({
        name: z
          .string()
          .regex(/^[a-z0-9.-]+\/[\w.-]+$/i, 'Must be reverse-DNS format like io.github.owner/name')
          .optional(),
        title: z.string().min(1).max(100).optional(),
        registryType: z.enum(['npm', 'pypi', 'oci', 'nuget', 'mcpb']).optional(),
        identifier: z.string().min(1).optional(),
        remoteUrl: z.string().url().optional(),
      })
      .strict()
      .optional(),
    claude: z
      .object({
        marketplace: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    github: z
      .object({
        marketplace: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    openai: z
      .object({
        displayName: z.string().min(1).optional(),
        shortDescription: z.string().min(1).max(30).optional(),
        longDescription: z.string().min(1).optional(),
        category: z.string().min(1).optional(),
        privacyUrl: z.string().url().optional(),
        termsUrl: z.string().url().optional(),
        supportUrl: z.string().url().optional(),
        logo: z.string().min(1).optional(),
        capabilities: z.array(z.string().min(1)).optional(),
        auth: z
          .object({
            type: z.enum(['oauth', 'none', 'mixed']),
            client: z
              .object({
                mode: z.enum(['dcr', 'provided', 'cimd']),
                clientId: z.string().min(1).optional(),
                tokenEndpointAuthMethod: z.string().min(1).optional(),
              })
              .strict()
              .optional(),
            authorizationUrl: z.string().url().optional(),
            tokenUrl: z.string().url().optional(),
            registrationUrl: z.string().url().optional(),
            resource: z.string().url().optional(),
            baseScopes: z.array(z.string().min(1)).optional(),
            defaultScopes: z.array(z.string().min(1)).optional(),
            oidcEnabled: z.boolean().optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    grok: z
      .object({
        category: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

export type PublisherExtension = z.infer<typeof PublisherExtensionSchema>

export const PluginManifestSchema = z
  .object({
    $schema: z.literal(PLUGIN_SCHEMA_URL),
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(
        PLUGIN_NAME_RE,
        'Must be lowercase alphanumeric, dots, or hyphens (no consecutive -- or ..)',
      ),
    version: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    author: PluginAuthorSchema.optional(),
    homepage: z.string().url().optional(),
    repository: z.string().min(1).optional(),
    license: z.string().min(1).optional(),
    keywords: z.array(z.string().min(1)).optional(),
    extensions: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  })
  .strict()

export type PluginManifest = z.infer<typeof PluginManifestSchema>

const StdioServerSchema = z
  .object({
    type: z.literal('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z
      .record(z.string(), z.string())
      .refine(
        (env) => Object.keys(env).every((key) => !RESERVED_ENV_KEYS.has(key)),
        'env cannot define reserved keys PLUGIN_ROOT or PLUGIN_DATA',
      )
      .optional(),
    cwd: z
      .string()
      .regex(CWD_RE, 'cwd must start with ./, ${PLUGIN_ROOT}, or ${PLUGIN_DATA}')
      .optional(),
  })
  .strict()

const StreamableHttpServerSchema = z
  .object({
    type: z.literal('streamable-http'),
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict()

const SseServerSchema = z
  .object({
    type: z.literal('sse'),
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict()

export const McpServerSchema = z.discriminatedUnion('type', [
  StdioServerSchema,
  StreamableHttpServerSchema,
  SseServerSchema,
])

export type McpServer = z.infer<typeof McpServerSchema>

export const McpConfigSchema = z
  .object({
    $schema: z.literal(MCP_SCHEMA_URL),
    mcpServers: z.record(z.string(), McpServerSchema),
  })
  .strict()

export type McpConfig = z.infer<typeof McpConfigSchema>
