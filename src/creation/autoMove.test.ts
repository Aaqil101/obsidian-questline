import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../settings/types';
import type { ParkedInfo, ProjectOverviewItem } from '../views/overview';
import { waitingMoveCandidates } from './waitingMove';

function item(
	name: string,
	parked: ParkedInfo | null,
	status: string | null = 'Waiting',
): ProjectOverviewItem {
	return {
		path: `projects/${name}.md`,
		name,
		subtitle: null,
		authors: [],
		status,
		started: null,
		completed: null,
		parked,
		counts: { completed: 0, total: 0, percent: 0 },
		goals: [],
		hours: null,
		work: null,
	};
}

function waiting(days: number, since = '2026-11-20'): ParkedInfo {
	return {
		kind: 'waiting',
		label: 'Waiting',
		since,
		days,
		reason: 'Client',
		stale: false,
	};
}

function onHold(days: number): ParkedInfo {
	return {
		kind: 'on_hold',
		label: 'On Hold',
		since: '2026-11-01',
		days,
		reason: 'Budget',
		stale: false,
	};
}

describe('waitingMoveCandidates', () => {
	const config = { ...DEFAULT_CONFIG, waitingMoveDays: 7 };

	it('returns waiting projects at or past the threshold', () => {
		const projects = [
			item('Short', waiting(3)),
			item('Edge', waiting(7)),
			item('Long', waiting(12)),
		];

		expect(waitingMoveCandidates(projects, config).map((p) => p.name)).toEqual(
			['Edge', 'Long'],
		);
	});

	it('keeps the path, status, date, and age', () => {
		expect(waitingMoveCandidates([item('Hero', waiting(9))], config)).toEqual(
			[
				{
					path: 'projects/Hero.md',
					name: 'Hero',
					status: 'Waiting',
					since: '2026-11-20',
					days: 9,
				},
			],
		);
	});

	it('ignores on-hold projects and missing dates', () => {
		const noDate: ParkedInfo = {
			kind: 'waiting',
			label: 'Waiting',
			since: null,
			days: null,
			reason: null,
			stale: false,
		};
		const projects = [
			item('Hold', onHold(30), 'On Hold'),
			item('No date', noDate),
		];

		expect(waitingMoveCandidates(projects, config)).toEqual([]);
	});

	it('is disabled at 0', () => {
		expect(
			waitingMoveCandidates([item('Long', waiting(30))], {
				...config,
				waitingMoveDays: 0,
			}),
		).toEqual([]);
	});

	it('does nothing when waiting and on hold are the same status', () => {
		expect(
			waitingMoveCandidates([item('Long', waiting(30))], {
				...config,
				onHoldStatus: 'Waiting',
			}),
		).toEqual([]);
	});
});
