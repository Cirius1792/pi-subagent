import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function createTestableIndexModule() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-index-"));
  const modulePath = path.join(tmpDir, "index.testable.ts");
  const sourcePath = path.join(process.cwd(), "index.ts");

  fs.writeFileSync(
    path.join(tmpDir, "pi-coding-agent-stub.mjs"),
    "export {}\n",
  );
  fs.writeFileSync(
    path.join(tmpDir, "typebox-stub.mjs"),
    `export const Type = {
      Object: (shape, options = {}) => ({ type: "object", shape, ...options }),
      String: (options = {}) => ({ type: "string", ...options }),
      Optional: (schema) => ({ ...schema, optional: true }),
      Array: (items, options = {}) => ({ type: "array", items, ...options }),
      Boolean: (options = {}) => ({ type: "boolean", ...options }),
    };\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, "agents.js"),
    `export function discoverAgents() {
      return {
        agents: [{
          name: "writer",
          description: "Writer agent",
          source: "user",
          filePath: "/tmp/writer.md",
          systemPrompt: "You are writer.",
          model: "openai/gpt-5.3-codex",
        }, {
          name: "reviewer",
          description: "Project reviewer agent",
          source: "project",
          filePath: "/tmp/project-reviewer.md",
          systemPrompt: "You are project reviewer.",
        }],
        projectAgentsDir: "/tmp/.pi/agents",
        projectRoot: "/tmp",
      };
    }

    export function normalizeInlineAgentDefinition(definition) {
      const name = typeof definition?.name === "string" ? definition.name.trim() : "";
      const description = typeof definition?.description === "string" ? definition.description.trim() : "";
      if (!name) throw new Error("Invalid agentDefinition.name: expected non-empty string.");
      if (!description) throw new Error("Invalid agentDefinition.description: expected non-empty string.");

      const tools = definition?.tools;
      if (tools !== undefined && (!Array.isArray(tools) || tools.some((tool) => typeof tool !== "string"))) {
        throw new Error("Invalid agentDefinition.tools: expected string array.");
      }

      return {
        name,
        description,
        model: typeof definition?.model === "string" ? definition.model.trim() || undefined : undefined,
        thinking: typeof definition?.thinking === "string" ? definition.thinking.trim() || undefined : undefined,
        tools: Array.isArray(tools) ? tools.map((tool) => tool.trim()).filter(Boolean) : undefined,
        systemPrompt: typeof definition?.systemPrompt === "string" ? definition.systemPrompt.trim() : "",
        source: "inline",
        filePath: "(inline agent definition)",
      };
    }\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, "trust.js"),
    `const TRUSTED = process.env.PI_SUBAGENT_TEST_TRUSTED === "1";
     const REVOKED = process.env.PI_SUBAGENT_TEST_REVOKED === "1";
     const TRUST_ENTRIES = process.env.PI_SUBAGENT_TEST_TRUST_ENTRIES
       ? JSON.parse(process.env.PI_SUBAGENT_TEST_TRUST_ENTRIES)
       : [];

     export function isProjectAgentsDirTrusted() { return TRUSTED; }
     export function getTrustSource() {
       return process.env.PI_SUBAGENT_TEST_TRUST_SOURCE || (TRUSTED ? "user settings" : null);
     }
     export function trustProjectAgentsDir() {}
     export function trustProjectAgentsDirForSession() {}
     export function revokeProjectAgentsDir() { return REVOKED; }
     export function listTrustedProjectAgentDirs() { return TRUST_ENTRIES; }
`,
  );
  fs.writeFileSync(
    path.join(tmpDir, "render.js"),
    `export function renderCall(_args, _theme, taskDisplays = []) {
      return { text: taskDisplays.map((task) => task.agent + "|" + task.modelDisplay.status + "|" + (task.modelDisplay.text ?? "(resolving model…)")).join("\\n") };
    }
    export function renderResult() { return []; }\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, "runner-events.js"),
    `export function getResultSummaryText(result) {
      return result?.stderr || result?.errorMessage || "(no output)";
    }\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, "runner.js"),
    `export async function runAgent(opts) {
      const selectedAgent = opts.agentConfig || opts.agents.find((agent) => agent.name === opts.agentName);
      if (!selectedAgent) {
        return {
          agent: opts.agentName,
          agentSource: "unknown",
          task: opts.task,
          exitCode: 1,
          messages: [],
          stderr: "unknown agent",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
          stopReason: "error",
          errorMessage: "unknown agent",
        };
      }

      return {
        agent: selectedAgent.name,
        agentSource: selectedAgent.source,
        task: opts.task,
        exitCode: 0,
        messages: [],
        stderr: "inline success " + selectedAgent.name + " " + selectedAgent.source + (selectedAgent.systemPrompt ? " " + selectedAgent.systemPrompt : "") + (opts.taskCwd ? " " + opts.taskCwd : ""),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
      };
    }
    export async function mapConcurrent(items, _concurrency, fn) {
      return Promise.all(items.map(fn));
    }\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, "types.js"),
    `export const DEFAULT_DELEGATION_MODE = "spawn";
     export function emptyUsage() {
       return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 };
     }
     export function createModelDisplayState(model) {
       const trimmed = typeof model === "string" ? model.trim() : "";
       return trimmed ? { text: trimmed, status: "configured" } : { status: "resolving" };
     }
     export function isResultError() { return false; }
     export function isResultSuccess() { return true; }\n`,
  );

  const source = fs
    .readFileSync(sourcePath, "utf-8")
    .replace(
      'from "@mariozechner/pi-coding-agent"',
      'from "./pi-coding-agent-stub.mjs"',
    )
    .replace('from "typebox"', 'from "./typebox-stub.mjs"');

  fs.writeFileSync(modulePath, source);

  return {
    moduleUrl: pathToFileURL(modulePath).href,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function runSubagentTool(moduleUrl, params, env = {}) {
  const script = `
    import extension from ${JSON.stringify(moduleUrl)};

    let tool;
    const pi = {
      registerFlag() {},
      on() {},
      registerTool(def) { tool = def; },
      registerCommand() {},
      getFlag() { return undefined; },
    };

    extension(pi);

    const result = await tool.execute(
      "tool-call-1",
      ${JSON.stringify(params)},
      undefined,
      undefined,
      {
        cwd: process.cwd(),
        hasUI: false,
        sessionManager: {
          getHeader() { return { version: 1 }; },
          getBranch() { return []; },
        },
      },
    );

    process.stdout.write(JSON.stringify(result));
  `;

  return JSON.parse(
    execFileSync(
      "node",
      ["--experimental-strip-types", "--input-type=module", "-e", script],
      { encoding: "utf8", env: { ...process.env, ...env } },
    ),
  );
}

function runSubagentToolWithUI(moduleUrl, params, uiSource, env = {}) {
  const script = `
    import extension from ${JSON.stringify(moduleUrl)};

    let tool;
    const pi = {
      registerFlag() {},
      on() {},
      registerTool(def) { tool = def; },
      registerCommand() {},
      getFlag() { return undefined; },
    };

    extension(pi);

    const ui = ${uiSource};
    const result = await tool.execute(
      "tool-call-1",
      ${JSON.stringify(params)},
      undefined,
      undefined,
      {
        cwd: process.cwd(),
        hasUI: true,
        ui,
        sessionManager: {
          getHeader() { return { version: 1 }; },
          getBranch() { return []; },
        },
      },
    );

    process.stdout.write(JSON.stringify(result));
  `;

  return JSON.parse(
    execFileSync(
      "node",
      ["--experimental-strip-types", "--input-type=module", "-e", script],
      { encoding: "utf8", env: { ...process.env, ...env } },
    ),
  );
}

function runSubagentCommand(moduleUrl, args, options = {}) {
  const {
    hasUI = true,
    confirmResult = true,
    selectResult = "Permanently (user settings)",
    env = {},
  } = options;
  const script = `
    import extension from ${JSON.stringify(moduleUrl)};

    let command;
    const pi = {
      registerFlag() {},
      on() {},
      registerTool() {},
      registerCommand(name, def) { command = { name, def }; },
      getFlag() { return undefined; },
    };

    extension(pi);

    const notifications = [];
    const ctx = {
      cwd: "/tmp",
      hasUI: ${JSON.stringify(hasUI)},
      ui: {
        confirm: async () => ${JSON.stringify(confirmResult)},
        select: async () => ${JSON.stringify(selectResult)},
        notify: (message, type) => notifications.push({ message, type }),
      },
    };

    await command.def.handler(${JSON.stringify(args)}, ctx);
    process.stdout.write(JSON.stringify({ name: command.name, notifications }));
  `;

  return JSON.parse(
    execFileSync(
      "node",
      ["--experimental-strip-types", "--input-type=module", "-e", script],
      { encoding: "utf8", env: { ...process.env, ...env } },
    ),
  );
}

function renderRegisteredToolCall(moduleUrl, args) {
  const script = `
    import extension from ${JSON.stringify(moduleUrl)};

    let tool;
    const pi = {
      registerFlag() {},
      on() {},
      registerTool(def) { tool = def; },
      registerCommand() {},
      getFlag() { return undefined; },
    };

    extension(pi);

    const theme = {
      fg(_color, text) { return text; },
      bold(text) { return text; },
    };

    const rendered = tool.renderCall(${JSON.stringify(args)}, theme);
    process.stdout.write(JSON.stringify(rendered.text));
  `;

  return JSON.parse(
    execFileSync(
      "node",
      ["--experimental-strip-types", "--input-type=module", "-e", script],
      { encoding: "utf8" },
    ),
  );
}

function inspectSubagentTool(moduleUrl) {
  const script = `
    import extension from ${JSON.stringify(moduleUrl)};

    let tool;
    const pi = {
      registerFlag() {},
      on() {},
      registerTool(def) { tool = def; },
      registerCommand() {},
      getFlag() { return undefined; },
    };

    extension(pi);
    process.stdout.write(JSON.stringify({
      description: tool.description,
      tasksDescription: tool.parameters.shape.tasks.description,
    }));
  `;

  return JSON.parse(
    execFileSync(
      "node",
      ["--experimental-strip-types", "--input-type=module", "-e", script],
      { encoding: "utf8" },
    ),
  );
}

function createTestableRenderModule() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-render-"));
  const modulePath = path.join(tmpDir, "render.testable.ts");
  const sourcePath = path.join(process.cwd(), "render.ts");

  fs.writeFileSync(
    path.join(tmpDir, "pi-coding-agent-stub.mjs"),
    "export function getMarkdownTheme() { return {}; }\n",
  );
  fs.writeFileSync(
    path.join(tmpDir, "pi-tui-stub.mjs"),
    `export class Container { addChild() {} }
     export class Markdown { constructor(text) { this.text = text; } }
     export class Spacer { constructor(size) { this.size = size; } }
     export class Text { constructor(text) { this.text = text; } }\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, "runner-events.js"),
    "export function getResultSummaryText() { return \"(no output)\"; }\n",
  );
  fs.writeFileSync(
    path.join(tmpDir, "types.js"),
    `export const DEFAULT_DELEGATION_MODE = "spawn";
     export function aggregateUsage() { return {}; }
     export function getDisplayItems() { return []; }
     export function getFinalOutput() { return ""; }
     export function isResultError() { return false; }
     export function isResultSuccess() { return true; }\n`,
  );

  const source = fs
    .readFileSync(sourcePath, "utf-8")
    .replace(
      'from "@mariozechner/pi-coding-agent"',
      'from "./pi-coding-agent-stub.mjs"',
    )
    .replace('from "@mariozechner/pi-tui"', 'from "./pi-tui-stub.mjs"');

  fs.writeFileSync(modulePath, source);

  return {
    moduleUrl: pathToFileURL(modulePath).href,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function renderCallPreview(moduleUrl, args) {
  const script = `
    import { renderCall } from ${JSON.stringify(moduleUrl)};

    const theme = {
      fg(_color, text) { return text; },
      bold(text) { return text; },
    };

    const rendered = renderCall(${JSON.stringify(args)}, theme);
    process.stdout.write(JSON.stringify(rendered.text));
  `;

  return JSON.parse(
    execFileSync(
      "node",
      ["--experimental-strip-types", "--input-type=module", "-e", script],
      { encoding: "utf8" },
    ),
  );
}

test("invalid invocation shape returns isError true", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, { agent: "writer" });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Invalid parameters/);
  } finally {
    cleanup();
  }
});

