import type { LoadedPlugin } from './plugin'
import type { TargetId } from './schema'
import type { PackResult, PublishOptions, PublishResult } from './targets'
import { join, resolve } from 'node:path'
import { loadPlugin } from './plugin'
import { TARGET_LIST, TARGETS } from './targets'

export {
  extractEnvPlaceholders,
  loadPlugin,
  readGitInfo,
  resolveRepoInfo,
  resolveVersion,
} from './plugin'
export type { GitInfo, LoadedPlugin, SkillInfo, ValidationIssue } from './plugin'
export {
  MCP_REGISTRY_SCHEMA_URL,
  MCP_SCHEMA_URL,
  McpConfigSchema,
  McpServerSchema,
  PLUGIN_SCHEMA_URL,
  PluginManifestSchema,
  PUBLISHER_EXTENSION_KEY,
  PublisherExtensionSchema,
  TARGET_IDS,
} from './schema'
export type { McpConfig, McpServer, PluginManifest, PublisherExtension, TargetId } from './schema'
export { parseTargetList, TARGET_LIST, TARGETS } from './targets'
export type {
  PackResult,
  PublishMode,
  PublishOptions,
  PublishResult,
  TargetAdapter,
  TargetRequirements,
} from './targets'

export function packTargets(
  pluginOrDir: LoadedPlugin | string,
  options: { targets?: TargetId[]; outDir?: string; sync?: boolean } = {},
): PackResult[] {
  const plugin = typeof pluginOrDir === 'string' ? loadPlugin(pluginOrDir) : pluginOrDir
  const targets = options.targets ?? plugin.extension.targets ?? TARGET_LIST.map((t) => t.id)
  const outRoot = resolve(plugin.dir, options.outDir ?? 'dist/publish')
  return targets.map((id) => {
    const adapter = TARGETS[id]
    const packed = adapter.pack(plugin, join(outRoot, id))
    if (options.sync && adapter.sync) adapter.sync(plugin, packed)
    return packed
  })
}

export function publishTargets(
  pluginOrDir: LoadedPlugin | string,
  options: PublishOptions & { targets?: TargetId[]; outDir?: string } = {},
): PublishResult[] {
  const plugin = typeof pluginOrDir === 'string' ? loadPlugin(pluginOrDir) : pluginOrDir
  const packed = packTargets(plugin, { targets: options.targets, outDir: options.outDir })
  return packed.map((res) => TARGETS[res.target].publish(plugin, res, options))
}
