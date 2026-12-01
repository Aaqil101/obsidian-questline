import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => {
	class TFile {}
	class TFolder {}
	class Notice {
		constructor(readonly message: string) {}
	}
	class Modal {}
	class Setting {}
	class TextComponent {}

	return { TFile, TFolder, Notice, Modal, Setting, TextComponent };
});

import { TFile, type App } from 'obsidian';
import { DEFAULT_CONFIG } from '../settings/types';
import { ensureWorkStart } from './statusChange';
import { readWorkBlock } from './work';

const PROJECT = 'projects/Test.md';
const LOG = 'projects/Test.data.md';
const NOW = new Date(2026, 10, 30, 10, 0, 0);

function tfile(path: string): TFile {
	const file = new TFile();
	Object.assign(file, { path });

	return file;
}

function fakeApp(files: Map<string, string>): App {
	return {
		vault: {
			getAbstractFileByPath: (path: string) =>
				files.has(path) ? tfile(path) : null,
			cachedRead: async (file: TFile) =>
				files.get(file.path) ?? '',
			process: async (
				file: TFile,
				update: (text: string) => string,
			) => {
				const next = update(files.get(file.path) ?? '');
				files.set(file.path, next);

				return next;
			},
			create: async (path: string, content: string) => {
				files.set(path, content);

				return tfile(path);
			},
		},
		metadataCache: {
			getFileCache: () => ({ frontmatter: {} }),
		},
		plugins: { plugins: { timekeep: {} } },
	} as unknown as App;
}

describe('ensureWorkStart', () => {
	it('writes the start fields when a project enters the started status', async () => {
		const original = [
			'---',
			'status: Todo',
			'---',
			'',
			'# Project',
			'',
		].join('\n');
		const files = new Map([[PROJECT, original]]);

		await ensureWorkStart(
			fakeApp(files),
			tfile(PROJECT),
			'Todo',
			'In Progress',
			DEFAULT_CONFIG,
			undefined,
			NOW,
		);

		const content = files.get(PROJECT) ?? '';
		expect(readWorkBlock(content)).toEqual({
			startDate: '2026-11-30',
			startTime: '10:00:00',
		});
		expect(content.startsWith('---\nstatus: Todo\n---\n\n%% questline:work')).toBe(
			true,
		);
	});

	it('writes the start into the sibling log in file mode', async () => {
		const original = '---\nstatus: Todo\n---\n\n# Project\n';
		const files = new Map([[PROJECT, original]]);

		await ensureWorkStart(
			fakeApp(files),
			tfile(PROJECT),
			'Todo',
			'In Progress',
			{ ...DEFAULT_CONFIG, statusLogMode: 'file' },
			undefined,
			NOW,
		);

		expect(files.get(PROJECT)).toBe(original);
		const log = files.get(LOG) ?? '';
		expect(log).toContain('# Project data');
		expect(readWorkBlock(log)).toEqual({
			startDate: '2026-11-30',
			startTime: '10:00:00',
		});
	});

	it('keeps an existing start field', async () => {
		const content = [
			'---',
			'status: Todo',
			'---',
			'',
			'%% questline:work',
			'work_start_date:: 2026-11-01',
			'work_start_time:: 08:00:00',
			'%%',
			'',
		].join('\n');
		const files = new Map([[PROJECT, content]]);

		await ensureWorkStart(
			fakeApp(files),
			tfile(PROJECT),
			'Todo',
			'In Progress',
			DEFAULT_CONFIG,
			undefined,
			NOW,
		);

		expect(files.get(PROJECT)).toBe(content);
	});

	it('does not duplicate a start already in the log file', async () => {
		const log = [
			'---',
			'type: questline-status-log',
			'---',
			'',
			'%% questline:work',
			'work_start_date:: 2026-11-01',
			'work_start_time:: 08:00:00',
			'%%',
			'',
		].join('\n');
		const files = new Map([[PROJECT, '---\nstatus: Todo\n---\n'], [LOG, log]]);

		await ensureWorkStart(
			fakeApp(files),
			tfile(PROJECT),
			'Todo',
			'In Progress',
			{ ...DEFAULT_CONFIG, statusLogMode: 'file' },
			undefined,
			NOW,
		);

		expect(files.get(LOG)).toBe(log);
	});

	it('does nothing without Timekeep or outside the started status', async () => {
		const original = '---\nstatus: Todo\n---\n\n# Project\n';
		const files = new Map([[PROJECT, original]]);
		const app = fakeApp(files);

		await ensureWorkStart(
			app,
			tfile(PROJECT),
			'Todo',
			'In Progress',
			{ ...DEFAULT_CONFIG, useTimekeep: false },
			undefined,
			NOW,
		);
		expect(files.get(PROJECT)).toBe(original);

		await ensureWorkStart(
			app,
			tfile(PROJECT),
			'Todo',
			'Waiting',
			DEFAULT_CONFIG,
			undefined,
			NOW,
		);
		expect(files.get(PROJECT)).toBe(original);
		expect(files.has(LOG)).toBe(false);
	});
});
