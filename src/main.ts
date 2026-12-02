import { Notice, Plugin, TFile, TFolder } from 'obsidian';
import { autoMoveWaitingProjects } from './creation/autoMove';
import { moveNoteLogsToFiles, mergeLogsIntoNotes } from './creation/statusLogFiles';
import { statusLogRename } from './creation/statusLog';
import { collectJournalDates } from './journal/collect';
import { QuestlineIndexService } from './index/service';
import { createVaultReader, WINDOW_TIMERS } from './index/source';
import type { QuestlineIndex } from './index/types';
import {
	DEFAULT_SETTINGS,
	QuestlineSettingTab,
	appearanceChanged,
	resolveConfig,
	type FolderKind,
	type QuestlineConfig,
	type QuestlineSettings,
} from './settings';
import { registerTemplateCommands } from './templates/commands';
import { registerCreationCommands } from './creation/commands';
import { registerDashboardView } from './views/dashboard';
import { registerProgressBlocks } from './views/blocks';
import {
	createStarterTemplates as writeStarterTemplates,
	templateNotePath,
} from './templates/notes';
import { STARTER_TEMPLATES } from './templates/builtin';
import type { StarterResult } from './templates/starter';

export default class QuestlinePlugin extends Plugin {
	settings!: QuestlineSettings;
	private config!: QuestlineConfig;
	private questline!: QuestlineIndexService;
	private autoMoveRunning = false;
	private readonly autoMoveAttempted = new Set<string>();

	async onload() {
		await this.loadSettings();
		this.config = this.buildConfig();

		this.questline = new QuestlineIndexService(createVaultReader(this.app), {
			timers: WINDOW_TIMERS,
			config: this.config,
		});

		// This adds a settings tab so the user can configure various aspects of the plugin
		this.addSettingTab(new QuestlineSettingTab(this.app, this));

		registerTemplateCommands(this);
		registerCreationCommands(this);
		registerProgressBlocks(this);
		registerDashboardView(this);
		this.registerIndexEvents();
		this.questline.onRefresh((index) => {
			void this.autoMoveWaiting(index);
		});
		// Waiting is measured in days; an hourly pass catches projects that age
		// past the limit while Obsidian sits idle.
		this.registerInterval(
			window.setInterval(() => {
				void this.autoMoveWaiting(this.questline.getIndex());
			}, 60 * 60 * 1000),
		);
		this.app.workspace.onLayoutReady(() => {
			void this.questline.refresh();
		});
	}

	/** Move waiting projects past the configured limit to on hold. */
	private async autoMoveWaiting(index: QuestlineIndex): Promise<void> {
		if (this.autoMoveRunning) return;

		this.autoMoveRunning = true;
		try {
			const moved = await autoMoveWaitingProjects(
				this.app,
				index,
				this.config,
				this.autoMoveAttempted,
			);
			if (moved === 0) return;

			new Notice(
				`Moved ${moved} waiting ${
					moved === 1 ? 'project' : 'projects'
				} to ${this.config.onHoldStatus}.`,
			);
		} finally {
			this.autoMoveRunning = false;
		}
	}

	onunload() {
		this.questline.destroy();
	}

	/** The cached index. Render paths read this and never rescan the vault. */
	getIndex(): QuestlineIndex {
		return this.questline.getIndex();
	}

	/** Validated settings shared by creation, the index, and the views. */
	getConfig(): QuestlineConfig {
		return this.config;
	}

	/** Persist a settings change and rebuild the index if it depends on it. */
	async updateSettings(patch: Partial<QuestlineSettings>): Promise<void> {
		const previous = this.getConfig();
		this.settings = { ...this.settings, ...patch };
		// Rebuild before saving, so a button clicked right after leaving an
		// input already reads the value that was just typed.
		this.config = this.buildConfig();
		const onlyAppearanceChanged = appearanceChanged(previous, this.config);
		const movingLogs =
			previous.statusLogMode !== 'file' &&
			this.config.statusLogMode === 'file';
		const mergingLogs =
			previous.statusLogMode === 'file' &&
			this.config.statusLogMode !== 'file';
		await this.saveSettings();

		if (await this.questline.setConfig(this.config)) {
			this.questline.scheduleRefresh();
		} else if (onlyAppearanceChanged) {
			this.questline.notifyRefresh();
		}

		if (movingLogs) await this.moveStatusLogsToFiles();
		else if (mergingLogs) await this.mergeStatusLogsIntoNotes();
	}

