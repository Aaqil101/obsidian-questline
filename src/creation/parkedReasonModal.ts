/** Ask for the reason a project is being parked. */
import {
	Modal,
	Notice,
	Setting,
	type App,
	type TextAreaComponent,
} from 'obsidian';
import type { ParkedKind } from './lifecycle';

/** Resolves to the entered reason, or null when the user cancels. */
export function askParkedReason(
	app: App,
	projectName: string,
	kind: ParkedKind,
): Promise<string | null> {
	return new Promise((resolve) => {
		new ParkedReasonModal(app, projectName, kind, resolve).open();
	});
}

class ParkedReasonModal extends Modal {
	private settled = false;
	private input: TextAreaComponent | null = null;

	constructor(
		app: App,
		private readonly projectName: string,
		private readonly kind: ParkedKind,
		private readonly resolve: (value: string | null) => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		const waiting = this.kind === 'waiting';

		contentEl.empty();
		this.modalEl.addClass('questline-modal');
		this.setTitle(waiting ? 'Park as Waiting' : 'Park as On Hold');
		contentEl.createEl('p', {
			cls: 'questline-parked-prompt',
			text: waiting
				? `${this.projectName}: what are you waiting for?`
				: `${this.projectName}: why is this on hold?`,
		});

		const reasonSetting = new Setting(contentEl)
			.setName(waiting ? 'Waiting for' : 'Reason')
			.setDesc(
				waiting
					? 'Optional. Add lines with the return key; multiple lines are saved as a list.'
					: 'Required. Add lines with the return key; multiple lines are saved as a list.',
			)
			.addTextArea((text) => {
				this.input = text;
				text.setPlaceholder(
					waiting
						? 'What are you waiting for?'
						: 'Why is this on hold?',
				);
				text.inputEl.rows = 9;
				text.inputEl.addEventListener('keydown', (event) => {
					if (
						event.key !== 'Enter' ||
						!(event.ctrlKey || event.metaKey)
					) {
						return;
					}

					event.preventDefault();
					this.submit();
				});
				text.inputEl.focus();
			});
		reasonSetting.settingEl.addClass('questline-reason-setting');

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
		const value = this.value().trim();

		if (this.kind === 'on_hold' && !value) {
			new Notice('Enter a reason before putting the project on hold.');
			this.input?.inputEl.focus();

			return;
		}

		this.finish(value);
	}

	private value(): string {
		return this.input?.getValue() ?? '';
	}

	private finish(value: string | null): void {
		if (this.settled) return;

		this.settled = true;
		this.resolve(value === null ? null : value.trim());
		this.close();
	}
}
