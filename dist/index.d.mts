import { z } from "zod";
export declare const PLUGIN_SCHEMA_URL = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
export declare const MCP_SCHEMA_URL = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
export declare const MCP_REGISTRY_SCHEMA_URL = "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
export declare const PUBLISHER_EXTENSION_KEY = "dev.agent-plugin-publish";
export declare const TARGET_IDS: readonly ["mcp-registry", "claude", "cursor", "openai", "github", "grok"];
type TargetId = (typeof TARGET_IDS)[number];
export declare const PublisherExtensionSchema: z.ZodObject<{
  targets: z.ZodOptional<z.ZodArray<z.ZodEnum<{
    "mcp-registry": "mcp-registry";
    claude: "claude";
    cursor: "cursor";
    openai: "openai";
    github: "github";
    grok: "grok";
  }>>>;
  mcpRegistry: z.ZodOptional<z.ZodObject<{
    name: z.ZodOptional<z.ZodString>;
    title: z.ZodOptional<z.ZodString>;
    registryType: z.ZodOptional<z.ZodEnum<{
      npm: "npm";
      pypi: "pypi";
      oci: "oci";
      nuget: "nuget";
      mcpb: "mcpb";
    }>>;
    identifier: z.ZodOptional<z.ZodString>;
    remoteUrl: z.ZodOptional<z.ZodString>;
  }, z.core.$strict>>;
  claude: z.ZodOptional<z.ZodObject<{
    marketplace: z.ZodOptional<z.ZodString>;
  }, z.core.$strict>>;
  github: z.ZodOptional<z.ZodObject<{
    marketplace: z.ZodOptional<z.ZodString>;
  }, z.core.$strict>>;
  openai: z.ZodOptional<z.ZodObject<{
    displayName: z.ZodOptional<z.ZodString>;
    shortDescription: z.ZodOptional<z.ZodString>;
    longDescription: z.ZodOptional<z.ZodString>;
    category: z.ZodOptional<z.ZodString>;
    privacyUrl: z.ZodOptional<z.ZodString>;
    termsUrl: z.ZodOptional<z.ZodString>;
    supportUrl: z.ZodOptional<z.ZodString>;
    logo: z.ZodOptional<z.ZodString>;
    capabilities: z.ZodOptional<z.ZodArray<z.ZodString>>;
    auth: z.ZodOptional<z.ZodObject<{
      type: z.ZodEnum<{
        oauth: "oauth";
        none: "none";
        mixed: "mixed";
      }>;
      client: z.ZodOptional<z.ZodObject<{
        mode: z.ZodEnum<{
          dcr: "dcr";
          provided: "provided";
          cimd: "cimd";
        }>;
        clientId: z.ZodOptional<z.ZodString>;
        tokenEndpointAuthMethod: z.ZodOptional<z.ZodString>;
      }, z.core.$strict>>;
      authorizationUrl: z.ZodOptional<z.ZodString>;
      tokenUrl: z.ZodOptional<z.ZodString>;
      registrationUrl: z.ZodOptional<z.ZodString>;
      resource: z.ZodOptional<z.ZodString>;
      baseScopes: z.ZodOptional<z.ZodArray<z.ZodString>>;
      defaultScopes: z.ZodOptional<z.ZodArray<z.ZodString>>;
      oidcEnabled: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strict>>;
  }, z.core.$strict>>;
  grok: z.ZodOptional<z.ZodObject<{
    category: z.ZodOptional<z.ZodString>;
  }, z.core.$strict>>;
}, z.core.$strict>;
type PublisherExtension = z.infer<typeof PublisherExtensionSchema>;
export declare const PluginManifestSchema: z.ZodObject<{
  $schema: z.ZodLiteral<"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json">;
  name: z.ZodString;
  version: z.ZodOptional<z.ZodString>;
  description: z.ZodOptional<z.ZodString>;
  author: z.ZodOptional<z.ZodObject<{
    name: z.ZodOptional<z.ZodString>;
    email: z.ZodOptional<z.ZodString>;
    url: z.ZodOptional<z.ZodString>;
  }, z.core.$strict>>;
  homepage: z.ZodOptional<z.ZodString>;
  repository: z.ZodOptional<z.ZodString>;
  license: z.ZodOptional<z.ZodString>;
  keywords: z.ZodOptional<z.ZodArray<z.ZodString>>;
  extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodRecord<z.ZodString, z.ZodUnknown>>>;
}, z.core.$strict>;
type PluginManifest = z.infer<typeof PluginManifestSchema>;
export declare const McpServerSchema: z.ZodDiscriminatedUnion<[z.ZodObject<{
  type: z.ZodLiteral<"stdio">;
  command: z.ZodString;
  args: z.ZodOptional<z.ZodArray<z.ZodString>>;
  env: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
  cwd: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
  type: z.ZodLiteral<"streamable-http">;
  url: z.ZodString;
  headers: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
}, z.core.$strict>, z.ZodObject<{
  type: z.ZodLiteral<"sse">;
  url: z.ZodString;
  headers: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
}, z.core.$strict>], "type">;
type McpServer = z.infer<typeof McpServerSchema>;
export declare const McpConfigSchema: z.ZodObject<{
  $schema: z.ZodLiteral<"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json">;
  mcpServers: z.ZodRecord<z.ZodString, z.ZodDiscriminatedUnion<[z.ZodObject<{
    type: z.ZodLiteral<"stdio">;
    command: z.ZodString;
    args: z.ZodOptional<z.ZodArray<z.ZodString>>;
    env: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
    cwd: z.ZodOptional<z.ZodString>;
  }, z.core.$strict>, z.ZodObject<{
    type: z.ZodLiteral<"streamable-http">;
    url: z.ZodString;
    headers: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
  }, z.core.$strict>, z.ZodObject<{
    type: z.ZodLiteral<"sse">;
    url: z.ZodString;
    headers: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
  }, z.core.$strict>], "type">>;
}, z.core.$strict>;
type McpConfig = z.infer<typeof McpConfigSchema>;
interface SkillInfo {
  name: string;
  description?: string;
  dir: string;
}
interface GitInfo {
  remoteUrl?: string;
  github?: {
    owner: string;
    repo: string;
    httpsUrl: string;
  };
  commitSha?: string;
}
interface ValidationIssue {
  level: 'error' | 'warning';
  file: string;
  message: string;
}
interface LoadedPlugin {
  dir: string;
  manifest: PluginManifest;
  mcp?: McpConfig;
  skills: SkillInfo[];
  extension: PublisherExtension;
  git: GitInfo;
  envPlaceholders: string[];
  issues: ValidationIssue[];
}
export declare function readGitInfo(dir: string): GitInfo;
export declare function extractEnvPlaceholders(mcp?: McpConfig): string[];
export declare function loadPlugin(pluginDir?: string): LoadedPlugin;
export declare function resolveRepoInfo(plugin: LoadedPlugin): {
  owner: string;
  repo: string;
  httpsUrl: string;
} | undefined;
export declare function resolveVersion(plugin: LoadedPlugin): string;
type PublishMode = 'automated' | 'pr' | 'git' | 'portal';
interface TargetEnvRequirement {
  name: string;
  description: string;
  secret: boolean;
  required?: boolean;
}
interface TargetBinRequirement {
  name: string;
  installHint: string;
  optional?: boolean;
}
interface TargetRequirements {
  env?: TargetEnvRequirement[];
  bins?: TargetBinRequirement[];
  githubPermissions?: string[];
}
interface PackResult {
  target: TargetId;
  outDir: string;
  files: string[];
  archivePath?: string;
  warnings: string[];
}
interface PublishOptions {
  dryRun?: boolean;
  ci?: boolean;
  openPr?: boolean;
  sync?: boolean;
}
interface PublishResult {
  target: TargetId;
  status: 'published' | 'packed' | 'dry-run' | 'skipped' | 'failed';
  message: string;
  nextSteps: string[];
}
interface TargetAdapter {
  id: TargetId;
  name: string;
  hint: string;
  mode: PublishMode;
  portalUrl?: string;
  requirements: TargetRequirements;
  pack: (plugin: LoadedPlugin, outDir: string) => PackResult;
  sync?: (plugin: LoadedPlugin, packResult: PackResult) => string[];
  publish: (plugin: LoadedPlugin, packResult: PackResult, options: PublishOptions) => PublishResult;
}
export declare const TARGETS: Record<TargetId, TargetAdapter>;
export declare const TARGET_LIST: TargetAdapter[];
export declare function parseTargetList(raw?: string): TargetId[];
export declare function packTargets(pluginOrDir: LoadedPlugin | string, options?: {
  targets?: TargetId[];
  outDir?: string;
  sync?: boolean;
}): PackResult[];
export declare function publishTargets(pluginOrDir: LoadedPlugin | string, options?: PublishOptions & {
  targets?: TargetId[];
  outDir?: string;
}): PublishResult[];
export type { GitInfo, LoadedPlugin, McpConfig, McpServer, PackResult, PluginManifest, PublishMode, PublishOptions, PublishResult, PublisherExtension, SkillInfo, TargetAdapter, TargetId, TargetRequirements, ValidationIssue };