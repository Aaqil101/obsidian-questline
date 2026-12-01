/**
 * The project status history. Entries are Dataview-compatible list items in a
 * hidden `%%` block in the project note, or in a sibling Markdown file.
 *
 * Dataview's DQL `file.lists` does not index list items inside `%%` comments.
 * The hidden block is meant to be read with a DataviewJS script that parses
 * the raw note content; the sibling file remains directly DQL-queryable.
 */
import { journalDate, type JournalDates } from '../journal/dates';

export const STATUS_LOG_MARKER = '%% questline:status';
export const STATUS_LOG_TYPE = 'questline-status-log';
const NOTE_MARKER = /^%%\s*questline:status\s*$/im;
const CALLOUT_HEADER = /^>\s*\[!questline-log\][+-]?[^\n]*$/im;
const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

function datePart(date: Date): string {
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');

	return `${date.getFullYear()}-${month}-${day}`;
}

/** A local `YYYY-MM-DD HH:mm:ss` timestamp, journal-linked like `created`. */
export function formatLogTimestamp(
	date: Date,
	journal?: JournalDates,
): string {
	const hours = String(date.getHours()).padStart(2, '0');
	const minutes = String(date.getMinutes()).padStart(2, '0');
	const seconds = String(date.getSeconds()).padStart(2, '0');
	const day = journalDate(datePart(date), journal);

	return `${day} ${hours}:${minutes}:${seconds}`;
}

/** Inline-field values end at `]`, so brackets and newlines become safe text. */
function cleanValue(value: string): string {
	return value
		.replace(/[\r\n]+/g, ' ')
		.replace(/\[/g, '(')
		.replace(/\]/g, ')')
		.trim();
}

/**
 * One Dataview-compatible list item:
 * `- [at:: ...] [prev:: ...] [status:: ...] [reason:: ...]`
 */
export function formatStatusLogLine(
	at: Date,
	previous: string | null | undefined,
	status: string,
	reason: string | null | undefined,
	journal?: JournalDates,
): string {
	const fields = [`[at:: ${formatLogTimestamp(at, journal)}]`];
	const previousText = cleanValue(previous ?? '');
	const statusText = cleanValue(status) || 'No status';
	const reasonText = cleanValue(reason ?? '');

	if (previousText) fields.push(`[prev:: ${previousText}]`);
	fields.push(`[status:: ${statusText}]`);
	if (reasonText) fields.push(`[reason:: ${reasonText}]`);

	return `- ${fields.join(' ')}`;
}

interface NoteBlock {
	index: number;
	end: number;
	raw: string;
}

/** The managed hidden block, including its marker and closing `%%`. */
function readNoteBlock(body: string): NoteBlock | null {
	const marker = NOTE_MARKER.exec(body);
	if (!marker) return null;

	const afterMarker = body.indexOf(
		'\n',
		marker.index + marker[0].length,
	);
	if (afterMarker < 0) return null;

	const close = body.indexOf('\n%%', afterMarker);
	if (close < 0) return null;

	return {
		index: marker.index,
		end: close + 3,
		raw: body.slice(marker.index, close + 3),
	};
}

interface CalloutBlock {
	index: number;
	end: number;
	entries: string[];
}

/** A temporary collapsed callout from an earlier format. */
function readCallout(body: string): CalloutBlock | null {
	const header = CALLOUT_HEADER.exec(body);
	if (!header) return null;

	const lines = body.slice(header.index).split('\n');
	let count = 1;
	while (count < lines.length && (lines[count] ?? '').startsWith('>')) {
		count += 1;
	}

	const raw = lines.slice(0, count).join('\n').replace(/\s+$/, '');
	const entries = lines
		.slice(1, count)
		.map((line) => line.replace(/^>\s?/, '').trim())
		.filter(Boolean);

	return { index: header.index, end: header.index + raw.length, entries };
}

/** Remove a block and the blank lines around it. */
function removeBlock(content: string, index: number, end: number): string {
	const before = content.slice(0, index).replace(/\s+$/, '');
	const after = content.slice(end).replace(/^\s+/, '');
	if (!before) return after;
	if (!after) return before;

	return `${before}\n\n${after}`;
}

/** Put the hidden block directly under the frontmatter. */
function placeBlock(head: string, block: string, body: string): string {
	const rest = body.replace(/^\s+/, '').replace(/\s+$/, '');
	const prefix = head ? `${head}\n\n` : '';

	return rest
		? `${prefix}${block}\n\n${rest}\n`
		: `${prefix}${block}\n`;
}

function noteBlockFrom(entries: readonly string[], line?: string): string {
	const lines = [...entries];
	if (line) lines.push(line);

	return `${STATUS_LOG_MARKER}\n${lines.join('\n')}\n%%`;
}

function appendToNoteBlock(raw: string, line: string): string {
	const lines = raw.split(/\r?\n/);
	if (lines.some((text) => text.trim() === line.trim())) return raw;

	const close = raw.lastIndexOf('\n%%');
	const newline = raw.includes('\r\n') ? '\r\n' : '\n';

	return (
		raw.slice(0, close + 1) +
		line +
		newline +
		raw.slice(close + 1)
	);
}

