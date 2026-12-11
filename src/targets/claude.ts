import type { PackResult, PublishOptions, PublishResult, TargetAdapter } from './types'
import { join } from 'node:path'
import { resolveRepoInfo, resolveVersion } from '../plugin'
import { copyDirIfExists, hasBin, resetDir, runBin, writeJsonFile } from '../utils'

export const claudeTarget: TargetAdapter = {
  id: 'claude',
  name: 'Claude',
  hint: 'Claude Code marketplace + Anthropic directory portal',
  mode: 'git',
  portalUrl: 'https://claude.ai/directory/manage',
  requirements: {
    bins: [
      {
        name: 'claude',
        installHint: 'npm i -g @anthropic-ai/claude-code (optional, enables local validation)',
        optional: true,
      },
    ],
  },

  pack(plugin, outDir): PackResult {
    resetDir(outDir)
    const files: string[] = []
    const warnings: string[] = []
    const repo = resolveRepoInfo(plugin)
    const version = resolveVersion(plugin)

    const pluginJson: Record<string, unknown> = {
      name: plugin.manifest.name,
      version,
      ...(plugin.manifest.description ? { description: plugin.manifest.description } : {}),
      ...(plugin.manifest.author ? { author: plugin.manifest.author } : {}),
      ...(plugin.manifest.homepage ? { homepage: plugin.manifest.homepage } : {}),
      ...(plugin.manifest.repository ? { repository: plugin.manifest.repository } : {}),
      ...(plugin.manifest.license ? { license: plugin.manifest.license } : {}),
      ...(plugin.manifest.keywords ? { keywords: plugin.manifest.keywords } : {}),
    }

    writeJsonFile(join(outDir, '.claude-plugin', 'plugin.json'), pluginJson)
    files.push('.claude-plugin/plugin.json')

    const marketplaceName =
      plugin.extension.claude?.marketplace ??
      (repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`)

    const marketplaceJson = {
      name: marketplaceName,
      owner: {
        name: plugin.manifest.author?.name ?? repo?.owner ?? plugin.manifest.name,
        ...(plugin.manifest.author?.email ? { email: plugin.manifest.author.email } : {}),
      },
      plugins: [
        {
          name: plugin.manifest.name,
          description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
          version,
          source: './',
        },
      ],
    }

    writeJsonFile(join(outDir, '.claude-plugin', 'marketplace.json'), marketplaceJson)
    files.push('.claude-plugin/marketplace.json')

    if (plugin.mcp) {
      writeJsonFile(join(outDir, '.mcp.json'), { mcpServers: plugin.mcp.mcpServers })
      files.push('.mcp.json')
    }

    if (copyDirIfExists(join(plugin.dir, 'skills'), join(outDir, 'skills'))) files.push('skills/')

    return { target: 'claude', outDir, files, warnings }
  },

  sync(plugin, packResult): string[] {
    copyDirIfExists(join(packResult.outDir, '.claude-plugin'), join(plugin.dir, '.claude-plugin'))
    return ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json']
  },

  publish(plugin, packResult, options: PublishOptions): PublishResult {
    const repo = resolveRepoInfo(plugin)
    const nextSteps: string[] = []

    if (!options.dryRun && hasBin('claude')) {
      const check = runBin('claude', ['plugin', 'validate'], { cwd: packResult.outDir })
      if (!check.ok) {
        return {
          target: 'claude',
          status: 'failed',
          message: `claude plugin validate failed: ${check.stderr || check.stdout}`,
          nextSteps: [`Inspect ${packResult.outDir}`],
        }
      }
    }

    if (repo)
      nextSteps.push(`Self-hosted install: /plugin marketplace add ${repo.owner}/${repo.repo}`)
    nextSteps.push(`Public directory submission: ${claudeTarget.portalUrl}`)

    return {
      target: 'claude',
      status: options.dryRun ? 'dry-run' : 'packed',
      message: `Packed Claude plugin & marketplace files in ${packResult.outDir}`,
      nextSteps,
    }
  },
}
