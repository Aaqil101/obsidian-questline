/** Journal-day date ranges for the logs filter. */
import { isoDate } from '../journal/dates';

export type LogDateRange =
	| 'all'
	| 'today'
	| 'yesterday'
	| '7d'
	| '30d'
	| 'month'
	| 'custom';

export const LOG_DATE_RANGE_OPTIONS: readonly {
	value: LogDateRange;
	label: string;
}[] = [
	{ value: 'all', label: 'All time' },
	{ value: 'today', label: 'Today' },
	{ value: 'yesterday', label: 'Yesterday' },
	{ value: '7d', label: 'Last 7 days' },
	{ value: '30d', label: 'Last 30 days' },
	{ value: 'month', label: 'This month' },
	{ value: 'custom', label: 'Custom range' },
];

export interface LogDateBounds {
	/** Inclusive `YYYY-MM-DD`, or empty for no lower bound. */
	from: string;
	/** Inclusive `YYYY-MM-DD`, or empty for no upper bound. */
	to: string;
}

function daysBefore(now: Date, days: number): string {
	return isoDate(
		new Date(now.getFullYear(), now.getMonth(), now.getDate() - days),
	);
}

/** Resolve a preset to inclusive journal-day bounds. */
export function logDateBounds(
	range: LogDateRange,
	now: Date = new Date(),
	customFrom = '',
	customTo = '',
): LogDateBounds {
	const today = isoDate(now);

	switch (range) {
		case 'today':
			return { from: today, to: today };
		case 'yesterday': {
			const day = daysBefore(now, 1);
			return { from: day, to: day };
		}
		case '7d':
			return { from: daysBefore(now, 6), to: today };
		case '30d':
			return { from: daysBefore(now, 29), to: today };
		case 'month':
			return {
				from: isoDate(
					new Date(now.getFullYear(), now.getMonth(), 1),
				),
				to: today,
			};
		case 'custom':
			return { from: customFrom, to: customTo };
		default:
			return { from: '', to: '' };
	}
}
