/** Pure parsing, sorting, grouping, and filtering for status log entries. */
import { noteName } from '../index/build';
import { isoDate } from '../journal/dates';

export type LogSource = 'note' | 'file';

/** A meaningful transition, derived from the previous and new status. */
export type LogChangeType =
	| 'started'
	| 'completed'
	| 'reopened'
	| 'parked'
	| 'resumed';

/** The configured status names that define each change type. */
export interface LogStatusNames {
	started: string;
	completed: string;
	waiting: string;
	onHold: string;
}

export interface StatusLogEntry {
	/** The stored `at` value, including a journal link when present. */
	at: string;
	/** Local timestamp in milliseconds, or null when the date is invalid. */
	timestamp: number | null;
	/** `YYYY-MM-DD`, or an empty string when the date is missing. */
	dateKey: string;
	/** `HH:mm` or `HH:mm:ss`, or an empty string. */
	time: string;
	previous: string | null;
	status: string;
	reason: string | null;
	projectPath: string;
	projectName: string;
}

export interface LogFilter {
	/** New status to keep, or an empty string for all statuses. */
	status: string;
	/** Previous status to keep, or an empty string for all. */
	previous?: string;
	/** Project path to keep, or an empty string for all projects. */
	project?: string;
	/** Inclusive `YYYY-MM-DD` lower bound. */
	from?: string;
	/** Inclusive `YYYY-MM-DD` upper bound. */
	to?: string;
	/** Keep entries with or without a reason. */
	reason?: 'any' | 'yes' | 'no';
	/** Fuzzy text to match against the reason. */
	reasonSearch?: string;
	/** Keep only this kind of transition. */
	change?: LogChangeType;
}

export interface LogDayGroup {
	dateKey: string;
	label: string;
	entries: StatusLogEntry[];
}

/** Read one bracketed inline field, respecting nested wikilinks. */
export function readStatusField(line: string, key: string): string | null {
	const start = line.indexOf(`[${key}::`);
	if (start < 0) return null;

	const valueStart = start + key.length + 3;
	let depth = 0;

	for (let index = start; index < line.length; index += 1) {
		const char = line[index];
		if (char === '[') depth += 1;
		else if (char === ']') {
			depth -= 1;
			if (depth === 0) return line.slice(valueStart, index).trim();
		}
	}

	return null;
}

