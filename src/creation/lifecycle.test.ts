import { describe, expect, it } from 'vitest';
import type { JournalDates } from '../journal/dates';
import {
	applyLifecycleDates,
	parkedKind,
	type LifecycleSettings,
} from './lifecycle';

const SETTINGS: LifecycleSettings = {
	lifecycleDates: true,
	startedStatus: 'In Progress',
	completedStatus: 'Completed',
	waitingStatus: 'Waiting',
	onHoldStatus: 'On Hold',
};

/** Local noon, so the ISO date is stable in every test timezone. */
const NOW = new Date(2026, 10, 27, 12);
const LATER = new Date(2026, 11, 1, 12);

function frontmatter(
	values: Record<string, unknown> = {},
): Record<string, unknown> {
	return { ...values };
}

describe('applyLifecycleDates', () => {
	it('writes started the first time a project starts', () => {
		const fields = frontmatter();

		expect(
			applyLifecycleDates(fields, 'Todo', 'In Progress', SETTINGS, NOW),
		).toBe(true);
		expect(fields).toEqual({ started: '2026-11-27' });
	});

	it('keeps an existing started date on another start', () => {
		const fields = frontmatter({ started: '2026-01-01' });

		expect(
			applyLifecycleDates(fields, 'Todo', 'in progress', SETTINGS, NOW),
		).toBe(false);
		expect(fields.started).toBe('2026-01-01');
	});

	it('keeps started after the project leaves the started status', () => {
		const fields = frontmatter({ started: '2026-01-01' });

		applyLifecycleDates(fields, 'In Progress', 'On Hold', SETTINGS, NOW);

		expect(fields.started).toBe('2026-01-01');
	});

	it('writes completed on completion and clears it on reopen', () => {
		const fields = frontmatter({ started: '2026-01-01' });

		expect(
			applyLifecycleDates(fields, 'In Progress', 'Completed', SETTINGS, NOW),
		).toBe(true);
		expect(fields.completed).toBe('2026-11-27');
		expect(fields.started).toBe('2026-01-01');

		expect(
			applyLifecycleDates(fields, 'Completed', 'In Progress', SETTINGS, NOW),
		).toBe(true);
		expect(fields.completed).toBeUndefined();
		expect(fields.started).toBe('2026-01-01');
	});

	it('records a fresh completed date after a reopen', () => {
		const fields = frontmatter({
			started: '2026-01-01',
			completed: '2026-02-01',
		});

		applyLifecycleDates(fields, 'Completed', 'Todo', SETTINGS, NOW);
		applyLifecycleDates(fields, 'Todo', 'Completed', SETTINGS, LATER);

		expect(fields.completed).toBe('2026-12-01');
	});

	it('overwrites an older completed date when entering again', () => {
		const fields = frontmatter({ completed: '2026-02-01' });

		applyLifecycleDates(fields, 'Todo', 'Completed', SETTINGS, LATER);

		expect(fields.completed).toBe('2026-12-01');
		expect(fields.started).toBe('2026-12-01');
	});

	it('uses the dates chosen in the completion prompt', () => {
		const fields = frontmatter({ started: '2026-01-01' });

		applyLifecycleDates(
			fields,
			'In Progress',
			'Completed',
			SETTINGS,
			NOW,
			undefined,
			null,
			{
				started: '2026-02-01',
				completed: '2026-03-01',
			},
		);

		expect(fields.started).toBe('2026-02-01');
		expect(fields.completed).toBe('2026-03-01');
	});

	it('links prompt dates when the daily note exists', () => {
		const journal: JournalDates = {
			names: new Set(['2026-02-01', '2026-03-01']),
			today: '2026-11-27',
		};
		const fields = frontmatter();

		applyLifecycleDates(
			fields,
			'Todo',
			'Completed',
			SETTINGS,
			NOW,
			journal,
			null,
			{
				started: '2026-02-01',
				completed: '2026-03-01',
			},
		);

		expect(fields.started).toBe('[[2026-02-01]]');
		expect(fields.completed).toBe('[[2026-03-01]]');
	});

	it('defaults a missing started date to the completion date', () => {
		const fields = frontmatter();

		applyLifecycleDates(fields, 'Todo', 'Completed', SETTINGS, NOW);

		expect(fields.started).toBe('2026-11-27');
		expect(fields.completed).toBe('2026-11-27');
	});

	it('treats Discarded as leaving completed but keeps started', () => {
		const fields = frontmatter({
			started: '2026-01-01',
			completed: '2026-02-01',
		});

		expect(
			applyLifecycleDates(fields, 'Completed', 'Discarded', SETTINGS, NOW),
		).toBe(true);
		expect(fields.completed).toBeUndefined();
		expect(fields.started).toBe('2026-01-01');
	});

	it('does not backfill when the status is already the same', () => {
		const fields = frontmatter();

		expect(
			applyLifecycleDates(fields, 'Completed', 'completed', SETTINGS, NOW),
		).toBe(false);
		expect(fields).toEqual({});
	});

	it('leaves existing dates untouched when the setting is off', () => {
		const fields = frontmatter({
			started: '2026-01-01',
			completed: '2026-02-01',
		});
		const settings = { ...SETTINGS, lifecycleDates: false };

		expect(
			applyLifecycleDates(fields, 'Completed', 'In Progress', settings, NOW),
		).toBe(false);
		expect(fields).toEqual({
			started: '2026-01-01',
			completed: '2026-02-01',
		});
	});

	it('does nothing for an empty status', () => {
		const fields = frontmatter({ completed: '2026-02-01' });

		expect(
			applyLifecycleDates(fields, 'Todo', '   ', SETTINGS, NOW),
		).toBe(false);
		expect(fields.completed).toBe('2026-02-01');
	});

	it('links the date when the daily note exists', () => {
		const journal: JournalDates = {
			names: new Set(['2026-11-27']),
			today: '2026-11-27',
		};
		const fields = frontmatter();

		applyLifecycleDates(
			fields,
			'Todo',
			'In Progress',
			SETTINGS,
			NOW,
			journal,
		);

		expect(fields.started).toBe('[[2026-11-27]]');
	});

	it('stays plain when the day has no daily note', () => {
		const journal: JournalDates = {
			names: new Set(['2026-01-01']),
			today: '2026-11-28',
		};
		const fields = frontmatter();

		applyLifecycleDates(
			fields,
			'Todo',
			'In Progress',
			SETTINGS,
			NOW,
			journal,
		);

		expect(fields.started).toBe('2026-11-27');
	});

	it('honours configured status names', () => {
		const fields = frontmatter();
		const settings = {
			...SETTINGS,
			startedStatus: 'Active',
			completedStatus: 'Done',
		};

		applyLifecycleDates(fields, 'Todo', 'Active', settings, NOW);
		applyLifecycleDates(fields, 'Active', 'Done', settings, NOW);

		expect(fields).toEqual({
			started: '2026-11-27',
			completed: '2026-11-27',
		});
	});

	it('is idempotent when the same status is saved twice', () => {
		const fields = frontmatter();

		applyLifecycleDates(fields, 'Todo', 'Completed', SETTINGS, NOW);
		expect(
			applyLifecycleDates(fields, 'Completed', 'Completed', SETTINGS, LATER),
		).toBe(false);
		expect(fields.completed).toBe('2026-11-27');
	});

	it('keeps a differently cased existing key', () => {
		const fields = frontmatter({ Started: '2026-01-01' });

		applyLifecycleDates(fields, 'Todo', 'In Progress', SETTINGS, NOW);

		expect(fields.Started).toBe('2026-01-01');
		expect(fields.started).toBeUndefined();
	});

	it('leaves unrelated frontmatter alone', () => {
		const fields = frontmatter({ status: 'Todo', tags: ['project'] });

		applyLifecycleDates(fields, 'Todo', 'In Progress', SETTINGS, NOW);

		expect(fields.status).toBe('Todo');
		expect(fields.tags).toEqual(['project']);
	});

	it('writes the waiting date and reason', () => {
		const fields = frontmatter();

		expect(
			applyLifecycleDates(
				fields,
				'Todo',
				'Waiting',
				SETTINGS,
				NOW,
				undefined,
				'Client feedback',
			),
		).toBe(true);
		expect(fields).toEqual({
			waiting_since: '2026-11-27',
			waiting_for: 'Client feedback',
		});
	});

	it('stores a multi-line reason as a YAML list', () => {
		const fields = frontmatter();

		applyLifecycleDates(
			fields,
			'Todo',
			'Waiting',
			SETTINGS,
			NOW,
			undefined,
			'Line one\nLine two',
		);

		expect(fields.waiting_for).toEqual(['Line one', 'Line two']);
	});

	it('keeps a single-line reason as a string', () => {
		const fields = frontmatter();

		applyLifecycleDates(
			fields,
			'Todo',
			'Waiting',
			SETTINGS,
			NOW,
			undefined,
			'One line',
		);

		expect(fields.waiting_for).toBe('One line');
	});

	it('drops blank lines from a multi-line reason', () => {
		const fields = frontmatter();

		applyLifecycleDates(
			fields,
			'Todo',
			'Waiting',
			SETTINGS,
			NOW,
			undefined,
			'Line one\n\nLine two\n',
		);

		expect(fields.waiting_for).toEqual(['Line one', 'Line two']);
	});

	it('writes the on-hold date and reason', () => {
		const fields = frontmatter();

		applyLifecycleDates(
			fields,
			'In Progress',
			'On Hold',
			SETTINGS,
			NOW,
			undefined,
			'Budget review',
		);

		expect(fields).toEqual({
			on_hold_since: '2026-11-27',
			on_hold_reason: 'Budget review',
		});
	});

	it('swaps the pair when moving between parked statuses', () => {
		const fields = frontmatter({
			waiting_since: '2026-01-01',
			waiting_for: 'Client',
		});

		applyLifecycleDates(
			fields,
			'Waiting',
			'On Hold',
			SETTINGS,
			NOW,
			undefined,
			'Budget',
		);

		expect(fields).toEqual({
			on_hold_since: '2026-11-27',
			on_hold_reason: 'Budget',
		});
	});

	it('clears the parked pair when resuming', () => {
		const fields = frontmatter({
			waiting_since: '2026-01-01',
			waiting_for: 'Client',
			started: '2025-01-01',
		});

		expect(
			applyLifecycleDates(fields, 'Waiting', 'In Progress', SETTINGS, NOW),
		).toBe(true);
		expect(fields).toEqual({ started: '2025-01-01' });
	});

	it('clears the parked pair when the status is removed', () => {
		const fields = frontmatter({
			waiting_since: '2026-01-01',
			waiting_for: 'Client',
			completed: '2026-02-01',
		});

		expect(applyLifecycleDates(fields, 'Waiting', '', SETTINGS, NOW)).toBe(
			true,
		);
		expect(fields).toEqual({ completed: '2026-02-01' });
	});

	it('leaves the reason alone on a no-op saved status', () => {
		const fields = frontmatter({
			waiting_since: '2026-01-01',
			waiting_for: 'Client',
		});

		expect(
			applyLifecycleDates(fields, 'Waiting', 'Waiting', SETTINGS, NOW),
		).toBe(false);
		expect(fields).toEqual({
			waiting_since: '2026-01-01',
			waiting_for: 'Client',
		});
	});

	it('updates or clears the reason while the status stays parked', () => {
		const fields = frontmatter({
			waiting_since: '2026-01-01',
			waiting_for: 'Old',
		});

		expect(
			applyLifecycleDates(
				fields,
				'Waiting',
				'Waiting',
				SETTINGS,
				NOW,
				undefined,
				'New',
			),
		).toBe(true);
		expect(fields.waiting_for).toBe('New');
		expect(fields.waiting_since).toBe('2026-01-01');

		expect(
			applyLifecycleDates(
				fields,
				'Waiting',
				'Waiting',
				SETTINGS,
				NOW,
				undefined,
				'',
			),
		).toBe(true);
		expect(fields.waiting_for).toBeUndefined();
		expect(fields.waiting_since).toBe('2026-01-01');
	});

	it('writes a journal-linked parked date', () => {
		const journal: JournalDates = {
			names: new Set(['2026-11-27']),
			today: '2026-11-27',
		};
		const fields = frontmatter();

		applyLifecycleDates(
			fields,
			'Todo',
			'Waiting',
			SETTINGS,
			NOW,
			journal,
		);

		expect(fields.waiting_since).toBe('[[2026-11-27]]');
	});

	it('does not write parked data when lifecycle dates are off', () => {
		const fields = frontmatter();
		const settings = { ...SETTINGS, lifecycleDates: false };

		expect(
			applyLifecycleDates(
				fields,
				'Todo',
				'Waiting',
				settings,
				NOW,
				undefined,
				'Client',
			),
		).toBe(false);
		expect(fields).toEqual({});
	});
});

describe('parkedKind', () => {
	it('matches both parked statuses case-insensitively', () => {
		expect(parkedKind('waiting', SETTINGS)).toBe('waiting');
		expect(parkedKind(' ON HOLD ', SETTINGS)).toBe('on_hold');
	});

	it('returns null for other and empty statuses', () => {
		expect(parkedKind('Todo', SETTINGS)).toBeNull();
		expect(parkedKind(null, SETTINGS)).toBeNull();
		expect(parkedKind('   ', SETTINGS)).toBeNull();
	});
});
