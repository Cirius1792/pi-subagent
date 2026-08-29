/**
 * Persistent trust for project-local subagents.
 *
 * Trust entries live in a user-owned file under the active Pi agent config
 * directory (default: ~/.pi/agent/trust/subagent-project-agents.json, or
 * $PI_CODING_AGENT_DIR/trust/... when that env var is set).
 *
 * Repo-controlled files (e.g. .pi/settings.json) can never add trust entries:
 * only the user's global trust database suppresses the project-agent prompt.
 *
 * Paths are canonicalized with fs.realpathSync so symlinked repos/agent dirs
 * do not create duplicate trust entries.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getUserConfigRoot } from "./agents.js";

export interface TrustedProjectAgentDir {
	agentsDir: string;
	projectRoot: string;
	trustedAt: string;
}

export interface TrustFile {
	version: 1;
	trustedProjectAgentDirs: TrustedProjectAgentDir[];
}

const TRUST_FILE_NAME = "subagent-project-agents.json";
const TRUST_FILE_VERSION = 1;

/** Agents dirs trusted for the current process only (never written to disk). */
const sessionTrustedDirs = new Set<string>();

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function emptyTrustFile(): TrustFile {
	return { version: TRUST_FILE_VERSION, trustedProjectAgentDirs: [] };
}

/** Resolve a path to its canonical form; fall back to an absolute path when the entry does not exist. */
function canonicalPath(p: string): string {
	try {
		return fs.realpathSync(p);
	} catch {
		return path.resolve(p);
	}
}

function parseTrustFile(raw: unknown): TrustFile {
	if (typeof raw !== "object" || raw === null) return emptyTrustFile();
	const obj = raw as Record<string, unknown>;
	if (!Array.isArray(obj.trustedProjectAgentDirs)) return emptyTrustFile();

	const dirs: TrustedProjectAgentDir[] = [];
	for (const entry of obj.trustedProjectAgentDirs) {
		if (typeof entry !== "object" || entry === null) continue;
		const e = entry as Record<string, unknown>;
		if (typeof e.agentsDir !== "string" || typeof e.projectRoot !== "string") continue;
		dirs.push({
			agentsDir: e.agentsDir,
			projectRoot: e.projectRoot,
			trustedAt: typeof e.trustedAt === "string" ? e.trustedAt : new Date(0).toISOString(),
		});
	}
	return { version: TRUST_FILE_VERSION, trustedProjectAgentDirs: dirs };
}

function findTrustEntryIndex(file: TrustFile, canonicalAgentsDir: string): number {
	return file.trustedProjectAgentDirs.findIndex(
		(entry) => canonicalPath(entry.agentsDir) === canonicalAgentsDir,
	);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Absolute path of the user-owned trust file. */
export function getTrustFilePath(): string {
	return path.join(getUserConfigRoot(), "trust", TRUST_FILE_NAME);
}

/** Read and validate the trust file. Returns an empty trust state on any error. */
export function readTrustFile(): TrustFile {
	const filePath = getTrustFilePath();
	let raw: string;
	try {
		raw = fs.readFileSync(filePath, "utf-8");
	} catch {
		return emptyTrustFile();
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		console.warn(`[pi-subagent] Ignoring invalid trust file "${filePath}".`);
		return emptyTrustFile();
	}
	return parseTrustFile(parsed);
}

/** Persist the trust file atomically. */
export function writeTrustFile(file: TrustFile): void {
	const filePath = getTrustFilePath();
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmpPath = `${filePath}.tmp`;
	fs.writeFileSync(tmpPath, `${JSON.stringify(file, null, 2)}\n`, "utf-8");
	fs.renameSync(tmpPath, filePath);
}

/** All persistently trusted project-agent directories, sorted by path. */
export function listTrustedProjectAgentDirs(): TrustedProjectAgentDir[] {
	return [...readTrustFile().trustedProjectAgentDirs].sort((a, b) =>
		a.agentsDir.localeCompare(b.agentsDir),
	);
}

export type TrustSource = "user settings" | "session";

/**
 * Where trust for a project agents dir comes from, or null when untrusted.
 * "user settings" = persisted in the user-owned trust file;
 * "session" = trusted for the current process only.
 */
export function getTrustSource(projectAgentsDir: string): TrustSource | null {
	const canonical = canonicalPath(projectAgentsDir);
	if (sessionTrustedDirs.has(canonical)) return "session";
	const file = readTrustFile();
	const index = findTrustEntryIndex(file, canonical);
	return index === -1 ? null : "user settings";
}

/** Whether the given project agents dir is trusted (persisted or session-only). */
export function isProjectAgentsDirTrusted(projectAgentsDir: string): boolean {
	return getTrustSource(projectAgentsDir) !== null;
}

/** Persist trust for a project agents dir in the user-owned trust file. */
export function trustProjectAgentsDir(projectRoot: string, projectAgentsDir: string): void {
	const entry: TrustedProjectAgentDir = {
		agentsDir: canonicalPath(projectAgentsDir),
		projectRoot: canonicalPath(projectRoot),
		trustedAt: new Date().toISOString(),
	};
	const file = readTrustFile();
	const index = findTrustEntryIndex(file, entry.agentsDir);
	if (index === -1) {
		file.trustedProjectAgentDirs.push(entry);
	} else {
		file.trustedProjectAgentDirs[index] = entry;
	}
	writeTrustFile(file);
}

/** Trust a project agents dir for the current process only; nothing is written to disk. */
export function trustProjectAgentsDirForSession(projectAgentsDir: string): void {
	sessionTrustedDirs.add(canonicalPath(projectAgentsDir));
}

/** Remove persisted and session trust for a project agents dir. Returns true when persisted trust was removed. */
export function revokeProjectAgentsDir(projectAgentsDir: string): boolean {
	const canonical = canonicalPath(projectAgentsDir);
	sessionTrustedDirs.delete(canonical);
	const file = readTrustFile();
	const index = findTrustEntryIndex(file, canonical);
	if (index === -1) return false;
	file.trustedProjectAgentDirs.splice(index, 1);
	writeTrustFile(file);
	return true;
}
