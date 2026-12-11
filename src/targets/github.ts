import type { PackResult, PublishOptions, PublishResult, TargetAdapter } from './types'
import { join } from 'node:path'
import { resolveRepoInfo, resolveVersion } from '../plugin'
import { copyDirIfExists, resetDir, writeJsonFile } from '../utils'

export const githubTarget: TargetAdapter = {
  id: 'github',
  name: 'GitHub Copilot',
  hint: 'GitHub Copilot plugin marketplace (.github/plugin/marketplace.json)',
  mode: 'git',
  requirements: {},

  pack(plugin, outDir): PackResult {
    resetDir(outDir)
    const files: string[] = []
    const warnings: string[] = []
    const repo = resolveRepoInfo(plugin)
    const version = resolveVersion(plugin)

    const marketplaceName =
      plugin.extension.github?.marketplace ??
      (repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`)

    const pluginSubdir = join('plugins', plugin.manifest.name)

    writeJsonFile(join(outDir, '.github', 'plugin', 'marketplace.json'), {
      name: marketplaceName,
      owner: {
        name: plugin.manifest.author?.name ?? repo?.owner ?? plugin.manifest.name,
        ...(plugin.manifest.author?.email ? { email: plugin.manifest.author.email } : {}),
      },
      metadata: {
        description: plugin.manifest.description ?? `${plugin.manifest.name} Copilot plugin`,
        version,
      },
      plugins: [
        {
          name: plugin.manifest.name,
          description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
          version,
          source: `./${pluginSubdir}`,
        },
      ],
    })
    files.push('.github/plugin/marketplace.json')

    const destPluginDir = join(outDir, pluginSubdir)
    writeJsonFile(join(destPluginDir, 'plugin.json'), plugin.manifest)
    files.push(`${pluginSubdir}/plugin.json`)

    if (plugin.mcp) {
      writeJsonFile(join(destPluginDir, 'mcp.json'), plugin.mcp)
      files.push(`${pluginSubdir}/mcp.json`)
    }

    if (copyDirIfExists(join(plugin.dir, 'skills'), join(destPluginDir, 'skills')))
      files.push(`${pluginSubdir}/skills/`)

    return { target: 'github', outDir, files, warnings }
  },

  sync(plugin): string[] {
    const repo = resolveRepoInfo(plugin)
    const version = resolveVersion(plugin)
    const marketplaceName =
      plugin.extension.github?.marketplace ??
      (repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`)

    writeJsonFile(join(plugin.dir, '.github', 'plugin', 'marketplace.json'), {
      name: marketplaceName,
      owner: {
        name: plugin.manifest.author?.name ?? repo?.owner ?? plugin.manifest.name,
        ...(plugin.manifest.author?.email ? { email: plugin.manifest.author.email } : {}),
      },
      metadata: {
        description: plugin.manifest.description ?? `${plugin.manifest.name} Copilot plugin`,
        version,
      },
      plugins: [
        {
          name: plugin.manifest.name,
          description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
          version,
          source: './',
        },
      ],
    })
    return ['.github/plugin/marketplace.json']
  },

  publish(plugin, packResult, options: PublishOptions): PublishResult {
    const repo = resolveRepoInfo(plugin)
    const marketplaceName =
      plugin.extension.github?.marketplace ??
      (repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`)

    const nextSteps: string[] = repo
      ? [
          `copilot plugin marketplace add ${repo.owner}/${repo.repo}`,
          `copilot plugin install ${plugin.manifest.name}@${marketplaceName}`,
        ]
      : [
          `Push ${packResult.outDir} to a GitHub repository, then run: copilot plugin marketplace add <owner>/<repo>`,
        ]

    return {
      target: 'github',
      status: options.dryRun ? 'dry-run' : 'packed',
      message: `Packed GitHub Copilot marketplace files in ${packResult.outDir}`,
      nextSteps,
    }
  },
}
