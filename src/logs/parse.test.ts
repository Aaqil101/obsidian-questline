import { describe, expect, it } from 'vitest';
import {
	filterLogEntries,
	groupLogEntries,
	logPreviousStatusOptions,
	logProjectOptions,
	logProjectSummaries,
	logStatusOptions,
	parseStatusLog,
	projectPathFromLogLink,
	projectPathFromLogPath,
	readStatusField,
} from './parse';

const NOW = new Date(2026, 10, 28, 12);
const PROJECT = 'projects/Testing.md';
const NAME = 'Testing';

const HIDDEN = [
	'---',
	'tags: project',
	'---',
	'',
	'%% questline:status',
	'- [at:: [[2026-11-28]] 06:42:38] [prev:: Waiting] [status:: On Hold] [reason:: Test Test]',
	'- [at:: 2026-11-27 09:05:00] [status:: Waiting]',
	'%%',
	'',
].join('\n');

describe('readStatusField', () => {
	it('keeps a nested journal link intact', () => {
		expect(
			readStatusField(
				'- [at:: [[2026-11-28]] 06:42:38] [status:: Waiting]',
				'at',
			),
		).toBe('[[2026-11-28]] 06:42:38');
	});

	it('returns null for a missing field', () => {
		expect(readStatusField('- [status:: Waiting]', 'prev')).toBeNull();
	});
});

describe('parseStatusLog', () => {
	it('parses the hidden block and sorts newest first', () => {
		const entries = parseStatusLog(HIDDEN, PROJECT, NAME);

		expect(entries).toHaveLength(2);
		expect(entries[0]).toMatchObject({
			at: '[[2026-11-28]] 06:42:38',
			dateKey: '2026-11-28',
			time: '06:42:38',
			previous: 'Waiting',
			status: 'On Hold',
			reason: 'Test Test',
			projectPath: PROJECT,
			projectName: NAME,
			source: 'note',
		});
		expect(entries[1]).toMatchObject({
			previous: null,
			status: 'Waiting',
			reason: null,
			dateKey: '2026-11-27',
		});
		expect(entries[0]?.timestamp).toBeGreaterThan(
			entries[1]?.timestamp ?? 0,
		);
	});

	it('parses the temporary callout', () => {
		const content = [
			'> [!questline-log]- Status log',
			'> - [at:: [[2026-11-28]] 06:42:38] [status:: On Hold]',
		].join('\n');
		const entries = parseStatusLog(content, PROJECT, NAME);

		expect(entries).toHaveLength(1);
		expect(entries[0]?.status).toBe('On Hold');
	});

	it('parses sibling list entries', () => {
		const content = [
			'---',
			'type: questline-status-log',
			'project: "[[projects/Testing]]"',
			'---',
			'',
			'# Status log',
			'- [at:: 2026-11-28 06:42:38] [prev:: Todo] [status:: Waiting] [reason:: Client]',
		].join('\n');
		const entries = parseStatusLog(content, PROJECT, NAME, 'file');

		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			previous: 'Todo',
			status: 'Waiting',
			reason: 'Client',
			source: 'file',
		});
	});

	it('skips malformed lines and keeps a no-status entry', () => {
		const content = [
			'%% questline:status',
			'- [status:: Waiting]',
			'- [at:: 2026-11-28 06:42:38] [status:: No status]',
			'not a log',
			'%%',
		].join('\n');
		const entries = parseStatusLog(content, PROJECT, NAME);

		expect(entries).toHaveLength(1);
		expect(entries[0]?.status).toBe('No status');
	});
});

describe('filterLogEntries', () => {
	const entries = parseStatusLog(HIDDEN, PROJECT, NAME);

	it('searches project, status, and reason text', () => {
		expect(
			filterLogEntries(entries, { search: 'test test', status: '' }),
		).toHaveLength(1);
		expect(
			filterLogEntries(entries, { search: 'testing', status: '' }),
		).toHaveLength(2);
	});

	it('filters by the new status', () => {
		expect(
			filterLogEntries(entries, { search: '', status: 'On Hold' }),
		).toHaveLength(1);
		expect(
			filterLogEntries(entries, { search: '', status: 'Waiting' }),
		).toHaveLength(1);
	});

	it('filters by the previous status', () => {
		expect(
			filterLogEntries(entries, {
				search: '',
				status: '',
				previous: 'Waiting',
			}),
		).toHaveLength(1);
		expect(
			filterLogEntries(entries, {
				search: '',
				status: '',
				previous: 'Todo',
			}),
		).toHaveLength(0);
	});

	it('filters by source and date bounds', () => {
		const fileEntry = parseStatusLog(
			'# Status log\n- [at:: 2026-11-28 07:00:00] [prev:: Todo] [status:: Waiting]\n',
			PROJECT,
			NAME,
			'file',
		);
		const many = [...entries, ...fileEntry];

		expect(
			filterLogEntries(many, { search: '', status: '', source: 'file' }),
		).toHaveLength(1);
		expect(
			filterLogEntries(many, { search: '', status: '', source: 'note' }),
		).toHaveLength(2);
		expect(
			filterLogEntries(many, {
				search: '',
				status: '',
				from: '2026-11-28',
			}),
		).toHaveLength(2);
		expect(
			filterLogEntries(many, {
				search: '',
				status: '',
				to: '2026-11-27',
			}),
		).toHaveLength(1);
	});

	it('filters by project path', () => {
		expect(
			filterLogEntries(entries, {
				search: '',
				status: '',
				project: PROJECT,
			}),
		).toHaveLength(2);
		expect(
			filterLogEntries(entries, {
				search: '',
				status: '',
				project: 'projects/Other.md',
			}),
		).toHaveLength(0);
	});

	it('returns everything with an empty filter', () => {
		expect(
			filterLogEntries(entries, { search: '', status: '' }),
		).toHaveLength(2);
	});
});

