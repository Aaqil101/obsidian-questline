/**
 * Project lifecycle dates. A project records when it first starts, when it is
 * completed, and how long it has been parked in a waiting or on-hold status,
 * so the note keeps that history even after the status changes.
 */
import { isoDate, journalDate, type JournalDates } from '../journal/dates';
import {
	findFrontmatterKey,
	removeFrontmatterKey,
	setFrontmatterKey,
} from './frontmatter';
import { type WorkDates } from './work';

/** The parked statuses a project can carry a date and reason for. */
export type ParkedKind = 'waiting' | 'on_hold';

export interface ParkedStatusSettings {
	waitingStatus: string;
	onHoldStatus: string;
}

/** The settings that decide which statuses carry lifecycle data. */
export interface LifecycleSettings extends ParkedStatusSettings {
	lifecycleDates: boolean;
	startedStatus: string;
	completedStatus: string;
}

/** Explicit dates chosen when a project is completed. */
export interface LifecycleDateOverrides {
	started?: string;
	completed?: string;
	/** Work-period fields captured at completion; the caller writes the hidden block. */
	work?: WorkDates;
}

export const STARTED_KEY = 'started';
export const COMPLETED_KEY = 'completed';
export const WAITING_SINCE_KEY = 'waiting_since';
export const ON_HOLD_SINCE_KEY = 'on_hold_since';
export const WAITING_FOR_KEY = 'waiting_for';
export const ON_HOLD_REASON_KEY = 'on_hold_reason';

/** Status labels are compared the same way the boards compare lanes. */
export function sameStatus(
	left: string | null | undefined,
	right: string | null | undefined,
): boolean {
	return (
		(left?.trim().toLowerCase() ?? '') === (right?.trim().toLowerCase() ?? '')
	);
}

/** Which parked pair a status belongs to, or null for any other status. */
export function parkedKind(
	status: string | null | undefined,
	settings: ParkedStatusSettings,
): ParkedKind | null {
	const value = status?.trim() ?? '';
	if (!value) return null;

	if (sameStatus(value, settings.waitingStatus)) return 'waiting';
	if (sameStatus(value, settings.onHoldStatus)) return 'on_hold';

	return null;
}

function hasKey(frontmatter: Record<string, unknown>, key: string): boolean {
	return findFrontmatterKey(frontmatter, key) !== undefined;
}

/** Remove both parked pairs. Returns true when something was removed. */
function clearParked(frontmatter: Record<string, unknown>): boolean {
	let changed = false;

	for (const key of [
		WAITING_SINCE_KEY,
		WAITING_FOR_KEY,
		ON_HOLD_SINCE_KEY,
		ON_HOLD_REASON_KEY,
	]) {
		if (!hasKey(frontmatter, key)) continue;

		removeFrontmatterKey(frontmatter, key);
		changed = true;
	}

	return changed;
}

function reasonKey(kind: ParkedKind): string {
	return kind === 'waiting' ? WAITING_FOR_KEY : ON_HOLD_REASON_KEY;
}

/** Non-empty, trimmed lines from a text area value. */
function reasonLines(value: string): string[] {
	return value
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

/** The lines already stored for a reason, whether scalar or a YAML list. */
function storedReasonLines(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value
			.map((line) => String(line).trim())
			.filter((line) => line.length > 0);
	}

	return typeof value === 'string' ? reasonLines(value) : [];
}

function sameLines(left: readonly string[], right: readonly string[]): boolean {
	return (
		left.length === right.length &&
		left.every((line, index) => line === right[index])
	);
}

/**
 * Set or clear one parked reason. A single line stays a string; two or more
 * lines become a YAML list, so a multi-line text area cannot break the
 * frontmatter block.
 */
