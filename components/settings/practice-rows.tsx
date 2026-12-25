"use client";

import type {
	PracticeCoachingLevel,
	PracticeDepth,
	PracticePresentation,
	PracticeSettings,
} from "@/src/core";
import { SettingsGroup, SettingsRow, ThinSelect, Toggle, type SettingsCommitResult } from "./controls.tsx";

const COACHING_HINTS: Record<PracticeCoachingLevel, string> = {
	socratic: "Strict tiny hints on misses, never auto-ends the problem",
	balanced: "Escalates hints across tries; offers exit after 2–3 misses",
	direct: "Reveals the full solution after a single miss",
};

const DEPTH_HINTS: Record<PracticeDepth, string> = {
	recall: "Short checks and crisp discrimination prompts",
	adaptive: "Starts with warm-up, then interleaves and retests",
	deep: "Multi-step derivations, proofs, and composition",
};

const STYLE_HINTS: Record<PracticePresentation, string> = {
	auto: "Varies between formal theory and applied scenarios",
	theory: "Formal, conceptual, and definition-focused prompts",
	applied: "Concrete real-world scenarios and debugging",
};

export function PracticeSettingsRows({
	practice,
	onPracticeChange,
}: {
	practice?: PracticeSettings;
	onPracticeChange: (next: PracticeSettings) => SettingsCommitResult;
}) {
	const coaching: PracticeCoachingLevel = practice?.defaultCoaching ?? "balanced";
	const depth: PracticeDepth = practice?.defaultDepth ?? "adaptive";
	const presentation: PracticePresentation = practice?.defaultPresentation ?? "auto";
	const verify = practice?.defaultVerifySolutions ?? false;

	return (
		<SettingsGroup label="Practice" card testid="group-practice">
			<SettingsRow
				label="Default coaching mode"
				hint={COACHING_HINTS[coaching]}
				testid="row-practice-coaching"
			>
				<ThinSelect
					value={coaching}
					ariaLabel="Default Practice coaching mode"
					testid="select-practice-coaching"
					onChange={(next) => {
						if (next === "socratic" || next === "balanced" || next === "direct") {
							void onPracticeChange({ ...practice, defaultCoaching: next });
						}
					}}
				>
					<option value="socratic">Socratic</option>
					<option value="balanced">Balanced</option>
					<option value="direct">Direct</option>
				</ThinSelect>
			</SettingsRow>
			<SettingsRow
				label="Default difficulty & depth"
				hint={DEPTH_HINTS[depth]}
				testid="row-practice-depth"
			>
				<ThinSelect
					value={depth}
					ariaLabel="Default Practice depth"
					testid="select-practice-depth"
					onChange={(next) => {
						if (next === "recall" || next === "adaptive" || next === "deep") {
							void onPracticeChange({ ...practice, defaultDepth: next });
						}
					}}
				>
					<option value="recall">Quick recall</option>
					<option value="adaptive">Adaptive</option>
					<option value="deep">Deep multi-step</option>
				</ThinSelect>
			</SettingsRow>
			<SettingsRow
				label="Default style"
				hint={STYLE_HINTS[presentation]}
				testid="row-practice-style"
			>
				<ThinSelect
					value={presentation}
					ariaLabel="Default Practice presentation style"
					testid="select-practice-style"
					onChange={(next) => {
						if (next === "auto" || next === "theory" || next === "applied") {
							void onPracticeChange({ ...practice, defaultPresentation: next });
						}
					}}
				>
					<option value="auto">Auto</option>
					<option value="theory">Theory</option>
					<option value="applied">Applied</option>
				</ThinSelect>
			</SettingsRow>
			<SettingsRow
				label="Verify solutions by default"
				hint="Sanity-check posed problems with your Cheap model before displaying them"
				testid="row-practice-verify"
			>
				<Toggle
					checked={verify}
					label="Verify Practice solutions by default"
					onChange={(next) => void onPracticeChange({ ...practice, defaultVerifySolutions: next })}
				/>
			</SettingsRow>
		</SettingsGroup>
	);
}
