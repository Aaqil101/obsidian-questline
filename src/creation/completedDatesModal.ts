/** Ask for the started and completed dates when a project finishes. */
import { Modal, Notice, Setting, type App } from 'obsidian';

export interface CompletedDates {
	started: string;
	completed: string;
}

/** Resolves to the chosen dates, or null when the user cancels. */
export function askCompletedDates(
	app: App,
	projectName: string,
	startedDefault: string,
	completedDefault: string,
): Promise<CompletedDates | null> {
	return new Promise((resolve) => {
		new CompletedDatesModal(
			app,
			projectName,
			startedDefault,
			completedDefault,
			resolve,
		).open();
	});
}

class CompletedDatesModal extends Modal {
	private settled = false;
	private started: string;
	private completed: string;

	constructor(
		app: App,
		private readonly projectName: string,
		startedDefault: string,
		completedDefault: string,
		private readonly resolve: (value: CompletedDates | null) => void,
	) {
		super(app);
		this.started = startedDefault;
		this.completed = completedDefault;
	}

	onOpen(): void {
		const { contentEl } = this;

		contentEl.empty();
		this.modalEl.addClass('questline-modal');
		this.setTitle('Completion dates');
		contentEl.createEl('p', {
			cls: 'questline-parked-prompt',
			text: `${this.projectName}: choose the started and completed dates.`,
		});

		new Setting(contentEl)
			.setName('Started')
			.setDesc('Defaults to today, or the existing started date.')
			.addText((text) => {
				text.inputEl.type = 'date';
				text.setValue(this.started);
				text.onChange((value) => {
					this.started = value;
				});
			});

		new Setting(contentEl)
			.setName('Completed')
			.setDesc('Defaults to today.')
			.addText((text) => {
				text.inputEl.type = 'date';
				text.setValue(this.completed);
				text.onChange((value) => {
					this.completed = value;
				});
			});

		new Setting(contentEl)
			.addButton((button) =>
				button.setButtonText('Cancel').onClick(() => this.finish(null)),
			)
			.addButton((button) =>
				button
					.setButtonText('Save')
					.setCta()
					.onClick(() => this.submit()),
			);
	}

	onClose(): void {
		this.contentEl.empty();
		if (this.settled) return;

		this.settled = true;
		this.resolve(null);
	}

	private submit(): void {
		if (!this.started || !this.completed) {
			new Notice('Choose both dates.');
			return;
		}

		if (this.started > this.completed) {
			new Notice('The started date cannot be after the completed date.');
			return;
		}

		this.finish({ started: this.started, completed: this.completed });
	}

	private finish(value: CompletedDates | null): void {
		if (this.settled) return;

		this.settled = true;
		this.resolve(value);
		this.close();
	}
}
