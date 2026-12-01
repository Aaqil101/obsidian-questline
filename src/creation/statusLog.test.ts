import { describe, expect, it } from 'vitest';
import type { JournalDates } from '../journal/dates';
import {
	appendLinesToListLog,
	appendToListLog,
	appendToNoteLog,
	formatLogTimestamp,
	formatStatusLogLine,
	migrateNoteLog,
	STATUS_LOG_MARKER,
	statusLogFileContent,
	statusLogPathFor,
	statusLogRename,
	takeListLogEntries,
	takeNoteLog,
} from './statusLog';

const NOW = new Date(2026, 10, 27, 14, 32, 5);
const LINE = '- [at:: 2026-11-27 14:32:05] [status:: Waiting]';
const JOURNAL: JournalDates = {
	names: new Set(['2026-11-27']),
	today: '2026-11-27',
};

describe('formatLogTimestamp', () => {
	it('writes a local date and time with seconds', () => {
		expect(formatLogTimestamp(NOW)).toBe('2026-11-27 14:32:05');
	});

	it('links the date when the daily note exists', () => {
		expect(formatLogTimestamp(NOW, JOURNAL)).toBe(
			'[[2026-11-27]] 14:32:05',
		);
	});
});

describe('formatStatusLogLine', () => {
	it('writes Dataview bracket fields', () => {
		expect(
			formatStatusLogLine(NOW, 'Todo', 'Waiting', 'Client feedback'),
		).toBe(
			'- [at:: 2026-11-27 14:32:05] [prev:: Todo] [status:: Waiting] [reason:: Client feedback]',
		);
	});

	it('omits prev and reason when they are blank', () => {
		expect(formatStatusLogLine(NOW, null, 'In Progress', '')).toBe(
			'- [at:: 2026-11-27 14:32:05] [status:: In Progress]',
		);
	});

	it('names the no-status lane', () => {
		expect(formatStatusLogLine(NOW, 'Waiting', '', null)).toContain(
			'[status:: No status]',
		);
	});

	it('keeps brackets and newlines from breaking the fields', () => {
		const line = formatStatusLogLine(
			NOW,
			'Todo [x]',
			'Waiting',
			'Client\nfeedback ]',
		);

		expect(line).toBe(
			'- [at:: 2026-11-27 14:32:05] [prev:: Todo (x)] [status:: Waiting] [reason:: Client feedback )]',
		);
	});

	it('links the date when the daily note exists', () => {
		expect(
			formatStatusLogLine(
				NOW,
				'Todo',
				'Waiting',
				'Client',
				JOURNAL,
			),
		).toBe(
			'- [at:: [[2026-11-27]] 14:32:05] [prev:: Todo] [status:: Waiting] [reason:: Client]',
		);
	});
});

describe('appendToNoteLog', () => {
	it('creates the hidden block above the body', () => {
		expect(appendToNoteLog('Body\n', LINE)).toBe(
			`${STATUS_LOG_MARKER}\n${LINE}\n%%\n\nBody\n`,
		);
	});

	it('places the block directly under the frontmatter', () => {
		const content = '---\ntags: project\n---\n\nBody\n';

		expect(appendToNoteLog(content, LINE)).toBe(
			`---\ntags: project\n---\n\n${STATUS_LOG_MARKER}\n${LINE}\n%%\n\nBody\n`,
		);
	});

	it('appends inside an existing block', () => {
		const content = `---\ntags: project\n---\n\n${STATUS_LOG_MARKER}\n- [at:: old]\n%%\n\nBody\n`;

		expect(appendToNoteLog(content, LINE)).toBe(
			`---\ntags: project\n---\n\n${STATUS_LOG_MARKER}\n- [at:: old]\n${LINE}\n%%\n\nBody\n`,
		);
	});

	it('converts a callout and keeps its entries', () => {
		const content = `---\ntags: project\n---\n\n> [!questline-log]- Status log\n> - [at:: old]\n\nBody\n`;

		expect(appendToNoteLog(content, LINE)).toBe(
			`---\ntags: project\n---\n\n${STATUS_LOG_MARKER}\n- [at:: old]\n${LINE}\n%%\n\nBody\n`,
		);
	});

	it('moves an older block from the end to the frontmatter', () => {
		const content = `---\ntags: project\n---\n\nBody\n\n${STATUS_LOG_MARKER}\n- [at:: old]\n%%\n`;

		expect(appendToNoteLog(content, LINE)).toBe(
			`---\ntags: project\n---\n\n${STATUS_LOG_MARKER}\n- [at:: old]\n${LINE}\n%%\n\nBody\n`,
		);
	});

	it('appends to an empty block', () => {
		expect(
			appendToNoteLog(`${STATUS_LOG_MARKER}\n%%\n`, LINE),
		).toBe(`${STATUS_LOG_MARKER}\n${LINE}\n%%\n`);
	});

	it('leaves other comments alone', () => {
		const content = '%% keep this %%\n\nBody\n';
		const result = appendToNoteLog(content, LINE);

		expect(result).toContain('%% keep this %%');
		expect(result).toContain(LINE);
	});

	it('does not duplicate the same line', () => {
		const once = appendToNoteLog('Body', LINE);

		expect(appendToNoteLog(once, LINE)).toBe(once);
	});

	it('starts a fresh block when the old one never closes', () => {
		const result = appendToNoteLog(
			'%% questline:status\n- [at:: old]\n',
			LINE,
		);

		expect(
			result.startsWith(`${STATUS_LOG_MARKER}\n${LINE}\n%%`),
		).toBe(true);
	});

	it('keeps multi-line frontmatter intact', () => {
		const content = [
			'---',
			'waiting_for: |-',
			'  line one',
			'  line two',
			'---',
			'',
			'Body',
		].join('\n');

		expect(appendToNoteLog(content, LINE)).toBe(
			`---\nwaiting_for: |-\n  line one\n  line two\n---\n\n${STATUS_LOG_MARKER}\n${LINE}\n%%\n\nBody\n`,
		);
	});
});