describe('logProjectSummaries', () => {
	it('counts entries and keeps the newest transition per project', () => {
		const entries = [
			...parseStatusLog(HIDDEN, PROJECT, NAME),
			...parseStatusLog(
				'%% questline:status\n- [at:: 2026-11-26 09:00:00] [status:: Waiting]\n%%',
				'projects/Other.md',
				'Other',
			),
		];
		const summaries = logProjectSummaries(entries);

		expect(summaries).toHaveLength(2);
		expect(summaries[0]).toMatchObject({
			projectPath: PROJECT,
			projectName: NAME,
			entryCount: 2,
			latest: { status: 'On Hold' },
		});
		expect(summaries[1]).toMatchObject({
			projectPath: 'projects/Other.md',
			projectName: 'Other',
			entryCount: 1,
		});
	});

	it('orders projects by latest activity, not input order', () => {
		const older = parseStatusLog(HIDDEN, 'projects/Older.md', 'Older');
		const newer = parseStatusLog(
			'%% questline:status\n- [at:: 2026-11-28 12:00:00] [status:: Waiting]\n%%',
			'projects/Newer.md',
			'Newer',
		);
		const summaries = logProjectSummaries([...older, ...newer]);

		expect(summaries.map((summary) => summary.projectName)).toEqual([
			'Newer',
			'Older',
		]);
	});
});

describe('logProjectOptions', () => {
	it('lists projects seen in the log, sorted by name', () => {
		const entries = [
			...parseStatusLog(HIDDEN, PROJECT, NAME),
			...parseStatusLog(HIDDEN, 'projects/Other.md', 'Other'),
		];

		expect(logProjectOptions(entries)).toEqual([
			{ value: 'projects/Other.md', label: 'Other' },
			{ value: PROJECT, label: NAME },
		]);
	});
});

describe('groupLogEntries', () => {
	const entries = parseStatusLog(HIDDEN, PROJECT, NAME);

	it('groups by day and labels today and yesterday', () => {
		const groups = groupLogEntries(entries, NOW);

		expect(groups).toHaveLength(2);
		expect(groups[0]).toMatchObject({
			dateKey: '2026-11-28',
			label: 'Today',
		});
		expect(groups[1]).toMatchObject({
			dateKey: '2026-11-27',
			label: 'Yesterday',
		});
	});

	it('puts entries with an unknown date last', () => {
		const unknown = parseStatusLog(
			'%% questline:status\n- [at:: soon] [status:: Waiting]\n%%',
			PROJECT,
			NAME,
		);
		const groups = groupLogEntries(
			[...entries, ...unknown],
			NOW,
		);

		expect(groups[groups.length - 1]?.label).toBe('Unknown date');
	});
});

describe('logStatusOptions', () => {
	it('uses configured order, then unknown statuses', () => {
		const entries = parseStatusLog(
			[
				'%% questline:status',
				'- [at:: 2026-11-28 06:42:38] [status:: Custom]',
				'- [at:: 2026-11-28 06:42:37] [status:: On Hold]',
				'- [at:: 2026-11-28 06:42:36] [status:: Waiting]',
				'%%',
			].join('\n'),
			PROJECT,
			NAME,
		);

		expect(
			logStatusOptions(entries, ['Waiting', 'On Hold', 'Todo']),
		).toEqual(['Waiting', 'On Hold', 'Custom']);
	});
});

describe('logPreviousStatusOptions', () => {
	it('uses configured order and skips missing previous values', () => {
		const entries = parseStatusLog(
			[
				'%% questline:status',
				'- [at:: 2026-11-28 06:42:38] [prev:: On Hold] [status:: Todo]',
				'- [at:: 2026-11-28 06:42:37] [prev:: Waiting] [status:: Todo]',
				'- [at:: 2026-11-28 06:42:36] [status:: Todo]',
				'%%',
			].join('\n'),
			PROJECT,
			NAME,
		);

		expect(
			logPreviousStatusOptions(entries, [
				'Waiting',
				'On Hold',
				'Todo',
			]),
		).toEqual(['Waiting', 'On Hold']);
	});
});

describe('project paths', () => {
	it('maps a sibling path back to its project note', () => {
		expect(projectPathFromLogPath('projects/Testing.status-log.md')).toBe(
			'projects/Testing.md',
		);
	});

	it('maps a project link to a note path', () => {
		expect(projectPathFromLogLink('[[projects/Testing|Testing]]')).toBe(
			'projects/Testing.md',
		);
		expect(projectPathFromLogLink(['[[projects/Testing]]'])).toBe(
			'projects/Testing.md',
		);
		expect(projectPathFromLogLink(undefined)).toBeNull();
	});
});
