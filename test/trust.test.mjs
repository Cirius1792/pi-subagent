import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * Build a testable copy of trust.ts.
 *
 * trust.ts imports getUserConfigRoot from "./agents.js"; the stub mirrors the
 * env-var semantics (PI_CODING_AGENT_DIR wins over ~/.pi/agent) without
 * depending on the real @mariozechner/pi-coding-agent package.
 */
function createTestableTrustModule() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-trust-"));
  const modulePath = path.join(tmpDir, "trust.testable.ts");
  const sourcePath = path.join(process.cwd(), "trust.ts");

  fs.writeFileSync(
    path.join(tmpDir, "agents.js"),
    `import * as path from "node:path";
     export function getUserConfigRoot() {
       return process.env["PI_CODING_AGENT_DIR"]?.trim() || path.join(process.env.HOME || "", ".pi", "agent");
     }\n`,
  );
  fs.writeFileSync(modulePath, fs.readFileSync(sourcePath, "utf-8"));

  return {
    moduleUrl: pathToFileURL(modulePath).href,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function runTrustScript(moduleUrl, body, env = {}) {
  const script = `
    import * as trust from ${JSON.stringify(moduleUrl)};
    const result = (async () => {
      ${body}
    })();
    result.then((value) => process.stdout.write(JSON.stringify(value)));
  `;

  return JSON.parse(
    execFileSync(
      "node",
      ["--experimental-strip-types", "--input-type=module", "-e", script],
      { encoding: "utf-8", env: { ...process.env, ...env } },
    ),
  );
}

function makeProject(configDir, withAgentsDir = true) {
  const projectRoot = path.join(configDir, "project");
  const agentsDir = path.join(projectRoot, ".pi", "agents");
  if (withAgentsDir) fs.mkdirSync(agentsDir, { recursive: true });
  return { projectRoot, agentsDir };
}

function testEnv(configDir) {
  return { HOME: configDir, PI_CODING_AGENT_DIR: path.join(configDir, "config") };
}

test("trust writes the user-owned trust file with canonical paths", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-trust-fixture-"));
  const { projectRoot, agentsDir } = makeProject(configDir);
  const env = testEnv(configDir);
  const { moduleUrl, cleanup } = createTestableTrustModule();

  try {
    const result = runTrustScript(
      moduleUrl,
      `
        trust.trustProjectAgentsDir(${JSON.stringify(projectRoot)}, ${JSON.stringify(agentsDir)});
        return {
          file: trust.getTrustFilePath(),
          raw: JSON.parse(await import("node:fs/promises").then((m) => m.readFile(trust.getTrustFilePath(), "utf-8"))),
        };
      `,
      env,
    );

    const expectedFile = path.join(env.PI_CODING_AGENT_DIR, "trust", "subagent-project-agents.json");
    assert.equal(result.file, expectedFile);

    const raw = result.raw;
    assert.equal(raw.version, 1);
    assert.equal(raw.trustedProjectAgentDirs.length, 1);
    assert.equal(raw.trustedProjectAgentDirs[0].agentsDir, agentsDir);
    assert.equal(raw.trustedProjectAgentDirs[0].projectRoot, projectRoot);
    assert.ok(!Number.isNaN(Date.parse(raw.trustedProjectAgentDirs[0].trustedAt)));
  } finally {
    cleanup();
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test("isProjectAgentsDirTrusted flips after trust and revoke", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-trust-fixture-"));
  const { projectRoot, agentsDir } = makeProject(configDir);
  const env = testEnv(configDir);
  const { moduleUrl, cleanup } = createTestableTrustModule();

  try {
    const result = runTrustScript(
      moduleUrl,
      `
        const before = trust.isProjectAgentsDirTrusted(${JSON.stringify(agentsDir)});
        trust.trustProjectAgentsDir(${JSON.stringify(projectRoot)}, ${JSON.stringify(agentsDir)});
        const afterTrust = trust.isProjectAgentsDirTrusted(${JSON.stringify(agentsDir)});
        const revoked = trust.revokeProjectAgentsDir(${JSON.stringify(agentsDir)});
        const afterRevoke = trust.isProjectAgentsDirTrusted(${JSON.stringify(agentsDir)});
        return { before, afterTrust, revoked, afterRevoke };
      `,
      env,
    );

    assert.deepEqual(result, {
      before: false,
      afterTrust: true,
      revoked: true,
      afterRevoke: false,
    });
  } finally {
    cleanup();
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test("revoke returns false when nothing was trusted", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-trust-fixture-"));
  const { agentsDir } = makeProject(configDir);
  const env = testEnv(configDir);
  const { moduleUrl, cleanup } = createTestableTrustModule();

  try {
    const result = runTrustScript(
      moduleUrl,
      `return { revoked: trust.revokeProjectAgentsDir(${JSON.stringify(agentsDir)}) };`,
      env,
    );

    assert.equal(result.revoked, false);
  } finally {
    cleanup();
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test("session trust never writes to disk and revoke clears it", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-trust-fixture-"));
  const { agentsDir } = makeProject(configDir);
  const env = testEnv(configDir);
  const { moduleUrl, cleanup } = createTestableTrustModule();

  try {
    const result = runTrustScript(
      moduleUrl,
      `
        trust.trustProjectAgentsDirForSession(${JSON.stringify(agentsDir)});
        const trusted = trust.isProjectAgentsDirTrusted(${JSON.stringify(agentsDir)});
        const fileExists = await import("node:fs").then((m) => m.existsSync(trust.getTrustFilePath()));
        const revoked = trust.revokeProjectAgentsDir(${JSON.stringify(agentsDir)});
        const afterRevoke = trust.isProjectAgentsDirTrusted(${JSON.stringify(agentsDir)});
        return { trusted, fileExists, revoked, afterRevoke };
      `,
      env,
    );

    assert.deepEqual(result, {
      trusted: true,
      fileExists: false,
      revoked: false, // nothing persisted to revoke
      afterRevoke: false,
    });
  } finally {
    cleanup();
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test("symlinked agents dirs resolve to one canonical trust entry", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-trust-fixture-"));
  const { projectRoot } = makeProject(configDir);
  const realAgentsDir = path.join(projectRoot, ".pi", "agents");
  const linkRoot = path.join(configDir, "linked-project");
  const linkAgentsDir = path.join(linkRoot, ".pi", "agents");
  fs.mkdirSync(path.join(linkRoot, ".pi"), { recursive: true });
  fs.symlinkSync(realAgentsDir, linkAgentsDir, "dir");

  const env = testEnv(configDir);
  const { moduleUrl, cleanup } = createTestableTrustModule();

  try {
    const result = runTrustScript(
      moduleUrl,
      `
        trust.trustProjectAgentsDir(${JSON.stringify(linkRoot)}, ${JSON.stringify(linkAgentsDir)});
        return {
          viaLink: trust.isProjectAgentsDirTrusted(${JSON.stringify(linkAgentsDir)}),
          viaReal: trust.isProjectAgentsDirTrusted(${JSON.stringify(realAgentsDir)}),
          entries: trust.listTrustedProjectAgentDirs().map((e) => e.agentsDir),
        };
      `,
      env,
    );

    assert.equal(result.viaLink, true);
    assert.equal(result.viaReal, true);
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0], realAgentsDir);
  } finally {
    cleanup();
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test("re-trusting refreshes trustedAt without duplicating the entry", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-trust-fixture-"));
  const { projectRoot, agentsDir } = makeProject(configDir);
  const env = testEnv(configDir);
  const { moduleUrl, cleanup } = createTestableTrustModule();

  try {
    const result = runTrustScript(
      moduleUrl,
      `
        trust.trustProjectAgentsDir(${JSON.stringify(projectRoot)}, ${JSON.stringify(agentsDir)});
        const first = trust.listTrustedProjectAgentDirs()[0].trustedAt;
        await new Promise((resolve) => setTimeout(resolve, 5));
        trust.trustProjectAgentsDir(${JSON.stringify(projectRoot)}, ${JSON.stringify(agentsDir)});
        const entries = trust.listTrustedProjectAgentDirs();
        return { count: entries.length, first, second: entries[0].trustedAt };
      `,
      env,
    );

    assert.equal(result.count, 1);
    assert.notEqual(result.first, result.second);
  } finally {
    cleanup();
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test("corrupt trust files are treated as empty without crashing", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-trust-fixture-"));
  const { projectRoot, agentsDir } = makeProject(configDir);
  const env = testEnv(configDir);
  const { moduleUrl, cleanup } = createTestableTrustModule();

  try {
    const trustFile = path.join(env.PI_CODING_AGENT_DIR, "trust", "subagent-project-agents.json");
    fs.mkdirSync(path.dirname(trustFile), { recursive: true });
    fs.writeFileSync(trustFile, "{ not valid json !!!");

    const result = runTrustScript(
      moduleUrl,
      `
        const before = trust.isProjectAgentsDirTrusted(${JSON.stringify(agentsDir)});
        trust.trustProjectAgentsDir(${JSON.stringify(projectRoot)}, ${JSON.stringify(agentsDir)});
        return { before, entries: trust.listTrustedProjectAgentDirs() };
      `,
      env,
    );

    assert.equal(result.before, false);
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].agentsDir, agentsDir);
  } finally {
    cleanup();
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test("trust file lives under PI_CODING_AGENT_DIR when set", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-trust-fixture-"));
  const { projectRoot, agentsDir } = makeProject(configDir);
  const env = testEnv(configDir);
  const { moduleUrl, cleanup } = createTestableTrustModule();

  try {
    const result = runTrustScript(
      moduleUrl,
      `
        trust.trustProjectAgentsDir(${JSON.stringify(projectRoot)}, ${JSON.stringify(agentsDir)});
        return { file: trust.getTrustFilePath() };
      `,
      env,
    );

    assert.equal(
      result.file,
      path.join(env.PI_CODING_AGENT_DIR, "trust", "subagent-project-agents.json"),
    );
    assert.ok(fs.existsSync(result.file));
  } finally {
    cleanup();
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});