/**
 * Append an entry to the hidden block, keeping it directly under the
 * frontmatter. A callout from an older format is converted in place,
 * preserving its entries. Other content is untouched.
 */
export function appendToNoteLog(content: string, line: string): string {
	const frontmatter = FRONTMATTER.exec(content);
	const head = frontmatter ? frontmatter[0].replace(/\s+$/, '') : '';
	let body = frontmatter ? content.slice(frontmatter[0].length) : content;

	const note = readNoteBlock(body);
	if (note) {
		const block = appendToNoteBlock(note.raw, line);
		body = removeBlock(body, note.index, note.end);

		return placeBlock(head, block, body);
	}

	const callout = readCallout(body);
	if (callout) {
		const block = noteBlockFrom(callout.entries, line);
		body = removeBlock(body, callout.index, callout.end);

		return placeBlock(head, block, body);
	}

	return placeBlock(head, noteBlockFrom([], line), body);
}

/**
 * Normalize an older callout to the hidden block. Returns null when the note
 * already uses the hidden block or has no status log.
 */
export function migrateNoteLog(content: string): string | null {
	const frontmatter = FRONTMATTER.exec(content);
	const head = frontmatter ? frontmatter[0].replace(/\s+$/, '') : '';
	let body = frontmatter ? content.slice(frontmatter[0].length) : content;

	if (readNoteBlock(body)) return null;

	const callout = readCallout(body);
	if (!callout) return null;

	const block = noteBlockFrom(callout.entries);
	body = removeBlock(body, callout.index, callout.end);

	return placeBlock(head, block, body);
}

/** Append an entry to a visible list, such as a sibling log note. */
export function appendToListLog(content: string, line: string): string {
	if (content.includes(line)) return content;

	if (content.endsWith('\n\n') || content.endsWith('\n')) {
		return `${content}${line}\n`;
	}

	return `${content}\n${line}\n`;
}

/** Append several entries, skipping any the file already contains. */
export function appendLinesToListLog(
	content: string,
	lines: readonly string[],
): string {
	let next = content;
	for (const line of lines) next = appendToListLog(next, line);

	return next;
}

const LIST_LOG_ENTRY = /^-\s+\[at::\s/;

/** The Questline entry lines in a sibling data note. */
export function takeListLogEntries(content: string): string[] {
	return content
		.split(/\r?\n/)
		.map((line) => line.trimEnd())
		.filter((line) => LIST_LOG_ENTRY.test(line));
}

export interface NoteLogTake {
	/** The status entries that were removed from the note, in order. */
	entries: string[];
	/** The note with the managed block removed. */
	content: string;
}

function joinNote(head: string, body: string): string {
	const rest = body.replace(/^\s+/, '');

	if (!head) return rest;

	return rest ? `${head}\n\n${rest}` : `${head}\n`;
}

/**
 * Remove the note's status history and return it, so a caller can move the
 * entries into a sibling log file. Handles the hidden block and the older
 * callout format.
 */
export function takeNoteLog(content: string): NoteLogTake | null {
	const frontmatter = FRONTMATTER.exec(content);
	const head = frontmatter ? frontmatter[0].replace(/\s+$/, '') : '';
	let body = frontmatter ? content.slice(frontmatter[0].length) : content;

	const note = readNoteBlock(body);
	if (note) {
		const entries = note.raw
			.split(/\r?\n/)
			.slice(1, -1)
			.map((line) => line.trim())
			.filter(Boolean);
		body = removeBlock(body, note.index, note.end);

		return { entries, content: joinNote(head, body) };
	}

	const callout = readCallout(body);
	if (callout) {
		body = removeBlock(body, callout.index, callout.end);

		return { entries: callout.entries, content: joinNote(head, body) };
	}

	return null;
}

/** The sibling data path for a project note: `<name>.data.md`. */
export function statusLogPathFor(projectPath: string): string {
	const path = projectPath.replace(/\\/g, '/');
	const slash = path.lastIndexOf('/');
	const folder = slash < 0 ? '' : path.slice(0, slash + 1);
	const name = path.slice(slash + 1).replace(/\.md$/i, '');

	return `${folder}${name}.data.md`;
}

/** The initial content of a sibling data note, with a project link. */
export function statusLogFileContent(projectPath: string): string {
	const link = projectPath
		.replace(/\\/g, '/')
		.replace(/\.md$/i, '')
		.replace(/"/g, '\\"');

	return [
		'---',
		`type: ${STATUS_LOG_TYPE}`,
		`project: "[[${link}]]"`,
		'---',
		'',
		'# Project data',
		'',
		'',
	].join('\n');
}

/** The old and new sibling paths when a project is renamed. */
export function statusLogRename(
	previousPath: string,
	nextPath: string,
): { from: string; to: string } | null {
	const from = statusLogPathFor(previousPath);
	const to = statusLogPathFor(nextPath);

	return from === to ? null : { from, to };
}
