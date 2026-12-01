/** The read-write half of a status change: prompt, then history. */
import { Notice, TFile, type App } from 'obsidian';
import { collectJournalDates } from '../journal/collect';
import type { JournalDates } from '../journal/dates';
import type { QuestlineConfig } from '../settings/types';
import { askCompletedDates } from './completedDatesModal';
import { isoFromStored, todayIso } from './dates';
import { isTimekeepInstalled } from '../timekeep/timekeep';
import { defaultWorkDates, defaultWorkStart, readWorkBlock } from './work';
import {
	readWorkBody,
	writeProjectWork,
	writeProjectWorkStart,
} from './workStorage';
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
	if (!config.lifecycleDates) {
		return { proceed: true, reason: null };
	}

	if (sameStatus(previousStatus, nextStatus)) {
		return { proceed: true, reason: null };
	}

	const kind = parkedKind(nextStatus, config);
	if (!kind) return { proceed: true, reason: null };

	// An on-hold reason is required, so it ignores the optional-prompt setting.
	if (kind === 'waiting' && !config.promptParkedReason) {
		return { proceed: true, reason: null };
	}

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
	path?: string,
): Promise<LifecycleDateOverrides | null> {
	if (!config.lifecycleDates) return {};
	if (!sameStatus(nextStatus, config.completedStatus)) return {};
	if (sameStatus(previousStatus, config.completedStatus)) return {};

	const today = todayIso(now);
	const timekeepInstalled = isTimekeepInstalled(app);
	const workEnabled = config.useTimekeep && timekeepInstalled;

	if (config.useTimekeep && !timekeepInstalled) {
		new Notice(
			'Timekeep work fields are off because Questline cannot find the Timekeep plugin.',
		);
	}

	let work: ReturnType<typeof defaultWorkDates> | undefined;

	if (workEnabled) {
		work = defaultWorkDates('', null, started, today, now, true);

		if (path) {
			const file = app.vault.getAbstractFileByPath(path);

			if (file instanceof TFile) {
				try {
					const body = await readWorkBody(app, path, config);
					const frontmatter =
						app.metadataCache.getFileCache(file)?.frontmatter;
					work = defaultWorkDates(
						body,
						frontmatter,
						started,
						today,
						now,
						true,
					);
				} catch {
					// Keep the lifecycle-date defaults when the note cannot be read.
				}
			}
		}
	}

	const dates = await askCompletedDates(
		app,
		projectName,
		isoFromStored(started) ?? today,
		today,
		work,
	);

	return dates
		? {
				started: dates.started,
				completed: dates.completed,
				work: dates.work,
			}
		: null;
}

/**
 * Capture the start of the work period when a project enters the started
 * status. Existing start fields are left alone; completion fills the rest.
 */
export async function ensureWorkStart(
	app: App,
	file: TFile,
	previousStatus: string | null,
	nextStatus: string,
	config: QuestlineConfig,
	journal: JournalDates | undefined,
	now: Date,
): Promise<void> {
	if (!config.useTimekeep || !isTimekeepInstalled(app)) return;
	if (!sameStatus(nextStatus, config.startedStatus)) return;
	if (sameStatus(previousStatus, nextStatus)) return;

	try {
		const body = await readWorkBody(app, file.path, config);
		if (readWorkBlock(body)?.startDate) return;

		const frontmatter =
			app.metadataCache.getFileCache(file)?.frontmatter;
		const start = defaultWorkStart(
			body,
			frontmatter,
			todayIso(now),
			now,
			true,
		);
		await writeProjectWorkStart(
			app,
			file.path,
			config,
			start,
			journal,
		);
	} catch {
		// Work fields are optional; never block the status change.
	}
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

		await ensureWorkStart(
			app,
			file,
			previousStatus,
			nextStatus,
			config,
			journal,
			now,
		);

		if (notify) {
			new Notice(`Set ${file.basename} to ${nextStatus}.`);
		}

		if (dates.work) {
			try {
				await writeProjectWork(
					app,
					path,
					config,
					dates.work,
					journal,
				);
			} catch {
				if (notify) {
					new Notice(
						'Changed the status, but could not write its work period.',
					);
				}
			}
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
