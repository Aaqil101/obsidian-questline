/** Ask for lifecycle dates and the work period when a project finishes. */
import {
	Modal,
	Notice,
	Setting,
	type App,
	type TextComponent,
} from 'obsidian';
import { workDays, type WorkDates } from './work';

export interface CompletedDates {
	started: string;
	completed: string;
	/** Only present when Timekeep is enabled and installed. */
	work?: WorkDates;
}

/** Resolves to the chosen details, or null when the user cancels. */
export function askCompletedDates(
	app: App,
	projectName: string,
	startedDefault: string,
	completedDefault: string,
	workDefaults?: WorkDates,
): Promise<CompletedDates | null> {
	return new Promise((resolve) => {
		new CompletedDatesModal(
			app,
			projectName,
			startedDefault,
			completedDefault,
			workDefaults,
			resolve,
		).open();
	});
}

function normalizeTime(value: string): string | null {
	const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
	if (!match) return null;

	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	const seconds = Number(match[3] ?? '0');
	if (hours > 23 || minutes > 59 || seconds > 59) return null;

	return `${match[1]}:${match[2]}:${String(seconds).padStart(2, '0')}`;
}

class CompletedDatesModal extends Modal {
	private settled = false;
	private started: string;
	private completed: string;
	private work: WorkDates | null;
	private daysText: TextComponent | null = null;

	constructor(
		app: App,
		private readonly projectName: string,
		startedDefault: string,
		completedDefault: string,
		workDefaults: WorkDates | undefined,
		private readonly resolve: (
			value: CompletedDates | null,
		) => void,
	) {
		super(app);
		this.started = startedDefault;
		this.completed = completedDefault;
		this.work = workDefaults ? { ...workDefaults } : null;
	}

	onOpen(): void {
		const { contentEl } = this;

		contentEl.empty();
		this.modalEl.addClass('questline-modal');
		this.setTitle('Completion details');
		contentEl.createEl('p', {
			cls: 'questline-parked-prompt',
			text: `${this.projectName}: choose the lifecycle dates and work period.`,
		});

		contentEl.createEl('h3', { text: 'Lifecycle dates' });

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

		if (this.work) {
			const work = this.work;

			contentEl.createEl('h3', { text: 'Work period' });
			contentEl.createEl('p', {
				cls: 'questline-parked-prompt',
				text: 'Prefilled from Timekeep when available. Work days are calculated from the start and end dates.',
			});

			this.addDateSetting(
				'Work start date',
				'First tracked work day.',
				work.startDate,
				(value) => {
					work.startDate = value;
				},
			);
			this.addTimeSetting(
				'Work start time',
				'First tracked work time.',
				work.startTime,
				(value) => {
					work.startTime = value;
				},
			);
			this.addDateSetting(
				'Work end date',
				'Last tracked work day.',
				work.endDate,
				(value) => {
					work.endDate = value;
				},
			);
			this.addTimeSetting(
				'Work end time',
				'Last tracked work time.',
				work.endTime,
				(value) => {
					work.endTime = value;
				},
			);

			new Setting(contentEl)
				.setName('Work days')
				.setDesc('Calculated from the work start and end dates.')
				.addText((text) => {
					this.daysText = text;
					text.setDisabled(true);
					this.updateDays();
				});

			new Setting(contentEl)
				.setName('Worked hours')
				.setDesc('Prefilled from Timekeep. Adjust if needed.')
				.addText((text) => {
					text.inputEl.type = 'number';
					text.inputEl.step = '0.01';
					text.inputEl.min = '0';
					text.setValue(String(work.hours));
					text.onChange((value) => {
						work.hours = Number(value);
					});
				});
		}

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

	private addDateSetting(
		name: string,
		desc: string,
		value: string,
		onChange: (value: string) => void,
	): void {
		new Setting(this.contentEl)
			.setName(name)
			.setDesc(desc)
			.addText((text) => {
				text.inputEl.type = 'date';
				text.setValue(value);
				text.onChange((next) => {
					onChange(next);
					this.updateDays();
				});
			});
	}

	private updateDays(): void {
		if (!this.work) return;

		const days = workDays(this.work.startDate, this.work.endDate);
		this.daysText?.setValue(days > 0 ? String(days) : '');
	}

	private addTimeSetting(
		name: string,
		desc: string,
		value: string,
		onChange: (value: string) => void,
	): void {
		new Setting(this.contentEl)
			.setName(name)
			.setDesc(desc)
			.addText((text) => {
				text.inputEl.type = 'time';
				text.inputEl.step = '1';
				text.setValue(value);
				text.onChange(onChange);
			});
	}

	private submit(): void {
		if (!this.started || !this.completed) {
			new Notice('Choose both lifecycle dates.');

			return;
		}

		if (this.started > this.completed) {
			new Notice('The started date cannot be after the completed date.');

			return;
		}

		if (!this.work) {
			this.finish({
				started: this.started,
				completed: this.completed,
			});

			return;
		}

		const work = this.work;
		const startTime = normalizeTime(work.startTime);
		const endTime = normalizeTime(work.endTime);
		if (!startTime || !endTime) {
			new Notice('Choose valid work times.');

			return;
		}

		if (!work.startDate || !work.endDate) {
			new Notice('Choose both work dates.');

			return;
		}

		if (work.startDate > work.endDate) {
			new Notice(
				'The work start date cannot be after the work end date.',
			);

			return;
		}

		const days = workDays(work.startDate, work.endDate);
		if (days <= 0) {
			new Notice('Choose a valid work period.');

			return;
		}

		const hours = Number(work.hours);
		if (!Number.isFinite(hours) || hours < 0) {
			new Notice('Worked hours must be zero or more.');

			return;
		}

		this.finish({
			started: this.started,
			completed: this.completed,
			work: {
				...work,
				startTime,
				endTime,
				days,
				hours: Math.round(hours * 100) / 100,
			},
		});
	}

	private finish(value: CompletedDates | null): void {
		if (this.settled) return;

		this.settled = true;
		this.resolve(value);
		this.close();
	}
}
