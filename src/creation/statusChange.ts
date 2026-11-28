/** The read-write half of a status change: prompt, then history. */
import { Notice, TFile, type App } from 'obsidian';
import { collectJournalDates } from '../journal/collect';
import type { JournalDates } from '../journal/dates';
import type { QuestlineConfig } from '../settings/types';
import { askCompletedDates } from './completedDatesModal';
import { isoFromStored, todayIso } from './dates';
import { editFrontmatter, setFrontmatterKey } from './frontmatter';
import {
	applyLifecycleDates,
	parkedKind,
	sameStatus,
	type LifecycleDateOverrides,
} from './lifecycle';
import { askParkedReason } from './parkedReasonModal';
import {
	appendToListLog,
	appendToNoteLog,
	formatStatusLogLine,
	statusLogFileContent,
	statusLogPathFor,
} from './statusLog';

export interface ParkedDecision {
	/** False when the user cancelled the prompt. */
	proceed: boolean;
	/** A string updates or clears the reason; null leaves it alone. */
	reason: string | null;
}

/**
 * Decide whether a move needs a reason. Only a real move into a parked status
 * prompts; a no-op status save leaves the existing reason alone.
 */
export async function decideParkedReason(
	app: App,
	projectName: string,
	config: QuestlineConfig,
	previousStatus: string | null,
	nextStatus: string,
): Promise<ParkedDecision> {
	if (!config.lifecycleDates || !config.promptParkedReason) {
		return { proceed: true, reason: null };
	}

	if (sameStatus(previousStatus, nextStatus)) {
		return { proceed: true, reason: null };
	}

	const kind = parkedKind(nextStatus, config);
	if (!kind) return { proceed: true, reason: null };

	const reason = await askParkedReason(app, projectName, kind);

	return reason === null
		? { proceed: false, reason: null }
		: { proceed: true, reason };
}

/**
 * Ask for the started and completed dates when a project enters the completed
 * status. Returns null when the user cancels, and an empty object when no
 * prompt is needed.
 */
export async function decideCompletedDates(
	app: App,
	projectName: string,
	config: QuestlineConfig,
	previousStatus: string | null,
	nextStatus: string,
	started: string | null | undefined,
	now: Date,
): Promise<LifecycleDateOverrides | null> {
	if (!config.lifecycleDates) return {};
	if (!sameStatus(nextStatus, config.completedStatus)) return {};
	if (sameStatus(previousStatus, config.completedStatus)) return {};

	const today = todayIso(now);
	const dates = await askCompletedDates(
		app,
		projectName,
		isoFromStored(started) ?? today,
		today,
	);

	return dates;
}

/**
 * Write a status change, its lifecycle dates, and its history entry. The
 * reason and explicit dates are applied directly; callers that need a prompt
 * resolve them first. Returns false when the note is missing or the
 * frontmatter write fails.
 */
export async function applyProjectStatus(
	app: App,
	path: string,
	previousStatus: string | null,
	nextStatus: string,
	reason: string | null,
	config: QuestlineConfig,
	now: Date,
	notify = true,
	dates: LifecycleDateOverrides = {},
): Promise<boolean> {
	const file = app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) {
		if (notify) new Notice('This project is no longer in the vault.');

		return false;
	}

	const journal = config.lifecycleDates
		? collectJournalDates(app.vault, config)
		: undefined;

	try {
		await editFrontmatter(app, file, (frontmatter) => {
			setFrontmatterKey(frontmatter, 'status', nextStatus);
			applyLifecycleDates(
				frontmatter,
				previousStatus,
				nextStatus,
				config,
				now,
				journal,
				reason,
				dates,
			);
		});

		if (notify) {
			new Notice(`Set ${file.basename} to ${nextStatus}.`);
		}

		try {
			await logStatusChange(
				app,
				path,
				previousStatus,
				nextStatus,
				reason,
				config,
				now,
				journal,
			);
		} catch {
			new Notice('Changed the status, but could not write its history.');
		}

		return true;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		new Notice(`Questline could not change the status: ${message}`);

		return false;
	}
}

/** Append a status transition to the note block or the sibling log file. */
export async function logStatusChange(
	app: App,
	projectPath: string,
	previousStatus: string | null,
	nextStatus: string,
	reason: string | null,
	config: QuestlineConfig,
	now: Date,
	journal?: JournalDates,
): Promise<void> {
	if (!config.lifecycleDates) return;
	if (sameStatus(previousStatus, nextStatus)) return;

	const line = formatStatusLogLine(
		now,
		previousStatus,
		nextStatus,
		reason,
		journal,
	);

	if (config.statusLogMode === 'note') {
		const file = app.vault.getAbstractFileByPath(projectPath);
		if (!(file instanceof TFile)) return;

		await app.vault.process(file, (content) =>
			appendToNoteLog(content, line),
		);

		return;
	}

	const path = statusLogPathFor(projectPath);
	const existing = app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFile) {
		await app.vault.process(existing, (content) =>
			appendToListLog(content, line),
		);

		return;
	}

	await app.vault.create(path, `${statusLogFileContent(projectPath)}${line}\n`);
}
