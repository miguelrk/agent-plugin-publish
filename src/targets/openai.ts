import type { PackResult, PublishOptions, PublishResult, TargetAdapter } from './types'
import { join } from 'node:path'
import { resolveRepoInfo, resolveVersion } from '../plugin'
import { copyDirIfExists, createZipFromDir, resetDir, writeJsonFile } from '../utils'

export const openaiTarget: TargetAdapter = {
  id: 'openai',
  name: 'OpenAI (ChatGPT + Codex)',
  hint: 'Codex marketplace + ZIP archive for OpenAI Developer Portal',
  mode: 'portal',
  portalUrl: 'https://platform.openai.com',
  requirements: {},

  pack(plugin, outDir): PackResult {
    resetDir(outDir)
    const stageDir = join(outDir, 'bundle')
    const files: string[] = []
    const warnings: string[] = []
    const version = resolveVersion(plugin)
    const repo = resolveRepoInfo(plugin)

    // Canonical Agent Plugins 1.0 manifest
    writeJsonFile(join(stageDir, 'plugin.json'), plugin.manifest)
    files.push('bundle/plugin.json')

    // Codex native manifest
    const codexManifest: Record<string, unknown> = {
      name: plugin.manifest.name,
      version,
      ...(plugin.manifest.description ? { description: plugin.manifest.description } : {}),
      ...(plugin.manifest.author ? { author: plugin.manifest.author } : {}),
      ...(plugin.manifest.homepage ? { homepage: plugin.manifest.homepage } : {}),
      ...(plugin.manifest.repository ? { repository: plugin.manifest.repository } : {}),
      ...(plugin.extension.openai ? { metadata: plugin.extension.openai } : {}),
    }
    writeJsonFile(join(stageDir, '.codex-plugin', 'plugin.json'), codexManifest)
    files.push('bundle/.codex-plugin/plugin.json')

    // Local / Git Codex marketplace catalog
    writeJsonFile(join(stageDir, 'marketplace.json'), {
      name: repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`,
      plugins: [
        {
          name: plugin.manifest.name,
          version,
          description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
          source: './',
        },
      ],
    })
    files.push('bundle/marketplace.json')

    if (plugin.mcp) {
      const openaiAuth = plugin.extension.openai?.auth ?? {
        type: 'oauth' as const,
        client: { mode: 'dcr' as const },
      }

      const openaiMcpServers = Object.fromEntries(
        Object.entries(plugin.mcp.mcpServers).map(([id, server]) => [
          id,
          server.type === 'stdio'
            ? server
            : {
                ...server,
                extensions: {
                  'com.openai': {
                    auth: openaiAuth,
                  },
                },
              },
        ]),
      )

      writeJsonFile(join(stageDir, 'mcp.json'), {
        $schema: plugin.mcp.$schema,
        mcpServers: openaiMcpServers,
      })
      writeJsonFile(join(stageDir, '.mcp.json'), { mcpServers: openaiMcpServers })
      files.push('bundle/mcp.json', 'bundle/.mcp.json')

      const hasRemote = Object.values(plugin.mcp.mcpServers).some((s) => s.type !== 'stdio')
      if (!hasRemote) {
        warnings.push(
          'ChatGPT public directory requires a public HTTPS Streamable HTTP MCP endpoint (stdio works in Codex CLI only).',
        )
      }
    }

    if (copyDirIfExists(join(plugin.dir, 'skills'), join(stageDir, 'skills')))
      files.push('bundle/skills/')

    const zipName = `${plugin.manifest.name}-${version}.zip`
    const archivePath = join(outDir, zipName)
    createZipFromDir(stageDir, archivePath)
    files.push(zipName)

    return {
      target: 'openai',
      outDir,
      files,
      archivePath,
      warnings,
    }
  },

  publish(_plugin, packResult, options: PublishOptions): PublishResult {
    return {
      target: 'openai',
      status: options.dryRun ? 'dry-run' : 'packed',
      message: `Packed OpenAI bundle & ZIP archive at ${packResult.archivePath}`,
      nextSteps: [
        `Codex CLI test: codex plugin marketplace add ${join(packResult.outDir, 'bundle')}`,
        `Upload ${packResult.archivePath} in the OpenAI Developer Portal (${openaiTarget.portalUrl})`,
      ],
    }
  },
}
