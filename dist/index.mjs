import { dirname, join, relative, resolve } from "node:path";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { spawnSync } from "node:child_process";
import { zipSync } from "fflate";
import { tmpdir } from "node:os";
// src/schema.ts
const PLUGIN_SCHEMA_URL = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const MCP_SCHEMA_URL = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
const MCP_REGISTRY_SCHEMA_URL = "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
const PUBLISHER_EXTENSION_KEY = "dev.agent-plugin-publish";
const TARGET_IDS = [
	"mcp-registry",
	"claude",
	"cursor",
	"openai",
	"github",
	"grok"
];
const PLUGIN_NAME_RE = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const CWD_RE = /^(?:\.\/|\$\{PLUGIN_ROOT\}(?:\/|$)|\$\{PLUGIN_DATA\}(?:\/|$))/;
const RESERVED_ENV_KEYS = /* @__PURE__ */ new Set(["PLUGIN_ROOT", "PLUGIN_DATA"]);
const PluginAuthorSchema = z.object({
	name: z.string().min(1).optional(),
	email: z.string().min(1).optional(),
	url: z.string().url().optional()
}).strict();
const PublisherExtensionSchema = z.object({
	targets: z.array(z.enum(TARGET_IDS)).optional(),
	mcpRegistry: z.object({
		name: z.string().regex(/^[a-z0-9.-]+\/[\w.-]+$/i, "Must be reverse-DNS format like io.github.owner/name").optional(),
		title: z.string().min(1).max(100).optional(),
		registryType: z.enum([
			"npm",
			"pypi",
			"oci",
			"nuget",
			"mcpb"
		]).optional(),
		identifier: z.string().min(1).optional(),
		remoteUrl: z.string().url().optional()
	}).strict().optional(),
	claude: z.object({ marketplace: z.string().min(1).optional() }).strict().optional(),
	github: z.object({ marketplace: z.string().min(1).optional() }).strict().optional(),
	openai: z.object({
		displayName: z.string().min(1).optional(),
		shortDescription: z.string().min(1).max(30).optional(),
		longDescription: z.string().min(1).optional(),
		category: z.string().min(1).optional(),
		privacyUrl: z.string().url().optional(),
		termsUrl: z.string().url().optional(),
		supportUrl: z.string().url().optional(),
		logo: z.string().min(1).optional(),
		capabilities: z.array(z.string().min(1)).optional(),
		auth: z.object({
			type: z.enum([
				"oauth",
				"none",
				"mixed"
			]),
			client: z.object({
				mode: z.enum([
					"dcr",
					"provided",
					"cimd"
				]),
				clientId: z.string().min(1).optional(),
				tokenEndpointAuthMethod: z.string().min(1).optional()
			}).strict().optional(),
			authorizationUrl: z.string().url().optional(),
			tokenUrl: z.string().url().optional(),
			registrationUrl: z.string().url().optional(),
			resource: z.string().url().optional(),
			baseScopes: z.array(z.string().min(1)).optional(),
			defaultScopes: z.array(z.string().min(1)).optional(),
			oidcEnabled: z.boolean().optional()
		}).strict().optional()
	}).strict().optional(),
	grok: z.object({ category: z.string().min(1).optional() }).strict().optional()
}).strict();
const PluginManifestSchema = z.object({
	$schema: z.literal(PLUGIN_SCHEMA_URL),
	name: z.string().min(1).max(64).regex(PLUGIN_NAME_RE, "Must be lowercase alphanumeric, dots, or hyphens (no consecutive -- or ..)"),
	version: z.string().min(1).optional(),
	description: z.string().min(1).optional(),
	author: PluginAuthorSchema.optional(),
	homepage: z.string().url().optional(),
	repository: z.string().min(1).optional(),
	license: z.string().min(1).optional(),
	keywords: z.array(z.string().min(1)).optional(),
	extensions: z.record(z.string(), z.record(z.string(), z.unknown())).optional()
}).strict();
const StdioServerSchema = z.object({
	type: z.literal("stdio"),
	command: z.string().min(1),
	args: z.array(z.string()).optional(),
	env: z.record(z.string(), z.string()).refine((env) => Object.keys(env).every((key) => !RESERVED_ENV_KEYS.has(key)), "env cannot define reserved keys PLUGIN_ROOT or PLUGIN_DATA").optional(),
	cwd: z.string().regex(CWD_RE, "cwd must start with ./, ${PLUGIN_ROOT}, or ${PLUGIN_DATA}").optional()
}).strict();
const StreamableHttpServerSchema = z.object({
	type: z.literal("streamable-http"),
	url: z.string().min(1),
	headers: z.record(z.string(), z.string()).optional()
}).strict();
const SseServerSchema = z.object({
	type: z.literal("sse"),
	url: z.string().min(1),
	headers: z.record(z.string(), z.string()).optional()
}).strict();
const McpServerSchema = z.discriminatedUnion("type", [
	StdioServerSchema,
	StreamableHttpServerSchema,
	SseServerSchema
]);
const McpConfigSchema = z.object({
	$schema: z.literal(MCP_SCHEMA_URL),
	mcpServers: z.record(z.string(), McpServerSchema)
}).strict();
// src/utils.ts
/**
* Run an external binary safely without shell interpolation.
*/
function runBin(bin, args, options = {}) {
	const res = spawnSync(bin, args, {
		cwd: options.cwd,
		env: options.env ?? process.env,
		input: options.input,
		encoding: "utf8",
		stdio: [
			"pipe",
			"pipe",
			"pipe"
		]
	});
	if (res.error) return {
		ok: false,
		code: 127,
		stdout: "",
		stderr: res.error.message
	};
	return {
		ok: res.status === 0,
		code: res.status ?? 1,
		stdout: (res.stdout ?? "").trim(),
		stderr: (res.stderr ?? "").trim()
	};
}
function hasBin(bin) {
	return runBin(process.platform === "win32" ? "where" : "which", [bin]).ok;
}
function readJsonFile(filePath) {
	return JSON.parse(readFileSync(filePath, "utf8"));
}
function writeJsonFile(filePath, data) {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}
function resetDir(dir) {
	rmSync(dir, {
		recursive: true,
		force: true
	});
	mkdirSync(dir, { recursive: true });
}
function copyDirIfExists(src, dest) {
	if (!existsSync(src)) return false;
	mkdirSync(dirname(dest), { recursive: true });
	cpSync(src, dest, { recursive: true });
	return true;
}
/**
* Create a portable .zip archive from a directory using fflate (no external zip binary required).
*/
function createZipFromDir(sourceDir, outZipPath) {
	const files = {};
	const walk = (dir) => {
		for (const entry of readdirSync(dir)) {
			const fullPath = join(dir, entry);
			if (statSync(fullPath).isDirectory()) walk(fullPath);
			else {
				const relPath = relative(sourceDir, fullPath).split("\\").join("/");
				files[relPath] = new Uint8Array(readFileSync(fullPath));
			}
		}
	};
	walk(sourceDir);
	mkdirSync(dirname(outZipPath), { recursive: true });
	writeFileSync(outZipPath, zipSync(files, { level: 6 }));
}
const GIT_PLUS_PREFIX_RE = /^git\+/;
const DOT_GIT_SUFFIX_RE = /\.git$/;
const GITHUB_REPO_RE = /github\.com[:/]([^/\s]+)\/([^/\s#?]+)/i;
function parseGitHubRepo(url) {
	if (!url) return void 0;
	const match = url.replace(GIT_PLUS_PREFIX_RE, "").replace(DOT_GIT_SUFFIX_RE, "").trim().match(GITHUB_REPO_RE);
	if (!match?.[1] || !match[2]) return void 0;
	return {
		owner: match[1],
		repo: match[2],
		httpsUrl: `https://github.com/${match[1]}/${match[2]}`
	};
}
// src/plugin.ts
const ENV_PLACEHOLDER_RE = /\$\{([A-Z_][A-Z0-9_]*)\}/g;
const RESERVED_PLACEHOLDERS = /* @__PURE__ */ new Set(["PLUGIN_ROOT", "PLUGIN_DATA"]);
const SHA40_RE = /^[0-9a-f]{40}$/i;
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---/;
const LINE_SPLIT_RE = /\r?\n/;
const FRONTMATTER_KV_RE = /^(name|description):[ \t]*(\S.*)$/;
const SURROUNDING_QUOTES_RE = /^["']|["']$/g;
function readGitInfo(dir) {
	const remote = runBin("git", [
		"remote",
		"get-url",
		"origin"
	], { cwd: dir });
	const sha = runBin("git", ["rev-parse", "HEAD"], { cwd: dir });
	const remoteUrl = remote.ok && remote.stdout ? remote.stdout : void 0;
	return {
		remoteUrl,
		github: parseGitHubRepo(remoteUrl),
		commitSha: sha.ok && SHA40_RE.test(sha.stdout) ? sha.stdout : void 0
	};
}
function extractEnvPlaceholders(mcp) {
	if (!mcp) return [];
	const found = /* @__PURE__ */ new Set();
	const scan = (value) => {
		for (const match of value.matchAll(ENV_PLACEHOLDER_RE)) {
			const name = match[1];
			if (name && !RESERVED_PLACEHOLDERS.has(name)) found.add(name);
		}
	};
	for (const server of Object.values(mcp.mcpServers)) if (server.type === "stdio") {
		scan(server.command);
		for (const arg of server.args ?? []) scan(arg);
		for (const val of Object.values(server.env ?? {})) scan(val);
	} else {
		scan(server.url);
		for (const val of Object.values(server.headers ?? {})) scan(val);
	}
	return [...found].sort();
}
function parseSkillFrontmatter(content) {
	const match = content.match(FRONTMATTER_RE);
	if (!match?.[1]) return {};
	const result = {};
	for (const line of match[1].split(LINE_SPLIT_RE)) {
		const kv = line.match(FRONTMATTER_KV_RE);
		if (!kv?.[1] || !kv[2]) continue;
		const value = kv[2].trim().replace(SURROUNDING_QUOTES_RE, "");
		if (kv[1] === "name") result.name = value;
		if (kv[1] === "description") result.description = value;
	}
	return result;
}
function loadPlugin(pluginDir = ".") {
	const dir = resolve(pluginDir);
	const issues = [];
	const manifestPath = join(dir, "plugin.json");
	if (!existsSync(manifestPath)) throw new Error(`Missing plugin.json in ${dir}. Run "agent-plugin-publish setup" to initialize one.`);
	let rawManifest;
	try {
		rawManifest = readJsonFile(manifestPath);
	} catch (err) {
		throw new Error(`Invalid JSON in plugin.json: ${err.message}`);
	}
	const parsedManifest = PluginManifestSchema.safeParse(rawManifest);
	if (!parsedManifest.success) for (const issue of parsedManifest.error.issues) issues.push({
		level: "error",
		file: "plugin.json",
		message: `${issue.path.join(".") || "<root>"}: ${issue.message}`
	});
	const manifest = parsedManifest.success ? parsedManifest.data : rawManifest;
	let extension = {};
	const rawExt = manifest.extensions?.[PUBLISHER_EXTENSION_KEY];
	if (rawExt !== void 0) {
		const parsedExt = PublisherExtensionSchema.safeParse(rawExt);
		if (parsedExt.success) extension = parsedExt.data;
		else for (const issue of parsedExt.error.issues) issues.push({
			level: "error",
			file: "plugin.json",
			message: `extensions.${PUBLISHER_EXTENSION_KEY}.${issue.path.join(".")}: ${issue.message}`
		});
	}
	let mcp;
	const mcpPath = join(dir, "mcp.json");
	if (existsSync(mcpPath)) try {
		const rawMcp = readJsonFile(mcpPath);
		const parsedMcp = McpConfigSchema.safeParse(rawMcp);
		if (parsedMcp.success) {
			mcp = parsedMcp.data;
			for (const [id, srv] of Object.entries(mcp.mcpServers)) if (srv.type === "sse") issues.push({
				level: "warning",
				file: "mcp.json",
				message: `mcpServers.${id} uses legacy "sse" transport; prefer "streamable-http".`
			});
		} else for (const issue of parsedMcp.error.issues) issues.push({
			level: "error",
			file: "mcp.json",
			message: `${issue.path.join(".") || "<root>"}: ${issue.message}`
		});
	} catch (err) {
		issues.push({
			level: "error",
			file: "mcp.json",
			message: `Invalid JSON: ${err.message}`
		});
	}
	const skills = [];
	const skillsDir = join(dir, "skills");
	if (existsSync(skillsDir) && statSync(skillsDir).isDirectory()) for (const entry of readdirSync(skillsDir).sort()) {
		const skillPath = join(skillsDir, entry);
		if (!statSync(skillPath).isDirectory()) continue;
		const skillFile = join(skillPath, "SKILL.md");
		if (!existsSync(skillFile)) {
			issues.push({
				level: "error",
				file: `skills/${entry}`,
				message: "Missing required SKILL.md file."
			});
			continue;
		}
		const fm = parseSkillFrontmatter(readFileSync(skillFile, "utf8"));
		if (!fm.name || !fm.description) issues.push({
			level: "warning",
			file: `skills/${entry}/SKILL.md`,
			message: "Frontmatter should define both \"name\" and \"description\"."
		});
		skills.push({
			name: fm.name || entry,
			description: fm.description,
			dir: skillPath
		});
	}
	if (!manifest.version) issues.push({
		level: "warning",
		file: "plugin.json",
		message: "Missing \"version\" (required by MCP Registry, Claude, Cursor, and OpenAI; defaults to 0.1.0 when packing)."
	});
	if (!manifest.description) issues.push({
		level: "warning",
		file: "plugin.json",
		message: "Missing \"description\" (required by most marketplaces)."
	});
	if (!mcp && skills.length === 0) issues.push({
		level: "warning",
		file: "plugin.json",
		message: "Plugin has neither mcp.json nor skills/ directory."
	});
	const git = readGitInfo(dir);
	if (manifest.repository && !git.github) git.github = parseGitHubRepo(manifest.repository);
	return {
		dir,
		manifest,
		mcp,
		skills,
		extension,
		git,
		envPlaceholders: extractEnvPlaceholders(mcp),
		issues
	};
}
function resolveRepoInfo(plugin) {
	return parseGitHubRepo(plugin.manifest.repository) ?? plugin.git.github;
}
function resolveVersion(plugin) {
	return plugin.manifest.version || "0.1.0";
}
// src/targets/claude.ts
const claudeTarget = {
	id: "claude",
	name: "Claude",
	hint: "Claude Code marketplace + Anthropic directory portal",
	mode: "git",
	portalUrl: "https://claude.ai/directory/manage",
	requirements: { bins: [{
		name: "claude",
		installHint: "npm i -g @anthropic-ai/claude-code (optional, enables local validation)",
		optional: true
	}] },
	pack(plugin, outDir) {
		resetDir(outDir);
		const files = [];
		const warnings = [];
		const repo = resolveRepoInfo(plugin);
		const version = resolveVersion(plugin);
		const pluginJson = {
			name: plugin.manifest.name,
			version,
			...plugin.manifest.description ? { description: plugin.manifest.description } : {},
			...plugin.manifest.author ? { author: plugin.manifest.author } : {},
			...plugin.manifest.homepage ? { homepage: plugin.manifest.homepage } : {},
			...plugin.manifest.repository ? { repository: plugin.manifest.repository } : {},
			...plugin.manifest.license ? { license: plugin.manifest.license } : {},
			...plugin.manifest.keywords ? { keywords: plugin.manifest.keywords } : {}
		};
		writeJsonFile(join(outDir, ".claude-plugin", "plugin.json"), pluginJson);
		files.push(".claude-plugin/plugin.json");
		const marketplaceJson = {
			name: plugin.extension.claude?.marketplace ?? (repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`),
			owner: {
				name: plugin.manifest.author?.name ?? repo?.owner ?? plugin.manifest.name,
				...plugin.manifest.author?.email ? { email: plugin.manifest.author.email } : {}
			},
			plugins: [{
				name: plugin.manifest.name,
				description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
				version,
				source: "./"
			}]
		};
		writeJsonFile(join(outDir, ".claude-plugin", "marketplace.json"), marketplaceJson);
		files.push(".claude-plugin/marketplace.json");
		if (plugin.mcp) {
			writeJsonFile(join(outDir, ".mcp.json"), { mcpServers: plugin.mcp.mcpServers });
			files.push(".mcp.json");
		}
		if (copyDirIfExists(join(plugin.dir, "skills"), join(outDir, "skills"))) files.push("skills/");
		return {
			target: "claude",
			outDir,
			files,
			warnings
		};
	},
	sync(plugin, packResult) {
		copyDirIfExists(join(packResult.outDir, ".claude-plugin"), join(plugin.dir, ".claude-plugin"));
		return [".claude-plugin/plugin.json", ".claude-plugin/marketplace.json"];
	},
	publish(plugin, packResult, options) {
		const repo = resolveRepoInfo(plugin);
		const nextSteps = [];
		if (!options.dryRun && hasBin("claude")) {
			const check = runBin("claude", ["plugin", "validate"], { cwd: packResult.outDir });
			if (!check.ok) return {
				target: "claude",
				status: "failed",
				message: `claude plugin validate failed: ${check.stderr || check.stdout}`,
				nextSteps: [`Inspect ${packResult.outDir}`]
			};
		}
		if (repo) nextSteps.push(`Self-hosted install: /plugin marketplace add ${repo.owner}/${repo.repo}`);
		nextSteps.push(`Public directory submission: ${claudeTarget.portalUrl}`);
		return {
			target: "claude",
			status: options.dryRun ? "dry-run" : "packed",
			message: `Packed Claude plugin & marketplace files in ${packResult.outDir}`,
			nextSteps
		};
	}
};
// src/targets/cursor.ts
const cursorTarget = {
	id: "cursor",
	name: "Cursor",
	hint: "Cursor Plugin Marketplace · portal submission",
	mode: "portal",
	portalUrl: "https://cursor.com/marketplace/publish",
	requirements: {},
	pack(plugin, outDir) {
		resetDir(outDir);
		const files = [];
		const warnings = [];
		const version = resolveVersion(plugin);
		if (!plugin.manifest.repository && !plugin.git.github) warnings.push("Cursor Marketplace requires a public Git repository URL.");
		const pluginJson = {
			name: plugin.manifest.name,
			version,
			...plugin.manifest.description ? { description: plugin.manifest.description } : {},
			...plugin.manifest.author ? { author: plugin.manifest.author } : {},
			...plugin.manifest.homepage ? { homepage: plugin.manifest.homepage } : {},
			...plugin.manifest.repository ? { repository: plugin.manifest.repository } : {},
			...plugin.manifest.license ? { license: plugin.manifest.license } : {},
			...plugin.manifest.keywords ? { keywords: plugin.manifest.keywords } : {}
		};
		writeJsonFile(join(outDir, ".cursor-plugin", "plugin.json"), pluginJson);
		files.push(".cursor-plugin/plugin.json");
		if (plugin.mcp) {
			writeJsonFile(join(outDir, "mcp.json"), plugin.mcp);
			files.push("mcp.json");
		}
		if (copyDirIfExists(join(plugin.dir, "skills"), join(outDir, "skills"))) files.push("skills/");
		return {
			target: "cursor",
			outDir,
			files,
			warnings
		};
	},
	sync(plugin, packResult) {
		copyDirIfExists(join(packResult.outDir, ".cursor-plugin"), join(plugin.dir, ".cursor-plugin"));
		return [".cursor-plugin/plugin.json"];
	},
	publish(plugin, packResult, options) {
		return {
			target: "cursor",
			status: options.dryRun ? "dry-run" : "packed",
			message: `Packed Cursor plugin in ${packResult.outDir}`,
			nextSteps: [`Local test: copy ${packResult.outDir} to ~/.cursor/plugins/local/${plugin.manifest.name}`, `Submit public repo at: ${cursorTarget.portalUrl}`]
		};
	}
};
// src/targets/github.ts
const githubTarget = {
	id: "github",
	name: "GitHub Copilot",
	hint: "GitHub Copilot plugin marketplace (.github/plugin/marketplace.json)",
	mode: "git",
	requirements: {},
	pack(plugin, outDir) {
		resetDir(outDir);
		const files = [];
		const warnings = [];
		const repo = resolveRepoInfo(plugin);
		const version = resolveVersion(plugin);
		const marketplaceName = plugin.extension.github?.marketplace ?? (repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`);
		const pluginSubdir = join("plugins", plugin.manifest.name);
		writeJsonFile(join(outDir, ".github", "plugin", "marketplace.json"), {
			name: marketplaceName,
			owner: {
				name: plugin.manifest.author?.name ?? repo?.owner ?? plugin.manifest.name,
				...plugin.manifest.author?.email ? { email: plugin.manifest.author.email } : {}
			},
			metadata: {
				description: plugin.manifest.description ?? `${plugin.manifest.name} Copilot plugin`,
				version
			},
			plugins: [{
				name: plugin.manifest.name,
				description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
				version,
				source: `./${pluginSubdir}`
			}]
		});
		files.push(".github/plugin/marketplace.json");
		const destPluginDir = join(outDir, pluginSubdir);
		writeJsonFile(join(destPluginDir, "plugin.json"), plugin.manifest);
		files.push(`${pluginSubdir}/plugin.json`);
		if (plugin.mcp) {
			writeJsonFile(join(destPluginDir, "mcp.json"), plugin.mcp);
			files.push(`${pluginSubdir}/mcp.json`);
		}
		if (copyDirIfExists(join(plugin.dir, "skills"), join(destPluginDir, "skills"))) files.push(`${pluginSubdir}/skills/`);
		return {
			target: "github",
			outDir,
			files,
			warnings
		};
	},
	sync(plugin) {
		const repo = resolveRepoInfo(plugin);
		const version = resolveVersion(plugin);
		const marketplaceName = plugin.extension.github?.marketplace ?? (repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`);
		writeJsonFile(join(plugin.dir, ".github", "plugin", "marketplace.json"), {
			name: marketplaceName,
			owner: {
				name: plugin.manifest.author?.name ?? repo?.owner ?? plugin.manifest.name,
				...plugin.manifest.author?.email ? { email: plugin.manifest.author.email } : {}
			},
			metadata: {
				description: plugin.manifest.description ?? `${plugin.manifest.name} Copilot plugin`,
				version
			},
			plugins: [{
				name: plugin.manifest.name,
				description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
				version,
				source: "./"
			}]
		});
		return [".github/plugin/marketplace.json"];
	},
	publish(plugin, packResult, options) {
		const repo = resolveRepoInfo(plugin);
		const marketplaceName = plugin.extension.github?.marketplace ?? (repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`);
		const nextSteps = repo ? [`copilot plugin marketplace add ${repo.owner}/${repo.repo}`, `copilot plugin install ${plugin.manifest.name}@${marketplaceName}`] : [`Push ${packResult.outDir} to a GitHub repository, then run: copilot plugin marketplace add <owner>/<repo>`];
		return {
			target: "github",
			status: options.dryRun ? "dry-run" : "packed",
			message: `Packed GitHub Copilot marketplace files in ${packResult.outDir}`,
			nextSteps
		};
	}
};
// src/targets/grok.ts
const GROK_UPSTREAM_REPO = "xai-org/plugin-marketplace";
const grokTarget = {
	id: "grok",
	name: "Grok (xAI)",
	hint: "PR to xai-org/plugin-marketplace with pinned commit SHA",
	mode: "pr",
	portalUrl: `https://github.com/${GROK_UPSTREAM_REPO}`,
	requirements: {
		bins: [{
			name: "gh",
			installHint: "brew install gh && gh auth login"
		}],
		env: [{
			name: "GH_TOKEN",
			description: "GitHub token with public_repo scope (CI only; locally use `gh auth login`)",
			secret: true
		}]
	},
	pack(plugin, outDir) {
		resetDir(outDir);
		const warnings = [];
		const repo = resolveRepoInfo(plugin);
		const version = resolveVersion(plugin);
		const sha = plugin.git.commitSha;
		if (!repo) warnings.push("No GitHub repository URL found; required for xai-org/plugin-marketplace entry.");
		if (!sha) warnings.push("Could not detect 40-char git commit SHA; commit changes before submitting to Grok.");
		const entry = {
			name: plugin.manifest.name,
			description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
			version,
			category: plugin.extension.grok?.category ?? "developer-tools",
			source: {
				source: "github",
				repo: repo ? `${repo.owner}/${repo.repo}` : "<owner>/<repo>",
				ref: sha ?? "<40-char-commit-sha>"
			}
		};
		writeJsonFile(join(outDir, "marketplace-entry.json"), entry);
		return {
			target: "grok",
			outDir,
			files: ["marketplace-entry.json"],
			warnings
		};
	},
	publish(plugin, packResult, options) {
		const entryPath = join(packResult.outDir, "marketplace-entry.json");
		if (options.dryRun || !options.openPr) return {
			target: "grok",
			status: options.dryRun ? "dry-run" : "packed",
			message: `Generated Grok catalog entry at ${entryPath}`,
			nextSteps: [`Add ${entryPath} to .grok-plugin/marketplace.json in ${GROK_UPSTREAM_REPO} (or pass --open-pr to submit automatically via gh).`]
		};
		if (!hasBin("gh")) return {
			target: "grok",
			status: "failed",
			message: "GitHub CLI (gh) is required to open a PR to xai-org/plugin-marketplace.",
			nextSteps: ["Install gh: brew install gh && gh auth login"]
		};
		if (!plugin.git.commitSha || !resolveRepoInfo(plugin)) return {
			target: "grok",
			status: "failed",
			message: "Grok requires a GitHub repository URL and a committed 40-char git SHA.",
			nextSteps: ["Commit your changes and ensure repository is set in plugin.json."]
		};
		const workDir = mkdtempSync(join(tmpdir(), "app-grok-pr-"));
		try {
			const fork = runBin("gh", [
				"repo",
				"fork",
				GROK_UPSTREAM_REPO,
				"--clone=true",
				"--",
				workDir
			]);
			if (!fork.ok) return {
				target: "grok",
				status: "failed",
				message: `Failed to fork/clone ${GROK_UPSTREAM_REPO}: ${fork.stderr || fork.stdout}`,
				nextSteps: ["Verify gh auth status and retry."]
			};
			const branch = `add-${plugin.manifest.name}-${resolveVersion(plugin)}`;
			runBin("git", [
				"checkout",
				"-b",
				branch
			], { cwd: workDir });
			const catalogPath = join(workDir, ".grok-plugin", "marketplace.json");
			const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
			const entry = JSON.parse(readFileSync(entryPath, "utf8"));
			const idx = catalog.plugins.findIndex((p) => p.name === entry.name);
			if (idx >= 0) catalog.plugins[idx] = entry;
			else catalog.plugins.push(entry);
			writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
			runBin("git", ["add", ".grok-plugin/marketplace.json"], { cwd: workDir });
			if (!runBin("git", [
				"commit",
				"-m",
				`feat: publish ${plugin.manifest.name}@${resolveVersion(plugin)}`
			], { cwd: workDir }).ok) return {
				target: "grok",
				status: "skipped",
				message: "No changes to submit to Grok marketplace (entry already up to date).",
				nextSteps: []
			};
			const push = runBin("git", [
				"push",
				"-u",
				"origin",
				branch
			], { cwd: workDir });
			if (!push.ok) return {
				target: "grok",
				status: "failed",
				message: `Failed to push branch: ${push.stderr}`,
				nextSteps: []
			};
			const pr = runBin("gh", [
				"pr",
				"create",
				"--repo",
				GROK_UPSTREAM_REPO,
				"--title",
				`Publish ${plugin.manifest.name} v${resolveVersion(plugin)}`,
				"--body",
				`Automated submission for \`${plugin.manifest.name}\` pinned at \`${plugin.git.commitSha}\`.`
			], { cwd: workDir });
			if (!pr.ok) return {
				target: "grok",
				status: "failed",
				message: `Failed to create PR: ${pr.stderr || pr.stdout}`,
				nextSteps: []
			};
			return {
				target: "grok",
				status: "published",
				message: `Opened Grok marketplace PR: ${pr.stdout}`,
				nextSteps: []
			};
		} finally {
			rmSync(workDir, {
				recursive: true,
				force: true
			});
		}
	}
};
// src/targets/mcp-registry.ts
const SECRET_HEADER_RE = /auth|token|key|secret/i;
const TEMPLATE_VAR_RE = /\$\{[^}]+\}/;
function toKeyValueInputs(headers) {
	return Object.entries(headers).map(([name, value]) => {
		return {
			name,
			...TEMPLATE_VAR_RE.test(value) ? {
				isRequired: true,
				isSecret: SECRET_HEADER_RE.test(name)
			} : { value }
		};
	});
}
const mcpRegistryTarget = {
	id: "mcp-registry",
	name: "MCP Registry",
	hint: "Official registry (feeds GitHub Copilot MCP) · automated via mcp-publisher",
	mode: "automated",
	portalUrl: "https://registry.modelcontextprotocol.io",
	requirements: {
		bins: [{
			name: "mcp-publisher",
			installHint: "brew install mcp-publisher (or download from modelcontextprotocol/registry releases)"
		}],
		githubPermissions: ["id-token: write"]
	},
	pack(plugin, outDir) {
		resetDir(outDir);
		const warnings = [];
		const repo = resolveRepoInfo(plugin);
		const cfg = plugin.extension.mcpRegistry;
		const version = resolveVersion(plugin);
		const serverName = cfg?.name ?? (repo ? `io.github.${repo.owner}/${plugin.manifest.name}` : `io.github.owner/${plugin.manifest.name}`);
		if (!cfg?.name && !repo) warnings.push("Could not infer GitHub owner for server.json name; set extensions[\"dev.agent-plugin-publish\"].mcpRegistry.name.");
		const rawDesc = plugin.manifest.description || `${plugin.manifest.name} MCP server`;
		const description = rawDesc.length > 100 ? `${rawDesc.slice(0, 97)}...` : rawDesc;
		if (rawDesc.length > 100) warnings.push("MCP Registry limits description to 100 chars; truncated in server.json.");
		const remotes = [];
		const packages = [];
		if (cfg?.remoteUrl) remotes.push({
			type: "streamable-http",
			url: cfg.remoteUrl
		});
		if (plugin.mcp) {
			for (const server of Object.values(plugin.mcp.mcpServers)) if (server.type === "streamable-http" || server.type === "sse") {
				if (!remotes.some((r) => r.url === server.url)) remotes.push({
					type: server.type,
					url: server.url,
					...server.headers && Object.keys(server.headers).length > 0 ? { headers: toKeyValueInputs(server.headers) } : {}
				});
			} else if (server.type === "stdio" && !cfg?.identifier) {
				if ((server.command === "npx" || server.command === "pnpx") && server.args?.length) {
					const pkg = server.args.find((a) => !a.startsWith("-"));
					if (pkg) packages.push({
						registryType: "npm",
						identifier: pkg,
						version,
						transport: { type: "stdio" }
					});
				}
			}
		}
		if (cfg?.identifier) packages.push({
			registryType: cfg.registryType ?? "npm",
			identifier: cfg.identifier,
			version,
			transport: { type: "stdio" }
		});
		if (remotes.length === 0 && packages.length === 0) warnings.push("No remote URL or package identifier detected for server.json; configure mcp.json or run setup.");
		const serverJson = {
			$schema: MCP_REGISTRY_SCHEMA_URL,
			name: serverName,
			...cfg?.title ? { title: cfg.title } : {},
			description,
			version,
			...repo ? { repository: {
				url: repo.httpsUrl,
				source: "github"
			} } : {},
			...plugin.manifest.homepage ? { websiteUrl: plugin.manifest.homepage } : {},
			...packages.length > 0 ? { packages } : {},
			...remotes.length > 0 ? { remotes } : {}
		};
		writeJsonFile(join(outDir, "server.json"), serverJson);
		return {
			target: "mcp-registry",
			outDir,
			files: ["server.json"],
			warnings
		};
	},
	publish(_plugin, packResult, options) {
		if (options.dryRun) return {
			target: "mcp-registry",
			status: "dry-run",
			message: `Generated ${join(packResult.outDir, "server.json")} (skipped mcp-publisher publish).`,
			nextSteps: [`Run "mcp-publisher publish" inside ${packResult.outDir}`]
		};
		if (!hasBin("mcp-publisher")) return {
			target: "mcp-registry",
			status: "failed",
			message: "mcp-publisher CLI is not installed.",
			nextSteps: [
				"Install mcp-publisher: brew install mcp-publisher",
				"Authenticate locally: mcp-publisher login github (or use id-token: write in GitHub Actions)",
				`Re-run publish or run "mcp-publisher publish" in ${packResult.outDir}`
			]
		};
		if (process.env.GITHUB_ACTIONS === "true") {
			const login = runBin("mcp-publisher", ["login", "github-oidc"], { cwd: packResult.outDir });
			if (!login.ok) return {
				target: "mcp-registry",
				status: "failed",
				message: `GitHub OIDC login failed: ${login.stderr || login.stdout}`,
				nextSteps: ["Ensure workflow permissions include \"id-token: write\"."]
			};
		}
		const pub = runBin("mcp-publisher", ["publish"], { cwd: packResult.outDir });
		if (!pub.ok) return {
			target: "mcp-registry",
			status: "failed",
			message: `mcp-publisher publish failed: ${pub.stderr || pub.stdout}`,
			nextSteps: ["If running locally, authenticate first: mcp-publisher login github", `Inspect generated manifest: ${join(packResult.outDir, "server.json")}`]
		};
		return {
			target: "mcp-registry",
			status: "published",
			message: "Published server.json to the Official MCP Registry.",
			nextSteps: []
		};
	}
};
// src/targets/openai.ts
const openaiTarget = {
	id: "openai",
	name: "OpenAI (ChatGPT + Codex)",
	hint: "Codex marketplace + ZIP archive for OpenAI Developer Portal",
	mode: "portal",
	portalUrl: "https://platform.openai.com",
	requirements: {},
	pack(plugin, outDir) {
		resetDir(outDir);
		const stageDir = join(outDir, "bundle");
		const files = [];
		const warnings = [];
		const version = resolveVersion(plugin);
		const repo = resolveRepoInfo(plugin);
		const openaiCfg = plugin.extension.openai;
		const openaiInterface = {
			displayName: openaiCfg?.displayName ?? plugin.manifest.name,
			...openaiCfg?.shortDescription ? { shortDescription: openaiCfg.shortDescription } : {},
			...openaiCfg?.longDescription ?? plugin.manifest.description ? { longDescription: openaiCfg?.longDescription ?? plugin.manifest.description } : {},
			...plugin.manifest.author?.name ? { developerName: plugin.manifest.author.name } : {},
			...openaiCfg?.category ? { category: openaiCfg.category } : {},
			...plugin.manifest.homepage ? { websiteURL: plugin.manifest.homepage } : {},
			...openaiCfg?.supportUrl ? { supportURL: openaiCfg.supportUrl } : {},
			...openaiCfg?.privacyUrl ? { privacyPolicyURL: openaiCfg.privacyUrl } : {},
			...openaiCfg?.termsUrl ? { termsOfServiceURL: openaiCfg.termsUrl } : {},
			...openaiCfg?.capabilities ? { capabilities: openaiCfg.capabilities } : {},
			...openaiCfg?.logo ? {
				logo: openaiCfg.logo,
				composerIcon: openaiCfg.logo
			} : {}
		};
		const bundlePluginJson = {
			...plugin.manifest,
			extensions: {
				...plugin.manifest.extensions,
				"com.openai": { interface: openaiInterface }
			}
		};
		writeJsonFile(join(stageDir, "plugin.json"), bundlePluginJson);
		files.push("bundle/plugin.json");
		const codexManifest = {
			name: plugin.manifest.name,
			version,
			...plugin.manifest.description ? { description: plugin.manifest.description } : {},
			...plugin.manifest.author ? { author: plugin.manifest.author } : {},
			...plugin.manifest.homepage ? { homepage: plugin.manifest.homepage } : {},
			...plugin.manifest.repository ? { repository: plugin.manifest.repository } : {},
			interface: openaiInterface
		};
		writeJsonFile(join(stageDir, ".codex-plugin", "plugin.json"), codexManifest);
		files.push("bundle/.codex-plugin/plugin.json");
		writeJsonFile(join(stageDir, "marketplace.json"), {
			name: repo ? `${repo.owner}-plugins` : `${plugin.manifest.name}-marketplace`,
			plugins: [{
				name: plugin.manifest.name,
				version,
				description: plugin.manifest.description ?? `${plugin.manifest.name} plugin`,
				source: "./"
			}]
		});
		files.push("bundle/marketplace.json");
		if (plugin.mcp) {
			const openaiAuth = plugin.extension.openai?.auth ?? {
				type: "oauth",
				client: { mode: "dcr" }
			};
			const openaiMcpServers = Object.fromEntries(Object.entries(plugin.mcp.mcpServers).map(([id, server]) => [id, server.type === "stdio" ? server : {
				...server,
				extensions: { "com.openai": { auth: openaiAuth } }
			}]));
			writeJsonFile(join(stageDir, "mcp.json"), {
				$schema: plugin.mcp.$schema,
				mcpServers: openaiMcpServers
			});
			writeJsonFile(join(stageDir, ".mcp.json"), { mcpServers: openaiMcpServers });
			files.push("bundle/mcp.json", "bundle/.mcp.json");
			if (!Object.values(plugin.mcp.mcpServers).some((s) => s.type !== "stdio")) warnings.push("ChatGPT public directory requires a public HTTPS Streamable HTTP MCP endpoint (stdio works in Codex CLI only).");
		}
		if (copyDirIfExists(join(plugin.dir, "skills"), join(stageDir, "skills"))) files.push("bundle/skills/");
		if (copyDirIfExists(join(plugin.dir, "assets"), join(stageDir, "assets"))) files.push("bundle/assets/");
		const zipName = `${plugin.manifest.name}-${version}.zip`;
		const archivePath = join(outDir, zipName);
		createZipFromDir(stageDir, archivePath);
		files.push(zipName);
		return {
			target: "openai",
			outDir,
			files,
			archivePath,
			warnings
		};
	},
	publish(_plugin, packResult, options) {
		return {
			target: "openai",
			status: options.dryRun ? "dry-run" : "packed",
			message: `Packed OpenAI bundle & ZIP archive at ${packResult.archivePath}`,
			nextSteps: [`Codex CLI test: codex plugin marketplace add ${join(packResult.outDir, "bundle")}`, `Upload ${packResult.archivePath} in the OpenAI Developer Portal (${openaiTarget.portalUrl})`]
		};
	}
};
// src/targets/index.ts
const TARGETS = {
	"mcp-registry": mcpRegistryTarget,
	claude: claudeTarget,
	cursor: cursorTarget,
	openai: openaiTarget,
	github: githubTarget,
	grok: grokTarget
};
const TARGET_LIST = TARGET_IDS.map((id) => TARGETS[id]);
function parseTargetList(raw) {
	if (!raw) return [...TARGET_IDS];
	const items = raw.split(",").map((s) => s.trim()).filter(Boolean);
	const invalid = items.filter((i) => !TARGET_IDS.includes(i));
	if (invalid.length > 0) throw new Error(`Unknown target(s): ${invalid.join(", ")}. Valid targets: ${TARGET_IDS.join(", ")}`);
	return [...new Set(items)];
}
// src/index.ts
function packTargets(pluginOrDir, options = {}) {
	const plugin = typeof pluginOrDir === "string" ? loadPlugin(pluginOrDir) : pluginOrDir;
	const targets = options.targets ?? plugin.extension.targets ?? TARGET_LIST.map((t) => t.id);
	const outRoot = resolve(plugin.dir, options.outDir ?? "dist/publish");
	return targets.map((id) => {
		const adapter = TARGETS[id];
		const packed = adapter.pack(plugin, join(outRoot, id));
		if (options.sync && adapter.sync) adapter.sync(plugin, packed);
		return packed;
	});
}
function publishTargets(pluginOrDir, options = {}) {
	const plugin = typeof pluginOrDir === "string" ? loadPlugin(pluginOrDir) : pluginOrDir;
	return packTargets(plugin, {
		targets: options.targets,
		outDir: options.outDir
	}).map((res) => TARGETS[res.target].publish(plugin, res, options));
}
export { MCP_REGISTRY_SCHEMA_URL, MCP_SCHEMA_URL, McpConfigSchema, McpServerSchema, PLUGIN_SCHEMA_URL, PUBLISHER_EXTENSION_KEY, PluginManifestSchema, PublisherExtensionSchema, TARGETS, TARGET_IDS, TARGET_LIST, extractEnvPlaceholders, loadPlugin, packTargets, parseTargetList, publishTargets, readGitInfo, resolveRepoInfo, resolveVersion };
