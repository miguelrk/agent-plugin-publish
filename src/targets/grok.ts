import type { PackResult, PublishOptions, PublishResult, TargetAdapter } from './types'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveRepoInfo, resolveVersion } from '../plugin'
import { hasBin, resetDir, runBin, writeJsonFile } from '../utils'

const GROK_UPSTREAM_REPO = 'xai-org/plugin-marketplace'

export const grokTarget: TargetAdapter = {
  id: 'grok',
  name: 'Grok (xAI)',
  hint: 'PR to xai-org/plugin-marketplace with pinned commit SHA',
  mode: 'pr',
  portalUrl: `https://github.com/${GROK_UPSTREAM_REPO}`,
  requirements: {
    bins: [{ name: 'gh', installHint: 'brew install gh && gh auth login' }],
    env: [
      {
        name: 'GH_TOKEN',
        description: 'GitHub token with public_repo scope (CI only; locally use `gh auth login`)',
        secret: true,
      },
    ],
  },

  pack(plugin, outDir): PackResult {
    resetDir(outDir)
    const warnings: string[] = []
    const repo = resolveRepoInfo(plugin)
    const version = resolveVersion(plugin)
    const sha = plugin.git.commitSha

    if (!repo)
      warnings.push(
        'No GitHub repository URL found; required for xai-org/plugin-marketplace entry.',
      )
    if (!sha)
      warnings.push(
        'Could not detect 40-char git commit SHA; commit changes before submitting to Grok.',
      )

    const entry = {
      name: plugin.manifest.name,
      description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
      version,
      category: plugin.extension.grok?.category ?? 'developer-tools',
      source: {
        source: 'github',
        repo: repo ? `${repo.owner}/${repo.repo}` : '<owner>/<repo>',
        ref: sha ?? '<40-char-commit-sha>',
      },
    }

    writeJsonFile(join(outDir, 'marketplace-entry.json'), entry)

    return {
      target: 'grok',
      outDir,
      files: ['marketplace-entry.json'],
      warnings,
    }
  },

  publish(plugin, packResult, options: PublishOptions): PublishResult {
    const entryPath = join(packResult.outDir, 'marketplace-entry.json')

    if (options.dryRun || !options.openPr) {
      return {
        target: 'grok',
        status: options.dryRun ? 'dry-run' : 'packed',
        message: `Generated Grok catalog entry at ${entryPath}`,
        nextSteps: [
          `Add ${entryPath} to .grok-plugin/marketplace.json in ${GROK_UPSTREAM_REPO} (or pass --open-pr to submit automatically via gh).`,
        ],
      }
    }

    if (!hasBin('gh')) {
      return {
        target: 'grok',
        status: 'failed',
        message: 'GitHub CLI (gh) is required to open a PR to xai-org/plugin-marketplace.',
        nextSteps: ['Install gh: brew install gh && gh auth login'],
      }
    }

    if (!plugin.git.commitSha || !resolveRepoInfo(plugin)) {
      return {
        target: 'grok',
        status: 'failed',
        message: 'Grok requires a GitHub repository URL and a committed 40-char git SHA.',
        nextSteps: ['Commit your changes and ensure repository is set in plugin.json.'],
      }
    }

    const workDir = mkdtempSync(join(tmpdir(), 'app-grok-pr-'))
    try {
      const fork = runBin('gh', ['repo', 'fork', GROK_UPSTREAM_REPO, '--clone=true', '--', workDir])
      if (!fork.ok) {
        return {
          target: 'grok',
          status: 'failed',
          message: `Failed to fork/clone ${GROK_UPSTREAM_REPO}: ${fork.stderr || fork.stdout}`,
          nextSteps: ['Verify gh auth status and retry.'],
        }
      }

      const branch = `add-${plugin.manifest.name}-${resolveVersion(plugin)}`
      runBin('git', ['checkout', '-b', branch], { cwd: workDir })

      const catalogPath = join(workDir, '.grok-plugin', 'marketplace.json')
      const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as {
        plugins: Array<Record<string, unknown>>
      }
      const entry = JSON.parse(readFileSync(entryPath, 'utf8')) as Record<string, unknown>

      const idx = catalog.plugins.findIndex((p) => p.name === entry.name)
      if (idx >= 0) catalog.plugins[idx] = entry
      else catalog.plugins.push(entry)

      writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')

      runBin('git', ['add', '.grok-plugin/marketplace.json'], { cwd: workDir })
      const commit = runBin(
        'git',
        ['commit', '-m', `feat: publish ${plugin.manifest.name}@${resolveVersion(plugin)}`],
        { cwd: workDir },
      )
      if (!commit.ok) {
        return {
          target: 'grok',
          status: 'skipped',
          message: 'No changes to submit to Grok marketplace (entry already up to date).',
          nextSteps: [],
        }
      }

      const push = runBin('git', ['push', '-u', 'origin', branch], { cwd: workDir })
      if (!push.ok) {
        return {
          target: 'grok',
          status: 'failed',
          message: `Failed to push branch: ${push.stderr}`,
          nextSteps: [],
        }
      }

      const pr = runBin(
        'gh',
        [
          'pr',
          'create',
          '--repo',
          GROK_UPSTREAM_REPO,
          '--title',
          `Publish ${plugin.manifest.name} v${resolveVersion(plugin)}`,
          '--body',
          `Automated submission for \`${plugin.manifest.name}\` pinned at \`${plugin.git.commitSha}\`.`,
        ],
        { cwd: workDir },
      )

      if (!pr.ok) {
        return {
          target: 'grok',
          status: 'failed',
          message: `Failed to create PR: ${pr.stderr || pr.stdout}`,
          nextSteps: [],
        }
      }

      return {
        target: 'grok',
        status: 'published',
        message: `Opened Grok marketplace PR: ${pr.stdout}`,
        nextSteps: [],
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  },
}
