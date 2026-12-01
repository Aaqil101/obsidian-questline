/** Read status log entries from project notes and sibling log files. */
import type { App, TFile } from 'obsidian';
import type { QuestlineIndex } from '../index/types';
import {
	logProjectName,
	parseStatusLog,
	projectPathFromLogLink,
	projectPathFromLogPath,
	type StatusLogEntry,
} from './parse';

interface CachedLog {
	mtime: number;
	entries: StatusLogEntry[];
}

/**
 * Caches parsed entries per index object. Opening or repainting the Logs tab
 * does not rescan sibling files unless their mtime changed.
 */
export class StatusLogService {
	private readonly cached = new Map<string, CachedLog>();
	private entries: StatusLogEntry[] | null = null;
	private indexRef: QuestlineIndex | null = null;

	constructor(private readonly app: App) {}

	async entriesFor(index: QuestlineIndex): Promise<StatusLogEntry[]> {
		if (this.indexRef === index && this.entries) return this.entries;

		const entries = this.inNoteEntries(index);
		entries.push(...(await this.siblingEntries(index)));
		entries.sort(compareEntries);

		this.indexRef = index;
		this.entries = entries;

		return entries;
	}

	private inNoteEntries(index: QuestlineIndex): StatusLogEntry[] {
		const entries: StatusLogEntry[] = [];

		for (const project of index.projects) {
			const note = index.notes.get(project.path);
			if (!note) continue;

			entries.push(
				...parseStatusLog(note.body, project.path, project.name),
			);
		}

		return entries;
	}

	private frontmatter(
		file: TFile,
	): Record<string, unknown> | undefined {
		return this.app.metadataCache.getFileCache(file)?.frontmatter;
	}

	private async siblingEntries(
		index: QuestlineIndex,
	): Promise<StatusLogEntry[]> {
		const files = this.app.vault.getMarkdownFiles().filter((file) => {
			const type = this.frontmatter(file)?.type;
			if (type === 'questline-status-log') return true;

			// Older builds used the `.status-log.md` suffix alone.
			return file.path.endsWith('.status-log.md');
		});
		const entries: StatusLogEntry[] = [];
		const seen = new Set<string>();

		for (const file of files) {
			seen.add(file.path);
			const cached = this.cached.get(file.path);
			if (cached && cached.mtime === file.stat.mtime) {
				entries.push(...cached.entries);
				continue;
			}

			const content = await this.app.vault.cachedRead(file);
			const rawProject = projectPathFromLogLink(
				this.frontmatter(file)?.project,
			);
			const projectPath = rawProject
				? (this.app.metadataCache.getFirstLinkpathDest(
						rawProject.replace(/\.md$/i, ''),
						file.path,
					)?.path ?? rawProject)
				: projectPathFromLogPath(file.path);
			const project = index.projectByPath.get(projectPath);
			const projectName = project?.name ?? logProjectName(projectPath);
			const parsed = parseStatusLog(
				content,
				projectPath,
				projectName,
				'file',
			);

			this.cached.set(file.path, {
				mtime: file.stat.mtime,
				entries: parsed,
			});
			entries.push(...parsed);
		}

		for (const path of [...this.cached.keys()]) {
			if (!seen.has(path)) this.cached.delete(path);
		}

		return entries;
	}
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