function writeReason(
	frontmatter: Record<string, unknown>,
	kind: ParkedKind,
	reason: string,
): boolean {
	const key = reasonKey(kind);
	const lines = reasonLines(reason);
	const existing = findFrontmatterKey(frontmatter, key);
	const current =
		existing === undefined
			? []
			: storedReasonLines(frontmatter[existing]);

	if (lines.length === 0) {
		if (existing === undefined) return false;

		removeFrontmatterKey(frontmatter, key);

		return true;
	}

	if (sameLines(current, lines)) return false;

	setFrontmatterKey(
		frontmatter,
		key,
		lines.length === 1 ? lines[0] : lines,
	);

	return true;
}

/**
 * Apply the lifecycle data for a project status change.
 *
 * - `started` is written once, the first time the project enters the started
 *   status, and never removed.
 * - `completed` is written when the project enters the completed status and
 *   removed when it leaves, so completing again records a fresh date.
 * - `waiting_since`/`waiting_for` and `on_hold_since`/`on_hold_reason` are
 *   written when the project enters that parked status and cleared when it
 *   leaves. Switching between the two parked statuses swaps the pair.
 *
 * A date is never backfilled on a no-op status save. `reason` is `null` when
 * the caller has no new reason to write; a string (including an empty one)
 * updates or clears the reason for a parked status.
 *
 * An empty next status is a move to the no-status lane: parked data is cleared
 * so the project stops appearing as parked, but no started/completed date is
 * written.
 *
 * Returns true when at least one key changed.
 */
export function applyLifecycleDates(
	frontmatter: Record<string, unknown>,
	previousStatus: string | null | undefined,
	nextStatus: string,
	settings: LifecycleSettings,
	now: Date,
	journal?: JournalDates,
	reason: string | null = null,
	dates: LifecycleDateOverrides = {},
): boolean {
	if (!settings.lifecycleDates) return false;

	const previous = previousStatus?.trim() ?? '';
	const status = nextStatus.trim();

	if (!status) {
		if (!parkedKind(previous, settings)) return false;

		return clearParked(frontmatter);
	}

	if (sameStatus(previous, status)) {
		// Dates are never backfilled. An explicit reason edit while parked is
		// still allowed.
		if (reason === null) return false;

		const parked = parkedKind(status, settings);

		return parked ? writeReason(frontmatter, parked, reason) : false;
	}

	let changed = false;
	const date = journalDate(isoDate(now), journal);

	if (sameStatus(status, settings.completedStatus)) {
		const completedDate = dates.completed
			? journalDate(dates.completed, journal)
			: date;
		setFrontmatterKey(frontmatter, COMPLETED_KEY, completedDate);
		changed = true;

		// Completing a project always leaves a started date too. Prefer the
		// date chosen in the prompt, then an existing one, then the completion
		// date.
		if (dates.started) {
			setFrontmatterKey(
				frontmatter,
				STARTED_KEY,
				journalDate(dates.started, journal),
			);
			changed = true;
		} else if (!hasKey(frontmatter, STARTED_KEY)) {
			setFrontmatterKey(frontmatter, STARTED_KEY, completedDate);
			changed = true;
		}
	} else if (hasKey(frontmatter, COMPLETED_KEY)) {
		removeFrontmatterKey(frontmatter, COMPLETED_KEY);
		changed = true;
	}

	if (
		sameStatus(status, settings.startedStatus) &&
		!hasKey(frontmatter, STARTED_KEY)
	) {
		setFrontmatterKey(frontmatter, STARTED_KEY, date);
		changed = true;
	}

	const parked = parkedKind(status, settings);
	if (clearParked(frontmatter)) changed = true;

	if (parked === 'waiting') {
		setFrontmatterKey(frontmatter, WAITING_SINCE_KEY, date);
		changed = true;
		writeReason(frontmatter, parked, reason ?? '');
	} else if (parked === 'on_hold') {
		setFrontmatterKey(frontmatter, ON_HOLD_SINCE_KEY, date);
		changed = true;
		writeReason(frontmatter, parked, reason ?? '');
	}

	return changed;
}