test("too many parallel tasks returns isError true", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      tasks: Array.from({ length: 9 }, () => ({ agent: "writer", task: "x" })),
    });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Too many parallel tasks/);
  } finally {
    cleanup();
  }
});

test("single-mode inline agent definition is accepted", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      agentDefinition: {
        name: "reviewer",
        description: "Reviews code",
      },
      task: "Review commits A..B",
    });

    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].text, "inline success reviewer inline");
  } finally {
    cleanup();
  }
});

test("single-mode agent and agentDefinition together are rejected", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      agent: "writer",
      agentDefinition: {
        name: "reviewer",
        description: "Reviews code",
      },
      task: "Review commits A..B",
    });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /agentDefinition|Invalid parameters/);
  } finally {
    cleanup();
  }
});

test("single-mode inline agent definition without systemPrompt is accepted", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      agentDefinition: {
        name: "reviewer",
        description: "Reviews code",
        tools: ["read", "bash"],
      },
      task: "Review commits A..B",
    });

    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].text, "inline success reviewer inline");
  } finally {
    cleanup();
  }
});

test("single-mode invalid inline agent definition returns isError true", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      agentDefinition: {
        name: "   ",
        description: "Reviews code",
      },
      task: "Review commits A..B",
    });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /agentDefinition\.name|Invalid agentDefinition/);
  } finally {
    cleanup();
  }
});

