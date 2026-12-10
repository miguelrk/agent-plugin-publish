import type { McpConfig, PluginManifest, PublisherExtension, TargetId } from './schema'
import type { TargetEnvRequirement } from './targets/types'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import * as p from '@clack/prompts'
import { extractEnvPlaceholders, loadPlugin, readGitInfo, resolveRepoInfo } from './plugin'
import { MCP_SCHEMA_URL, PLUGIN_SCHEMA_URL, PUBLISHER_EXTENSION_KEY } from './schema'
import { TARGET_LIST, TARGETS } from './targets'
import {
  ensureEnvGitignored,
  hasBin,
  isEnvGitignored,
  parseEnvFile,
  readJsonFile,
  runBin,
  upsertEnvFile,
  writeJsonFile,
} from './utils'

function abortIfCancelled<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Setup cancelled.')
    process.exit(0)
  }
  return value as Exclude<T, symbol>
}

const NON_SLUG_RE = /[^a-z0-9.-]+/g
const MULTI_HYPHEN_RE = /-{2,}/g
const EDGE_PUNCT_RE = /^[.-]+|[.-]+$/g
const NPM_SCOPE_RE = /^@[^/]+\//
const PLUGIN_NAME_RE = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/
const HTTP_URL_RE = /^https?:\/\//
const NON_ENV_CHARS_RE = /[^A-Z0-9]+/g
const WHITESPACE_SPLIT_RE = /\s+/
const MCP_REGISTRY_NAME_RE = /^[a-z0-9.-]+\/[\w.-]+$/i
const SECRET_VAR_RE = /key|token|secret|pass|auth/i

function toSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(NON_SLUG_RE, '-')
      .replace(MULTI_HYPHEN_RE, '-')
      .replace(EDGE_PUNCT_RE, '') || 'my-plugin'
  )
}

function readPackageDefaults(dir: string): {
  name?: string
  version?: string
  description?: string
  homepage?: string
  license?: string
} {
  const pkgPath = join(dir, 'package.json')
  if (!existsSync(pkgPath)) return {}
  try {
    const pkg = readJsonFile(pkgPath) as Record<string, unknown>
    const rawName = typeof pkg.name === 'string' ? pkg.name.replace(NPM_SCOPE_RE, '') : undefined
    return {
      name: rawName ? toSlug(rawName) : undefined,
      version: typeof pkg.version === 'string' ? pkg.version : undefined,
      description: typeof pkg.description === 'string' ? pkg.description : undefined,
      homepage: typeof pkg.homepage === 'string' ? pkg.homepage : undefined,
      license: typeof pkg.license === 'string' ? pkg.license : undefined,
    }
  } catch {
    return {}
  }
}

function buildWorkflowYaml(targets: TargetId[], dirArg: string): string {
  const needsOidc = targets.includes('mcp-registry')
  const needsGrok = targets.includes('grok')
  const lines = [
    'name: Publish Agent Plugin',
    '',
    'on:',
    '  push:',
    '    tags:',
    "      - 'v*'",
    '  workflow_dispatch:',
    '',
    'jobs:',
    '  publish:',
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: read',
    ...(needsOidc ? ['      id-token: write'] : []),
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: miguelrk/agent-plugin-publish@v1',
    '        with:',
    `          targets: ${targets.join(',')}`,
    ...(dirArg !== '.' ? [`          dir: ${dirArg}`] : []),
    ...(needsGrok
      ? ['          open-pr: true', '        env:', '          GH_TOKEN: ${{ secrets.GH_TOKEN }}']
      : []),
  ]
  return `${lines.join('\n')}\n`
}

