#!/usr/bin/env node
import type { TargetId } from './schema'
import type { PackResult, PublishResult } from './targets'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import * as p from '@clack/prompts'
import { defineCommand, runMain } from 'citty'
import { loadPlugin } from './plugin'
import { runSetupWizard } from './setup'
import { parseTargetList, TARGET_LIST, TARGETS } from './targets'
import { hasBin, runBin } from './utils'

function isInteractive(ciFlag?: boolean): boolean {
  return !ciFlag && process.env.CI !== 'true' && Boolean(process.stdout.isTTY)
}

function runExternalValidators(dir: string, useMcpjam: boolean): boolean {
  let ok = true

  if (useMcpjam) {
    const res = runBin('npx', ['-y', '@mcpjam/cli', 'doctor'], { cwd: dir })
    if (res.ok) {
      p.log.success('@mcpjam/cli doctor passed')
    } else {
      p.log.error(`@mcpjam/cli doctor failed:\n${res.stderr || res.stdout}`)
      ok = false
    }
  }

  return ok
}

function printIssues(issues: ReturnType<typeof loadPlugin>['issues']): boolean {
  const errors = issues.filter((i) => i.level === 'error')
  const warnings = issues.filter((i) => i.level === 'warning')

  for (const w of warnings) p.log.warn(`${w.file}: ${w.message}`)
  for (const e of errors) p.log.error(`${e.file}: ${e.message}`)

  return errors.length === 0
}

async function selectTargets(
  rawTargets: string | undefined,
  configured: TargetId[] | undefined,
  interactive: boolean,
): Promise<TargetId[]> {
  if (rawTargets) return parseTargetList(rawTargets)

  if (!interactive)
    return configured && configured.length > 0 ? configured : TARGET_LIST.map((t) => t.id)

  const chosen = await p.multiselect({
    message: 'Select marketplaces',
    initialValues: configured && configured.length > 0 ? configured : TARGET_LIST.map((t) => t.id),
    options: TARGET_LIST.map((t) => ({
      value: t.id,
      label: t.name,
      hint: t.hint,
    })),
    required: true,
  })

  if (p.isCancel(chosen)) {
    p.cancel('Cancelled.')
    process.exit(0)
  }

  return chosen as TargetId[]
}

const setupCmd = defineCommand({
  meta: {
    name: 'setup',
    description: 'Interactive setup wizard for plugin metadata, targets, and secrets',
  },
  args: {
    dir: {
      type: 'positional',
      description: 'Plugin directory (defaults to current directory)',
      required: false,
      default: '.',
    },
  },
  async run({ args }) {
    await runSetupWizard(args.dir)
  },
})

const checkCmd = defineCommand({
  meta: {
    name: 'check',
    description: 'Validate Agent Plugin manifest, mcp.json, and skills',
  },
  args: {
    dir: {
      type: 'positional',
      description: 'Plugin directory',
      required: false,
      default: '.',
    },
    mcpjam: {
      type: 'boolean',
      description: 'Run @mcpjam/cli doctor checks',
      default: false,
    },
  },
  run({ args }) {
    p.intro('agent-plugin-publish · check')
    const plugin = loadPlugin(args.dir)
    const valid = printIssues(plugin.issues)
    const extOk = runExternalValidators(plugin.dir, args.mcpjam)

    if (!valid || !extOk) {
      p.outro('Validation failed.')
      process.exit(1)
    }

    p.log.success(
      `Valid Agent Plugin: ${plugin.manifest.name}@${plugin.manifest.version ?? '0.1.0'} (${plugin.skills.length} skill(s), ${plugin.mcp ? Object.keys(plugin.mcp.mcpServers).length : 0} MCP server(s))`,
    )
    p.outro('All checks passed.')
  },
})

const packCmd = defineCommand({
  meta: {
    name: 'pack',
    description: 'Build marketplace-ready bundles without publishing',
  },
  args: {
    dir: {
      type: 'positional',
      description: 'Plugin directory',
      required: false,
      default: '.',
    },
    targets: {
      type: 'string',
      alias: 't',
      description: 'Comma-separated targets (mcp-registry,claude,cursor,openai,github,grok)',
    },
    out: {
      type: 'string',
      alias: 'o',
      description: 'Output directory',
      default: 'dist/publish',
    },
    ci: {
      type: 'boolean',
      description: 'Non-interactive mode',
      default: false,
    },
    sync: {
      type: 'boolean',
      description:
        'Sync Git marketplace manifests (.claude-plugin, .cursor-plugin, .github/plugin) into repo root',
      default: false,
    },
  },
  async run({ args }) {
    p.intro('agent-plugin-publish · pack')
    const plugin = loadPlugin(args.dir)
    if (!printIssues(plugin.issues)) {
      p.outro('Fix validation errors before packing.')
      process.exit(1)
    }

    const targets = await selectTargets(
      args.targets,
      plugin.extension.targets,
      isInteractive(args.ci),
    )
    const outRoot = resolve(plugin.dir, args.out)
    const results: PackResult[] = []

    for (const id of targets) {
      const adapter = TARGETS[id]
      const res = adapter.pack(plugin, join(outRoot, id))
      results.push(res)
      p.log.success(`${adapter.name} → ${res.outDir} (${res.files.join(', ')})`)
      if (args.sync && adapter.sync) {
        const synced = adapter.sync(plugin, res)
        p.log.info(`  synced: ${synced.join(', ')}`)
      }
      for (const w of res.warnings) p.log.warn(`  ${adapter.name}: ${w}`)
    }

    p.outro(`Packed ${results.length} target(s) into ${outRoot}`)
  },
})