	/** Put every project's in-note status history in its sibling data file. */
	private async moveStatusLogsToFiles(): Promise<void> {
		try {
			const index = await this.questline.refresh();
			const journal = this.config.lifecycleDates
				? collectJournalDates(this.app.vault, this.config)
				: undefined;
			const result = await moveNoteLogsToFiles(
				this.app,
				index,
				journal,
			);

			if (result.notes > 0) {
				const entries =
					result.entries === 1 ? 'entry' : 'entries';
				const notes = result.notes === 1 ? 'project' : 'projects';
				const work = result.work > 0 ? ' and work fields' : '';
				new Notice(
					`Moved ${result.entries} status ${entries}${work} from ${result.notes} ${notes} into separate data files.`,
				);
				this.questline.scheduleRefresh();
			}

			if (result.failed > 0) {
				new Notice(
					`Questline could not move the status history for ${result.failed} ${
						result.failed === 1 ? 'project' : 'projects'
					}.`,
				);
			}
		} catch {
			new Notice(
				'Questline could not move the status history into separate files.',
			);
		}
	}

	/** Merge each sibling data file back into its project note. */
	private async mergeStatusLogsIntoNotes(): Promise<void> {
		try {
			const index = await this.questline.refresh();
			const journal = this.config.lifecycleDates
				? collectJournalDates(this.app.vault, this.config)
				: undefined;
			const result = await mergeLogsIntoNotes(
				this.app,
				index,
				journal,
			);

			if (result.files > 0) {
				const notes = result.notes === 1 ? 'project' : 'projects';
				new Notice(
					`Merged the data from ${result.files} ${
						result.files === 1 ? 'file' : 'files'
					} back into ${result.notes} ${notes}.`,
				);
				this.questline.scheduleRefresh();
			}

			if (result.failed > 0) {
				new Notice(
					`Questline could not merge the data for ${result.failed} ${
						result.failed === 1 ? 'project' : 'projects'
					}.`,
				);
			}
		} catch {
			new Notice(
				'Questline could not merge the separate files back into the project notes.',
			);
		}
	}

	/** Subscribe to index rebuilds. Returns an unsubscribe function. */
	onIndexRefresh(listener: (index: QuestlineIndex) => void): () => void {
		return this.questline.onRefresh(listener);
	}

	/** Write the editable starter templates, or report the ones already there. */
	async createStarterTemplates(): Promise<StarterResult> {
		const result = await writeStarterTemplates(this.app, this.config);
		if (result.folderMissing) return result;

		// Point the template settings at the starter files when they are blank,
		// so the created notes are actually used by creation.
		const patch: Partial<QuestlineSettings> = {};
		for (const starter of STARTER_TEMPLATES) {
			if (this.settings[starter.setting].trim()) continue;

			const path = templateNotePath(
				`${this.config.templateFolder}/${starter.fileName}`,
			);
			if (this.app.vault.getAbstractFileByPath(path)) {
				patch[starter.setting] = path;
			}
		}

		if (Object.keys(patch).length > 0) await this.updateSettings(patch);

		return result;
	}

	private buildConfig(): QuestlineConfig {
		return resolveConfig(this.settings, (path) => this.folderKind(path));
	}

	private folderKind(path: string): FolderKind {
		const entry = this.app.vault.getAbstractFileByPath(path);
		if (!entry) return 'missing';

		return entry instanceof TFolder ? 'folder' : 'file';
	}

	private registerIndexEvents(): void {
		const refresh = () => {
			this.questline.scheduleRefresh();
		};

		this.registerEvent(
			this.app.metadataCache.on('changed', (file) => {
				// A same-millisecond edit can keep the cached mtime, so
				// forget the note and let the next rebuild read it again.
				this.questline.forget(file.path);
				refresh();
			}),
		);
		this.registerEvent(
			this.app.metadataCache.on('deleted', (file) => {
				this.questline.forget(file.path);
				refresh();
			}),
		);
		this.registerEvent(
			this.app.vault.on('delete', (file) => {
				if (file instanceof TFolder) {
					refresh();
					return;
				}

				if (!(file instanceof TFile) || file.extension !== 'md') {
					return;
				}

				this.questline.forget(file.path);
				refresh();
			}),
		);
		// The metadata cache has no create or rename event; Obsidian emits
		// those on the vault, and explicitly leaves renames off the cache.
		this.registerEvent(
			this.app.vault.on('create', (file) => {
				if (file instanceof TFile && file.extension === 'md') refresh();
			}),
		);
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				const wasProject =
					this.questline.getIndex().projectByPath.has(oldPath);
				this.questline.forget(oldPath);
				if (!(file instanceof TFile) || file.extension !== 'md') return;

				if (wasProject) {
					void this.renameProjectStatusLog(
						oldPath,
						file.path,
					);
				}
				refresh();
			}),
		);
	}

	/** Keep a sibling log next to a project renamed outside the editor. */
	private async renameProjectStatusLog(
		oldPath: string,
		newPath: string,
	): Promise<void> {
		if (this.config.statusLogMode !== 'file') return;

		const move = statusLogRename(oldPath, newPath);
		if (!move) return;

		const log = this.app.vault.getAbstractFileByPath(move.from);
		if (!(log instanceof TFile)) return;

		try {
			await this.app.fileManager.renameFile(log, move.to);
		} catch {
			new Notice('Questline could not rename the project status log.');
		}
	}

	async loadSettings() {
		const stored = (await this.loadData()) as Partial<QuestlineSettings> | null;

		this.settings = { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