test("parallel inline agent definition is accepted", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      tasks: [
        {
          agentDefinition: {
            name: "reviewer",
            description: "Reviews code",
          },
          task: "Review commits A..B",
        },
      ],
    });

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /inline success reviewer inline/);
  } finally {
    cleanup();
  }
});

test("parallel mixed named and inline agents are accepted", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      tasks: [
        {
          agent: "writer",
          task: "Draft notes",
        },
        {
          agentDefinition: {
            name: "reviewer",
            description: "Reviews code",
          },
          task: "Review commits A..B",
        },
      ],
    });

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /inline success writer user/);
    assert.match(result.content[0].text, /inline success reviewer inline/);
  } finally {
    cleanup();
  }
});

test("parallel named and inline tasks with the same name keep their own configs", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      confirmProjectAgents: false,
      tasks: [
        {
          agent: "reviewer",
          task: "Review the named agent path",
        },
        {
          agentDefinition: {
            name: "reviewer",
            description: "Reviews code",
            systemPrompt: "INLINE_REVIEW_PROMPT",
          },
          task: "Review the inline agent path",
        },
      ],
    });

    assert.equal(result.isError, undefined);
    assert.match(
      result.content[0].text,
      /\[reviewer\] completed: inline success reviewer project You are project reviewer\./,
    );
    assert.match(
      result.content[0].text,
      /\[reviewer\] completed: inline success reviewer inline INLINE_REVIEW_PROMPT/,
    );
  } finally {
    cleanup();
  }
});

