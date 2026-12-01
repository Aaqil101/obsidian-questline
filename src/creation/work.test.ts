import { describe, expect, it } from 'vitest';
import type { JournalDates } from '../journal/dates';
import { appendToNoteLog } from './statusLog';
import {
	defaultWorkDates,
	defaultWorkStart,
	formatWorkTime,
	insertWorkBlock,
	readWorkBlock,
	takeWorkBlock,
	workDays,
	writeWorkBlock,
	writeWorkStartBlock,
} from './work';

function local(
	year: number,
	month: number,
	day: number,
	hours = 0,
	minutes = 0,
	seconds = 0,
): Date {
	return new Date(year, month - 1, day, hours, minutes, seconds);
}

function timekeep(entries: readonly unknown[]): string {
	return ['```timekeep', JSON.stringify({ entries }), '```'].join('\n');
}

const NOW = local(2026, 6, 10, 18, 0, 0);

describe('workDays', () => {
	it('counts both ends of the range', () => {
		expect(workDays('2026-06-08', '2026-06-09')).toBe(2);
		expect(workDays('2026-06-08', '2026-06-08')).toBe(1);
	});

	it('returns zero for reversed or invalid dates', () => {
		expect(workDays('2026-06-09', '2026-06-08')).toBe(0);
		expect(workDays('not a date', '2026-06-08')).toBe(0);
	});
});

describe('formatWorkTime', () => {
	it('formats local hours with seconds', () => {
		expect(formatWorkTime(local(2026, 6, 8, 9, 5, 7))).toBe('09:05:07');
	});
});

describe('defaultWorkDates', () => {
	it('uses the Timekeep window and total hours', () => {
		const body = timekeep([
			{
				startTime: local(2026, 6, 8, 9, 0).toISOString(),
				endTime: local(2026, 6, 8, 12, 0).toISOString(),
				subEntries: null,
			},
			{
				startTime: local(2026, 6, 9, 13, 0).toISOString(),
				endTime: local(2026, 6, 9, 17, 30).toISOString(),
				subEntries: null,
			},
		]);

		expect(defaultWorkDates(body, null, null, '2026-06-10', NOW, true)).toEqual(
			{
				startDate: '2026-06-08',
				startTime: '09:00:00',
				endDate: '2026-06-09',
				endTime: '17:30:00',
				days: 2,
				hours: 7.5,
			},
		);
	});

	it('falls back to existing work fields when Timekeep is off', () => {
		const frontmatter = {
			Work_Start_Date: '[[2026-06-01]]',
			Work_Start_Time: '08:00:00',
			Work_End_Date: '[[2026-06-03]]',
			Work_End_Time: '16:00:00',
			Work_Time: 12.5,
		};

		expect(
			defaultWorkDates(
				'',
				frontmatter,
				'[[2026-05-30]]',
				'2026-06-10',
				NOW,
				false,
			),
		).toEqual({
			startDate: '2026-06-01',
			startTime: '08:00:00',
			endDate: '2026-06-03',
			endTime: '16:00:00',
			days: 3,
			hours: 12.5,
		});
	});

	it('falls back to existing hours when Timekeep has no entries', () => {
		const frontmatter = {
			work_start_date: '2026-06-01',
			work_end_date: '2026-06-03',
			work_time: 12.5,
		};

		expect(
			defaultWorkDates('', frontmatter, null, '2026-06-10', NOW, true),
		).toMatchObject({
			hours: 12.5,
			days: 3,
		});
	});

	it('falls back to lifecycle dates when nothing else exists', () => {
		expect(
			defaultWorkDates('', null, '[[2026-06-05]]', '2026-06-10', NOW, false),
		).toEqual({
			startDate: '2026-06-05',
			startTime: '00:00:00',
			endDate: '2026-06-10',
			endTime: '18:00:00',
			days: 6,
			hours: 0,
		});
	});

	it('keeps the end date on or after the start date', () => {
		const frontmatter = {
			work_start_date: '2026-06-09',
			work_end_date: '2026-06-08',
		};

		expect(
			defaultWorkDates('', frontmatter, null, '2026-06-10', NOW, false),
		).toMatchObject({
			startDate: '2026-06-09',
			endDate: '2026-06-09',
			days: 1,
		});
	});
});

