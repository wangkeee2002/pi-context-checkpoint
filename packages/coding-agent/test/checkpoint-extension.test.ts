import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { ancestralCheckpointExtension } from "../src/core/checkpoints/extension.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	for (const directory of temporaryDirectories.splice(0)) await rm(directory, { recursive: true, force: true });
});

describe("ancestral checkpoint extension", () => {
	it("registers and enables all three tools", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "pi-checkpoint-extension-"));
		temporaryDirectories.push(cwd);
		const agentDir = join(cwd, "agent");
		await mkdir(agentDir, { recursive: true });
		const settingsManager = SettingsManager.create(cwd, agentDir);
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			extensionFactories: [ancestralCheckpointExtension],
		});
		await resourceLoader.reload();

		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model: getModel("anthropic", "claude-sonnet-4-5")!,
			settingsManager,
			sessionManager: SessionManager.inMemory(cwd),
			resourceLoader,
		});
		await session.bindExtensions({});

		const checkpointTools = session
			.getActiveToolNames()
			.filter((name) => ["create_checkpoint", "list_checkpoints", "restore_checkpoint"].includes(name));
		expect(checkpointTools).toEqual(["create_checkpoint", "list_checkpoints", "restore_checkpoint"]);
		const checkpointSkill = resourceLoader.getSkills().skills.find((skill) => skill.name === "checkpoint-workflow");
		expect(checkpointSkill?.description).toContain("At the start of every real user request");
		expect(resourceLoader.getSkills().diagnostics).toEqual([]);
		session.dispose();
	});
});
