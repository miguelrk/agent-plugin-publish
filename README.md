# agent-plugin-publish

Validate, pack, and publish [Agent Plugins 1.0](https://agent-plugins.org) (`plugin.json` + `mcp.json` + `skills/`) to major AI marketplaces from one source.

## Quickstart

Distributed directly from GitHub (no npm registry required):

```bash
# 1. Interactive setup wizard (creates/updates plugin.json, targets, secrets, and CI workflow)
pnpx github:miguelrk/agent-plugin-publish setup

# 2. Validate, pack, and publish (interactive locally, non-interactive in CI)
pnpx github:miguelrk/agent-plugin-publish
```

Or install as a devDependency pinned to a tag:

```bash
pnpm add -D github:miguelrk/agent-plugin-publish#v0.1.0
pnpm agent-plugin-publish
```

## Commands

| Command                              | Description                                                                                        |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `agent-plugin-publish [dir]`         | Run `publish` (offers `setup` automatically if `plugin.json` is missing)                           |
| `agent-plugin-publish setup [dir]`   | Interactive wizard for `plugin.json`, target settings, secrets, and GitHub Actions workflow        |
| `agent-plugin-publish check [dir]`   | Validate `plugin.json`, `mcp.json`, and `skills/*/SKILL.md` (`--mcpjam` runs `@mcpjam/cli doctor`) |
| `agent-plugin-publish pack [dir]`    | Build target bundles into `dist/publish/<target>/` without publishing                              |
| `agent-plugin-publish publish [dir]` | Validate, pack, and publish to selected targets                                                    |

Common flags (`pack` / `publish`):

- `-t, --targets <list>` — Comma-separated targets (`mcp-registry,claude,cursor,openai,github,grok`)
- `-o, --out <dir>` — Output directory (default: `dist/publish`)
- `--ci` — Non-interactive mode (auto-detected when `CI=true` or non-TTY)
- `--dry-run` — Pack bundles and print actions without calling external publish APIs
- `--open-pr` — Automatically open PR for PR-based catalogs (`grok`)
- `--sync` — Write Git marketplace manifests (`.claude-plugin/`, `.cursor-plugin/`, `.github/plugin/`) directly into the plugin root
- `--mcpjam` — Run `@mcpjam/cli doctor` before publishing

## Targets

| Target         | Emitted Artifacts                                                                        | Publish Mode                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `mcp-registry` | `server.json` (schema `2025-12-11`)                                                      | Automated via `mcp-publisher` (GitHub OIDC in CI)                                                        |
| `claude`       | `.claude-plugin/{plugin,marketplace}.json`, `.mcp.json`, `skills/`                       | Git repo marketplace + `claude plugin validate` + [Directory Portal](https://claude.ai/directory/manage) |
| `cursor`       | `.cursor-plugin/plugin.json`, `mcp.json`, `skills/`                                      | Public repo + [Cursor Portal](https://cursor.com/marketplace/publish)                                    |
| `openai`       | `bundle/` (`.codex-plugin/`, `marketplace.json`, `plugin.json`) + `<name>-<version>.zip` | Codex CLI marketplace + [OpenAI Portal](https://platform.openai.com) ZIP upload                          |
| `github`       | `.github/plugin/marketplace.json`, `plugins/<name>/`                                     | Git repo marketplace (`copilot plugin marketplace add`)                                                  |
| `grok`         | `marketplace-entry.json` (pinned 40-char git SHA)                                        | PR to `xai-org/plugin-marketplace` via `gh` (`--open-pr`)                                                |

## Source Layout

Author one portable Agent Plugin directory:

```text
my-plugin/
├── plugin.json        # Agent Plugins 1.0 manifest
├── mcp.json           # Optional MCP server config (prefer streamable-http or stdio)
└── skills/            # Optional Agent Skills (each with SKILL.md)
    └── <skill>/SKILL.md
```

No extra config files are required. Optional target overrides live inside `plugin.json` under `extensions["dev.agent-plugin-publish"]`:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-plugin",
  "version": "1.0.0",
  "description": "Concise description (<= 100 chars for MCP Registry)",
  "repository": "https://github.com/owner/repo",
  "extensions": {
    "dev.agent-plugin-publish": {
      "targets": ["mcp-registry", "claude", "cursor", "openai", "github", "grok"],
      "mcpRegistry": {
        "name": "io.github.owner/my-plugin",
        "identifier": "@owner/my-plugin"
      },
      "claude": { "marketplace": "owner-plugins" },
      "github": { "marketplace": "owner-plugins" },
      "grok": { "category": "developer-tools" }
    }
  }
}
```

## Setup Wizard & Security

`agent-plugin-publish setup` configures every selected target through one flow:

- Stores only **non-secret** metadata in `plugin.json`.
- Detects `${VAR}` placeholders in `mcp.json` and target env requirements (`GH_TOKEN`, etc.) and prompts with masked password inputs.
- Saves local secrets to `.env` with `0600` permissions and guards `.gitignore` before writing.
- Syncs CI secrets directly via `gh secret set <NAME>` over stdin (never via CLI flags or tracked files).
- Prefers GitHub OIDC (`id-token: write`) for `mcp-registry` over long-lived tokens.

## GitHub Actions

```yaml
name: Publish Agent Plugin
on:
  push:
    tags: ['v*']

jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write # required for mcp-registry OIDC
    steps:
      - uses: actions/checkout@v4
      - uses: miguelrk/agent-plugin-publish@v1
        with:
          targets: mcp-registry,claude,cursor,openai,github,grok
```

## Programmatic API

```ts
import { loadPlugin, packTargets, publishTargets } from 'agent-plugin-publish'

const plugin = loadPlugin('.')
packTargets(plugin, { targets: ['mcp-registry', 'openai'], outDir: 'dist/publish' })
publishTargets(plugin, { targets: ['mcp-registry'], dryRun: true })
```

## Development

Powered by [Vite+](https://viteplus.dev) (`vp`) and `pnpm`:

```bash
pnpm install
pnpm check         # vp check (fmt + lint + typecheck) + vp pack + vp test + publint
```

| Script                             | Purpose                                                                |
| ---------------------------------- | ---------------------------------------------------------------------- |
| `dev`                              | Run CLI directly from TypeScript source (`tsx src/cli.ts`)             |
| `build` / `build:watch`            | Bundle ESM library, `.d.mts` types, and self-contained CLI (`vp pack`) |
| `fmt` / `fmt:check`                | Format code with Oxfmt (`vp fmt`)                                      |
| `lint` / `lint:fix`                | Lint with Oxlint (`vp lint`)                                           |
| `typecheck`                        | Type-check via Vite+ (`vp check --no-fmt --no-lint`)                   |
| `test` / `test:run` / `test:watch` | Run Vitest unit tests (`vp test`)                                      |
| `check` / `check:fix`              | Full local/CI gate (`vp check` + `build` + `test:run` + `publint`)     |
| `release`                          | Bump version, commit, tag, and push (`bumpp`)                          |

## License

[MIT](./LICENSE)
