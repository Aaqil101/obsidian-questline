import { describe, expect, it } from 'vitest';
import {
	filterLogEntries,
	groupLogEntries,
	logChangeType,
	logPreviousStatusOptions,
	logProjectSummaries,
	logStatusOptions,
	parseStatusLog,
	projectPathFromLogLink,
	projectPathFromLogPath,
	readStatusField,
	type LogStatusNames,
} from './parse';

const NOW = new Date(2026, 10, 28, 12);
const PROJECT = 'projects/Testing.md';
const NAME = 'Testing';
const STATUSES: LogStatusNames = {
	started: 'In Progress',
	completed: 'Completed',
	waiting: 'Waiting',
	onHold: 'On Hold',
};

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

describe('logChangeType', () => {
	function entry(previous: string | null, status: string) {
		const lines = ['%% questline:status'];
		const fields = ['[at:: 2026-11-28 09:00:00]'];
		if (previous) fields.push(`[prev:: ${previous}]`);
		fields.push(`[status:: ${status}]`);
		lines.push(`- ${fields.join(' ')}`, '%%');
		const parsed = parseStatusLog(lines.join('\n'), PROJECT, NAME);
		const first = parsed[0];
		if (!first) throw new Error('Missing entry');

		return first;
	}

	it('classifies lifecycle and parked moves', () => {
		expect(logChangeType(entry(null, 'In Progress'), STATUSES)).toBe(
			'started',
		);
		expect(
			logChangeType(entry('In Progress', 'Completed'), STATUSES),
		).toBe('completed');
		expect(
			logChangeType(entry('Completed', 'In Progress'), STATUSES),
		).toBe('reopened');
		expect(
			logChangeType(entry('In Progress', 'Waiting'), STATUSES),
		).toBe('parked');
		expect(logChangeType(entry(null, 'On Hold'), STATUSES)).toBe('parked');
		expect(
			logChangeType(entry('Waiting', 'In Progress'), STATUSES),
		).toBe('resumed');
	});

	it('returns null for other moves', () => {
		expect(
			logChangeType(entry('In Progress', 'Todo'), STATUSES),
		).toBeNull();
	});
});

describe('filterLogEntries', () => {
	const entries = parseStatusLog(HIDDEN, PROJECT, NAME);

	it('filters by the new status', () => {
		expect(
			filterLogEntries(entries, { status: 'On Hold' }),
		).toHaveLength(1);
		expect(
			filterLogEntries(entries, { status: 'Waiting' }),
		).toHaveLength(1);
	});

	it('filters by the previous status', () => {
		expect(
			filterLogEntries(entries, {
				status: '',
				previous: 'Waiting',
			}),
		).toHaveLength(1);
		expect(
			filterLogEntries(entries, {
				status: '',
				previous: 'Todo',
			}),
		).toHaveLength(0);
	});

	it('filters by reason presence', () => {
		expect(
			filterLogEntries(entries, {
				status: '',
				reason: 'yes',
			}),
		).toHaveLength(1);
		expect(
			filterLogEntries(entries, {
				status: '',
				reason: 'no',
			}),
		).toHaveLength(1);
		expect(
			filterLogEntries(entries, {
				status: '',
				reason: 'any',
			}),
		).toHaveLength(2);
	});

	it('fuzzy searches reasons', () => {
		expect(
			filterLogEntries(entries, {
				status: '',
				reasonSearch: 'tst',
			}),
		).toHaveLength(1);
		expect(
			filterLogEntries(entries, {
				status: '',
				reasonSearch: 'zzz',
			}),
		).toHaveLength(0);
	});

	it('filters by change type', () => {
		expect(
			filterLogEntries(
				entries,
				{ status: '', change: 'parked' },
				STATUSES,
			),
		).toHaveLength(1);
		expect(
			filterLogEntries(
				entries,
				{ status: '', change: 'completed' },
				STATUSES,
			),
		).toHaveLength(0);
	});

	it('filters by date bounds', () => {
		expect(
			filterLogEntries(entries, {
				status: '',
				from: '2026-11-28',
			}),
		).toHaveLength(1);
		expect(
			filterLogEntries(entries, {
				status: '',
				to: '2026-11-27',
			}),
		).toHaveLength(1);
	});

	it('filters by project path', () => {
		expect(
			filterLogEntries(entries, {
				status: '',
				project: PROJECT,
			}),
		).toHaveLength(2);
		expect(
			filterLogEntries(entries, {
				status: '',
				project: 'projects/Other.md',
			}),
		).toHaveLength(0);
	});

	it('returns everything with an empty filter', () => {
		expect(
			filterLogEntries(entries, { status: '' }),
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
		expect(projectPathFromLogPath('projects/Testing.data.md')).toBe(
			'projects/Testing.md',
		);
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
