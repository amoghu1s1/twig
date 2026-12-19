import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";

const scratch = mkdtempSync(join(tmpdir(), "twig-agy-regressions-"));
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
after(() => rmSync(scratch, { recursive: true, force: true }));

const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { runSubagent } = await import("../src/agent/subagents/pi-run.ts");
const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { closeLiveAcpSession } = await import("../src/agent/antigravity/acp-agent.ts");
const { isPluginProblemPoseAcknowledgment } = await import("../src/agent/plugin-problem-tools.ts");
const { preparePluginProblemType } = await import("../src/core/plugin-problems.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { chatStore } = await import("../src/store/chats.ts");

const engine = {
	model: modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" }),
	level: "off" as const,
	streamFn: () => { throw new Error("Native ACP must not invoke Pi streamFn"); },
};
setAntigravityModels([engine.model]);

const fixtureScript = (promptProgram: string) => `
const rl = require('node:readline').createInterface({ input: process.stdin });
let server;
const sessionId = 'twig-regression-session';
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
async function tool(name, args, id) {
  const response = await fetch(server.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: server.headers[0].value },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
  });
  return (await response.json()).result;
}
rl.on('line', async line => {
  const request = JSON.parse(line);
  if (request.method === 'initialize') {
    reply(request.id, {
      protocolVersion: 1,
      agentInfo: { name: 'Antigravity ACP Server', version: '1.5.28' },
      agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } },
    });
  } else if (request.method === 'session/new' || request.method === 'session/resume') {
    server = request.params.mcpServers[0];
    if (server) {
      await fetch(server.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: server.headers[0].value },
        body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list', params: {} }),
      });
    }
    reply(request.id, {
      sessionId,
      configOptions: [{ id: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini Neon' }] }],
    });
  } else if (request.method === 'session/close') {
    reply(request.id, {});
  } else if (request.method === 'session/prompt') {
    ${promptProgram}
  }
});`;

const runFixture = (program: string): RunAcpBinary => (_args, options) =>
	spawn(process.execPath, ["-e", fixtureScript(program)], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });

test("Twig plugin-problem-tools pose ends the ACP turn and revokes further MCP tool admission", { timeout: 15_000 }, async () => {
	const chat = chatStore.createChat("Plugin practice pose", "practice");
	const controller = new AbortController();
	const definition = preparePluginProblemType({
		id: "code-exercise",
		label: "Code Exercise",
		contractVersion: 1,
		tool: {
			toolName: "plugin_code_problem",
			description: "Pose a structured code exercise.",
		},
		problemSchema: Type.Object({ starter: Type.String() }, { additionalProperties: false }),
		submissionSchema: Type.Object({ code: Type.String() }, { additionalProperties: false }),
	});

	let ordinaryCalls = 0;
	const ordinaryTool: AgentTool<any, any> = {
		name: "ordinary_practice_tool",
		label: "Ordinary Practice Tool",
		description: "Should not run after a successful plugin problem pose.",
		parameters: Type.Object({}, { additionalProperties: false }),
		execute: async () => {
			ordinaryCalls++;
			return { content: [{ type: "text", text: "ordinary ok" }], details: null };
		},
	};

	const runAcp = runFixture(`
		const pose = await tool('plugin_code_problem', {
			statement: 'Implement reverse(xs).',
			mode: 'composition',
			modelSolution: 'return xs.slice().reverse();',
			payload: { starter: 'function reverse(xs) {}' },
		}, 1);
		if (pose?.isError) return reply(request.id, { stopReason: 'refusal' });
		await tool('ordinary_practice_tool', {}, 2);
		reply(request.id, { stopReason: 'cancelled', usage: { inputTokens: 18, outputTokens: 6, totalTokens: 24 } });
	`);

	const usages: Usage[] = [];
	const agent = createPracticeAgent(
		{
			chatId: chat.id,
			chatStore,
			graphNodes: () => [],
		},
		{
			chatId: chat.id,
			engine,
			messages: [newUserMessage("Give me a coding exercise.")],
			pluginContributions: () => ({
				instructions: [],
				tools: [ordinaryTool],
				questionTypes: [],
				problemTypes: [{
					pluginId: "twig-coding",
					definition,
					signal: controller.signal,
					requireActive: () => {},
				}],
			}),
			onUsage: (u) => usages.push(u),
			runAcp,
		},
	);

	try {
		await agent.continue();
		assert.equal(ordinaryCalls, 0, "MCP admission must close immediately after a plugin problem pose");
		const toolResults = agent.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(toolResults.length, 1);
		assert.equal(isPluginProblemPoseAcknowledgment(toolResults[0]), true);
		assert.equal(usages.length, 1);
		assert.equal(usages[0]!.input, 18);
		assert.equal(usages[0]!.output, 6);
	} finally {
		await closeLiveAcpSession(chat.id);
	}
});

test("Twig pi-run subagents route through Antigravity ACP and loopback MCP without calling Pi streamFn", { timeout: 15_000 }, async () => {
	let verifierCalls = 0;
	const submitVerdict: AgentTool<any, any> = {
		name: "submit_verdict",
		label: "Submit Verdict",
		description: "Submit the verification verdict.",
		parameters: Type.Object({ ok: Type.Boolean(), note: Type.String() }, { additionalProperties: false }),
		execute: async (_id, args: { ok: boolean; note: string }) => {
			verifierCalls++;
			return { content: [{ type: "text", text: JSON.stringify(args) }], details: args };
		},
	};

	const runAcp = runFixture(`
		const res = await tool('submit_verdict', { ok: true, note: 'verified' }, 1);
		if (res?.isError) return reply(request.id, { stopReason: 'refusal' });
		send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Verification passed.' } } } });
		reply(request.id, { stopReason: 'end_turn', usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 } });
	`);

	const usages: Usage[] = [];
	const result = await runSubagent([submitVerdict], {
		engine,
		systemPrompt: "You verify practice solutions.",
		prompt: "Verify this solution.",
		maxTurns: 4,
		bypassWorkerRequestAdmission: true,
		onUsage: (u) => usages.push(u),
		runAcp,
	});

	assert.equal(verifierCalls, 1);
	assert.equal(result.text.trim(), "Verification passed.");
	assert.equal(usages.length, 1);
	assert.equal(usages[0]!.input, 40);
	assert.equal(usages[0]!.output, 10);
});
