/** Fuzzy project picker used by the Logs tab and its command. */
import { FuzzySuggestModal, type App } from 'obsidian';
import type { ProjectNode } from '../index/types';

function projectText(project: ProjectNode): string {
	const status = project.fields.status ?? 'No status';

	return `${project.name} · ${status}`;
}

class LogProjectPickModal extends FuzzySuggestModal<ProjectNode> {
	constructor(
		app: App,
		private readonly projects: readonly ProjectNode[],
		private readonly onPick: (project: ProjectNode) => void,
	) {
		super(app);
		this.emptyStateText = 'No project matches that.';
	}

	async onOpen(): Promise<void> {
		await super.onOpen();
		this.setPlaceholder('Search all projects.');
	}

	getItems(): ProjectNode[] {
		return [...this.projects];
	}

	getItemText(item: ProjectNode): string {
		return projectText(item);
	}

	onChooseItem(item: ProjectNode): void {
		this.onPick(item);
	}
}

/** Open the fuzzy list of every indexed project, sorted by name. */
export function pickLogProject(
	app: App,
	projects: readonly ProjectNode[],
	onPick: (project: ProjectNode) => void,
): void {
	const sorted = [...projects].sort((left, right) =>
		left.name.localeCompare(right.name),
	);
	new LogProjectPickModal(app, sorted, onPick).open();
}
