/** Automatically move long-waiting projects to the on-hold status. */
import type { App } from 'obsidian';
import type { QuestlineIndex } from '../index/types';
import type { QuestlineConfig } from '../settings/types';
import { projectOverviewItems } from '../views/overview';
import { applyProjectStatus } from './statusChange';
import { waitingKey, waitingMoveCandidates } from './waitingMove';

/**
 * Move every eligible waiting project to on hold. `attempted` keeps a project
 * from being retried while the index catches up; it is cleared when the
 * project is no longer waiting.
 */
export async function autoMoveWaitingProjects(
	app: App,
	index: QuestlineIndex,
	config: QuestlineConfig,
	attempted: Set<string>,
	now: Date = new Date(),
): Promise<number> {
	const projects = projectOverviewItems(index, config, now);
	const waiting = new Set(
		projects
			.filter((project) => project.parked?.kind === 'waiting')
			.map(waitingKey),
	);
	for (const key of attempted) {
		if (!waiting.has(key)) attempted.delete(key);
	}

	const candidates = waitingMoveCandidates(projects, config);
	let moved = 0;

	for (const candidate of candidates) {
		const key = `${candidate.path}:${candidate.since ?? ''}`;
		if (attempted.has(key)) continue;

		attempted.add(key);
		const days = candidate.days;
		const reason = `Auto-moved from Waiting after ${days} ${days === 1 ? 'day' : 'days'}`;
		const ok = await applyProjectStatus(
			app,
			candidate.path,
			candidate.status,
			config.onHoldStatus,
			reason,
			config,
			now,
			false,
		);
		if (ok) moved += 1;
		else attempted.delete(key);
	}

	return moved;
}