test("parallel inline tasks with the same public name keep their own configs", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      tasks: [
        {
          agentDefinition: {
            name: "reviewer",
            description: "Reviews code",
            systemPrompt: "INLINE_REVIEW_PROMPT_A",
          },
          task: "Review alpha",
        },
        {
          agentDefinition: {
            name: "reviewer",
            description: "Reviews code",
            systemPrompt: "INLINE_REVIEW_PROMPT_B",
          },
          task: "Review beta",
        },
      ],
    });

    assert.equal(result.isError, undefined);
    assert.match(
      result.content[0].text,
      /\[reviewer\] completed: inline success reviewer inline INLINE_REVIEW_PROMPT_A/,
    );
    assert.match(
      result.content[0].text,
      /\[reviewer\] completed: inline success reviewer inline INLINE_REVIEW_PROMPT_B/,
    );
  } finally {
    cleanup();
  }
});

test("parallel task item with both agent and agentDefinition is rejected", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      tasks: [
        {
          agent: "writer",
          agentDefinition: {
            name: "reviewer",
            description: "Reviews code",
          },
          task: "Review commits A..B",
        },
      ],
    });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /task\[0\]|agentDefinition|Invalid parameters/);
  } finally {
    cleanup();
  }
});

test("parallel task item with neither agent nor agentDefinition is rejected", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      tasks: [
        {
          task: "Review commits A..B",
        },
      ],
    });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /task\[0\]|Invalid parameters/);
  } finally {
    cleanup();
  }
});