export async function runSetupWizard(pluginDir = '.'): Promise<void> {
  const dir = resolve(pluginDir)
  const manifestPath = join(dir, 'plugin.json')
  const mcpPath = join(dir, 'mcp.json')
  const git = readGitInfo(dir)
  const pkg = readPackageDefaults(dir)

  p.intro('agent-plugin-publish · setup')

  // 1. Load or bootstrap plugin.json
  let manifest: PluginManifest
  let existingExt: PublisherExtension = {}
  let existingMcp: McpConfig | undefined

  if (existsSync(manifestPath)) {
    const loaded = loadPlugin(dir)
    manifest = { ...loaded.manifest }
    existingExt = { ...loaded.extension }
    existingMcp = loaded.mcp
    p.log.info(`Loaded existing plugin.json (${manifest.name}@${manifest.version ?? '0.1.0'})`)
  } else {
    p.log.info(`No plugin.json found in ${dir} — creating an Agent Plugins 1.0 manifest.`)
    const name = abortIfCancelled(
      await p.text({
        message: 'Plugin name (lowercase, hyphens/dots allowed)',
        initialValue: pkg.name ?? toSlug(basename(dir)),
        validate: (v) => (!v || !PLUGIN_NAME_RE.test(v) ? 'Invalid Agent Plugin name' : undefined),
      }),
    )
    const version = abortIfCancelled(
      await p.text({
        message: 'Version',
        initialValue: pkg.version ?? '0.1.0',
      }),
    )
    const description = abortIfCancelled(
      await p.text({
        message: 'Short description (<= 100 chars for MCP Registry)',
        initialValue: pkg.description ?? '',
        placeholder: 'What this plugin does for AI agents',
      }),
    )
    const repository = abortIfCancelled(
      await p.text({
        message: 'Git repository URL (optional, used by registries)',
        initialValue: git.github?.httpsUrl ?? '',
        placeholder: 'https://github.com/owner/repo',
      }),
    )

    manifest = {
      $schema: PLUGIN_SCHEMA_URL,
      name,
      ...(version ? { version } : {}),
      ...(description ? { description } : {}),
      ...(repository ? { repository } : {}),
      ...(pkg.homepage ? { homepage: pkg.homepage } : {}),
      ...(pkg.license ? { license: pkg.license } : {}),
    }

    // Optional mcp.json bootstrap
    if (!existsSync(mcpPath)) {
      const mcpMode = abortIfCancelled(
        await p.select({
          message: 'Include an MCP server configuration (mcp.json)?',
          options: [
            {
              value: 'http',
              label: 'Streamable HTTP (remote URL)',
              hint: 'Recommended for cloud/SaaS MCP servers',
            },
            {
              value: 'stdio',
              label: 'stdio (local command)',
              hint: 'e.g. npx -y @scope/mcp-server',
            },
            { value: 'none', label: 'Skip (skills-only plugin)' },
          ],
        }),
      )

      if (mcpMode === 'http') {
        const url = abortIfCancelled(
          await p.text({
            message: 'Remote Streamable HTTP MCP URL',
            placeholder: 'https://api.example.com/mcp',
            validate: (v) =>
              !v || !HTTP_URL_RE.test(v) ? 'Must be a valid http(s) URL' : undefined,
          }),
        )
        const authHeader = abortIfCancelled(
          await p.text({
            message: 'Optional auth header name (leave blank for OAuth / public)',
            placeholder: 'x-api-key',
          }),
        )
        const envVarName = authHeader
          ? `${name.toUpperCase().replace(NON_ENV_CHARS_RE, '_')}_API_KEY`
          : undefined

        existingMcp = {
          $schema: MCP_SCHEMA_URL,
          mcpServers: {
            [name]: {
              type: 'streamable-http',
              url,
              ...(authHeader && envVarName
                ? { headers: { [authHeader]: `\${${envVarName}}` } }
                : {}),
            },
          },
        }
        writeJsonFile(mcpPath, existingMcp)
        p.log.success('Created mcp.json')
      } else if (mcpMode === 'stdio') {
        const command = abortIfCancelled(
          await p.text({
            message: 'Executable command',
            initialValue: 'npx',
          }),
        )
        const rawArgs = abortIfCancelled(
          await p.text({
            message: 'Arguments (space-separated)',
            placeholder: `-y ${name}`,
          }),
        )
        existingMcp = {
          $schema: MCP_SCHEMA_URL,
          mcpServers: {
            [name]: {
              type: 'stdio',
              command,
              ...(rawArgs.trim() ? { args: rawArgs.trim().split(WHITESPACE_SPLIT_RE) } : {}),
            },
          },
        }
        writeJsonFile(mcpPath, existingMcp)
        p.log.success('Created mcp.json')
      }
    }
  }

  // 2. Select targets
  const selectedTargets = abortIfCancelled(
    await p.multiselect({
      message: 'Select marketplaces to configure',
      initialValues: existingExt.targets ?? TARGET_LIST.map((t) => t.id),
      options: TARGET_LIST.map((t) => ({
        value: t.id,
        label: t.name,
        hint: t.hint,
      })),
      required: true,
    }),
  ) as TargetId[]

  const nextExt: PublisherExtension = {
    ...existingExt,
    targets: selectedTargets,
  }

  const repo = resolveRepoInfo({
    dir,
    manifest,
    mcp: existingMcp,
    skills: [],
    extension: nextExt,
    git,
    envPlaceholders: [],
    issues: [],
  })

  // 3. Minimal target-specific non-secret metadata
  if (selectedTargets.includes('mcp-registry')) {
    const defaultName =
      existingExt.mcpRegistry?.name ??
      (repo ? `io.github.${repo.owner}/${manifest.name}` : `io.github.owner/${manifest.name}`)
    const regName = abortIfCancelled(
      await p.text({
        message: 'MCP Registry name (reverse-DNS)',
        initialValue: defaultName,
        validate: (v) =>
          !v || !MCP_REGISTRY_NAME_RE.test(v) ? 'Expected format: io.github.owner/name' : undefined,
      }),
    )
    const pkgId = abortIfCancelled(
      await p.text({
        message: 'Optional npm package identifier for stdio (leave blank for remote-only)',
        initialValue: existingExt.mcpRegistry?.identifier ?? '',
        placeholder: '@scope/my-mcp-server',
      }),
    )
    nextExt.mcpRegistry = {
      ...existingExt.mcpRegistry,
      name: regName,
      ...(pkgId.trim()
        ? { registryType: existingExt.mcpRegistry?.registryType ?? 'npm', identifier: pkgId.trim() }
        : {}),
    }
  }

  if (selectedTargets.includes('claude')) {
    const marketplace = abortIfCancelled(
      await p.text({
        message: 'Claude marketplace name',
        initialValue:
          existingExt.claude?.marketplace ??
          (repo ? `${repo.owner}-plugins` : `${manifest.name}-marketplace`),
      }),
    )
    nextExt.claude = { marketplace }
  }

  if (selectedTargets.includes('github')) {
    const marketplace = abortIfCancelled(
      await p.text({
        message: 'GitHub Copilot marketplace name',
        initialValue:
          existingExt.github?.marketplace ??
          (repo ? `${repo.owner}-plugins` : `${manifest.name}-marketplace`),
      }),
    )
    nextExt.github = { marketplace }
  }

  if (selectedTargets.includes('grok')) {
    const category = abortIfCancelled(
      await p.text({
        message: 'Grok marketplace category',
        initialValue: existingExt.grok?.category ?? 'developer-tools',
      }),
    )
    nextExt.grok = { category }
  }

  if (selectedTargets.includes('openai')) {
    const privacyUrl = abortIfCancelled(
      await p.text({
        message: 'OpenAI directory privacy policy URL (optional)',
        initialValue: existingExt.openai?.privacyUrl ?? '',
        placeholder: 'https://example.com/privacy',
      }),
    )
    const supportUrl = abortIfCancelled(
      await p.text({
        message: 'OpenAI directory support URL (optional)',
        initialValue: existingExt.openai?.supportUrl ?? '',
        placeholder: 'https://example.com/support',
      }),
    )
    if (privacyUrl.trim() || supportUrl.trim()) {
      nextExt.openai = {
        ...(privacyUrl.trim() ? { privacyUrl: privacyUrl.trim() } : {}),
        ...(supportUrl.trim() ? { supportUrl: supportUrl.trim() } : {}),
      }
    }
  }

  // Save plugin.json (non-secret metadata only)
  manifest.extensions = {
    ...manifest.extensions,
    [PUBLISHER_EXTENSION_KEY]: nextExt,
  }
  writeJsonFile(manifestPath, manifest)
  p.log.success(`Updated ${manifestPath} (non-secret metadata only)`)

  // 4. Unified tool + credential check & secure secret setup
  const binLines: string[] = []
  const envReqs = new Map<string, TargetEnvRequirement>()

  for (const id of selectedTargets) {
    const target = TARGETS[id]
    for (const bin of target.requirements.bins ?? []) {
      const installed = hasBin(bin.name)
      const tag = installed ? 'installed' : bin.optional ? 'optional, not found' : 'missing'
      binLines.push(`${bin.name}: ${tag}${installed ? '' : ` — ${bin.installHint}`}`)
    }
    for (const envReq of target.requirements.env ?? []) {
      if (!envReqs.has(envReq.name)) envReqs.set(envReq.name, envReq)
    }
  }

  // Include env placeholders detected in mcp.json (e.g. ${API_KEY})
  for (const placeholder of extractEnvPlaceholders(existingMcp)) {
    if (!envReqs.has(placeholder)) {
      envReqs.set(placeholder, {
        name: placeholder,
        description: 'Referenced in mcp.json',
        secret: SECRET_VAR_RE.test(placeholder),
      })
    }
  }

  if (binLines.length > 0) p.note(binLines.join('\n'), 'Required / optional CLIs')

  if (envReqs.size > 0) {
    const envPath = join(dir, '.env')
    const currentDotEnv = parseEnvFile(envPath)
    const ghReady = hasBin('gh') && runBin('gh', ['auth', 'status'], { cwd: dir }).ok

    const storageOptions = [
      { value: 'dotenv', label: 'Local .env file', hint: '0o600 permissions + .gitignore guard' },
      ...(ghReady
        ? [
            {
              value: 'gh',
              label: 'GitHub Actions secrets',
              hint: 'via `gh secret set` (stdin, never written to disk)',
            },
            { value: 'both', label: 'Both local .env and GitHub Actions secrets' },
          ]
        : []),
      { value: 'skip', label: 'Skip for now', hint: 'Only list required variable names' },
    ]

    const envSummary = Array.from(envReqs.values(), (r) => {
      const present = Boolean(process.env[r.name] || currentDotEnv[r.name])
      return `${r.name} (${present ? 'set' : 'unset'}) — ${r.description}`
    }).join('\n')
    p.note(envSummary, 'Environment variables & secrets')

    const storage = abortIfCancelled(
      await p.select({
        message: 'How do you want to configure these variables?',
        options: storageOptions,
      }),
    )

    if (storage !== 'skip') {
      const collected: Record<string, string> = {}

      for (const req of envReqs.values()) {
        const alreadySet = Boolean(process.env[req.name] || currentDotEnv[req.name])
        const hint = alreadySet ? 'already set — press Enter to keep' : req.description
        const val = req.secret
          ? abortIfCancelled(
              await p.password({
                message: `${req.name} (${hint})`,
              }),
            )
          : abortIfCancelled(
              await p.text({
                message: `${req.name} (${hint})`,
                placeholder: 'leave blank to skip',
              }),
            )

        if (typeof val === 'string' && val.trim().length > 0) collected[req.name] = val.trim()
      }

      if (Object.keys(collected).length > 0) {
        if (storage === 'dotenv' || storage === 'both') {
          if (!isEnvGitignored(dir)) {
            const addIgnore = abortIfCancelled(
              await p.confirm({
                message:
                  '.env is not in .gitignore. Add .env and .env.local to .gitignore before saving?',
                initialValue: true,
              }),
            )
            if (!addIgnore) {
              p.log.warn('Skipped writing .env to avoid risking uncommitted secrets in Git.')
            } else {
              ensureEnvGitignored(dir)
              upsertEnvFile(envPath, collected)
              p.log.success(
                `Saved ${Object.keys(collected).length} variable(s) to .env (mode 0600, gitignored)`,
              )
            }
          } else {
            upsertEnvFile(envPath, collected)
            p.log.success(`Saved ${Object.keys(collected).length} variable(s) to .env (mode 0600)`)
          }
        }

        if (storage === 'gh' || storage === 'both') {
          for (const [key, value] of Object.entries(collected)) {
            const res = runBin('gh', ['secret', 'set', key], { cwd: dir, input: value })
            if (res.ok) p.log.success(`Set GitHub Actions secret ${key}`)
            else p.log.error(`Failed to set GitHub secret ${key}: ${res.stderr || res.stdout}`)
          }
        }
      } else {
        p.log.info('No new values entered.')
      }
    }
  }

  // 5. Optional GitHub Actions workflow scaffold
  const workflowPath = join(dir, '.github', 'workflows', 'publish-plugin.yml')
  if (!existsSync(workflowPath)) {
    const createWorkflow = abortIfCancelled(
      await p.confirm({
        message: 'Create .github/workflows/publish-plugin.yml for CI publishing?',
        initialValue: true,
      }),
    )
    if (createWorkflow) {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true })
      writeFileSync(workflowPath, buildWorkflowYaml(selectedTargets, '.'), 'utf8')
      p.log.success('Created .github/workflows/publish-plugin.yml')
    }
  }

  p.outro('Setup complete! Run `pnpx github:miguelrk/agent-plugin-publish` to pack and publish.')
}
