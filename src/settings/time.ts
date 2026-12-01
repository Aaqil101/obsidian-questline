import type { Setting, SettingDefinitionGroup } from 'obsidian';
import type { StatusLogMode } from './types';
import { renderRow, type SettingsHost } from './ui';

/** A whole-day text field; 0 disables the behaviour. */
function addDays(
	setting: Setting,
	value: number,
	onChange: (days: number) => void,
): void {
	setting.addText((text) => {
		text.inputEl.type = 'number';
		text.inputEl.min = '0';
		text.inputEl.step = '1';
		text.setValue(String(value));
		text.onChange((raw) => {
			onChange(Math.max(0, Math.floor(Number(raw) || 0)));
		});
	});
}

/** Prefer the configured spelling of a status, whatever is stored. */
function canonicalStatus(
	current: string,
	statuses: readonly string[],
): string {
	const value = current.trim();
	const match = statuses.find(
		(status) => status.trim().toLowerCase() === value.toLowerCase(),
	);

	return match ?? value;
}

/** Keep the current value selectable when it is no longer configured. */
function withCurrent(
	current: string,
	statuses: readonly string[],
): readonly string[] {
	const value = current.trim();
	if (!value) return statuses;

	const known = statuses.some(
		(status) => status.trim().toLowerCase() === value.toLowerCase(),
	);

	return known ? statuses : [...statuses, value];
}

/** Landing group: work hours and lifecycle dates share the time settings. */
export function timeGroup(host: SettingsHost): SettingDefinitionGroup {
	const { plugin } = host;
	const config = plugin.getConfig();

	return {
		type: 'group',
		heading: 'Time',
		items: [
			renderRow(
				'Include timekeep work hours',
				'Read timekeep blocks and roll their work hours up with progress.',
				(setting) => {
					setting.addToggle((toggle) =>
						toggle
							.setValue(plugin.settings.useTimekeep)
							.onChange((value) => {
								void plugin.updateSettings({ useTimekeep: value });
							}),
					);
				},
			),
			renderRow(
				'Record lifecycle dates',
				'Write started, completed, and parked dates, and keep the status history.',
				(setting) => {
					setting.addToggle((toggle) =>
						toggle
							.setValue(plugin.settings.lifecycleDates)
							.onChange((value) => {
								void plugin
									.updateSettings({ lifecycleDates: value })
									.then(() => host.refresh());
							}),
					);
				},
			),
			renderRow(
				'Started status',
				'Entering this status writes the project started date once.',
				(setting) => {
					setting.addDropdown((dropdown) => {
						const current = canonicalStatus(
							plugin.settings.startedStatus,
							config.projectStatuses,
						);
						for (const status of withCurrent(
							current,
							config.projectStatuses,
						)) {
							dropdown.addOption(status, status);
						}
						dropdown.setValue(current).onChange((value) => {
							void plugin.updateSettings({ startedStatus: value });
						});
					});
				},
				() => plugin.settings.lifecycleDates,
			),
			renderRow(
				'Completed status',
				'Entering this status records the completion date; leaving it clears the date.',
				(setting) => {
					setting.addDropdown((dropdown) => {
						const current = canonicalStatus(
							plugin.settings.completedStatus,
							config.projectStatuses,
						);
						for (const status of withCurrent(
							current,
							config.projectStatuses,
						)) {
							dropdown.addOption(status, status);
						}
						dropdown.setValue(current).onChange((value) => {
							void plugin.updateSettings({
								completedStatus: value,
							});
						});
					});
				},
				() => plugin.settings.lifecycleDates,
			),
			renderRow(
				'Waiting status',
				'Entering this status records waiting_since and asks for a reason.',
				(setting) => {
					setting.addDropdown((dropdown) => {
						const current = canonicalStatus(
							plugin.settings.waitingStatus,
							config.projectStatuses,
						);
						for (const status of withCurrent(
							current,
							config.projectStatuses,
						)) {
							dropdown.addOption(status, status);
						}
						dropdown.setValue(current).onChange((value) => {
							void plugin.updateSettings({ waitingStatus: value });
						});
					});
				},
				() => plugin.settings.lifecycleDates,
			),
			renderRow(
				'On hold status',
				'Entering this status records on_hold_since and asks for a reason.',
				(setting) => {
					setting.addDropdown((dropdown) => {
						const current = canonicalStatus(
							plugin.settings.onHoldStatus,
							config.projectStatuses,
						);
						for (const status of withCurrent(
							current,
							config.projectStatuses,
						)) {
							dropdown.addOption(status, status);
						}
						dropdown.setValue(current).onChange((value) => {
							void plugin.updateSettings({ onHoldStatus: value });
						});
					});
				},
				() => plugin.settings.lifecycleDates,
			),
			renderRow(
				'Flag waiting work after',
				'Days a project may stay waiting before it is flagged. 0 disables.',
				(setting) => {
					addDays(setting, plugin.settings.waitingStaleDays, (days) => {
						void plugin.updateSettings({ waitingStaleDays: days });
					});
				},
				() => plugin.settings.lifecycleDates,
			),
			renderRow(
				'Move waiting to on hold after',
				'Days a project may stay waiting before it moves to the on-hold status. 0 disables.',
				(setting) => {
					addDays(setting, plugin.settings.waitingMoveDays, (days) => {
						void plugin.updateSettings({ waitingMoveDays: days });
					});
				},
				() => plugin.settings.lifecycleDates,
			),
			renderRow(
				'Flag on-hold work after',
				'Days a project may stay on hold before it is flagged. 0 disables.',
				(setting) => {
					addDays(setting, plugin.settings.onHoldStaleDays, (days) => {
						void plugin.updateSettings({ onHoldStaleDays: days });
					});
				},
				() => plugin.settings.lifecycleDates,
			),
			renderRow(
				'Ask for a reason when parking',
				'Ask what a project is waiting for. On-hold reasons are always required.',
				(setting) => {
					setting.addToggle((toggle) =>
						toggle
							.setValue(plugin.settings.promptParkedReason)
							.onChange((value) => {
								void plugin.updateSettings({
									promptParkedReason: value,
								});
							}),
					);
				},
				() => plugin.settings.lifecycleDates,
			),
			renderRow(
				'History and work location',
				'Keep status history and work fields in the project note or together in a sibling Markdown file.',
				(setting) => {
					setting.addDropdown((dropdown) =>
						dropdown
							.addOption('note', 'In the project note')
							.addOption('file', 'Separate file')
							.setValue(plugin.settings.statusLogMode)
							.onChange((value) => {
								const statusLogMode: StatusLogMode =
									value === 'file' ? 'file' : 'note';
								void plugin.updateSettings({
									statusLogMode,
								});
							}),
					);
				},
				() => plugin.settings.lifecycleDates,
			),
		],
	};
}
