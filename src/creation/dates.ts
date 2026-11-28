/** Small date helpers shared by completion prompts and creation. */
import { isoDate } from '../journal/dates';

/** Today's local date as `YYYY-MM-DD`. */
export function todayIso(now: Date = new Date()): string {
	return isoDate(now);
}

/** The `YYYY-MM-DD` part of a stored date, with or without a journal link. */
export function isoFromStored(
	value: string | null | undefined,
): string | null {
	const text = value?.trim() ?? '';
	if (!text) return null;

	const link = /^\[\[([^\]|#]+)/.exec(text)?.[1]?.trim();
	const match = /^(\d{4}-\d{2}-\d{2})/.exec(link ?? text);

	return match?.[1] ?? null;
}
