/** Pure selection of waiting projects that should move to on hold. */
import type { QuestlineConfig } from '../settings/types';
import type { ProjectOverviewItem } from '../views/overview';
import { sameStatus } from './lifecycle';

export interface WaitingMoveCandidate {
	path: string;
	name: string;
	status: string | null;
	since: string | null;
	days: number;
}

export function waitingKey(
	project: Pick<ProjectOverviewItem, 'path'> & {
		parked: { since: string | null } | null;
	},
): string {
	return `${project.path}:${project.parked?.since ?? ''}`;
}

/** Waiting projects at or past the configured move threshold. */
export function waitingMoveCandidates(
	projects: readonly ProjectOverviewItem[],
	config: QuestlineConfig,
): WaitingMoveCandidate[] {
	if (config.waitingMoveDays <= 0) return [];
	if (sameStatus(config.waitingStatus, config.onHoldStatus)) return [];

	return projects
		.filter(
			(project) =>
				project.parked?.kind === 'waiting' &&
				project.parked.days !== null &&
				project.parked.days >= config.waitingMoveDays,
		)
		.map((project) => ({
			path: project.path,
			name: project.name,
			status: project.status,
			since: project.parked?.since ?? null,
			days: project.parked?.days ?? 0,
		}));
}
