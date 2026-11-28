/**
 * The project status history. Entries are Dataview-compatible list items with
 * bracketed inline fields, either inside a hidden block in the project note or
 * in a sibling Markdown file.
 */
import { journalDate, type JournalDates } from '../journal/dates';

export const STATUS_LOG_MARKER = '%% questline:status';
export const STATUS_LOG_TYPE = 'questline-status-log';
const NOTE_BLOCK = /^%%\s*questline:status\s*$/im;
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

/** A well-formed managed block, or null without one. */
function readBlock(
	content: string,
): { index: number; end: number; raw: string } | null {
	const marker = NOTE_BLOCK.exec(content);
	if (!marker) return null;

	const afterMarker = content.indexOf(
		'\n',
		marker.index + marker[0].length,
	);
	if (afterMarker < 0) return null;

	const close = content.indexOf('\n%%', afterMarker);
	if (close < 0) return null;

	return {
		index: marker.index,
		end: close + 3,
		raw: content.slice(marker.index, close + 3),
	};
}

/**
 * Remove a managed block and the blank lines around it, so the block can be
 * placed directly under the frontmatter. Other content is left alone.
 */
function removeBlock(content: string, index: number, end: number): string {
	const before = content.slice(0, index).replace(/\s+$/, '');
	const after = content.slice(end).replace(/^\s+/, '');
	if (!before) return after;
	if (!after) return before;

	return `${before}\n\n${after}`;
}

/**
 * Append an entry to the managed block, keeping the block directly under the
 * frontmatter. The block is created when it is missing, and an existing block
 * is moved there if an older entry sits elsewhere. Other content is untouched.
 */
export function appendToNoteLog(content: string, line: string): string {
	const frontmatter = FRONTMATTER.exec(content);
	const head = frontmatter ? frontmatter[0].replace(/\s+$/, '') : '';
	let body = frontmatter ? content.slice(frontmatter[0].length) : content;

	let blockText: string;
	const block = readBlock(body);
	if (block) {
		// Insert into the existing block text so every earlier entry survives
		// exactly as written.
		const hasLine = block.raw.split(/\r?\n/).includes(line);
		if (hasLine) {
			blockText = block.raw;
		} else {
			const close = block.raw.lastIndexOf('\n%%');
			const newline = block.raw.includes('\r\n') ? '\r\n' : '\n';
			blockText =
				block.raw.slice(0, close + 1) +
				line +
				newline +
				block.raw.slice(close + 1);
		}

		body = removeBlock(body, block.index, block.end);
	} else {
		blockText = `${STATUS_LOG_MARKER}\n${line}\n%%`;
	}

	const rest = body.replace(/^\s+/, '').replace(/\s+$/, '');
	const prefix = head ? `${head}\n\n` : '';

	return rest ? `${prefix}${blockText}\n\n${rest}\n` : `${prefix}${blockText}\n`;
}

/** Append an entry to a visible list, such as a sibling log note. */
export function appendToListLog(content: string, line: string): string {
	if (content.includes(line)) return content;

	if (content.endsWith('\n\n') || content.endsWith('\n')) {
		return `${content}${line}\n`;
	}

	return `${content}\n${line}\n`;
}

/** The sibling log path for a project note: `<name>.status-log.md`. */
export function statusLogPathFor(projectPath: string): string {
	const path = projectPath.replace(/\\/g, '/');
	const slash = path.lastIndexOf('/');
	const folder = slash < 0 ? '' : path.slice(0, slash + 1);
	const name = path.slice(slash + 1).replace(/\.md$/i, '');

	return `${folder}${name}.status-log.md`;
}

/** The initial content of a sibling log note, with a project link. */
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
		'# Status log',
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
