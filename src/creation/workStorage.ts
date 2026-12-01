/**
 * Resolve where a project's work block lives. The status log setting keeps
 * both the history and the work period together: in the project note, or in
 * the sibling `.data.md` file.
 */
import { TFile, type App } from 'obsidian';
import type { JournalDates } from '../journal/dates';
import type { QuestlineConfig } from '../settings/types';
import { statusLogFileContent, statusLogPathFor } from './statusLog';
import {
	readWorkBlock,
	writeWorkBlock,
	writeWorkStartBlock,
	type WorkBlockValues,
	type WorkDates,
} from './work';

/** Path of the note that holds the work block for this project. */
export function workPath(
	projectPath: string,
	config: QuestlineConfig,
): string {
	return config.statusLogMode === 'file'
		? statusLogPathFor(projectPath)
		: projectPath;
}

/** Get the work note, creating the sibling log when file mode needs one. */
async function ensureWorkFile(
	app: App,
	projectPath: string,
	config: QuestlineConfig,
): Promise<TFile | null> {
	const path = workPath(projectPath, config);
	const found = app.vault.getAbstractFileByPath(path);
	if (found instanceof TFile) return found;
	if (config.statusLogMode !== 'file') return null;

	await app.vault.create(path, statusLogFileContent(projectPath));
	const created = app.vault.getAbstractFileByPath(path);

	return created instanceof TFile ? created : null;
}

/**
 * Read the body that holds the work block. In file mode the sibling log wins,
 * with the project note as a fallback while a switch is still settling.
 */
export async function readWorkBody(
	app: App,
	projectPath: string,
	config: QuestlineConfig,
): Promise<string> {
	const target = app.vault.getAbstractFileByPath(
		workPath(projectPath, config),
	);
	const file =
		target instanceof TFile
			? target
			: app.vault.getAbstractFileByPath(projectPath);
	if (!(file instanceof TFile)) return '';

	return app.vault.cachedRead(file);
}

/** The work fields stored for a project, or null when there are none. */
export async function readProjectWork(
	app: App,
	projectPath: string,
	config: QuestlineConfig,
): Promise<WorkBlockValues | null> {
	return readWorkBlock(await readWorkBody(app, projectPath, config));
}

/** Write the work period where the current setting keeps it. */
export async function writeProjectWork(
	app: App,
	projectPath: string,
	config: QuestlineConfig,
	work: Partial<WorkDates>,
	journal?: JournalDates,
): Promise<void> {
	const file = await ensureWorkFile(app, projectPath, config);
	if (!file) return;

	await app.vault.process(file, (content) =>
		writeWorkBlock(content, work, journal),
	);
}

/** Write start fields only when no start is stored yet. */
export async function writeProjectWorkStart(
	app: App,
	projectPath: string,
	config: QuestlineConfig,
	start: Pick<WorkDates, 'startDate' | 'startTime'>,
	journal?: JournalDates,
): Promise<boolean> {
	const file = await ensureWorkFile(app, projectPath, config);
	if (!file) return false;

	let wrote = false;
	await app.vault.process(file, (content) => {
		if (readWorkBlock(content)?.startDate) return content;

		wrote = true;

		return writeWorkStartBlock(content, start, journal);
	});

	return wrote;
}