function parseAt(value: string): {
	dateKey: string;
	time: string;
	timestamp: number | null;
} {
	const link = /^\[\[([^\]|#]+)/.exec(value.trim())?.[1]?.trim();
	const text = link ?? value;
	const date = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
	const time = /(\d{2}:\d{2})(?::(\d{2}))?/.exec(value);
	const dateKey = date ? `${date[1]}-${date[2]}-${date[3]}` : '';
	const timeText = time
		? `${time[1]}${time[2] ? `:${time[2]}` : ''}`
		: '';

	let timestamp: number | null = null;
	if (date) {
		const [hours, minutes, seconds] = (timeText || '00:00')
			.split(':')
			.map(Number);
		const parsed = new Date(
			Number(date[1]),
			Number(date[2]) - 1,
			Number(date[3]),
			hours || 0,
			minutes || 0,
			seconds || 0,
		).getTime();
		timestamp = Number.isFinite(parsed) ? parsed : null;
	}

	return { dateKey, time: timeText, timestamp };
}

function entryFromLine(
	line: string,
	projectPath: string,
	projectName: string,
): StatusLogEntry | null {
	const at = readStatusField(line, 'at');
	const status = readStatusField(line, 'status');
	if (at === null || !at || status === null) return null;

	const parsed = parseAt(at);

	return {
		at,
		timestamp: parsed.timestamp,
		dateKey: parsed.dateKey,
		time: parsed.time,
		previous: readStatusField(line, 'prev') || null,
		status: status || 'No status',
		reason: readStatusField(line, 'reason') || null,
		projectPath,
		projectName,
	};
}

function isEntryLine(line: string): boolean {
	return /^-\s+\[at::/.test(line.trim());
}

function compareEntries(
	left: StatusLogEntry,
	right: StatusLogEntry,
): number {
	const leftAt = left.timestamp ?? Number.NEGATIVE_INFINITY;
	const rightAt = right.timestamp ?? Number.NEGATIVE_INFINITY;
	if (leftAt !== rightAt) return rightAt - leftAt;

	return right.at.localeCompare(left.at);
}

/**
 * Parse the hidden block (and the temporary callout) from a project note, or
 * the visible list items from a sibling log file.
 */
export function parseStatusLog(
	content: string,
	projectPath: string,
	projectName: string,
	source: LogSource = 'note',
): StatusLogEntry[] {
	const lines = new Set<string>();

	if (source === 'note') {
		const block = /%%\s*questline:status\s*\r?\n([\s\S]*?)\r?\n%%/i.exec(
			content,
		);
		if (block) {
			for (const line of (block[1] ?? '').split(/\r?\n/)) {
				if (isEntryLine(line)) lines.add(line.trim());
			}
		}

		const callout =
			/^>\s*\[!questline-log\][+-]?[^\n]*\r?\n((?:>.*(?:\r?\n|$))*)/im.exec(
				content,
			);
		if (callout) {
			for (const line of (callout[1] ?? '').split(/\r?\n/)) {
				const entry = line.replace(/^>\s?/, '').trim();
				if (isEntryLine(entry)) lines.add(entry);
			}
		}
	} else {
		for (const line of content.split(/\r?\n/)) {
			if (isEntryLine(line)) lines.add(line.trim());
		}
	}

	const entries: StatusLogEntry[] = [];
	for (const line of lines) {
		const entry = entryFromLine(
			line,
			projectPath,
			projectName,
		);
		if (entry) entries.push(entry);
	}

	return entries.sort(compareEntries);
}

function sameStatusText(left: string, right: string): boolean {
	return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** Classify a transition using the configured status names. */
export function logChangeType(
	entry: Pick<StatusLogEntry, 'previous' | 'status'>,
	statuses: LogStatusNames,
): LogChangeType | null {
	const previous = entry.previous ?? '';
	const completed = sameStatusText(entry.status, statuses.completed);
	const wasCompleted = sameStatusText(previous, statuses.completed);
	const parked =
		sameStatusText(entry.status, statuses.waiting) ||
		sameStatusText(entry.status, statuses.onHold);
	const wasParked =
		sameStatusText(previous, statuses.waiting) ||
		sameStatusText(previous, statuses.onHold);

	if (wasCompleted && !completed) return 'reopened';
	if (completed) return 'completed';
	if (wasParked && sameStatusText(entry.status, statuses.started)) {
		return 'resumed';
	}
	if (parked && !wasParked) return 'parked';
	if (
		sameStatusText(entry.status, statuses.started) &&
		!sameStatusText(previous, statuses.started)
	) {
		return 'started';
	}

	return null;
}

/** Case-insensitive subsequence match, so `bgr` finds `Budget review`. */
function fuzzyReasonMatch(query: string, reason: string): boolean {
	const needle = query.trim().toLowerCase().replace(/\s+/g, '');
	if (!needle) return true;

	const haystack = reason.toLowerCase();
	let at = 0;
	for (const char of needle) {
		at = haystack.indexOf(char, at);
		if (at < 0) return false;
		at += 1;
	}

	return true;
}

/** Filter by project, statuses, reason, change type, and date bounds. */
export function filterLogEntries(
	entries: readonly StatusLogEntry[],
	filter: LogFilter,
	statuses?: LogStatusNames,
): StatusLogEntry[] {
	const status = filter.status.trim().toLowerCase();
	const previous = filter.previous?.trim().toLowerCase() ?? '';
	const project = filter.project?.trim().toLowerCase() ?? '';
	const from = filter.from?.trim() ?? '';
	const to = filter.to?.trim() ?? '';

	return entries.filter((entry) => {
		if (project && entry.projectPath.toLowerCase() !== project) {
			return false;
		}
		if (status && entry.status.toLowerCase() !== status) return false;
		if (
			previous &&
			(entry.previous ?? '').toLowerCase() !== previous
		) {
			return false;
		}
		if (from && (!entry.dateKey || entry.dateKey < from)) return false;
		if (to && (!entry.dateKey || entry.dateKey > to)) return false;
		if (filter.reason === 'yes' && !entry.reason) return false;
		if (filter.reason === 'no' && entry.reason) return false;
		if (
			filter.reasonSearch &&
			!fuzzyReasonMatch(filter.reasonSearch, entry.reason ?? '')
		) {
			return false;
		}
		if (
			filter.change &&
			statuses &&
			logChangeType(entry, statuses) !== filter.change
		) {
			return false;
		}

		return true;
	});
}

function dayLabel(dateKey: string, now: Date): string {
	if (!dateKey) return 'Unknown date';

	const today = isoDate(now);
	const yesterday = isoDate(
		new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1),
	);
	if (dateKey === today) return 'Today';
	if (dateKey === yesterday) return 'Yesterday';

	const [year = 0, month = 1, day = 1] = dateKey.split('-').map(Number);
	const date = new Date(year, month - 1, day);
	if (Number.isNaN(date.getTime())) return dateKey;

	return date.toLocaleDateString(undefined, {
		weekday: 'short',
		year: 'numeric',
		month: 'short',
		day: 'numeric',
	});
}

/** Group sorted entries by day, newest day first. */
export function groupLogEntries(
	entries: readonly StatusLogEntry[],
	now: Date = new Date(),
): LogDayGroup[] {
	const groups = new Map<string, StatusLogEntry[]>();
	for (const entry of entries) {
		const key = entry.dateKey || '';
		const list = groups.get(key) ?? [];
		list.push(entry);
		groups.set(key, list);
	}

	const keys = [...groups.keys()].sort((left, right) => {
		if (!left) return 1;
		if (!right) return -1;

		return right.localeCompare(left);
	});

	return keys.map((dateKey) => ({
		dateKey,
		label: dayLabel(dateKey, now),
		entries: groups.get(dateKey) ?? [],
	}));
}

export interface LogProjectSummary {
	projectPath: string;
	projectName: string;
	entryCount: number;
	/** The newest entry for this project. */
	latest: StatusLogEntry;
}

/** One summary per project, most recently active first. */
export function logProjectSummaries(
	entries: readonly StatusLogEntry[],
): LogProjectSummary[] {
	const summaries = new Map<string, LogProjectSummary>();
	for (const entry of entries) {
		const existing = summaries.get(entry.projectPath);
		if (!existing) {
			summaries.set(entry.projectPath, {
				projectPath: entry.projectPath,
				projectName: entry.projectName,
				entryCount: 1,
				latest: entry,
			});
			continue;
		}

		existing.entryCount += 1;
		const current = existing.latest.timestamp ?? Number.NEGATIVE_INFINITY;
		const next = entry.timestamp ?? Number.NEGATIVE_INFINITY;
		if (next > current) existing.latest = entry;
	}

	return [...summaries.values()].sort((left, right) => {
		const leftAt = left.latest.timestamp ?? Number.NEGATIVE_INFINITY;
		const rightAt = right.latest.timestamp ?? Number.NEGATIVE_INFINITY;
		if (leftAt !== rightAt) return rightAt - leftAt;

		return left.projectName.localeCompare(right.projectName);
	});
}

function orderStatuses(
	seen: Map<string, string>,
	configured: readonly string[],
): string[] {
	const options: string[] = [];
	for (const status of configured) {
		const key = status.trim().toLowerCase();
		const value = seen.get(key);
		if (value === undefined) continue;

		options.push(value);
		seen.delete(key);
	}

	options.push(
		...[...seen.values()].sort((left, right) =>
			left.localeCompare(right),
		),
	);

	return options;
}

/** Configured statuses seen in the log, then any unknown statuses. */
export function logStatusOptions(
	entries: readonly StatusLogEntry[],
	configured: readonly string[],
): string[] {
	const seen = new Map<string, string>();
	for (const entry of entries) {
		const key = entry.status.trim().toLowerCase();
		if (key && !seen.has(key)) seen.set(key, entry.status.trim());
	}

	return orderStatuses(seen, configured);
}

/** Configured previous statuses seen in the log, then any unknown ones. */
export function logPreviousStatusOptions(
	entries: readonly StatusLogEntry[],
	configured: readonly string[],
): string[] {
	const seen = new Map<string, string>();
	for (const entry of entries) {
		const value = entry.previous?.trim();
		if (!value) continue;

		const key = value.toLowerCase();
		if (!seen.has(key)) seen.set(key, value);
	}

	return orderStatuses(seen, configured);
}

/** A sibling log path mapped back to its project note. */
export function projectPathFromLogPath(path: string): string {
	return path.replace(/\\/g, '/').replace(/\.(?:data|status-log)\.md$/i, '.md');
}

/** A `project` frontmatter link mapped to a note path. */
export function projectPathFromLogLink(value: unknown): string | null {
	const text = Array.isArray(value)
		? value.map(String).join(' ')
		: typeof value === 'string'
			? value
			: '';
	const link = /\[\[([^\]|#]+)/.exec(text)?.[1]?.trim();
	if (!link) return null;

	return /\.md$/i.test(link) ? link : `${link}.md`;
}

/** A display name for a project path that is not in the index. */
export function logProjectName(path: string): string {
	return noteName(path);
}
