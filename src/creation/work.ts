/** Work-period fields written when a project is completed. */
import { asNumber, asText } from '../fields/values';
import { isoDate, journalDate, type JournalDates } from '../journal/dates';
import {
	sumWorkHours,
	timekeepWindowFromBody,
} from '../timekeep/timekeep';
import { isoFromStored } from './dates';
import { findFrontmatterKey } from './frontmatter';

export interface WorkDates {
	/** Local `YYYY-MM-DD` for the first tracked work. */
	startDate: string;
	/** Local `HH:mm:ss` for the first tracked work. */
	startTime: string;
	/** Local `YYYY-MM-DD` for the last tracked work. */
	endDate: string;
	/** Local `HH:mm:ss` for the last tracked work. */
	endTime: string;
	/** Inclusive calendar days between the start and end dates. */
	days: number;
	/** Total worked hours, rounded to two decimals. */
	hours: number;
}

export const WORK_START_DATE_KEY = 'work_start_date';
export const WORK_START_TIME_KEY = 'work_start_time';
export const WORK_END_DATE_KEY = 'work_end_date';
export const WORK_END_TIME_KEY = 'work_end_time';
export const WORK_DAYS_KEY = 'work_days';
export const WORK_TIME_KEY = 'work_time';
export const WORK_BLOCK_MARKER = '%% questline:work';

const DAY_MS = 86_400_000;
const BLOCK_HEADER = /^%%\s*questline:work\s*$/im;
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const WORK_FIELD = /^\s*(work_[a-z_]+)\s*::\s*(.+?)\s*$/;

/** Local `HH:mm:ss`. */
export function formatWorkTime(date: Date): string {
	const hours = String(date.getHours()).padStart(2, '0');
	const minutes = String(date.getMinutes()).padStart(2, '0');
	const seconds = String(date.getSeconds()).padStart(2, '0');

	return `${hours}:${minutes}:${seconds}`;
}

function parseIsoDate(value: string): number | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
	if (!match) return null;

	return Date.UTC(
		Number(match[1]),
		Number(match[2]) - 1,
		Number(match[3]),
	);
}

/** Inclusive days between two ISO dates, or 0 when the range is invalid. */
export function workDays(startDate: string, endDate: string): number {
	const start = parseIsoDate(startDate);
	const end = parseIsoDate(endDate);
	if (start === null || end === null || end < start) return 0;

	return Math.floor((end - start) / DAY_MS) + 1;
}

function roundHours(value: number): number {
	return Math.round(value * 100) / 100;
}

function existingText(
	frontmatter: Record<string, unknown>,
	key: string,
): string | null {
	const name = findFrontmatterKey(frontmatter, key);

	return name === undefined ? null : asText(frontmatter[name]);
}

function existingNumber(
	frontmatter: Record<string, unknown>,
	key: string,
): number | null {
	const name = findFrontmatterKey(frontmatter, key);

	return name === undefined ? null : asNumber(frontmatter[name]);
}

/**
 * Prefill the work period from Timekeep when it is enabled. Existing work
 * fields are the fallback, then the lifecycle start date and completion date.
 */