test("parallel inline task item keeps per-task cwd", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      tasks: [
        {
          agentDefinition: {
            name: "reviewer",
            description: "Reviews code",
          },
          task: "Review commits A..B",
          cwd: "/tmp/review",
        },
      ],
    });

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /\/tmp\/review/);
  } finally {
    cleanup();
  }
});

test("inline single-mode agent is not blocked by project-agent confirmation when names collide", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      agentDefinition: {
        name: "reviewer",
        description: "Reviews code",
      },
      task: "Review commits A..B",
    });

    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].text, "inline success reviewer inline");
  } finally {
    cleanup();
  }
});

test("same-name discovered agents do not override inline definitions", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      tasks: [
        {
          agentDefinition: {
            name: "reviewer",
            description: "Reviews code",
          },
          task: "Review commits A..B",
          confirmProjectAgents: false,
        },
      ],
      confirmProjectAgents: false,
    });

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /inline success reviewer inline/);
    assert.doesNotMatch(result.content[0].text, /inline success reviewer project/);
  } finally {
    cleanup();
  }
});

test("cycle prevention applies to inline agent names", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = JSON.parse(
      execFileSync(
        "node",
        [
          "--experimental-strip-types",
          "--input-type=module",
          "-e",
          `
            import extension from ${JSON.stringify(moduleUrl)};

            let tool;
            const pi = {
              registerFlag() {},
              on() {},
              registerTool(def) { tool = def; },
              registerCommand() {},
              getFlag() { return undefined; },
            };

            extension(pi);

            const result = await tool.execute(
              "tool-call-1",
              {
                agentDefinition: {
                  name: "reviewer",
                  description: "Reviews code",
                },
                task: "Review commits A..B",
              },
              undefined,
              undefined,
              {
                cwd: process.cwd(),
                hasUI: false,
                sessionManager: {
                  getHeader() { return { version: 1 }; },
                  getBranch() { return []; },
                },
              },
            );

            process.stdout.write(JSON.stringify(result));
          `,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PI_SUBAGENT_STACK: JSON.stringify(["reviewer"]),
            PI_SUBAGENT_PREVENT_CYCLES: "1",
          },
        },
      ),
    );

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /cycle detected|delegation cycle/);
  } finally {
    cleanup();
  }
});

test("top-level tasks remain exclusive with top-level agentDefinition", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      agentDefinition: {
        name: "reviewer",
        description: "Reviews code",
      },
      tasks: [
        {
          agent: "writer",
          task: "Draft notes",
        },
      ],
    });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /exactly one invocation shape|agentDefinition/);
  } finally {
    cleanup();
  }
});

test("single-mode details keep configured model metadata for named agents", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      agent: "writer",
      task: "Draft release notes",
    });

    assert.deepEqual(result.details.tasks, [{
      agent: "writer",
      agentSource: "user",
      task: "Draft release notes",
      modelDisplay: {
        text: "openai/gpt-5.3-codex",
        status: "configured",
      },
    }]);
  } finally {
    cleanup();
  }
});

