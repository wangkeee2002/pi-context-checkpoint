import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { ancestralCheckpointExtension } from "../../src/core/checkpoints/extension.ts";
import type { CheckpointIndex } from "../../src/core/checkpoints/types.ts";
import { createHarness, getMessageText, type Harness } from "./harness.ts";

describe("turn and local checkpoint lifetimes", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("automatically captures completed turns and exposes only the active lifetime", async () => {
		const harness = await createHarness({ extensionFactories: [ancestralCheckpointExtension] });
		harnesses.push(harness);
		execFileSync("git", ["init", "-q"], { cwd: harness.tempDir });
		writeFileSync(`${harness.tempDir}/initial.txt`, "initial\n");
		execFileSync("git", ["add", "initial.txt"], { cwd: harness.tempDir });
		execFileSync(
			"git",
			["-c", "user.name=checkpoint-test", "-c", "user.email=test@example.com", "commit", "-qm", "initial"],
			{ cwd: harness.tempDir },
		);
		await harness.session.bindExtensions({});
		harness.setResponses([
			fauxAssistantMessage("first complete"),
			fauxAssistantMessage([fauxToolCall("list_checkpoints", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("second complete"),
			fauxAssistantMessage([fauxToolCall("create_checkpoint", { note: "analysis complete" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("list_checkpoints", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("third complete"),
		]);

		await harness.session.prompt("first request");
		await harness.session.prompt("second request");
		await harness.session.prompt("third request");

		const listResultTexts = harness.session.messages.flatMap((message) =>
			message.role === "toolResult" && message.toolName === "list_checkpoints" ? [getMessageText(message)] : [],
		);
		expect(listResultTexts).toHaveLength(2);
		expect(listResultTexts[0]).toContain('"mode": "turn"');
		expect(listResultTexts[1]).toContain('"mode": "local"');
		expect(listResultTexts[1]).toContain("analysis complete");

		const indexPath = execFileSync(
			"git",
			[
				"rev-parse",
				"--path-format=absolute",
				"--git-path",
				`pi-checkpoints/${harness.sessionManager.getSessionId()}/index.json`,
			],
			{ cwd: harness.tempDir, encoding: "utf8" },
		).trim();
		const index = JSON.parse(readFileSync(indexPath, "utf8")) as CheckpointIndex;
		expect(index.checkpoints.filter((record) => record.kind === "turn")).toHaveLength(3);
	});
});