async function runPublish(args: {
  dir: string
  targets?: string
  out: string
  ci: boolean
  dryRun: boolean
  openPr: boolean
  sync: boolean
  mcpjam: boolean
}): Promise<void> {
  const interactive = isInteractive(args.ci)
  const dir = resolve(args.dir)

  // First-run DX: offer setup wizard when plugin.json does not exist
  if (!existsSync(join(dir, 'plugin.json')) && interactive) {
    const startSetup = await p.confirm({
      message: `No plugin.json found in ${dir}. Run the interactive setup wizard?`,
      initialValue: true,
    })
    if (p.isCancel(startSetup) || !startSetup) {
      p.cancel('Aborted.')
      process.exit(0)
    }
    await runSetupWizard(dir)
    return
  }

  p.intro(`agent-plugin-publish${args.dryRun ? ' · dry-run' : ''}`)
  const plugin = loadPlugin(dir)
  if (!printIssues(plugin.issues)) {
    p.outro('Fix validation errors before publishing.')
    process.exit(1)
  }

  if (args.mcpjam && !runExternalValidators(plugin.dir, true)) {
    p.outro('External validation failed.')
    process.exit(1)
  }

  const targets = await selectTargets(args.targets, plugin.extension.targets, interactive)

  let openPr = args.openPr
  if (interactive && !args.dryRun && targets.includes('grok') && !openPr && hasBin('gh')) {
    const confirmPr = await p.confirm({
      message: 'Open an automated PR to xai-org/plugin-marketplace for Grok?',
      initialValue: false,
    })
    if (!p.isCancel(confirmPr)) openPr = confirmPr
  }

  const outRoot = resolve(plugin.dir, args.out)
  const results: PublishResult[] = []

  for (const id of targets) {
    const adapter = TARGETS[id]
    const packed = adapter.pack(plugin, join(outRoot, id))
    for (const w of packed.warnings) p.log.warn(`${adapter.name}: ${w}`)

    if (args.sync && !args.dryRun && adapter.sync) {
      const synced = adapter.sync(plugin, packed)
      p.log.info(`${adapter.name}: synced ${synced.join(', ')}`)
    }

    const res = adapter.publish(plugin, packed, {
      dryRun: args.dryRun,
      ci: !interactive,
      openPr,
      sync: args.sync,
    })
    results.push(res)

    if (res.status === 'failed') p.log.error(`${adapter.name}: ${res.message}`)
    else if (res.status === 'published') p.log.success(`${adapter.name}: ${res.message}`)
    else p.log.info(`${adapter.name}: ${res.message}`)

    for (const step of res.nextSteps) p.log.message(`  → ${step}`)
  }

  const failed = results.filter((r) => r.status === 'failed')
  if (failed.length > 0) {
    p.outro(`Completed with ${failed.length} failure(s).`)
    process.exit(1)
  }

  p.outro(`Done (${results.length} target(s) processed).`)
}

const publishArgs = {
  dir: {
    type: 'positional' as const,
    description: 'Plugin directory',
    required: false,
    default: '.',
  },
  targets: {
    type: 'string' as const,
    alias: 't',
    description: 'Comma-separated targets (mcp-registry,claude,cursor,openai,github,grok)',
  },
  out: {
    type: 'string' as const,
    alias: 'o',
    description: 'Output directory',
    default: 'dist/publish',
  },
  ci: {
    type: 'boolean' as const,
    description: 'Non-interactive CI mode',
    default: false,
  },
  'dry-run': {
    type: 'boolean' as const,
    description: 'Pack artifacts without executing external publish actions',
    default: false,
  },
  'open-pr': {
    type: 'boolean' as const,
    description: 'Automatically open PR for PR-based catalogs (Grok)',
    default: false,
  },
  sync: {
    type: 'boolean' as const,
    description:
      'Sync Git marketplace manifests (.claude-plugin, .cursor-plugin, .github/plugin) into repo root',
    default: false,
  },
  mcpjam: {
    type: 'boolean' as const,
    description: 'Run @mcpjam/cli doctor before publishing',
    default: false,
  },
}

const publishCmd = defineCommand({
  meta: {
    name: 'publish',
    description: 'Validate, pack, and publish to selected marketplaces',
  },
  args: publishArgs,
  async run({ args }) {
    await runPublish({
      dir: args.dir,
      targets: args.targets,
      out: args.out,
      ci: args.ci,
      dryRun: args['dry-run'],
      openPr: args['open-pr'],
      sync: args.sync,
      mcpjam: args.mcpjam,
    })
  },
})

const main = defineCommand({
  meta: {
    name: 'agent-plugin-publish',
    version: '0.1.2',
    description:
      'Validate, pack, and publish Agent Plugins (agent-plugins.org) across AI marketplaces',
  },
  args: publishArgs,
  subCommands: {
    setup: setupCmd,
    check: checkCmd,
    pack: packCmd,
    publish: publishCmd,
  },
  async run({ args, rawArgs }) {
    // Only run default publish flow if no subcommand was invoked
    const first = rawArgs[0]
    if (first && ['setup', 'check', 'pack', 'publish'].includes(first)) return
    await runPublish({
      dir: args.dir,
      targets: args.targets,
      out: args.out,
      ci: args.ci,
      dryRun: args['dry-run'],
      openPr: args['open-pr'],
      sync: args.sync,
      mcpjam: args.mcpjam,
    })
  },
})

void runMain(main)