test("parallel details keep resolving metadata for model-less inline agents", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      tasks: [{
        agentDefinition: {
          name: "reviewer",
          description: "Reviews code",
        },
        task: "Review this diff",
      }],
    });

    assert.equal(result.details.tasks[0].modelDisplay.status, "resolving");
    assert.equal(result.details.tasks[0].modelDisplay.text, undefined);
  } finally {
    cleanup();
  }
});

test("registered tool renderCall receives resolved model metadata", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const preview = renderRegisteredToolCall(moduleUrl, {
      agent: "writer",
      task: "Draft release notes",
    });

    assert.match(preview, /writer\|configured\|openai\/gpt-5.3-codex/);
  } finally {
    cleanup();
  }
});

test("registered tool renderCall degrades gracefully for malformed single inline agentDefinition", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const preview = renderRegisteredToolCall(moduleUrl, {
      agentDefinition: {
        name: "   ",
        description: "Reviews code",
      },
      task: "Review this diff",
    });

    assert.match(preview, /\.\.\.\|resolving/);
  } finally {
    cleanup();
  }
});

test("registered tool renderCall degrades gracefully for malformed parallel task items", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const preview = renderRegisteredToolCall(moduleUrl, {
      tasks: [null],
    });

    assert.match(preview, /\.\.\.\|resolving/);
  } finally {
    cleanup();
  }
});

test("parallel task schema mentions agentDefinition", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const tool = inspectSubagentTool(moduleUrl);

    assert.match(tool.tasksDescription, /agentDefinition/);
    assert.match(tool.description, /Example parallel: .*agentDefinition/);
  } finally {
    cleanup();
  }
});

test("renderCall previews inline agentDefinition names", () => {
  const { moduleUrl, cleanup } = createTestableRenderModule();

  try {
    const singlePreview = renderCallPreview(moduleUrl, {
      agentDefinition: {
        name: "reviewer",
        description: "Reviews code",
      },
      task: "Review this diff",
    });
    const parallelPreview = renderCallPreview(moduleUrl, {
      tasks: [
        {
          agentDefinition: {
            name: "reviewer",
            description: "Reviews code",
          },
          task: "Review this diff",
        },
      ],
    });

    assert.match(singlePreview, /subagent reviewer \[spawn\]/);
    assert.match(parallelPreview, /\n  reviewer Review this diff/);
    assert.doesNotMatch(singlePreview, /subagent \.\.\. \[spawn\]/);
    assert.doesNotMatch(parallelPreview, /undefined/);
  } finally {
    cleanup();
  }
});

test("named project agents are blocked in non-UI mode when not trusted", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      agent: "reviewer",
      task: "Review this diff",
    });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /project-local agent confirmation is required in non-UI mode/);
  } finally {
    cleanup();
  }
});

test("named project agents run in non-UI mode when the repo is trusted", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(
      moduleUrl,
      {
        agent: "reviewer",
        task: "Review this diff",
      },
      { PI_SUBAGENT_TEST_TRUSTED: "1" },
    );

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /inline success reviewer project/);
  } finally {
    cleanup();
  }
});

test("trusted project agents skip the confirmation dialog in UI mode", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentToolWithUI(
      moduleUrl,
      {
        agent: "reviewer",
        task: "Review this diff",
      },
      `{ confirm() { throw new Error("confirm should not be called for a trusted repo"); } }`,
      { PI_SUBAGENT_TEST_TRUSTED: "1" },
    );

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /inline success reviewer project/);
  } finally {
    cleanup();
  }
});

test("untrusted project agents are canceled when the user declines in UI mode", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentToolWithUI(
      moduleUrl,
      {
        agent: "reviewer",
        task: "Review this diff",
      },
      `{ confirm: async () => false }`,
    );

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /Canceled: project-local agents not approved/);
  } finally {
    cleanup();
  }
});

