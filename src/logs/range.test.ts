import { describe, expect, it } from 'vitest';
import { logDateBounds } from './range';

const NOW = new Date(2026, 10, 28, 12);

describe('logDateBounds', () => {
	it('returns no bounds for all time', () => {
		expect(logDateBounds('all', NOW)).toEqual({ from: '', to: '' });
	});

	it('anchors today and yesterday to local days', () => {
		expect(logDateBounds('today', NOW)).toEqual({
			from: '2026-11-28',
			to: '2026-11-28',
		});
		expect(logDateBounds('yesterday', NOW)).toEqual({
			from: '2026-11-27',
			to: '2026-11-27',
		});
	});

	it('covers the last 7 and 30 days including today', () => {
		expect(logDateBounds('7d', NOW)).toEqual({
			from: '2026-11-22',
			to: '2026-11-28',
		});
		expect(logDateBounds('30d', NOW)).toEqual({
			from: '2026-10-30',
			to: '2026-11-28',
		});
	});

	it('starts this month on the first', () => {
		expect(logDateBounds('month', NOW)).toEqual({
			from: '2026-11-01',
			to: '2026-11-28',
		});
	});

	it('passes custom dates through', () => {
		expect(logDateBounds('custom', NOW, '2026-11-01', '2026-11-15')).toEqual(
			{
				from: '2026-11-01',
				to: '2026-11-15',
			},
		);
	});
});
