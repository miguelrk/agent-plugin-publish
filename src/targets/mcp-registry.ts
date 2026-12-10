import type { PackResult, PublishOptions, PublishResult, TargetAdapter } from './types'
import { join } from 'node:path'
import { resolveRepoInfo, resolveVersion } from '../plugin'
import { MCP_REGISTRY_SCHEMA_URL } from '../schema'
import { hasBin, resetDir, runBin, writeJsonFile } from '../utils'

const SECRET_HEADER_RE = /auth|token|key|secret/i
const TEMPLATE_VAR_RE = /\$\{[^}]+\}/

function toKeyValueInputs(headers: Record<string, string>): Array<Record<string, unknown>> {
  return Object.entries(headers).map(([name, value]) => {
    const isTemplate = TEMPLATE_VAR_RE.test(value)
    return {
      name,
      ...(isTemplate ? { isRequired: true, isSecret: SECRET_HEADER_RE.test(name) } : { value }),
    }
  })
}

export const mcpRegistryTarget: TargetAdapter = {
  id: 'mcp-registry',
  name: 'MCP Registry',
  hint: 'Official registry (feeds GitHub Copilot MCP) · automated via mcp-publisher',
  mode: 'automated',
  portalUrl: 'https://registry.modelcontextprotocol.io',
  requirements: {
    bins: [
      {
        name: 'mcp-publisher',
        installHint:
          'brew install mcp-publisher (or download from modelcontextprotocol/registry releases)',
      },
    ],
    githubPermissions: ['id-token: write'],
  },

  pack(plugin, outDir): PackResult {
    resetDir(outDir)
    const warnings: string[] = []
    const repo = resolveRepoInfo(plugin)
    const cfg = plugin.extension.mcpRegistry
    const version = resolveVersion(plugin)

    const serverName =
      cfg?.name ??
      (repo
        ? `io.github.${repo.owner}/${plugin.manifest.name}`
        : `io.github.owner/${plugin.manifest.name}`)

    if (!cfg?.name && !repo) {
      warnings.push(
        'Could not infer GitHub owner for server.json name; set extensions["dev.agent-plugin-publish"].mcpRegistry.name.',
      )
    }

    const rawDesc = plugin.manifest.description || `${plugin.manifest.name} MCP server`
    const description = rawDesc.length > 100 ? `${rawDesc.slice(0, 97)}...` : rawDesc
    if (rawDesc.length > 100) {
      warnings.push('MCP Registry limits description to 100 chars; truncated in server.json.')
    }

    const remotes: Array<Record<string, unknown>> = []
    const packages: Array<Record<string, unknown>> = []

    if (cfg?.remoteUrl) {
      remotes.push({ type: 'streamable-http', url: cfg.remoteUrl })
    }

    if (plugin.mcp) {
      for (const server of Object.values(plugin.mcp.mcpServers)) {
        if (server.type === 'streamable-http' || server.type === 'sse') {
          if (!remotes.some((r) => r.url === server.url)) {
            remotes.push({
              type: server.type,
              url: server.url,
              ...(server.headers && Object.keys(server.headers).length > 0
                ? { headers: toKeyValueInputs(server.headers) }
                : {}),
            })
          }
        } else if (server.type === 'stdio' && !cfg?.identifier) {
          // Best-effort inference for npx / uvx stdio commands
          if ((server.command === 'npx' || server.command === 'pnpx') && server.args?.length) {
            const pkg = server.args.find((a) => !a.startsWith('-'))
            if (pkg) {
              packages.push({
                registryType: 'npm',
                identifier: pkg,
                version,
                transport: { type: 'stdio' },
              })
            }
          }
        }
      }
    }

    if (cfg?.identifier) {
      packages.push({
        registryType: cfg.registryType ?? 'npm',
        identifier: cfg.identifier,
        version,
        transport: { type: 'stdio' },
      })
    }

    if (remotes.length === 0 && packages.length === 0) {
      warnings.push(
        'No remote URL or package identifier detected for server.json; configure mcp.json or run setup.',
      )
    }

    const serverJson: Record<string, unknown> = {
      $schema: MCP_REGISTRY_SCHEMA_URL,
      name: serverName,
      ...(cfg?.title ? { title: cfg.title } : {}),
      description,
      version,
      ...(repo ? { repository: { url: repo.httpsUrl, source: 'github' } } : {}),
      ...(plugin.manifest.homepage ? { websiteUrl: plugin.manifest.homepage } : {}),
      ...(packages.length > 0 ? { packages } : {}),
      ...(remotes.length > 0 ? { remotes } : {}),
    }

    const filePath = join(outDir, 'server.json')
    writeJsonFile(filePath, serverJson)

    return {
      target: 'mcp-registry',
      outDir,
      files: ['server.json'],
      warnings,
    }
  },

  publish(_plugin, packResult, options: PublishOptions): PublishResult {
    if (options.dryRun) {
      return {
        target: 'mcp-registry',
        status: 'dry-run',
        message: `Generated ${join(packResult.outDir, 'server.json')} (skipped mcp-publisher publish).`,
        nextSteps: [`Run "mcp-publisher publish" inside ${packResult.outDir}`],
      }
    }

    if (!hasBin('mcp-publisher')) {
      return {
        target: 'mcp-registry',
        status: 'failed',
        message: 'mcp-publisher CLI is not installed.',
        nextSteps: [
          'Install mcp-publisher: brew install mcp-publisher',
          'Authenticate locally: mcp-publisher login github (or use id-token: write in GitHub Actions)',
          `Re-run publish or run "mcp-publisher publish" in ${packResult.outDir}`,
        ],
      }
    }

    // In GitHub Actions with OIDC, authenticate automatically before publishing
    if (process.env.GITHUB_ACTIONS === 'true') {
      const login = runBin('mcp-publisher', ['login', 'github-oidc'], { cwd: packResult.outDir })
      if (!login.ok) {
        return {
          target: 'mcp-registry',
          status: 'failed',
          message: `GitHub OIDC login failed: ${login.stderr || login.stdout}`,
          nextSteps: ['Ensure workflow permissions include "id-token: write".'],
        }
      }
    }

    const pub = runBin('mcp-publisher', ['publish'], { cwd: packResult.outDir })
    if (!pub.ok) {
      return {
        target: 'mcp-registry',
        status: 'failed',
        message: `mcp-publisher publish failed: ${pub.stderr || pub.stdout}`,
        nextSteps: [
          'If running locally, authenticate first: mcp-publisher login github',
          `Inspect generated manifest: ${join(packResult.outDir, 'server.json')}`,
        ],
      }
    }

    return {
      target: 'mcp-registry',
      status: 'published',
      message: 'Published server.json to the Official MCP Registry.',
      nextSteps: [],
    }
  },
}