export function defaultWorkDates(
	body: string,
	frontmatter: Record<string, unknown> | null | undefined,
	started: string | null | undefined,
	completedDefault: string,
	now: Date,
	useTimekeep: boolean,
): WorkDates {
	const fields = frontmatter ?? {};
	const block = readWorkBlock(body);
	const window = useTimekeep
		? timekeepWindowFromBody(body, now)
		: { start: null, end: null };
	const total =
		useTimekeep && window.start
			? sumWorkHours(body, { now }).hours
			: null;

	const startDate =
		(window.start ? isoDate(window.start) : null) ??
		block?.startDate ??
		isoFromStored(existingText(fields, WORK_START_DATE_KEY)) ??
		isoFromStored(started) ??
		completedDefault;
	const startTime =
		(window.start ? formatWorkTime(window.start) : null) ??
		block?.startTime ??
		existingText(fields, WORK_START_TIME_KEY) ??
		'00:00:00';
	const endDate =
		(window.end ? isoDate(window.end) : null) ??
		block?.endDate ??
		isoFromStored(existingText(fields, WORK_END_DATE_KEY)) ??
		completedDefault;
	const endTime =
		(window.end ? formatWorkTime(window.end) : null) ??
		block?.endTime ??
		existingText(fields, WORK_END_TIME_KEY) ??
		formatWorkTime(now);
	const hours =
		total !== null
			? roundHours(total)
			: (block?.hours ??
				existingNumber(fields, WORK_TIME_KEY) ??
				0);
	const safeEndDate = endDate < startDate ? startDate : endDate;

	return {
		startDate,
		startTime,
		endDate: safeEndDate,
		endTime,
		days: workDays(startDate, safeEndDate),
		hours,
	};
}

/** Prefill only the start of the work period when a project starts. */
export function defaultWorkStart(
	body: string,
	frontmatter: Record<string, unknown> | null | undefined,
	started: string | null | undefined,
	now: Date,
	useTimekeep: boolean,
): Pick<WorkDates, 'startDate' | 'startTime'> {
	const fields = frontmatter ?? {};
	const block = readWorkBlock(body);
	const window = useTimekeep
		? timekeepWindowFromBody(body, now)
		: { start: null, end: null };

	return {
		startDate:
			(window.start ? isoDate(window.start) : null) ??
			block?.startDate ??
			isoFromStored(existingText(fields, WORK_START_DATE_KEY)) ??
			isoFromStored(started) ??
			isoDate(now),
		startTime:
			(window.start ? formatWorkTime(window.start) : null) ??
			block?.startTime ??
			existingText(fields, WORK_START_TIME_KEY) ??
			formatWorkTime(now),
	};
}

export interface WorkBlockValues {
	startDate?: string;
	startTime?: string;
	endDate?: string;
	endTime?: string;
	days?: number;
	hours?: number;
}

interface BlockRange {
	index: number;
	end: number;
}

function blockRange(body: string): BlockRange | null {
	const marker = BLOCK_HEADER.exec(body);
	if (!marker) return null;

	const afterMarker = body.indexOf(
		'\n',
		marker.index + marker[0].length,
	);
	if (afterMarker < 0) return null;

	const close = body.indexOf('\n%%', afterMarker);
	if (close < 0) return null;

	return { index: marker.index, end: close + 3 };
}

function readWorkValues(raw: string): WorkBlockValues {
	const values: WorkBlockValues = {};
	for (const line of raw.split(/\r?\n/)) {
		const match = WORK_FIELD.exec(line);
		if (!match) continue;

		const key = match[1] ?? '';
		const value = match[2]?.trim() ?? '';

		if (key === WORK_START_DATE_KEY) {
			values.startDate = isoFromStored(value) ?? undefined;
		} else if (key === WORK_START_TIME_KEY) {
			values.startTime = value;
		} else if (key === WORK_END_DATE_KEY) {
			values.endDate = isoFromStored(value) ?? undefined;
		} else if (key === WORK_END_TIME_KEY) {
			values.endTime = value;
		} else if (key === WORK_DAYS_KEY) {
			const days = asNumber(value);
			if (days !== null) values.days = days;
		} else if (key === WORK_TIME_KEY) {
			const hours = asNumber(value);
			if (hours !== null) values.hours = hours;
		}
	}

	return values;
}

/** Read the managed work block's Dataview inline fields. */
export function readWorkBlock(body: string): WorkBlockValues | null {
	const range = blockRange(body);
	if (!range) return null;

	return readWorkValues(body.slice(range.index, range.end));
}

export interface TakenWorkBlock {
	/** The fields that were in the block. */
	work: WorkBlockValues;
	/** The note with the block removed. */
	content: string;
}