test("untrusted project agents run when the user approves in UI mode", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentToolWithUI(
      moduleUrl,
      {
        agent: "reviewer",
        task: "Review this diff",
      },
      `{ confirm: async () => true }`,
    );

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /inline success reviewer project/);
  } finally {
    cleanup();
  }
});

test("confirmProjectAgents false suppresses the prompt even for untrusted repos", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentTool(moduleUrl, {
      agent: "reviewer",
      task: "Review this diff",
      confirmProjectAgents: false,
    });

    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /inline success reviewer project/);
  } finally {
    cleanup();
  }
});

test("/subagent registers a trust command", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "");

    assert.equal(result.name, "subagent");
    assert.match(result.notifications[0].message, /Usage:/);
    assert.match(result.notifications[0].message, /\/subagent trust/);
  } finally {
    cleanup();
  }
});

test("/subagent trust persists trust after user approval", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust", {
      confirmResult: true,
      selectResult: "Permanently (user settings)",
    });

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Trusted project-local agents: \/tmp\/.pi\/agents/);
    assert.match(joined, /Trust stored in user settings/);
  } finally {
    cleanup();
  }
});

test("/subagent trust session trusts without writing to disk", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust session", {
      confirmResult: true,
    });

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Trusted project-local agents for this session only: \/tmp\/.pi\/agents/);
  } finally {
    cleanup();
  }
});

test("/subagent trust canceled by the user", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust", {
      confirmResult: false,
    });

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Trust canceled/);
  } finally {
    cleanup();
  }
});

test("/subagent trust requires interactive mode without UI", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust", { hasUI: false });

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /requires interactive mode/);
  } finally {
    cleanup();
  }
});

test("/subagent trust status reports untrusted repos", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust status");

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Project-local subagents: not trusted/);
    assert.match(joined, /Agents dir: \/tmp\/.pi\/agents/);
  } finally {
    cleanup();
  }
});

test("/subagent trust status reports trusted repos", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust status", {
      env: { PI_SUBAGENT_TEST_TRUSTED: "1" },
    });

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Project-local subagents: trusted/);
    assert.match(joined, /Trust source: user settings/);
  } finally {
    cleanup();
  }
});

test("/subagent trust status reports session trust", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust status", {
      env: { PI_SUBAGENT_TEST_TRUSTED: "1", PI_SUBAGENT_TEST_TRUST_SOURCE: "session" },
    });

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Project-local subagents: trusted/);
    assert.match(joined, /Trust source: session/);
  } finally {
    cleanup();
  }
});

test("/subagent trust revoke removes trust", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust revoke", {
      env: { PI_SUBAGENT_TEST_REVOKED: "1" },
    });

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Revoked trust for project-local agents: \/tmp\/.pi\/agents/);
  } finally {
    cleanup();
  }
});

test("/subagent trust revoke reports repos that were not trusted", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust revoke");

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Project-local agents were not trusted/);
  } finally {
    cleanup();
  }
});

test("/subagent trust list shows trusted locations", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust list", {
      env: {
        PI_SUBAGENT_TEST_TRUST_ENTRIES: JSON.stringify([
          {
            agentsDir: "/tmp/.pi/agents",
            projectRoot: "/tmp",
            trustedAt: "2026-05-22T12:34:56.000Z",
          },
        ]),
      },
    });

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Trusted project-agent locations \(1\)/);
    assert.match(joined, /\/tmp\/.pi\/agents/);
  } finally {
    cleanup();
  }
});

test("/subagent trust list reports no trusted locations", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "trust list");

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /No trusted project-agent locations/);
  } finally {
    cleanup();
  }
});

test("/subagent with unknown subcommand shows usage", () => {
  const { moduleUrl, cleanup } = createTestableIndexModule();

  try {
    const result = runSubagentCommand(moduleUrl, "bogus");

    const joined = result.notifications.map((n) => n.message).join("\n");
    assert.match(joined, /Usage:/);
  } finally {
    cleanup();
  }
});