describe('migrateNoteLog', () => {
	it('converts a callout to the hidden block without losing entries', () => {
		const content = `---\ntags: project\n---\n\n> [!questline-log]- Status log\n> - [at:: old]\n> - [at:: older]\n\nBody\n`;

		expect(migrateNoteLog(content)).toBe(
			`---\ntags: project\n---\n\n${STATUS_LOG_MARKER}\n- [at:: old]\n- [at:: older]\n%%\n\nBody\n`,
		);
	});

	it('returns null when the hidden block already exists', () => {
		const content = `${STATUS_LOG_MARKER}\n${LINE}\n%%\n`;

		expect(migrateNoteLog(content)).toBeNull();
	});

	it('returns null when there is no log', () => {
		expect(migrateNoteLog('Body\n')).toBeNull();
	});

	it('keeps other comments and body content', () => {
		const content = `%% keep this %%\n\n> [!questline-log]- Status log\n> - [at:: old]\n\nBody\n`;
		const result = migrateNoteLog(content);

		expect(result).toContain('%% keep this %%');
		expect(result).toContain(`- [at:: old]`);
		expect(result).toContain('Body');
	});
});

describe('appendToListLog', () => {
	it('appends after the heading blank line', () => {
		expect(appendToListLog('# Status log\n\n', LINE)).toBe(
			`# Status log\n\n${LINE}\n`,
		);
	});

	it('appends directly after the previous entry', () => {
		expect(appendToListLog(`# Status log\n\n- [at:: old]\n`, LINE)).toBe(
			`# Status log\n\n- [at:: old]\n${LINE}\n`,
		);
	});

	it('does not duplicate the same line', () => {
		const once = appendToListLog('# Status log\n\n', LINE);

		expect(appendToListLog(once, LINE)).toBe(once);
	});
});

describe('takeNoteLog', () => {
	it('returns the hidden block entries and removes the block', () => {
		const content = [
			'---',
			'tags: project',
			'---',
			'',
			`${STATUS_LOG_MARKER}`,
			LINE,
			'- [at:: 2026-11-28 09:00:00] [status:: In Progress]',
			'%%',
			'',
			'# Project',
		].join('\n');
		const taken = takeNoteLog(content);

		expect(taken?.entries).toEqual([
			LINE,
			'- [at:: 2026-11-28 09:00:00] [status:: In Progress]',
		]);
		expect(taken?.content).toBe('---\ntags: project\n---\n\n# Project');
	});

	it('converts an older callout into entries', () => {
		const content = [
			'> [!questline-log]- Status log',
			`> ${LINE}`,
			'',
			'Body',
		].join('\n');
		const taken = takeNoteLog(content);

		expect(taken?.entries).toEqual([LINE]);
		expect(taken?.content).toBe('Body');
	});

	it('returns null without history', () => {
		expect(takeNoteLog('# Project\n')).toBeNull();
	});
});

describe('appendLinesToListLog', () => {
	it('appends every entry once', () => {
		const content = '# Status log\n\n';
		const once = appendLinesToListLog(content, [LINE, 'second']);

		expect(once).toBe(`# Status log\n\n${LINE}\nsecond\n`);
		expect(appendLinesToListLog(once, [LINE, 'second'])).toBe(once);
	});
});

describe('takeListLogEntries', () => {
	it('keeps only Questline entry lines', () => {
		const content = [
			'# Project data',
			'',
			LINE,
			'- a user task',
			'  - ' + LINE,
			'- [at:: 2026-11-28 09:00:00] [status:: In Progress]',
		].join('\n');

		expect(takeListLogEntries(content)).toEqual([
			LINE,
			'- [at:: 2026-11-28 09:00:00] [status:: In Progress]',
		]);
	});
});

describe('statusLogPathFor', () => {
	it('places the log beside its project note', () => {
		expect(statusLogPathFor('projects/Hero - Test.md')).toBe(
			'projects/Hero - Test.data.md',
		);
		expect(statusLogPathFor('Hero.md')).toBe('Hero.data.md');
		expect(statusLogPathFor('Name/Name.md')).toBe(
			'Name/Name.data.md',
		);
	});

	it('normalizes Windows separators', () => {
		expect(statusLogPathFor('projects\\Hero.md')).toBe(
			'projects/Hero.data.md',
		);
	});
});

describe('statusLogFileContent', () => {
	it('writes the log type and a project link', () => {
		const content = statusLogFileContent('projects/Hero - Test.md');

		expect(content).toContain('type: questline-status-log');
		expect(content).toContain('project: "[[projects/Hero - Test]]"');
		expect(content).toContain('# Project data');
	});
});

describe('statusLogRename', () => {
	it('moves the sibling log with its project', () => {
		expect(
			statusLogRename('projects/Old.md', 'projects/New.md'),
		).toEqual({
			from: 'projects/Old.data.md',
			to: 'projects/New.data.md',
		});
	});

	it('returns null when the path is unchanged', () => {
		expect(statusLogRename('projects/Hero.md', 'projects/Hero.md')).toBeNull();
	});
});
