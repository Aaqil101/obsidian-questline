import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => {
	class TFile {
		constructor(readonly path: string) {}
	}

	return { TFile };
});

import { TFile, type App } from 'obsidian';
import type { QuestlineIndex } from '../index/types';
import { STATUS_LOG_MARKER, statusLogFileContent } from './statusLog';
import { mergeLogsIntoNotes, moveNoteLogsToFiles } from './statusLogFiles';
import { readWorkBlock, writeWorkBlock, type WorkBlockValues } from './work';

const PROJECT = 'projects/Test.md';
const LOG = 'projects/Test.data.md';
const FIRST = '- [at:: 2026-11-27 14:32:05] [status:: Todo]';
const SECOND = '- [at:: 2026-11-28 09:00:00] [status:: In Progress]';
const WORK: WorkBlockValues = {
	startDate: '2026-11-30',
	startTime: '10:00:00',
	endDate: '2026-12-01',
	endTime: '12:00:00',
	days: 2,
	hours: 4,
};

function tfile(path: string): TFile {
	const file = new TFile();
	Object.assign(file, { path });

	return file;
}

function fakeApp(files: Map<string, string>): App {
	const vault = {
		getAbstractFileByPath: (path: string) =>
			files.has(path) ? tfile(path) : null,
		cachedRead: async (file: TFile) => files.get(file.path) ?? '',
		process: async (file: TFile, update: (text: string) => string) => {
			const next = update(files.get(file.path) ?? '');
			files.set(file.path, next);

			return next;
		},
		create: async (path: string, content: string) => {
			files.set(path, content);

			return tfile(path);
		},
		delete: async (file: TFile) => {
			files.delete(file.path);
		},
	};

	return {
		vault,
		fileManager: {
			trashFile: async (file: TFile) => {
				files.delete(file.path);
			},
		},
	} as unknown as App;
}

function index(): QuestlineIndex {
	return {
		projects: [{ path: PROJECT, name: 'Test' }],
	} as unknown as QuestlineIndex;
}

function noteWithBlock(work = false): string {
	const lines = [
		'---',
		'tags: project',
		'---',
		'',
		STATUS_LOG_MARKER,
		FIRST,
		SECOND,
		'%%',
	];

	if (work) {
		lines.push(
			'',
			'%% questline:work',
			'work_start_date:: 2026-11-30',
			'work_start_time:: 10:00:00',
			'work_end_date:: 2026-12-01',
			'work_end_time:: 12:00:00',
			'work_days:: 2',
			'work_time:: 4',
			'%%',
		);
	}

	lines.push('', '# Project');

	return lines.join('\n');
}

describe('moveNoteLogsToFiles', () => {
	it('creates the sibling log and removes the note block', async () => {
		const files = new Map([[PROJECT, noteWithBlock()]]);
		const result = await moveNoteLogsToFiles(fakeApp(files), index());

		expect(result).toEqual({
			notes: 1,
			entries: 2,
			work: 0,
			files: 1,
			failed: 0,
		});
		expect(files.get(LOG)).toBe(
			appendLog(statusLogFileContent(PROJECT), [FIRST, SECOND]),
		);
		expect(files.get(PROJECT)).toBe(
			'---\ntags: project\n---\n\n# Project',
		);
	});

	it('moves the work fields into the same log file', async () => {
		const files = new Map([[PROJECT, noteWithBlock(true)]]);
		const result = await moveNoteLogsToFiles(fakeApp(files), index());

		expect(result).toEqual({
			notes: 1,
			entries: 2,
			work: 1,
			files: 1,
			failed: 0,
		});
		expect(files.get(LOG)).toBe(
			writeWorkBlock(
				appendLog(statusLogFileContent(PROJECT), [FIRST, SECOND]),
				WORK,
			),
		);
		expect(files.get(PROJECT)).toBe(
			'---\ntags: project\n---\n\n# Project',
		);
	});

	it('appends to an existing log without duplicating entries', async () => {
		const files = new Map([
			[PROJECT, noteWithBlock()],
			[LOG, appendLog(statusLogFileContent(PROJECT), [FIRST])],
		]);
		const result = await moveNoteLogsToFiles(fakeApp(files), index());

		expect(result).toEqual({
			notes: 1,
			entries: 2,
			work: 0,
			files: 0,
			failed: 0,
		});
		expect(files.get(LOG)).toBe(
			appendLog(statusLogFileContent(PROJECT), [FIRST, SECOND]),
		);
	});

	it('leaves notes without history or work alone', async () => {
		const original = '---\ntags: project\n---\n\n# Project';
		const files = new Map([[PROJECT, original]]);
		const result = await moveNoteLogsToFiles(fakeApp(files), index());

		expect(result).toEqual({
			notes: 0,
			entries: 0,
			work: 0,
			files: 0,
			failed: 0,
		});
		expect(files.get(PROJECT)).toBe(original);
		expect(files.has(LOG)).toBe(false);
	});
});

function appendLog(content: string, lines: readonly string[]): string {
	return `${content}${lines.join('\n')}\n`;
}

describe('mergeLogsIntoNotes', () => {
	it('moves entries and work into the note and removes the file', async () => {
		const files = new Map([
			[PROJECT, '---\ntags: project\n---\n\n# Project'],
			[
				LOG,
				writeWorkBlock(
					appendLog(statusLogFileContent(PROJECT), [SECOND]),
					WORK,
				),
			],
		]);
		const result = await mergeLogsIntoNotes(fakeApp(files), index());

		expect(result).toEqual({
			notes: 1,
			entries: 1,
			work: 1,
			files: 1,
			failed: 0,
		});
		const note = files.get(PROJECT) ?? '';
		expect(note).toContain(SECOND);
		expect(readWorkBlock(note)).toMatchObject({
			startDate: '2026-11-30',
			endDate: '2026-12-01',
			days: 2,
			hours: 4,
		});
		expect(files.has(LOG)).toBe(false);
	});

	it('keeps existing note entries and does not duplicate them', async () => {
		const files = new Map([
			[PROJECT, noteWithBlock()],
			[
				LOG,
				appendLog(statusLogFileContent(PROJECT), [FIRST, SECOND]),
			],
		]);
		const result = await mergeLogsIntoNotes(fakeApp(files), index());

		expect(result).toEqual({
			notes: 1,
			entries: 2,
			work: 0,
			files: 1,
			failed: 0,
		});
		const note = files.get(PROJECT) ?? '';
		expect(note.split(FIRST)).toHaveLength(2);
		expect(note.split(SECOND)).toHaveLength(2);
		expect(note.split(STATUS_LOG_MARKER)).toHaveLength(2);
		expect(files.has(LOG)).toBe(false);
	});

	it('leaves projects without a data file alone', async () => {
		const original = '---\ntags: project\n---\n\n# Project';
		const files = new Map([[PROJECT, original]]);
		const result = await mergeLogsIntoNotes(fakeApp(files), index());

		expect(result).toEqual({
			notes: 0,
			entries: 0,
			work: 0,
			files: 0,
			failed: 0,
		});
		expect(files.get(PROJECT)).toBe(original);
	});
});