/** Remove the work block from a note and return its fields. */
export function takeWorkBlock(content: string): TakenWorkBlock | null {
	const frontmatter = FRONTMATTER.exec(content);
	const head = frontmatter ? frontmatter[0].replace(/\s+$/, '') : '';
	const body = frontmatter
		? content.slice(frontmatter[0].length)
		: content;
	const range = blockRange(body);
	if (!range) return null;

	const work = readWorkValues(body.slice(range.index, range.end));
	const cleaned = removeBlock(body, range.index, range.end)
		.replace(/^\s+/, '')
		.replace(/\s+$/, '');

	return {
		work,
		content: head
			? cleaned
				? `${head}\n\n${cleaned}`
				: `${head}\n`
			: cleaned,
	};
}

function blockLines(
	work: Partial<WorkDates>,
	journal?: JournalDates,
): string {
	const lines = [WORK_BLOCK_MARKER];

	if (work.startDate) {
		lines.push(
			`${WORK_START_DATE_KEY}:: ${journalDate(work.startDate, journal)}`,
		);
	}
	if (work.startTime) {
		lines.push(`${WORK_START_TIME_KEY}:: ${work.startTime}`);
	}
	if (work.endDate) {
		lines.push(
			`${WORK_END_DATE_KEY}:: ${journalDate(work.endDate, journal)}`,
		);
	}
	if (work.endTime) {
		lines.push(`${WORK_END_TIME_KEY}:: ${work.endTime}`);
	}
	if (work.days !== undefined) {
		lines.push(`${WORK_DAYS_KEY}:: ${work.days}`);
	}
	if (work.hours !== undefined) {
		lines.push(`${WORK_TIME_KEY}:: ${roundHours(work.hours)}`);
	}
	lines.push('%%');

	return lines.join('\n');
}

function removeBlock(body: string, index: number, end: number): string {
	const before = body.slice(0, index).replace(/\s+$/, '');
	const after = body.slice(end).replace(/^\s+/, '');
	if (!before) return after;
	if (!after) return before;

	return `${before}\n\n${after}`;
}

function placeTop(body: string, block: string): string {
	const rest = body.replace(/^\s+/, '').replace(/\s+$/, '');

	return rest ? `${block}\n\n${rest}\n` : `${block}\n`;
}

/** Insert or replace the hidden work block at the top of a body. */
export function insertWorkBlock(
	body: string,
	work: Partial<WorkDates>,
	journal?: JournalDates,
): string {
	const block = blockLines(work, journal);
	const range = blockRange(body);
	const cleaned = range ? removeBlock(body, range.index, range.end) : body;

	return placeTop(cleaned, block);
}

/** Insert or replace the hidden work block in a full note. */
export function writeWorkBlock(
	content: string,
	work: Partial<WorkDates>,
	journal?: JournalDates,
): string {
	return writeBlock(content, work, journal);
}

/** Write the start fields while keeping any existing end fields. */
export function writeWorkStartBlock(
	content: string,
	start: Pick<WorkDates, 'startDate' | 'startTime'>,
	journal?: JournalDates,
): string {
	const frontmatter = FRONTMATTER.exec(content);
	const head = frontmatter ? frontmatter[0].replace(/\s+$/, '') : '';
	const body = frontmatter
		? content.slice(frontmatter[0].length)
		: content;
	const current = readWorkBlock(body) ?? {};
	const next = insertWorkBlock(
		body,
		{ ...current, ...start },
		journal,
	);

	return head ? `${head}\n\n${next}` : next;
}

function writeBlock(
	content: string,
	work: Partial<WorkDates>,
	journal?: JournalDates,
): string {
	const frontmatter = FRONTMATTER.exec(content);
	const head = frontmatter ? frontmatter[0].replace(/\s+$/, '') : '';
	const body = frontmatter
		? content.slice(frontmatter[0].length)
		: content;
	const next = insertWorkBlock(body, work, journal);

	return head ? `${head}\n\n${next}` : next;
}
