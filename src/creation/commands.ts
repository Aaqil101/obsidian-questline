/** Commands that create goals and projects from the current settings. */
import { Notice, TFile } from 'obsidian';
import type QuestlinePlugin from '../main';
import { collectJournalDates } from '../journal/collect';
import { journalDate } from '../journal/dates';
import { readTemplate } from '../templates/notes';
import { GoalModal } from './goalModal';
import { confirmCollision } from './confirmModal';
import { ensureAuthorNotes } from './authorNotes';
import { registerEditCommands, rememberProjectAuthors } from './editCommands';
import { openNote, vaultPathExists, writeCreation } from './notes';
import {
	planGoal,
	planProject,
	type GoalDraft,
	type ProjectDraft,
} from './plan';
import { sameStatus, type LifecycleDateOverrides } from './lifecycle';
import { decideCompletedDates } from './statusChange';
import { ProjectModal } from './projectModal';
import { migrateNoteLog } from './statusLog';
import { registerGoalTemplateCommands } from './templateManager';
import {
	announceMissingTemplate,
	readChosenProjectTemplate,
} from './templates';

export function registerCreationCommands(plugin: QuestlinePlugin): void {
	plugin.addCommand({
		id: 'new-goal',
		name: 'New goal',
		callback: () => openGoalModal(plugin),
	});
	plugin.addCommand({
		id: 'new-project',
		name: 'New project',
		callback: () => openProjectModal(plugin),
	});
	plugin.addCommand({
		id: 'convert-status-log-blocks',
		name: 'Convert status log blocks',
		callback: () => {
			void convertStatusLogBlocks(plugin);
		},
	});
	registerGoalTemplateCommands(plugin);
	registerEditCommands(plugin);
}

/** Convert older %% status log blocks to the Dataview-indexed callout. */
async function convertStatusLogBlocks(
	plugin: QuestlinePlugin,
): Promise<void> {
	const { app } = plugin;
	let converted = 0;

	for (const project of plugin.getIndex().projects) {
		const file = app.vault.getAbstractFileByPath(project.path);
		if (!(file instanceof TFile)) continue;

		let changed = false;
		await app.vault.process(file, (content) => {
			const next = migrateNoteLog(content);
			if (next === null) return content;

			changed = true;

			return next;
		});
		if (changed) converted += 1;
	}

	new Notice(
		converted === 0
			? 'No legacy status log blocks found.'
			: `Converted ${converted} status log ${
					converted === 1 ? 'block' : 'blocks'
				}.`,
	);
}

export function openGoalModal(plugin: QuestlinePlugin): void {
	new GoalModal(plugin.app, plugin.getConfig(), (draft) => {
		void createGoal(plugin, draft);
	}).open();
}

export function openProjectModal(plugin: QuestlinePlugin): void {
	new ProjectModal(
		plugin.app,
		plugin.getConfig(),
		plugin.getIndex().goals,
		(draft) => {
			void createProject(plugin, draft);
		},
	).open();
}

async function createGoal(
	plugin: QuestlinePlugin,
	draft: GoalDraft,
): Promise<void> {
	const { app } = plugin;
	const config = plugin.getConfig();
	const now = new Date();
	const journal = collectJournalDates(app.vault, config, now);

	try {
		const [goalTemplate, projectTemplate] = await Promise.all([
			config.goalTemplate
				? readTemplate(app, config.goalTemplate)
				: Promise.resolve(null),
			config.projectTemplate
				? readTemplate(app, config.projectTemplate)
				: Promise.resolve(null),
		]);

		const plan = planGoal(
			draft,
			{
				config,
				now,
				exists: (path) => vaultPathExists(app, path),
				journal,
			},
			{ goal: goalTemplate, project: projectTemplate },
		);

		if (
			plan.path !== plan.requestedPath &&
			vaultPathExists(app, plan.requestedPath)
		) {
			const confirmed = await confirmCollision(
				app,
				plan.requestedPath,
				plan.path,
			);
			if (!confirmed) return;
		}

		const file = await writeCreation(app, plan);
		new Notice(`Created the goal ${file.basename}.`);

		if (config.openAfterCreate) await openNote(app, file);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		new Notice(`Questline could not create the goal: ${message}`);
	}
}

async function createProject(
	plugin: QuestlinePlugin,
	draft: ProjectDraft,
): Promise<void> {
	const { app } = plugin;
	const config = plugin.getConfig();
	const now = new Date();
	const journal = collectJournalDates(app.vault, config, now);

	try {
		const resolved = await readChosenProjectTemplate(
			app,
			config,
			draft.template,
		);
		if (resolved.missing) {
			announceMissingTemplate(draft.template.trim());
		}

		const status =
			draft.status.trim() || config.projectStatuses[0] || 'Todo';
		let dates: LifecycleDateOverrides = {};
		if (
			config.lifecycleDates &&
			sameStatus(status, config.completedStatus)
		) {
			const result = await decideCompletedDates(
				app,
				draft.title.trim() || 'This project',
				config,
				null,
				status,
				null,
				now,
			);
			if (result === null) return;

			dates = result;
		}

		const plan = planProject(
			draft,
			{
				config,
				now,
				exists: (path) => vaultPathExists(app, path),
				journal,
			},
			{ template: resolved.document },
		);

		if (dates.started) {
			plan.note.frontmatter.started = journalDate(
				dates.started,
				journal,
			);
		}
		if (dates.completed) {
			plan.note.frontmatter.completed = journalDate(
				dates.completed,
				journal,
			);
		}

		const file = await writeCreation(app, plan);
		rememberProjectAuthors(plugin, draft.author);
		if (config.authorWikilink) {
			await ensureAuthorNotes(app, config, draft.author, file.path);
		}
		new Notice(`Created the project ${file.basename}.`);

		if (config.openAfterCreate) await openNote(app, file);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		new Notice(`Questline could not create the project: ${message}`);
	}
}
