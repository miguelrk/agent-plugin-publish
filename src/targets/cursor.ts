import type { PackResult, PublishOptions, PublishResult, TargetAdapter } from './types'
import { join } from 'node:path'
import { resolveVersion } from '../plugin'
import { copyDirIfExists, resetDir, writeJsonFile } from '../utils'

export const cursorTarget: TargetAdapter = {
  id: 'cursor',
  name: 'Cursor',
  hint: 'Cursor Plugin Marketplace · portal submission',
  mode: 'portal',
  portalUrl: 'https://cursor.com/marketplace/publish',
  requirements: {},

  pack(plugin, outDir): PackResult {
    resetDir(outDir)
    const files: string[] = []
    const warnings: string[] = []
    const version = resolveVersion(plugin)

    if (!plugin.manifest.repository && !plugin.git.github) {
      warnings.push('Cursor Marketplace requires a public Git repository URL.')
    }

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

    writeJsonFile(join(outDir, '.cursor-plugin', 'plugin.json'), pluginJson)
    files.push('.cursor-plugin/plugin.json')

    if (plugin.mcp) {
      writeJsonFile(join(outDir, 'mcp.json'), plugin.mcp)
      files.push('mcp.json')
    }

    if (copyDirIfExists(join(plugin.dir, 'skills'), join(outDir, 'skills'))) files.push('skills/')

    return { target: 'cursor', outDir, files, warnings }
  },

  sync(plugin, packResult): string[] {
    copyDirIfExists(join(packResult.outDir, '.cursor-plugin'), join(plugin.dir, '.cursor-plugin'))
    return ['.cursor-plugin/plugin.json']
  },

  publish(plugin, packResult, options: PublishOptions): PublishResult {
    return {
      target: 'cursor',
      status: options.dryRun ? 'dry-run' : 'packed',
      message: `Packed Cursor plugin in ${packResult.outDir}`,
      nextSteps: [
        `Local test: copy ${packResult.outDir} to ~/.cursor/plugins/local/${plugin.manifest.name}`,
        `Submit public repo at: ${cursorTarget.portalUrl}`,
      ],
    }
  },
}
