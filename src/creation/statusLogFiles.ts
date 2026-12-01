/** Move in-note status history and work fields into sibling files. */
import { TFile, type App } from 'obsidian';
import type { QuestlineIndex } from '../index/types';
import type { JournalDates } from '../journal/dates';
import {
	appendLinesToListLog,
	appendToNoteLog,
	statusLogFileContent,
	statusLogPathFor,
	takeListLogEntries,
	takeNoteLog,
} from './statusLog';
import {
	takeWorkBlock,
	writeWorkBlock,
	type WorkBlockValues,
} from './work';

export interface MergeIntoNotesResult {
	/** Project notes that received history or work fields. */
	notes: number;
	/** Status entries moved into project notes. */
	entries: number;
	/** Project notes that received work fields. */
	work: number;
	/** Sibling data files removed. */
	files: number;
	/** Notes skipped because their project note could not be written. */
	failed: number;
}

/**
 * Copy the sibling data file's status history and work fields back into its
 * project note, then remove the file. Existing note entries are kept.
 */
export async function mergeLogsIntoNotes(
	app: App,
	index: QuestlineIndex,
	journal?: JournalDates,
): Promise<MergeIntoNotesResult> {
	const result: MergeIntoNotesResult = {
		notes: 0,
		entries: 0,
		work: 0,
		files: 0,
		failed: 0,
	};

	for (const project of index.projects) {
		const note = app.vault.getAbstractFileByPath(project.path);
		if (!(note instanceof TFile)) continue;

		const log = app.vault.getAbstractFileByPath(
			statusLogPathFor(project.path),
		);
		if (!(log instanceof TFile)) continue;

		try {
			const content = await app.vault.cachedRead(log);
			const entries = takeListLogEntries(content);
			const work = takeWorkBlock(content)?.work ?? null;
			if (entries.length === 0 && !hasWork(work)) continue;

			await app.vault.process(note, (source) => {
				let next = source;
				for (const line of entries) next = appendToNoteLog(next, line);
				if (hasWork(work)) {
					next = writeWorkBlock(next, work, journal);
				}

				return next;
			});

			await app.fileManager.trashFile(log);

			result.notes += 1;
			result.entries += entries.length;
			result.files += 1;
			if (hasWork(work)) result.work += 1;
		} catch {
			result.failed += 1;
		}
	}

	return result;
}

export interface StatusLogMoveResult {
	/** Project notes whose contents were moved out. */
	notes: number;
	/** Status entries moved. */
	entries: number;
	/** Project notes whose work fields moved. */
	work: number;
	/** New sibling log files created. */
	files: number;
	/** Notes skipped because their log could not be written. */
	failed: number;
}

interface TakenProjectData {
	entries: string[];
	work: WorkBlockValues | null;
	content: string;
}

function hasWork(work: WorkBlockValues | null): work is WorkBlockValues {
	return work !== null && Object.keys(work).length > 0;
}

/** Pull both managed blocks out of a project note. */
function takeProjectData(content: string): TakenProjectData | null {
	const note = takeNoteLog(content);
	const afterLog = note?.content ?? content;
	const work = takeWorkBlock(afterLog);
	if (!note && !work) return null;

	return {
		entries: note?.entries ?? [],
		work: hasWork(work?.work ?? null) ? work?.work ?? null : null,
		content: work?.content ?? afterLog,
	};
}

function mergeIntoLog(
	content: string,
	entries: readonly string[],
	work: WorkBlockValues | null,
	journal?: JournalDates,
): string {
	const withEntries = appendLinesToListLog(content, entries);

	return hasWork(work)
		? writeWorkBlock(withEntries, work, journal)
		: withEntries;
}

/**
 * Copy every project note's status history and work fields into its sibling
 * log file, then remove them from the note. Existing log files are merged, so
 * running this more than once is safe.
 */
export async function moveNoteLogsToFiles(
	app: App,
	index: QuestlineIndex,
	journal?: JournalDates,
): Promise<StatusLogMoveResult> {
	const result: StatusLogMoveResult = {
		notes: 0,
		entries: 0,
		work: 0,
		files: 0,
		failed: 0,
	};

	for (const project of index.projects) {
		const file = app.vault.getAbstractFileByPath(project.path);
		if (!(file instanceof TFile)) continue;

		try {
			const take = takeProjectData(await app.vault.cachedRead(file));
			if (!take) continue;

			if (take.entries.length === 0 && !take.work) {
				await app.vault.process(file, (content) => {
					const current = takeProjectData(content);

					return current &&
						current.entries.length === 0 &&
						!current.work
						? current.content
						: content;
				});
				continue;
			}

			const logPath = statusLogPathFor(project.path);
			const existing = app.vault.getAbstractFileByPath(logPath);

			if (existing instanceof TFile) {
				await app.vault.process(existing, (content) =>
					mergeIntoLog(content, take.entries, take.work, journal),
				);
			} else if (existing) {
				throw new Error(`${logPath} is not a note.`);
			} else {
				await app.vault.create(
					logPath,
					mergeIntoLog(
						statusLogFileContent(project.path),
						take.entries,
						take.work,
						journal,
					),
				);
				result.files += 1;
			}

			let removed = false;
			await app.vault.process(file, (content) => {
				const current = takeProjectData(content);
				if (!current) return content;
				// Leave a note that changed while the log was being written,
				// so newer entries or work fields are not lost.
				if (
					current.entries.join('\n') !== take.entries.join('\n') ||
					JSON.stringify(current.work) !== JSON.stringify(take.work)
				) {
					return content;
				}

				removed = true;

				return current.content;
			});

			if (!removed) continue;
			result.notes += 1;
			result.entries += take.entries.length;
			if (take.work) result.work += 1;
		} catch {
			result.failed += 1;
		}
	}

	return result;
}