describe('work start', () => {
	it('uses the first Timekeep entry', () => {
		const body = timekeep([
			{
				startTime: local(2026, 6, 9, 13, 0).toISOString(),
				endTime: local(2026, 6, 9, 17, 30).toISOString(),
				subEntries: null,
			},
			{
				startTime: local(2026, 6, 8, 9, 0).toISOString(),
				endTime: local(2026, 6, 8, 12, 0).toISOString(),
				subEntries: null,
			},
		]);

		expect(defaultWorkStart(body, null, null, NOW, true)).toEqual({
			startDate: '2026-06-08',
			startTime: '09:00:00',
		});
	});

	it('falls back to the lifecycle start, then today', () => {
		expect(
			defaultWorkStart('', null, '[[2026-06-05]]', NOW, false),
		).toEqual({ startDate: '2026-06-05', startTime: '18:00:00' });
		expect(defaultWorkStart('', null, null, NOW, false)).toEqual({
			startDate: '2026-06-10',
			startTime: '18:00:00',
		});
	});

	it('keeps existing end fields when writing only the start', () => {
		const content = [
			'---',
			'tags: project',
			'---',
			'',
			'%% questline:work',
			'work_end_date:: 2026-06-09',
			'work_end_time:: 17:30:00',
			'work_time:: 7.5',
			'%%',
			'',
			'# Project',
		].join('\n');
		const start = { startDate: '2026-06-08', startTime: '09:00:00' };
		const next = writeWorkStartBlock(content, start);

		expect(next.startsWith('---\ntags: project\n---\n\n%% questline:work')).toBe(
			true,
		);
		expect(readWorkBlock(next)).toMatchObject({
			startDate: '2026-06-08',
			startTime: '09:00:00',
			endDate: '2026-06-09',
			endTime: '17:30:00',
			hours: 7.5,
		});
		expect(next).toContain('# Project');
	});
});

describe('work block', () => {
	const work = {
		startDate: '2026-06-08',
		startTime: '09:00:00',
		endDate: '2026-06-09',
		endTime: '17:30:00',
		days: 2,
		hours: 7.5,
	};

	it('writes Dataview inline fields in a hidden block', () => {
		const body = insertWorkBlock('# Project\n\nBody\n', work);

		expect(body.startsWith('%% questline:work\n')).toBe(true);
		expect(body).toContain('work_start_date:: 2026-06-08');
		expect(body).toContain('work_start_time:: 09:00:00');
		expect(body).toContain('work_end_date:: 2026-06-09');
		expect(body).toContain('work_end_time:: 17:30:00');
		expect(body).toContain('work_days:: 2');
		expect(body).toContain('work_time:: 7.5');
		expect(body).toContain('\n%%\n\n# Project');
	});

	it('removes the block and returns its fields', () => {
		const content = [
			'---',
			'tags: project',
			'---',
			'',
			'%% questline:work',
			'work_start_date:: 2026-06-08',
			'work_end_date:: 2026-06-09',
			'%%',
			'',
			'# Project',
		].join('\n');
		const taken = takeWorkBlock(content);

		expect(taken?.work).toMatchObject({
			startDate: '2026-06-08',
			endDate: '2026-06-09',
		});
		expect(taken?.content).toBe(
			'---\ntags: project\n---\n\n# Project',
		);
		expect(takeWorkBlock('# Project')).toBeNull();
	});

	it('replaces an existing block instead of duplicating it', () => {		const first = insertWorkBlock('Body\n', work);
		const second = insertWorkBlock(first, { ...work, hours: 8 });

		expect(second.match(/%% questline:work/g)).toHaveLength(1);
		expect(second).toContain('work_time:: 8');
	});

	it('keeps frontmatter and body when writing a full note', () => {
		const content = ['---', 'tags: project', '---', '', '# Body'].join('\n');
		const next = writeWorkBlock(content, work);

		expect(next.startsWith('---\ntags: project\n---\n\n%% questline:work')).toBe(
			true,
		);
		expect(next).toContain('# Body');
	});

	it('reads the inline fields back', () => {
		const journal: JournalDates = {
			names: new Set(['2026-06-08']),
			today: '2026-06-10',
		};
		const body = insertWorkBlock('', work, journal);

		expect(readWorkBlock(body)).toEqual({
			startDate: '2026-06-08',
			startTime: '09:00:00',
			endDate: '2026-06-09',
			endTime: '17:30:00',
			days: 2,
			hours: 7.5,
		});
	});

	it('survives a status log append', () => {
		const content = [
			'---',
			'tags: project',
			'---',
			'',
			'%% questline:status',
			'- [at:: 2026-06-01 09:00:00] [status:: Todo]',
			'%%',
			'',
			'# Project',
		].join('\n');
		const withWork = writeWorkBlock(content, work);
		const afterLog = appendToNoteLog(
			withWork,
			'- [at:: 2026-06-10 10:00:00] [prev:: Todo] [status:: Completed]',
		);
		const body = afterLog.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');

		expect(readWorkBlock(body)).toMatchObject({
			startDate: '2026-06-08',
			endDate: '2026-06-09',
			hours: 7.5,
		});
	});

	it('uses block values before frontmatter values', () => {
		const body = insertWorkBlock('', { ...work, hours: 3 });
		const frontmatter = {
			work_start_date: '2026-01-01',
			work_time: 99,
		};

		expect(
			defaultWorkDates(body, frontmatter, null, '2026-06-10', NOW, false),
		).toMatchObject({
			startDate: '2026-06-08',
			hours: 3,
		});
	});
});
