/** The workspace dashboard: minimal tables, cards, and a due-date timeline. */
import {
	ItemView,
	Menu,
	Notice,
	TFile,
	setIcon,
	type WorkspaceLeaf,
} from 'obsidian';
import { openGoalModal, openProjectModal } from '../creation/commands';
import { openGoalEditor, openProjectEditor } from '../creation/editCommands';
import {
	applyLifecycleDates,
	type LifecycleDateOverrides,
} from '../creation/lifecycle';
import {
	decideCompletedDates,
	decideParkedReason,
	ensureWorkStart,
	logStatusChange,
} from '../creation/statusChange';
import type { WorkBlockValues } from '../creation/work';
import { writeProjectWork } from '../creation/workStorage';
import { collectJournalDates } from '../journal/collect';
import { journalDate, type JournalDates } from '../journal/dates';
import {
	filterLogEntries,
	groupLogEntries,
	logPreviousStatusOptions,
	logProjectSummaries,
	logStatusOptions,
	type LogChangeType,
	type StatusLogEntry,
} from '../logs/parse';
import {
	LOG_DATE_RANGE_OPTIONS,
	logDateBounds,
	type LogDateRange,
} from '../logs/range';
import { pickLogProject } from '../logs/projectSearch';
import { StatusLogService } from '../logs/service';
import type QuestlinePlugin from '../main';
import {
	DEFAULT_DASHBOARD_STATUSES,
	type QuestlineConfig,
} from '../settings/types';
import {
	applyBoardMove,
	boardColumns,
	boardMoveOptions,
	boardMovePatch,
	renderBoard,
	type BoardKind,
} from './board';
import {
	DEFAULT_GOAL_DIRECTION,
	DEFAULT_GOAL_SORT,
	GOAL_SORT_OPTIONS,
	filterGoals,
	goalCategoryOptions,
	sortGoals,
	type GoalListState,
} from './goal-list';
import { describeDue, type ProjectGoalLink } from './model';
import { revealOrOpen } from './open';
import {
	activeGoals,
	activeProjects,
	dashboardData,
	dashboardStatusOptions,
	dueUrgency,
	goalOverviewItems,
	groupGoalsByCategory,
	parkedProjects,
	projectOverviewItems,
	projectsWithStatuses,
	timelineBuckets,
	type AttentionItem,
	type DashboardData,
	type DueUrgency,
	type GoalOverviewItem,
	type OverviewStat,
	type ParkedInfo,
	type ProjectOverviewItem,
} from './overview';
import {
	DEFAULT_PROJECT_LIST_STATE,
	PROJECT_SORT_OPTIONS,
	authorOptions,
	filterGoalProjects,
	formatTrackedHours,
	sortGoalProjects,
	statusOptions,
	type ProjectListState,
} from './projects';
import { countLabel, renderEmpty, renderProgressRow } from './render';
import { renderAuthors } from './authors';
import {
	renderProjectActions,
	setProjectStatus,
	type ProjectActionContext,
} from './projectActions';
import {
	renderGoalActions,
	type GoalActionContext,
} from './goalActions';

export const DASHBOARD_VIEW_TYPE = 'questline-dashboard';

export type DashboardTab =
	| 'dashboard'
	| 'goals'
	| 'projects'
	| 'logs';

/** The Logs tab's project directory and per-project entry list. */
type LogPage = 'home' | 'entries';

const STAT_ICONS: Record<string, string> = {
	Goals: 'target',
	Projects: 'folder',
	'In progress': 'loader',
	Completed: 'check',
	'Avg progress': 'trending-up',
	'Tracked time': 'clock',
};

const CATEGORY_COLORS = 8;

interface BoardCardState {
	kind: BoardKind;
	path: string;
	lane: string | null;
	name: string;
}

function slug(text: string): string {
	const value = text
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

	return value || 'none';
}

function statClass(label: string): string {
	return `questline-dashboard-stat--${slug(label)}`;
}

function categoryClass(category: string | null): string {
	if (!category) return 'questline-dashboard-cat-none';

	let hash = 0;
	for (const char of category.toLowerCase()) {
		hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
	}

	return `questline-dashboard-cat-${hash % CATEGORY_COLORS}`;
}

function statusClass(status: string | null): string {
	return `questline-dashboard-status--${slug(status ?? 'none')}`;
}

function dueBadge(
	goal: GoalOverviewItem,
): { text: string; urgency: DueUrgency } | null {
	const urgency = dueUrgency(goal.due);
	if (urgency === 'none') return null;

	const remaining = goal.due?.remainingDays ?? 0;
	const text =
		urgency === 'overdue'
			? `${Math.abs(remaining)}d overdue`
			: urgency === 'today'
				? 'Due today'
				: urgency === 'soon'
					? `${remaining}d left`
					: (goal.due?.dueDate ?? '');

	return text ? { text, urgency } : null;
}

function summarise(data: DashboardData): string {
	const goals = activeGoals(data.goals).length;
	const attention = data.attention.length;
	const parts = [
		countLabel(goals, 'active goal', 'active goals'),
		countLabel(data.projects.length, 'project', 'projects'),
	];

	if (attention === 0) {
		parts.push('all clear');
	} else {
		parts.push(
			attention === 1 ? '1 needs attention' : `${attention} need attention`,
		);
	}

	return parts.join(' · ');
}

const MONTHS = [
	'Jan',
	'Feb',
	'Mar',
	'Apr',
	'May',
	'Jun',
	'Jul',
	'Aug',
	'Sep',
	'Oct',
	'Nov',
	'Dec',
];

function dueDateParts(goal: GoalOverviewItem): {
	month: string;
	day: string;
	relative: string;
} {
	const due = goal.due;
	if (!due || due.infinite || !due.dueDate) {
		return { month: '-', day: '-', relative: 'No date' };
	}

	const [, month, day] = due.dueDate.split('-');
	const remaining = due.remainingDays;
	const relative =
		remaining === null
			? 'Due'
			: remaining < 0
				? `${Math.abs(remaining)}d late`
				: remaining === 0
					? 'Today'
					: `${remaining}d`;

	return {
		month: MONTHS[Number(month) - 1] ?? month ?? '-',
		day: day ?? '-',
		relative,
	};
}

function timelineSummary(
	data: DashboardData,
	config: QuestlineConfig,
): string {
	const active = activeGoals(data.goals).length;
	const projects = projectsWithStatuses(
		data.projects,
		config.dashboardStatuses,
	).length;
	const tracked = data.stats.find(
		(stat) => stat.label === 'Tracked time',
	)?.value;
	const parts = [
		countLabel(active, 'active goal', 'active goals'),
		countLabel(projects, 'active project', 'active projects'),
	];
	if (tracked) parts.push(`${tracked} tracked`);

	return parts.join(' · ');
}

function addMetaItem(
	containerEl: HTMLElement,
	icon: string,
	text: string,
): void {
	const item = containerEl.createSpan({
		cls: 'questline-dashboard-meta-item',
	});
	const iconEl = item.createSpan({ cls: 'questline-dashboard-meta-icon' });
	setIcon(iconEl, icon);
	item.createSpan({ text });
}

/** Show a stored date without its journal-link brackets. */
function lifecycleDateText(value: string): string {
	const link = /^\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]$/.exec(value.trim());

	return (link?.[1] ?? value).trim();
}

/** `Work 2026-06-08 to 2026-06-09 (2 days)` or the start alone. */
function workPeriodText(work: WorkBlockValues): string | null {
	const start = work.startDate ? lifecycleDateText(work.startDate) : null;
	const end = work.endDate ? lifecycleDateText(work.endDate) : null;
	if (!start) return end ? `Work ended ${end}` : null;
	if (!end) return `Work started ${start}`;

	const days = work.days ?? 1;
	const label = days === 1 ? 'day' : 'days';

	return `Work ${start} to ${end} (${days} ${label})`;
}

/** `Waiting 12 days` / `On hold today`. */
function parkedAgeText(parked: ParkedInfo): string {
	const label = parked.kind === 'waiting' ? 'Waiting' : 'On hold';
	if (parked.days === null) return label;
	if (parked.days === 0) return `${label} today`;

	return `${label} ${parked.days} ${parked.days === 1 ? 'day' : 'days'}`;
}

function renderStatCards(
	containerEl: HTMLElement,
	stats: readonly OverviewStat[],
): void {
	const row = containerEl.createDiv({ cls: 'questline-dashboard-stats' });

	for (const stat of stats) {
		const card = row.createDiv({
			cls: `questline-dashboard-stat ${statClass(stat.label)}`,
		});
		const icon = card.createDiv({
			cls: 'questline-dashboard-stat-icon',
		});
		setIcon(icon, STAT_ICONS[stat.label] ?? 'activity');
		card.createDiv({
			cls: 'questline-dashboard-stat-value',
			text: stat.value,
		});
		card.createDiv({
			cls: 'questline-dashboard-stat-label',
			text: stat.label,
		});
	}
}

export class QuestlineDashboardView extends ItemView {
	private unsubscribe: (() => void) | null = null;
	private activeTab: DashboardTab = 'dashboard';
	private journal: JournalDates | undefined;
	private logs: StatusLogService | null = null;
	private logSearch = '';
	private logStatus = '';
	private logPrevious = '';
	private logReason: 'any' | 'yes' | 'no' = 'any';
	private logChange: '' | LogChangeType = '';
	private logProject = '';
	private logRange: LogDateRange = 'all';
	private logFrom = '';
	private logTo = '';
	private logPage: LogPage = 'home';
	private logLimit = 500;
	private logRequest = 0;
	private goalList: GoalListState = {
		search: '',
		category: '',
		showArchived: false,
		sort: DEFAULT_GOAL_SORT,
		direction: DEFAULT_GOAL_DIRECTION,
	};
	private projectList: ProjectListState = {
		...DEFAULT_PROJECT_LIST_STATE,
	};
	private boardDrag: BoardCardState | null = null;
	private boardWritePending = false;
	private boardDragEndedAt = 0;
	private goalBoardToolbar: HTMLElement | null = null;
	private projectBoardToolbar: HTMLElement | null = null;
	private readonly collapsedGoalLanes = new Set<string>();
	private readonly collapsedProjectLanes = new Set<string>();
	private boardMenu: {
		menu: HTMLElement;
		trigger: HTMLElement;
		cleanup: () => void;
	} | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: QuestlinePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return DASHBOARD_VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Questline';
	}

	getIcon(): string {
		return 'target';
	}

	/** True when the active tab paints a board. */
	hasBoard(): boolean {
		const config = this.plugin.getConfig();

		return (
			(this.activeTab === 'goals' && config.goalsStyle === 'board') ||
			(this.activeTab === 'projects' &&
				config.projectsStyle === 'board')
		);
	}

	/** Switch to a tab, used by the Open logs command. */
	showTab(tab: DashboardTab): void {
		this.activeTab = tab;
		this.render();
	}

	/** True when the Logs tab is active, used by the command palette. */
	isLogsTab(): boolean {
		return this.activeTab === 'logs';
	}

	/** Search every indexed project, then open that project's log. */
	openProjectSearch(): void {
		pickLogProject(
			this.plugin.app,
			this.plugin.getIndex().projects,
			(project) => {
				this.activeTab = 'logs';
				this.logProject = project.path;
				this.logPage = 'entries';
				this.logSearch = '';
				this.logStatus = '';
				this.logPrevious = '';
				this.logReason = 'any';
				this.logChange = '';
				this.logLimit = 500;
				this.render();
			},
		);
	}

	/** Focus the board's active card, or its first card. */
	focusBoard(): void {
		const card =
			this.contentEl.querySelector<HTMLElement>(
				'.questline-board-card[tabindex="0"]',
			) ??
			this.contentEl.querySelector<HTMLElement>(
				'.questline-board-card',
			);
		card?.focus();
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('questline-dashboard');
		this.unsubscribe = this.plugin.onIndexRefresh(() => this.render());
		this.render();
	}

	async onClose(): Promise<void> {
		this.closeBoardMoveMenu(false);
		this.unsubscribe?.();
		this.unsubscribe = null;
	}

	private render(): void {
		const { contentEl } = this;
		this.closeBoardMoveMenu(false);
		contentEl.empty();
		this.boardDrag = null;
		this.logRequest += 1;

		const config = this.plugin.getConfig();
		this.journal = collectJournalDates(this.plugin.app.vault, config);
		if (this.hasBoard() && config.skipControlsToBoard) {
			this.renderBoardFocusTarget(contentEl);
		}
		this.renderTabs(contentEl);

		if (this.activeTab === 'goals') {
			const goals = goalOverviewItems(
				this.plugin.getIndex(),
				config,
				new Date(),
			);
			this.renderGoalsTab(contentEl, goals, config);
			return;
		}

		if (this.activeTab === 'projects') {
			const projects = projectOverviewItems(
				this.plugin.getIndex(),
				config,
				new Date(),
			);
			this.renderProjectsTab(contentEl, projects, config);
			return;
		}

		if (this.activeTab === 'logs') {
			this.renderLogsTab(contentEl, config);
			return;
		}

		const data = dashboardData(
			this.plugin.getIndex(),
			config,
			new Date(),
		);

		switch (config.dashboardStyle) {
			case 'cards':
				this.renderCards(contentEl, data, config);
				return;
			case 'timeline':
				this.renderTimeline(contentEl, data, config);
				return;
			default:
				this.renderMinimal(contentEl, data, config);
		}
	}

	private renderBoardFocusTarget(containerEl: HTMLElement): void {
		const target = containerEl.createSpan({
			cls: 'questline-board-skip-target',
			attr: { tabindex: '0', 'aria-label': 'Board' },
		});
		target.addEventListener('focus', () => {
			if (!this.hasBoard()) return;

			this.focusBoard();
		});
		queueMicrotask(() => {
			if (
				target.isConnected &&
				!this.contentEl.querySelector('.questline-board-card')
			) {
				target.remove();
			}
		});
	}

	private renderTabs(containerEl: HTMLElement): void {
		const tabs = containerEl.createDiv({
			cls: 'questline-tabs',
			attr: { role: 'tablist' },
		});

		const options: readonly {
			id: DashboardTab;
			label: string;
		}[] = [
			{ id: 'dashboard', label: 'Dashboard' },
			{ id: 'goals', label: 'Goals' },
			{ id: 'projects', label: 'Projects' },
			{ id: 'logs', label: 'Logs' },
		];

		for (const tab of options) {
			const active = this.activeTab === tab.id;
			const button = tabs.createEl('button', {
				cls: `questline-tab${active ? ' is-active' : ''}`,
				text: tab.label,
				attr: {
					type: 'button',
					role: 'tab',
					'aria-selected': active ? 'true' : 'false',
				},
			});
			button.addEventListener('click', () => {
				if (this.activeTab === tab.id) return;
				this.activeTab = tab.id;
				this.render();
			});
		}
	}

	private renderGoalsTab(
		containerEl: HTMLElement,
		goals: readonly GoalOverviewItem[],
		config: QuestlineConfig,
	): void {
		const header = containerEl.createDiv({
			cls: 'questline-dashboard-header-bar',
		});
		const text = header.createDiv({
			cls: 'questline-goals-header-text',
		});
		text.createEl('h2', {
			cls: 'questline-dashboard-title',
			text: 'Goals',
		});
		text.createEl('p', {
			cls: 'questline-goals-summary',
			text: countLabel(goals.length, 'goal', 'goals'),
		});

		const actions = header.createDiv({
			cls: 'questline-dashboard-actions',
		});
		this.addActionButton(
			actions,
			'New goal',
			null,
			() => {
				openGoalModal(this.plugin);
			},
			true,
		);
		this.addActionButton(actions, 'New project', null, () => {
			openProjectModal(this.plugin);
		});

		const controls = containerEl.createDiv({
			cls: 'questline-projects-controls questline-goals-controls',
		});

		const search = controls.createEl('input', {
			cls: 'questline-projects-search',
			attr: { type: 'search', placeholder: 'Search goals' },
		});
		search.value = this.goalList.search;

		const category = controls.createEl('select', {
			cls: 'questline-projects-select',
			attr: { 'aria-label': 'Filter by category' },
		});
		category.createEl('option', {
			text: 'All categories',
			attr: { value: '' },
		});
		const categories = goalCategoryOptions(goals, config.goalCategories);
		for (const option of categories) {
			category.createEl('option', {
				text: option.label,
				attr: { value: option.value },
			});
		}
		if (
			!['', ...categories.map((option) => option.value)].includes(
				this.goalList.category,
			)
		) {
			this.goalList.category = '';
		}
		category.value = this.goalList.category;

		const archived = controls.createEl('select', {
			cls: 'questline-projects-select',
			attr: { 'aria-label': 'Archived goals' },
		});
		archived.createEl('option', {
			value: '',
			text: 'Hide archived',
		});
		archived.createEl('option', {
			value: 'show',
			text: 'Show archived',
		});
		archived.value = this.goalList.showArchived ? 'show' : '';

		let sort: HTMLSelectElement | null = null;
		let direction: HTMLButtonElement | null = null;

		if (config.goalsStyle !== 'board') {
			sort = controls.createEl('select', {
				cls: 'questline-projects-select',
				attr: { 'aria-label': 'Sort goals' },
			});
			for (const option of GOAL_SORT_OPTIONS) {
				sort.createEl('option', {
					text: option.label,
					attr: { value: option.value },
				});
			}
			sort.value = this.goalList.sort;

			direction = controls.createEl('button', {
				cls: 'questline-projects-button',
				text: this.goalList.direction === 'asc' ? '↑' : '↓',
				attr: {
					type: 'button',
					title:
						this.goalList.direction === 'asc'
							? 'Ascending'
							: 'Descending',
				},
			});
		}

		const clear = controls.createEl('button', {
			cls: 'questline-projects-button',
			text: 'Clear',
			attr: { type: 'button' },
		});
		this.goalBoardToolbar =
			config.goalsStyle === 'board'
				? controls.createDiv({
						cls: 'questline-board-toolbar questline-board-toolbar--inline',
					})
				: null;

		const body = containerEl.createDiv({
			cls: 'questline-goals-body',
		});
		const refresh = (): void => {
			this.renderGoalsBody(body, goals, config);
		};

		search.addEventListener('input', () => {
			this.goalList.search = search.value;
			refresh();
		});
		category.addEventListener('change', () => {
			this.goalList.category = category.value;
			refresh();
		});
		archived.addEventListener('change', () => {
			this.goalList.showArchived = archived.value === 'show';
			refresh();
		});
		if (sort) {
			sort.addEventListener('change', () => {
				const next = GOAL_SORT_OPTIONS.find(
					(option) => option.value === sort?.value,
				);
				this.goalList.sort = next?.value ?? DEFAULT_GOAL_SORT;
				refresh();
			});
		}
		if (direction) {
			direction.addEventListener('click', () => {
				this.goalList.direction =
					this.goalList.direction === 'asc' ? 'desc' : 'asc';
				const ascending = this.goalList.direction === 'asc';
				direction?.setText(ascending ? '↑' : '↓');
				direction?.setAttr(
					'title',
					ascending ? 'Ascending' : 'Descending',
				);
				refresh();
			});
		}
		clear.addEventListener('click', () => {
			this.goalList.search = '';
			this.goalList.category = '';
			this.goalList.showArchived = false;
			this.goalList.sort = DEFAULT_GOAL_SORT;
			this.goalList.direction = DEFAULT_GOAL_DIRECTION;
			search.value = '';
			category.value = '';
			archived.value = '';
			if (sort) sort.value = DEFAULT_GOAL_SORT;
			if (direction) {
				direction.setText('↑');
				direction.setAttr('title', 'Ascending');
			}
			refresh();
		});

		refresh();
	}

	private renderGoalsBody(
		containerEl: HTMLElement,
		goals: readonly GoalOverviewItem[],
		config: QuestlineConfig,
	): void {
		containerEl.empty();
		this.goalBoardToolbar?.empty();

		const filtered = filterGoals(goals, this.goalList);
		const visible = sortGoals(
			filtered,
			this.goalList.sort,
			this.goalList.direction,
			config.goalCategories,
		);

		if (goals.length === 0) {
			renderEmpty(
				containerEl,
				'No goals yet. Create a goal to get started.',
			);

			return;
		}

		containerEl.createDiv({
			cls: 'questline-goals-count',
			text:
				visible.length === goals.length
					? countLabel(visible.length, 'goal', 'goals')
					: `${visible.length} of ${countLabel(
							goals.length,
							'goal',
							'goals',
						)}`,
		});

		if (visible.length === 0) {
			renderEmpty(containerEl, 'No goals match these filters.');

			return;
		}

		if (config.goalsStyle === 'board') {
			this.renderGoalsBoard(containerEl, visible, config);
			return;
		}

		if (config.goalsStyle === 'cards') {
			this.renderGoalsCards(containerEl, visible, config);
			return;
		}

		const table = containerEl.createDiv({
			cls: 'questline-goals-table',
		});
		const header = table.createDiv({
			cls: 'questline-goals-row questline-goals-row--header',
		});
		for (const label of [
			'Goal',
			'Category',
			'Progress',
			'Tasks',
			'Projects',
			'Due',
		]) {
			header.createSpan({
				cls: 'questline-goals-cell',
				text: label,
			});
		}

		for (const goal of visible) {
			const row = table.createDiv({
				cls: `questline-goals-row${goal.archived ? ' is-archived' : ''}`,
			});
			row.addEventListener('click', (event) => {
				revealOrOpen(this.plugin.app, goal.path, event);
			});

			const title = row.createDiv({
				cls: 'questline-goals-cell questline-goals-cell--title',
				attr: { 'data-label': 'Goal' },
			});
			const titleLine = title.createDiv({
				cls: 'questline-goals-title-row',
			});
			const titleLink = this.noteTextLink(
				titleLine,
				goal.path,
				goal.name,
				`Open goal ${goal.name}`,
				'questline-goals-title',
			);
			titleLink.addEventListener('click', (event) => {
				event.stopPropagation();
			});
			if (goal.archived) {
				titleLine.createSpan({
					cls: 'questline-goals-archived-badge',
					text: 'Archived',
				});
			}
			renderGoalActions(
				titleLine,
				goal,
				this.goalActionContext(config),
			);

			row.createDiv({
				cls: 'questline-goals-cell questline-goals-cell--category',
				attr: { 'data-label': 'Category' },
				text: goal.category ?? 'No category',
			});

			const progress = row.createDiv({
				cls: 'questline-goals-cell questline-goals-cell--progress',
				attr: { 'data-label': 'Progress' },
			});
			renderProgressRow(
				progress,
				goal.counts.percent,
				`Goal progress: ${goal.name}`,
				config.progressBarStyle,
			);

			row.createDiv({
				cls: 'questline-goals-cell questline-goals-cell--number',
				attr: { 'data-label': 'Tasks' },
				text: `${goal.counts.completed} / ${goal.counts.total}`,
			});
			row.createDiv({
				cls: 'questline-goals-cell questline-goals-cell--number',
				attr: { 'data-label': 'Projects' },
				text: String(goal.projectCount),
			});

			const due = row.createDiv({
				cls:
					'questline-goals-cell questline-goals-cell--due' +
					(goal.due?.overdue ? ' is-overdue' : ''),
				attr: { 'data-label': 'Due' },
			});
			this.renderDueText(due, goal);
		}
	}

	private renderGoalsCards(
		containerEl: HTMLElement,
		goals: readonly GoalOverviewItem[],
		config: QuestlineConfig,
	): void {
		const wrap = containerEl.createDiv({
			cls: 'questline-goals-cards',
		});

		if (this.goalList.sort === 'category') {
			this.renderGoalCategoryGroups(wrap, goals, config);
			return;
		}

		const grid = wrap.createDiv({
			cls: 'questline-dashboard-cards',
		});
		for (const goal of goals) {
			this.renderGoalCard(grid, goal, config, true);
		}
	}

	private renderProjectsTab(
		containerEl: HTMLElement,
		projects: readonly ProjectOverviewItem[],
		config: QuestlineConfig,
	): void {
		const header = containerEl.createDiv({
			cls: 'questline-dashboard-header-bar',
		});
		const text = header.createDiv({
			cls: 'questline-projects-header-text',
		});
		text.createEl('h2', {
			cls: 'questline-dashboard-title',
			text: 'Projects',
		});
		text.createEl('p', {
			cls: 'questline-projects-summary',
			text: countLabel(projects.length, 'project', 'projects'),
		});

		const actions = header.createDiv({
			cls: 'questline-dashboard-actions',
		});
		this.addActionButton(
			actions,
			'New goal',
			null,
			() => {
				openGoalModal(this.plugin);
			},
			true,
		);
		this.addActionButton(actions, 'New project', null, () => {
			openProjectModal(this.plugin);
		});

		const controls = containerEl.createDiv({
			cls: 'questline-projects-controls',
		});

		const search = controls.createEl('input', {
			cls: 'questline-projects-search',
			attr: { type: 'search', placeholder: 'Search projects' },
		});
		search.value = this.projectList.search;

		const status = controls.createEl('select', {
			cls: 'questline-projects-select',
			attr: { 'aria-label': 'Filter by status' },
		});
		status.createEl('option', {
			text: 'All statuses',
			attr: { value: '' },
		});
		const statuses = statusOptions(projects, config.projectStatuses);
		for (const option of statuses) {
			status.createEl('option', {
				text: option.label,
				attr: { value: option.value },
			});
		}
		if (
			!['', ...statuses.map((option) => option.value)].includes(
				this.projectList.status,
			)
		) {
			this.projectList.status = '';
		}
		status.value = this.projectList.status;

		const author = controls.createEl('select', {
			cls: 'questline-projects-select',
			attr: { 'aria-label': 'Filter by author' },
		});
		author.createEl('option', {
			text: 'All authors',
			attr: { value: '' },
		});
		const authors = authorOptions(projects);
		for (const option of authors) {
			author.createEl('option', {
				text: option.label,
				attr: { value: option.value },
			});
		}
		if (
			!['', ...authors.map((option) => option.value)].includes(
				this.projectList.author,
			)
		) {
			this.projectList.author = '';
		}
		author.value = this.projectList.author;

		let sort: HTMLSelectElement | null = null;
		let direction: HTMLButtonElement | null = null;

		if (config.projectsStyle !== 'board') {
			sort = controls.createEl('select', {
				cls: 'questline-projects-select',
				attr: { 'aria-label': 'Sort projects' },
			});
			for (const option of PROJECT_SORT_OPTIONS) {
				sort.createEl('option', {
					text: option.label,
					attr: { value: option.value },
				});
			}
			sort.value = this.projectList.sort;

			direction = controls.createEl('button', {
				cls: 'questline-projects-button',
				text: this.projectList.direction === 'asc' ? '↑' : '↓',
				attr: {
					type: 'button',
					title:
						this.projectList.direction === 'asc'
							? 'Ascending'
							: 'Descending',
				},
			});
		}

		const clear = controls.createEl('button', {
			cls: 'questline-projects-button',
			text: 'Clear',
			attr: { type: 'button' },
		});
		this.projectBoardToolbar =
			config.projectsStyle === 'board'
				? controls.createDiv({
						cls: 'questline-board-toolbar questline-board-toolbar--inline',
					})
				: null;

		const body = containerEl.createDiv({
			cls: 'questline-projects-body',
		});
		const refresh = (): void => {
			this.renderProjectsBody(body, projects, config);
		};

		search.addEventListener('input', () => {
			this.projectList.search = search.value;
			refresh();
		});
		status.addEventListener('change', () => {
			this.projectList.status = status.value;
			refresh();
		});
		author.addEventListener('change', () => {
			this.projectList.author = author.value;
			refresh();
		});
		if (sort) {
			sort.addEventListener('change', () => {
				const next = PROJECT_SORT_OPTIONS.find(
					(option) => option.value === sort?.value,
				);
				this.projectList.sort =
					next?.value ?? DEFAULT_PROJECT_LIST_STATE.sort;
				refresh();
			});
		}
		if (direction) {
			direction.addEventListener('click', () => {
				this.projectList.direction =
					this.projectList.direction === 'asc' ? 'desc' : 'asc';
				const ascending = this.projectList.direction === 'asc';
				direction?.setText(ascending ? '↑' : '↓');
				direction?.setAttr(
					'title',
					ascending ? 'Ascending' : 'Descending',
				);
				refresh();
			});
		}
		clear.addEventListener('click', () => {
			this.projectList.search = DEFAULT_PROJECT_LIST_STATE.search;
			this.projectList.status = DEFAULT_PROJECT_LIST_STATE.status;
			this.projectList.author = DEFAULT_PROJECT_LIST_STATE.author;
			this.projectList.sort = DEFAULT_PROJECT_LIST_STATE.sort;
			this.projectList.direction = DEFAULT_PROJECT_LIST_STATE.direction;
			search.value = this.projectList.search;
			status.value = this.projectList.status;
			author.value = this.projectList.author;
			if (sort) sort.value = this.projectList.sort;
			if (direction) {
				direction.setText('↑');
				direction.setAttr('title', 'Ascending');
			}
			refresh();
		});

		refresh();
	}

	private renderLogsTab(
		containerEl: HTMLElement,
		config: QuestlineConfig,
	): void {
		const header = containerEl.createDiv({
			cls: 'questline-dashboard-header-bar questline-logs-header',
		});
		const text = header.createDiv({
			cls: 'questline-goals-header-text',
		});
		text.createEl('h2', {
			cls: 'questline-dashboard-title',
			text: 'Logs',
		});
		const summary = text.createEl('p', {
			cls: 'questline-goals-summary',
			text: 'Project status history, grouped by day.',
		});

		let entries: readonly StatusLogEntry[] = [];

		const nav = containerEl.createDiv({
			cls: 'questline-logs-nav',
			attr: { role: 'tablist' },
		});
		const tabButtons = new Map<LogPage, HTMLButtonElement>();
		const pages: readonly { id: LogPage; label: string }[] = [
			{ id: 'home', label: 'Home' },
			{ id: 'entries', label: 'Entries' },
		];
		for (const page of pages) {
			const button = nav.createEl('button', {
				cls: 'questline-logs-nav-button',
				text: page.label,
				attr: { type: 'button', role: 'tab' },
			});
			button.addEventListener('click', () => {
				if (page.id === 'entries') {
					this.openProjectSearch();
					return;
				}
				this.logPage = 'home';
				this.logProject = '';
				paint();
			});
			tabButtons.set(page.id, button);
		}

		const filtersActive = (): boolean =>
			Boolean(
				this.logSearch ||
					this.logStatus ||
					this.logPrevious ||
					this.logReason !== 'any' ||
					this.logChange ||
					this.logRange !== 'all' ||
					this.logFrom ||
					this.logTo,
			);

		const filters = containerEl.createDiv({
			cls: 'questline-logs-filters',
		});
		const searchRow = filters.createDiv({
			cls: 'questline-logs-search-row',
		});
		const search = searchRow.createEl('input', {
			cls: 'questline-projects-search questline-logs-search',
			attr: {
				type: 'search',
				placeholder: 'Search reasons',
			},
		});
		search.value = this.logSearch;
		const controls = filters.createDiv({
			cls: 'questline-projects-controls questline-logs-controls',
		});
		const range = controls.createEl('select', {
			cls: 'questline-projects-select questline-logs-range',
			attr: { 'aria-label': 'Filter by date range' },
		});
		for (const option of LOG_DATE_RANGE_OPTIONS) {
			range.createEl('option', {
				value: option.value,
				text: option.label,
			});
		}
		range.value = this.logRange;
		const fromLabel = controls.createSpan({
			cls: 'questline-logs-date-label',
			text: 'From',
		});
		const from = controls.createEl('input', {
			cls: 'questline-projects-select questline-logs-date',
			attr: {
				type: 'date',
				'aria-label': 'From journal date',
			},
		});
		from.value = this.logFrom;
		const toLabel = controls.createSpan({
			cls: 'questline-logs-date-label',
			text: 'To',
		});
		const to = controls.createEl('input', {
			cls: 'questline-projects-select questline-logs-date',
			attr: {
				type: 'date',
				'aria-label': 'To journal date',
			},
		});
		to.value = this.logTo;
		const status = controls.createEl('select', {
			cls: 'questline-projects-select questline-logs-status',
			attr: { 'aria-label': 'Filter by new status' },
		});
		const previous = controls.createEl('select', {
			cls: 'questline-projects-select questline-logs-previous',
			attr: { 'aria-label': 'Filter by previous status' },
		});
		const change = controls.createEl('select', {
			cls: 'questline-projects-select questline-logs-change',
			attr: { 'aria-label': 'Filter by change type' },
		});
		const changeOptions: readonly [LogChangeType, string][] = [
			['started', 'Started'],
			['completed', 'Completed'],
			['reopened', 'Reopened'],
			['parked', 'Parked'],
			['resumed', 'Resumed'],
		];
		change.createEl('option', { value: '', text: 'Any change' });
		for (const [value, label] of changeOptions) {
			change.createEl('option', { value, text: label });
		}
		change.value = this.logChange;
		const reason = controls.createEl('select', {
			cls: 'questline-projects-select questline-logs-reason',
			attr: { 'aria-label': 'Filter by reason' },
		});
		reason.createEl('option', { value: 'any', text: 'Any reason' });
		reason.createEl('option', { value: 'yes', text: 'With reason' });
		reason.createEl('option', { value: 'no', text: 'Without reason' });
		reason.value = this.logReason;
		const clear = controls.createEl('button', {
			cls: 'questline-projects-button',
			text: 'Clear filters',
			attr: { type: 'button' },
		});
		clear.toggleClass('is-hidden', !filtersActive());
		const searchProjects = controls.createEl('button', {
			cls: 'questline-projects-button',
			text: 'Search projects',
			attr: { type: 'button' },
		});
		searchProjects.addEventListener('click', () => {
			this.openProjectSearch();
		});
		const allProjects = controls.createEl('button', {
			cls: 'questline-projects-button',
			text: 'All projects',
			attr: { type: 'button' },
		});
		allProjects.addEventListener('click', () => {
			showHome();
		});

		const toggleCustomDates = (): void => {
			const custom = range.value === 'custom';
			fromLabel.toggleClass('is-hidden', !custom);
			from.toggleClass('is-hidden', !custom);
			toLabel.toggleClass('is-hidden', !custom);
			to.toggleClass('is-hidden', !custom);
		};
		toggleCustomDates();

		const body = containerEl.createDiv({ cls: 'questline-logs-body' });
		const service =
			this.logs ?? (this.logs = new StatusLogService(this.plugin.app));
		const request = this.logRequest;

		const setPage = (page: LogPage): void => {
			for (const [id, button] of tabButtons) {
				const active = id === page;
				button.toggleClass('is-active', active);
				button.setAttr('aria-selected', active ? 'true' : 'false');
			}
			filters.toggleClass('is-hidden', page !== 'entries');
		};

		const showHome = (): void => {
			this.logPage = 'home';
			paint();
		};

		const resetFilters = (): void => {
			this.logSearch = '';
			this.logStatus = '';
			this.logPrevious = '';
			this.logReason = 'any';
			this.logChange = '';
			this.logRange = 'all';
			this.logFrom = '';
			this.logTo = '';
			this.logLimit = 500;
			search.value = '';
			status.value = '';
			previous.value = '';
			reason.value = 'any';
			change.value = '';
			range.value = 'all';
			from.value = '';
			to.value = '';
			toggleCustomDates();
			paint();
		};

		const paint = (): void => {
			clear.toggleClass('is-hidden', !filtersActive());
			setPage(this.logPage);
			if (this.logPage === 'home') {
				this.renderLogsHome(body, entries, config, openProject);
				return;
			}

			this.renderLogsEntries(
				body,
				entries,
				config,
				openProject,
				resetFilters,
			);
		};

		const openProject = (path: string): void => {
			this.logProject = path;
			this.logPage = 'entries';
			this.logSearch = '';
			this.logStatus = '';
			this.logPrevious = '';
			this.logReason = 'any';
			this.logChange = '';
			this.logLimit = 500;
			search.value = '';
			status.value = '';
			previous.value = '';
			reason.value = 'any';
			change.value = '';
			paint();
		};

		search.addEventListener('input', () => {
			this.logSearch = search.value;
			this.logLimit = 500;
			paint();
		});
		range.addEventListener('change', () => {
			this.logRange = range.value as LogDateRange;
			this.logLimit = 500;
			toggleCustomDates();
			paint();
		});
		from.addEventListener('change', () => {
			this.logFrom = from.value;
			this.logLimit = 500;
			paint();
		});
		to.addEventListener('change', () => {
			this.logTo = to.value;
			this.logLimit = 500;
			paint();
		});
		status.addEventListener('change', () => {
			this.logStatus = status.value;
			this.logLimit = 500;
			paint();
		});
		previous.addEventListener('change', () => {
			this.logPrevious = previous.value;
			this.logLimit = 500;
			paint();
		});
		change.addEventListener('change', () => {
			this.logChange = change.value as '' | LogChangeType;
			this.logLimit = 500;
			paint();
		});
		reason.addEventListener('change', () => {
			this.logReason = reason.value as 'any' | 'yes' | 'no';
			this.logLimit = 500;
			paint();
		});
		clear.addEventListener('click', resetFilters);
		setPage(this.logPage);

		void service.entriesFor(this.plugin.getIndex()).then((loaded) => {
			if (request !== this.logRequest) return;

			entries = loaded;
			const summaries = logProjectSummaries(entries);
			summary.setText(
				entries.length === 0
					? 'No entries yet'
					: `${countLabel(
							entries.length,
							'entry',
							'entries',
						)} across ${countLabel(
							summaries.length,
							'project',
							'projects',
						)}`,
			);

			if (
				this.logProject &&
				!this.plugin.getIndex().projectByPath.has(this.logProject)
			) {
				this.logProject = '';
			}

			const options = logStatusOptions(
				entries,
				config.projectStatuses,
			);
			status.createEl('option', {
				value: '',
				text: 'All new statuses',
			});
			for (const option of options) {
				status.createEl('option', {
					value: option,
					text: option,
				});
			}
			if (!options.includes(this.logStatus)) {
				this.logStatus = '';
			}
			status.value = this.logStatus;

			const previousOptions = logPreviousStatusOptions(
				entries,
				config.projectStatuses,
			);
			previous.createEl('option', {
				value: '',
				text: 'All previous statuses',
			});
			for (const option of previousOptions) {
				previous.createEl('option', {
					value: option,
					text: option,
				});
			}
			if (!previousOptions.includes(this.logPrevious)) {
				this.logPrevious = '';
			}
			previous.value = this.logPrevious;
			paint();
		});
	}

	private renderLogsHome(
		body: HTMLElement,
		entries: readonly StatusLogEntry[],
		config: QuestlineConfig,
		openProject: (path: string) => void,
	): void {
		body.empty();
		if (entries.length === 0) {
			const empty = body.createDiv({ cls: 'questline-logs-empty' });
			empty.createDiv({
				text: 'No status changes yet. Move a project to Waiting or On Hold to start the history.',
			});
			return;
		}

		const summaries = logProjectSummaries(entries);
		const latest = summaries[0]?.latest;
		const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
		const thisWeek = entries.filter(
			(entry) => (entry.timestamp ?? 0) >= weekAgo,
		).length;

		const stats = body.createDiv({ cls: 'questline-logs-stats' });
		this.renderLogStat(stats, 'Entries', String(entries.length));
		this.renderLogStat(stats, 'Projects', String(summaries.length));
		this.renderLogStat(stats, 'Last 7 days', String(thisWeek));
		this.renderLogStat(
			stats,
			'Latest change',
			latest?.dateKey || latest?.at || 'Unknown',
		);

		const projects = body.createEl('section', {
			cls: 'questline-logs-home-section',
		});
		projects.createEl('h3', {
			cls: 'questline-logs-home-title',
			text: 'Projects',
		});
		const grid = projects.createDiv({
			cls: 'questline-logs-home-projects',
		});
		for (const item of summaries) {
			const card = grid.createDiv({
				cls: 'questline-logs-project-card',
			});
			card.addClass(statusClass(item.latest.status));
			const head = card.createDiv({
				cls: 'questline-logs-project-head',
			});
			this.logProjectLink(
				head,
				item.projectPath,
				item.projectName,
				openProject,
			);
			head.createSpan({
				cls: 'questline-logs-project-count',
				text: countLabel(item.entryCount, 'entry', 'entries'),
			});

			const transition = card.createDiv({
				cls: 'questline-logs-project-status',
			});
			transition.createSpan({
				cls: `questline-dashboard-status ${statusClass(
					item.latest.previous,
				)}`,
				text: item.latest.previous ?? 'No status',
			});
			transition.createSpan({ cls: 'questline-log-arrow', text: '→' });
			transition.createSpan({
				cls: `questline-dashboard-status ${statusClass(
					item.latest.status,
				)}`,
				text: item.latest.status,
			});

			if (item.latest.reason) {
				card.createDiv({
					cls: 'questline-log-reason',
					text: item.latest.reason,
				});
			}

			const foot = card.createDiv({
				cls: 'questline-logs-project-foot',
			});
			const date = foot.createSpan({
				cls: 'questline-logs-project-date',
			});
			this.renderJournalDate(
				date,
				item.latest.dateKey,
				`${item.latest.dateKey} ${item.latest.time}`.trim() ||
					'Unknown date',
			);
			const view = foot.createEl('button', {
				cls: 'questline-logs-project-open',
				text: 'View log',
				attr: { type: 'button' },
			});
			view.addEventListener('click', () => {
				openProject(item.projectPath);
			});
		}

		const activity = body.createEl('section', {
			cls: 'questline-logs-home-section',
		});
		const activityHead = activity.createDiv({
			cls: 'questline-logs-home-title-row',
		});
		activityHead.createEl('h3', {
			cls: 'questline-logs-home-title',
			text: 'Recent activity',
		});

		const recent = entries.slice(0, 5);
		if (config.logStyle === 'minimal') {
			this.renderLogsMinimal(activity, recent, openProject);
		} else if (config.logStyle === 'cards') {
			this.renderLogsCards(activity, recent, openProject);
		} else {
			this.renderLogsTimeline(activity, recent, openProject, true, false);
		}
	}

	private renderLogStat(
		containerEl: HTMLElement,
		label: string,
		value: string,
	): void {
		const stat = containerEl.createDiv({ cls: 'questline-logs-stat' });
		stat.createDiv({
			cls: 'questline-logs-stat-value',
			text: value,
		});
		stat.createDiv({
			cls: 'questline-logs-stat-label',
			text: label,
		});
	}

	private renderLogsEmpty(
		body: HTMLElement,
		text: string,
		actionLabel: string,
		run: () => void,
	): void {
		const empty = body.createDiv({ cls: 'questline-logs-empty' });
		empty.createDiv({ text });
		const button = empty.createEl('button', {
			cls: 'questline-logs-project-open',
			text: actionLabel,
			attr: { type: 'button' },
		});
		button.addEventListener('click', run);
	}

	private renderLogsEntries(
		body: HTMLElement,
		entries: readonly StatusLogEntry[],
		config: QuestlineConfig,
		openProject: (path: string) => void,
		resetFilters: () => void,
	): void {
		body.empty();
		if (!this.logProject) {
			this.renderLogsEmpty(
				body,
				'Choose a project to see its status entries.',
				'Search projects',
				() => this.openProjectSearch(),
			);
			return;
		}

		const projectEntries = filterLogEntries(entries, {
			status: '',
			project: this.logProject,
		});
		const summary = logProjectSummaries(projectEntries)[0];
		if (!summary) {
			this.renderLogsEmpty(
				body,
				'No entries for this project yet.',
				'Search projects',
				() => this.openProjectSearch(),
			);
			return;
		}

		const bounds = logDateBounds(
			this.logRange,
			new Date(),
			this.logFrom,
			this.logTo,
		);
		const statuses = {
			started: config.startedStatus,
			completed: config.completedStatus,
			waiting: config.waitingStatus,
			onHold: config.onHoldStatus,
		};
		const filtered = filterLogEntries(projectEntries, {
			status: this.logStatus,
			previous: this.logPrevious,
			reason:
				this.logReason === 'any' ? undefined : this.logReason,
			reasonSearch: this.logSearch || undefined,
			change: this.logChange || undefined,
			from: bounds.from,
			to: bounds.to,
		}, statuses);

		const hero = body.createDiv({ cls: 'questline-logs-project-hero' });
		const text = hero.createDiv({
			cls: 'questline-logs-project-hero-text',
		});
		text.createDiv({
			cls: 'questline-logs-eyebrow',
			text: 'Project log',
		});
		const title = text.createEl('h3', {
			cls: 'questline-logs-project-title',
		});
		const titleLink = this.noteLink(
			title,
			summary.projectPath,
			`Open ${summary.projectName || summary.projectPath} note`,
			'questline-logs-project-title-link',
		);
		titleLink.setText(summary.projectName || summary.projectPath);
		const latestDate =
			summary.latest.dateKey || summary.latest.at || 'Unknown date';
		const meta = text.createDiv({
			cls: 'questline-logs-project-meta',
		});
		meta.createSpan({
			text: `${
				filtered.length === projectEntries.length
					? countLabel(projectEntries.length, 'entry', 'entries')
					: `${filtered.length} of ${countLabel(
							projectEntries.length,
							'entry',
							'entries',
						)}`
			} · Latest `,
		});
		this.renderJournalDate(
			meta,
			summary.latest.dateKey,
			latestDate,
		);

		if (filtered.length === 0) {
			this.renderLogsEmpty(
				body,
				'No entries match these filters.',
				'Clear filters',
				resetFilters,
			);
			return;
		}

		const visible = filtered.slice(0, this.logLimit);
		const list = body.createDiv({
			cls: 'questline-logs-project-entries',
		});
		if (config.logStyle === 'minimal') {
			this.renderLogsMinimal(list, visible, openProject, false);
		} else if (config.logStyle === 'cards') {
			this.renderLogsCards(list, visible, openProject, false);
		} else {
			this.renderLogsTimeline(list, visible, openProject, false);
		}

		if (filtered.length > this.logLimit) {
			const more = body.createEl('button', {
				cls: 'questline-logs-more',
				text: `Show older entries (${
					filtered.length - this.logLimit
				})`,
				attr: { type: 'button' },
			});
			more.addEventListener('click', () => {
				this.logLimit += 500;
				this.renderLogsEntries(
					body,
					entries,
					config,
					openProject,
					resetFilters,
				);
			});
		}
	}

	private renderLogsTimeline(
		body: HTMLElement,
		entries: readonly StatusLogEntry[],
		openProject: (path: string) => void,
		showProject = true,
		showCounts = true,
	): void {
		const groups = groupLogEntries(entries);
		const timeline = body.createDiv({ cls: 'questline-log-timeline' });

		for (const group of groups) {
			const day = timeline.createEl('section', {
				cls: 'questline-log-day',
			});
			day.addClass(
				statusClass(group.entries[0]?.status ?? null),
			);

			const header = day.createDiv({
				cls: 'questline-log-day-header',
			});
			header.createSpan({ cls: 'questline-log-day-dot' });
			const title = header.createSpan({
				cls: 'questline-log-day-title',
			});
			this.renderJournalDate(
				title,
				group.dateKey,
				group.label,
			);
			if (
				group.dateKey &&
				(group.label === 'Today' || group.label === 'Yesterday')
			) {
				const date = header.createSpan({
					cls: 'questline-log-day-date',
				});
				this.renderJournalDate(
					date,
					group.dateKey,
					group.dateKey,
				);
			}
			if (showCounts) {
				header.createSpan({
					cls: 'questline-log-day-count',
					text: countLabel(
						group.entries.length,
						'entry',
						'entries',
					),
				});
			}

			const track = day.createDiv({ cls: 'questline-log-track' });
			for (const entry of group.entries) {
				const item = track.createDiv({
					cls: 'questline-log-entry',
				});
				item.addClass(statusClass(entry.status));

				const card = item.createDiv({
					cls: 'questline-log-entry-row',
				});
				const separator = (): void => {
					card.createSpan({
						cls: 'questline-log-entry-sep',
						attr: { 'aria-hidden': 'true' },
					});
				};

				card.createSpan({
					cls: 'questline-log-entry-time',
					text: entry.time || '--:--',
				});
				separator();
				if (showProject) {
					this.logProjectLink(
						card,
						entry.projectPath,
						entry.projectName,
						openProject,
					);
					separator();
				}
				card.createSpan({
					cls: `questline-dashboard-status ${statusClass(
						entry.previous,
					)}`,
					text: entry.previous ?? 'No status',
				});
				card.createSpan({ cls: 'questline-log-arrow', text: '→' });
				card.createSpan({
					cls: `questline-dashboard-status ${statusClass(
						entry.status,
					)}`,
					text: entry.status,
				});
				if (entry.reason) {
					separator();
					card.createSpan({
						cls: 'questline-log-entry-reason',
						text: entry.reason,
					});
				}
			}
		}
	}

	private renderLogsMinimal(
		body: HTMLElement,
		entries: readonly StatusLogEntry[],
		openProject: (path: string) => void,
		showProject = true,
	): void {
		for (const group of groupLogEntries(entries)) {
			const day = body.createDiv({ cls: 'questline-log-day' });
			const withDate =
				group.label === 'Today' || group.label === 'Yesterday';
			const heading = day.createEl('h3', {
				cls: 'questline-log-day-title',
			});
			this.renderJournalDate(
				heading,
				group.dateKey,
				withDate
					? `${group.label} (${group.dateKey})`
					: group.label,
				'questline-log-day-date',
			);
			const list = day.createDiv({ cls: 'questline-logs-minimal' });
			for (const entry of group.entries) {
				const row = list.createDiv({
					cls: 'questline-logs-minimal-row',
				});
				row.createSpan({
					cls: 'questline-logs-minimal-time',
					text: entry.time,
				});
				if (showProject) {
					this.logProjectLink(
						row,
						entry.projectPath,
						entry.projectName,
						openProject,
					);
				}
				row.createSpan({
					cls: `questline-dashboard-status ${statusClass(
						entry.previous,
					)}`,
					text: entry.previous ?? 'No status',
				});
				row.createSpan({ cls: 'questline-log-arrow', text: '→' });
				row.createSpan({
					cls: `questline-dashboard-status ${statusClass(
						entry.status,
					)}`,
					text: entry.status,
				});
				if (entry.reason) {
					row.createSpan({
						cls: 'questline-logs-minimal-reason',
						text: entry.reason,
					});
				}
			}
		}
	}

	private renderLogsCards(
		body: HTMLElement,
		entries: readonly StatusLogEntry[],
		openProject: (path: string) => void,
		showProject = true,
	): void {
		const grid = body.createDiv({ cls: 'questline-logs-cards' });
		for (const entry of entries) {
			const card = grid.createDiv({ cls: 'questline-log-card' });
			const head = card.createDiv({
				cls: 'questline-log-card-head',
			});
			const date = head.createSpan({
				cls: 'questline-log-card-date',
			});
			this.renderJournalDate(
				date,
				entry.dateKey,
				`${entry.dateKey} ${entry.time}`.trim(),
			);
			if (showProject) {
				this.logProjectLink(
					head,
					entry.projectPath,
					entry.projectName,
					openProject,
				);
			}
			const status = card.createDiv({
				cls: 'questline-log-card-status',
			});
			status.createSpan({
				cls: `questline-dashboard-status ${statusClass(
					entry.previous,
				)}`,
				text: entry.previous ?? 'No status',
			});
			status.createSpan({ cls: 'questline-log-arrow', text: '→' });
			status.createSpan({
				cls: `questline-dashboard-status ${statusClass(entry.status)}`,
				text: entry.status,
			});
			if (entry.reason) {
				card.createDiv({
					cls: 'questline-log-reason',
					text: entry.reason,
				});
			}
		}
	}

	private logProjectLink(
		containerEl: HTMLElement,
		path: string,
		name: string,
		openProject: (path: string) => void,
	): HTMLElement {
		const link = containerEl.createEl('a', {
			cls: 'internal-link questline-log-project',
			text: name || path,
			attr: {
				href: path,
				'aria-label': `Open ${name || path} log`,
			},
		});
		link.addEventListener('click', (event) => {
			event.preventDefault();
			openProject(path);
		});

		return link;
	}

	/**
	 * Render a date as text, linked to the daily note when the journal has it.
	 * An empty date key, or no journal folder, leaves the text plain.
	 */
	private renderJournalDate(
		containerEl: HTMLElement,
		dateKey: string,
		text: string,
		cls = '',
	): void {
		const value = journalDate(dateKey, this.journal);
		if (!value.startsWith('[[')) {
			if (cls) {
				containerEl.createSpan({ cls, text });
			} else {
				containerEl.createSpan({ text });
			}

			return;
		}

		const link = containerEl.createEl('a', {
			cls: `internal-link questline-journal-date${
				cls ? ` ${cls}` : ''
			}`,
			text,
			attr: {
				href: dateKey,
				'aria-label': `Open journal note ${dateKey}`,
			},
		});
		link.addEventListener('click', (event) => {
			this.openJournalDate(dateKey, event);
		});
	}

	private renderProjectsBody(
		containerEl: HTMLElement,
		projects: readonly ProjectOverviewItem[],
		config: QuestlineConfig,
	): void {
		containerEl.empty();
		this.projectBoardToolbar?.empty();

		const filtered = filterGoalProjects(projects, this.projectList);
		const visible = sortGoalProjects(
			filtered,
			this.projectList.sort,
			this.projectList.direction,
			config.projectStatuses,
		);

		if (projects.length === 0) {
			renderEmpty(
				containerEl,
				'No projects yet. Create a project to get started.',
			);

			return;
		}

		containerEl.createDiv({
			cls: 'questline-projects-count',
			text:
				visible.length === projects.length
					? countLabel(visible.length, 'project', 'projects')
					: `${visible.length} of ${countLabel(
							projects.length,
							'project',
							'projects',
						)}`,
		});

		if (visible.length === 0) {
			renderEmpty(containerEl, 'No projects match these filters.');

			return;
		}

		if (config.projectsStyle === 'board') {
			this.renderProjectsBoard(containerEl, visible, config);
			return;
		}

		if (config.projectsStyle === 'cards') {
			const grid = containerEl.createDiv({
				cls: 'questline-dashboard-projects questline-projects-view-cards',
			});
			for (const project of visible) {
				this.renderProjectCard(grid, project, config, false);
			}

			return;
		}

		const wrap = containerEl.createDiv({
			cls: 'questline-projects-table-wrap',
		});
		const table = wrap.createEl('table', {
			cls: 'questline-projects-list-table',
		});
		const headers = [
			'Project',
			'Goals',
			'Author',
			'Status',
			'Progress',
			'Tasks',
		];
		if (config.useTimekeep) headers.push('Hours');
		headers.push('Actions');

		const head = table.createEl('thead').createEl('tr');
		for (const label of headers) head.createEl('th', { text: label });

		const body = table.createEl('tbody');

		for (const project of visible) {
			const row = body.createEl('tr');

			const name = row.createEl('td', {
				cls: 'questline-projects-name',
			});
			this.noteTextLink(
				name,
				project.path,
				project.name,
				`Open project ${project.name}`,
				'questline-projects-link',
			);

			const goal = row.createEl('td', {
				cls: 'questline-projects-goal',
			});
			this.renderGoalLinks(
				goal,
				project.goals,
				'questline-projects-goal-link',
			);

			const author = row.createEl('td', {
				cls: 'questline-projects-author',
			});
			renderAuthors(
				author,
				project.authors,
				config,
				this.plugin.app,
				project.path,
			);
			row.createEl('td', {
				cls: 'questline-projects-status',
				text: project.status ?? 'No status',
			});

			const progress = row.createEl('td', {
				cls: 'questline-projects-progress-cell',
			});
			renderProgressRow(
				progress,
				project.counts.percent,
				`Project progress: ${project.name}`,
				config.progressBarStyle,
			);

			row.createEl('td', {
				cls: 'questline-projects-number',
				text: `${project.counts.completed} / ${project.counts.total}`,
			});

			if (config.useTimekeep) {
				row.createEl('td', {
					cls: 'questline-projects-number',
					text:
						project.hours === null
							? '-'
							: formatTrackedHours(
									project.hours,
									config.trackedTimeFormat,
								),
				});
			}

			const actions = row.createEl('td', {
				cls: 'questline-projects-actions',
			});
			this.createEditButton(
				actions,
				`Edit project ${project.name}`,
				() => {
					this.editProjectAt(project.path);
				},
			);
		}
	}

	private renderGoalsBoard(
		containerEl: HTMLElement,
		goals: readonly GoalOverviewItem[],
		config: QuestlineConfig,
	): void {
		const sorted = sortGoals(
			goals,
			'name',
			'asc',
			config.goalCategories,
		);
		const columns = boardColumns(
			sorted,
			config.goalCategories,
			(goal) => goal.category,
			'No category',
		);

		renderBoard(containerEl, columns, {
			laneClass: (column) => categoryClass(column.value),
			emptyText: 'No goals',
			direction: config.boardDirection,
			isLaneCollapsed: (column) =>
				this.collapsedGoalLanes.has(column.value ?? ''),
			onToggleLane: (column, collapsed) => {
				const key = column.value ?? '';
				if (collapsed) this.collapsedGoalLanes.add(key);
				else this.collapsedGoalLanes.delete(key);
			},
			toolbarEl: this.goalBoardToolbar ?? undefined,
			renderCard: (cards, goal) => {
				this.renderGoalBoardCard(cards, goal, config);
			},
		});

		this.bindBoardDrop(containerEl, 'goal');
		this.setupBoardKeyboard(containerEl);
	}

	private renderGoalBoardCard(
		containerEl: HTMLElement,
		goal: GoalOverviewItem,
		config: QuestlineConfig,
	): void {
		const ref: BoardCardState = {
			kind: 'goal',
			path: goal.path,
			lane: goal.category,
			name: goal.name,
		};
		const card = containerEl.createDiv({
			cls: `questline-goals-board-card questline-board-card${goal.archived ? ' is-archived' : ''}`,
			attr: {
				tabindex: '-1',
				role: 'button',
				'aria-label': `Goal ${goal.name}. Enter opens the note, Space opens Move to.`,
				'data-board-path': goal.path,
			},
		});
		card.addEventListener('click', (event) => {
			if (!this.canOpenBoardCard()) return;

			revealOrOpen(this.plugin.app, goal.path, event);
		});

		const header = card.createDiv({
			cls: 'questline-goals-board-header',
		});
		const top = header.createDiv({
			cls: 'questline-goals-board-top',
		});
		const title = top.createDiv({
			cls: 'questline-goals-board-title',
		});
		const titleLink = this.noteTextLink(
			title,
			goal.path,
			goal.name,
			`Open goal ${goal.name}`,
			'questline-goals-title',
			() => this.canOpenBoardCard(),
		);
		titleLink.addEventListener('click', (event) => {
			event.stopPropagation();
		});
		if (goal.archived) {
			title.createSpan({
				cls: 'questline-goals-archived-badge',
				text: 'Archived',
			});
		}
		const actions = top.createDiv({
			cls: 'questline-card-actions',
		});
		renderGoalActions(
			actions,
			goal,
			this.goalActionContext(config),
		);
		this.createBoardMoveButton(actions, ref);
		header.createSpan({
			cls: 'questline-goals-board-category',
			text: goal.category ?? 'No category',
		});

		renderProgressRow(
			card,
			goal.counts.percent,
			`Goal progress: ${goal.name}`,
			config.progressBarStyle,
		);

		const meta = card.createDiv({ cls: 'questline-dashboard-meta' });
		addMetaItem(
			meta,
			'list-checks',
			`${goal.counts.completed} / ${goal.counts.total} tasks`,
		);
		addMetaItem(
			meta,
			'folder',
			countLabel(goal.projectCount, 'project', 'projects'),
		);
		const dueItem = meta.createSpan({
			cls: 'questline-dashboard-meta-item',
		});
		const dueIcon = dueItem.createSpan({
			cls: 'questline-dashboard-meta-icon',
		});
		setIcon(dueIcon, 'calendar');
		this.renderDueText(dueItem, goal);

		const details: string[] = [];
		if (goal.target !== null) {
			details.push(
				goal.progress === null
					? `Target: ${goal.target}`
					: `Target: ${goal.progress} / ${goal.target}`,
			);
		}
		if (goal.timespan) details.push(`Timespan: ${goal.timespan}`);
		if (details.length > 0) {
			card.createDiv({
				cls: 'questline-goals-board-details',
				text: details.join(' · '),
			});
		}
		if (goal.reason) {
			card.createDiv({
				cls: 'questline-goals-board-reason',
				text: `Reason: ${goal.reason}`,
			});
		}

		this.enableBoardDrag(
			card,
			'goal',
			goal.path,
			goal.category,
			goal.name,
		);
	}

	private projectActionContext(
		config: QuestlineConfig,
	): ProjectActionContext {
		return {
			plugin: this.plugin,
			statuses: config.projectStatuses,
			startedStatus: config.startedStatus,
			onEdit: (path) => {
				this.editProjectAt(path);
			},
		};
	}

	private goalActionContext(config: QuestlineConfig): GoalActionContext {
		return {
			plugin: this.plugin,
			categories: config.goalCategories,
			onEdit: (path) => {
				this.editGoalAt(path);
			},
		};
	}

	private journalHref(goal: GoalOverviewItem): string | null {
		const date = goal.due?.dueDate;
		if (!date || !this.journal) return null;

		const value = journalDate(date, this.journal);

		return value.startsWith('[[') ? date : null;
	}

	private openJournalDate(date: string, event: Event): void {
		event.preventDefault();
		event.stopPropagation();
		void this.plugin.app.workspace.openLinkText(
			date,
			'',
			event instanceof MouseEvent &&
				(event.ctrlKey || event.metaKey),
		);
	}

	private renderDueText(
		containerEl: HTMLElement,
		goal: GoalOverviewItem,
	): void {
		const href = this.journalHref(goal);
		if (!href) {
			containerEl.createSpan({ text: describeDue(goal.due) });

			return;
		}

		const link = containerEl.createEl('a', {
			cls: 'internal-link questline-journal-date',
			text: describeDue(goal.due),
			attr: { href },
		});
		link.addEventListener('click', (event) => {
			this.openJournalDate(href, event);
		});
	}

	private linkDueElement(
		element: HTMLElement,
		goal: GoalOverviewItem,
	): void {
		const href = this.journalHref(goal);
		if (!href) return;

		element.addClass('is-journal-link');
		element.setAttr('role', 'link');
		element.setAttr('tabindex', '0');
		element.setAttr('aria-label', `Open journal note ${href}`);
		element.addEventListener('click', (event) => {
			this.openJournalDate(href, event);
		});
		element.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' || event.key === ' ') {
				this.openJournalDate(href, event);
			}
		});
	}

	private renderDashboardControls(
		containerEl: HTMLElement,
		data: DashboardData,
		config: QuestlineConfig,
	): void {
		const controls = containerEl.createDiv({
			cls: 'questline-dashboard-controls',
		});

		const layouts = controls.createDiv({
			cls: 'questline-dashboard-layouts',
			attr: { role: 'group', 'aria-label': 'Dashboard layout' },
		});
		const options: readonly {
			id: 'minimal' | 'cards' | 'timeline';
			label: string;
		}[] = [
			{ id: 'minimal', label: 'Minimal' },
			{ id: 'cards', label: 'Cards' },
			{ id: 'timeline', label: 'Timeline' },
		];
		for (const option of options) {
			const active = config.dashboardStyle === option.id;
			const button = layouts.createEl('button', {
				cls: `questline-dashboard-layout${active ? ' is-active' : ''}`,
				text: option.label,
				attr: {
					type: 'button',
					'aria-pressed': active ? 'true' : 'false',
				},
			});
			button.addEventListener('click', () => {
				if (config.dashboardStyle === option.id) return;
				void this.plugin.updateSettings({ dashboardStyle: option.id });
			});
		}

		const statuses = dashboardStatusOptions(
			data.projects,
			config.projectStatuses,
		);
		const chips = controls.createDiv({
			cls: 'questline-dashboard-status-chips',
			attr: { role: 'group', 'aria-label': 'Visible project statuses' },
		});
		for (const status of statuses) {
			const active = config.dashboardStatuses.some(
				(value) => value.toLowerCase() === status.toLowerCase(),
			);
			const chip = chips.createEl('button', {
				cls: `questline-dashboard-status-chip${active ? ' is-active' : ''}`,
				text: status,
				attr: {
					type: 'button',
					'aria-pressed': active ? 'true' : 'false',
				},
			});
			chip.addEventListener('click', () => {
				const next = active
					? config.dashboardStatuses.filter(
							(value) =>
								value.toLowerCase() !== status.toLowerCase(),
						)
					: [...config.dashboardStatuses, status];
				void this.plugin.updateSettings({ dashboardStatuses: next });
			});
		}

		const more = controls.createEl('button', {
			cls: 'questline-dashboard-more',
			attr: {
				type: 'button',
				'aria-label': 'Dashboard options',
				'aria-haspopup': 'menu',
				title: 'Dashboard options',
			},
		});
		setIcon(more, 'more-horizontal');
		more.addEventListener('click', (event) => {
			this.openDashboardMenu(event, data, config);
		});
	}

	private openDashboardMenu(
		event: MouseEvent,
		data: DashboardData,
		config: QuestlineConfig,
	): void {
		const menu = new Menu();
		menu.addItem((item) =>
			item.setTitle('Show active statuses').onClick(() => {
				void this.plugin.updateSettings({
					dashboardStatuses: [...DEFAULT_DASHBOARD_STATUSES],
				});
			}),
		);
		menu.addItem((item) =>
			item.setTitle('Show all statuses').onClick(() => {
				void this.plugin.updateSettings({
					dashboardStatuses: dashboardStatusOptions(
						data.projects,
						config.projectStatuses,
					),
				});
			}),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item.setTitle('Reset dashboard view').onClick(() => {
				void this.plugin.updateSettings({
					dashboardStyle: 'minimal',
					dashboardStatuses: [...DEFAULT_DASHBOARD_STATUSES],
				});
			}),
		);
		menu.showAtMouseEvent(event);
	}

	private renderMinimal(
		containerEl: HTMLElement,
		data: DashboardData,
		config: QuestlineConfig,
	): void {
		this.renderHeaderBar(containerEl);
		this.renderDashboardControls(containerEl, data, config);

		if (data.goals.length === 0 && data.projects.length === 0) {
			renderEmpty(
				containerEl,
				'No goals or projects yet. Create a goal to get started.',
			);

			return;
		}

		this.renderStatisticsLine(containerEl, data.stats);
		this.renderCompactAttention(containerEl, data.attention);
		this.renderGoalTable(
			containerEl,
			activeGoals(data.goals),
			data.goals.length === 0,
			config,
		);
		const visible = projectsWithStatuses(
			data.projects,
			config.dashboardStatuses,
		);
		this.renderParkedSection(
			containerEl,
			parkedProjects(visible),
			config,
		);
		this.renderProjectTable(
			containerEl,
			activeProjects(visible),
			config,
		);
	}

	private renderCards(
		containerEl: HTMLElement,
		data: DashboardData,
		config: QuestlineConfig,
	): void {
		this.renderHeader(containerEl, data);
		this.renderDashboardControls(containerEl, data, config);

		if (data.goals.length === 0 && data.projects.length === 0) {
			renderEmpty(
				containerEl,
				'No goals or projects yet. Create a goal to get started.',
			);

			return;
		}

		renderStatCards(containerEl, data.stats);
		this.renderAttention(containerEl, data.attention);
		this.renderGoals(containerEl, data.goals, config);
		const visible = projectsWithStatuses(
			data.projects,
			config.dashboardStatuses,
		);
		this.renderParkedSection(
			containerEl,
			parkedProjects(visible),
			config,
		);
		this.renderProjects(containerEl, activeProjects(visible), config);
	}

	private renderTimeline(
		containerEl: HTMLElement,
		data: DashboardData,
		config: QuestlineConfig,
	): void {
		this.renderTimelineHeader(containerEl, data, config);
		this.renderDashboardControls(containerEl, data, config);

		if (data.goals.length === 0 && data.projects.length === 0) {
			renderEmpty(
				containerEl,
				'No goals or projects yet. Create a goal to get started.',
			);

			return;
		}

		this.renderTimelineAttention(containerEl, data.attention);

		const goals = activeGoals(data.goals);

		if (goals.length === 0) {
			renderEmpty(
				containerEl,
				data.goals.length === 0 ? 'No goals yet.' : 'No active goals.',
			);
		} else {
			const buckets = timelineBuckets(goals);
			const timeline = containerEl.createDiv({
				cls: 'questline-dashboard-timeline',
			});
			const track = timeline.createDiv({
				cls: 'questline-dashboard-timeline-track',
			});
			const axis = track.createDiv({
				cls: 'questline-dashboard-timeline-axis',
			});
			const columns = track.createDiv({
				cls: 'questline-dashboard-timeline-columns',
			});

			for (const bucket of buckets) {
				const bucketClass =
					'questline-dashboard-timeline-column--' + bucket.key;
				const node = axis.createDiv({
					cls: 'questline-dashboard-timeline-node ' + bucketClass,
				});
				node.createSpan({
					cls: 'questline-dashboard-timeline-node-dot',
				});
				const label = node.createDiv({
					cls: 'questline-dashboard-timeline-node-label',
				});
				label.createSpan({
					cls: 'questline-dashboard-timeline-node-title',
					text: bucket.title,
				});
				label.createSpan({
					cls: 'questline-dashboard-count',
					text: String(bucket.goals.length),
				});

				const column = columns.createDiv({
					cls: 'questline-dashboard-timeline-column ' + bucketClass,
				});
				if (bucket.goals.length === 0) {
					column.createDiv({
						cls: 'questline-dashboard-timeline-empty',
						text: 'No goals',
					});
					continue;
				}

				for (const goal of bucket.goals) {
					this.renderTimelineCard(column, goal, config);
				}
			}
		}

		const visible = projectsWithStatuses(
			data.projects,
			config.dashboardStatuses,
		);
		this.renderParkedSection(
			containerEl,
			parkedProjects(visible),
			config,
		);
		this.renderTimelineProjects(
			containerEl,
			activeProjects(visible),
			config,
		);
	}

	private renderTimelineHeader(
		containerEl: HTMLElement,
		data: DashboardData,
		config: QuestlineConfig,
	): void {
		const header = containerEl.createDiv({
			cls: 'questline-dashboard-timeline-header',
		});
		const text = header.createDiv({
			cls: 'questline-dashboard-timeline-header-text',
		});
		text.createEl('h2', {
			cls: 'questline-dashboard-timeline-title',
			text: 'Timeline',
		});
		text.createEl('p', {
			cls: 'questline-dashboard-timeline-summary',
			text: timelineSummary(data, config),
		});

		const actions = header.createDiv({
			cls: 'questline-dashboard-actions',
		});
		this.addActionButton(
			actions,
			'New goal',
			null,
			() => {
				openGoalModal(this.plugin);
			},
			true,
		);
		this.addActionButton(actions, 'New project', null, () => {
			openProjectModal(this.plugin);
		});
	}

	private renderTimelineAttention(
		containerEl: HTMLElement,
		items: readonly AttentionItem[],
	): void {
		if (items.length === 0) return;

		const strip = containerEl.createDiv({
			cls: 'questline-dashboard-timeline-attention',
		});
		const icon = strip.createSpan({
			cls: 'questline-dashboard-timeline-attention-icon',
		});
		setIcon(icon, 'alert-triangle');
		strip.createSpan({
			cls: 'questline-dashboard-timeline-attention-label',
			text:
				items.length === 1
					? '1 needs attention'
					: `${items.length} need attention`,
		});

		const list = strip.createDiv({
			cls: 'questline-dashboard-timeline-attention-list',
		});
		for (const item of items) {
			const link = this.noteLink(
				list,
				item.path,
				`Open ${item.name}`,
				'questline-dashboard-timeline-attention-link',
			);
			link.createSpan({ text: item.name });
			link.createSpan({
				cls: 'questline-dashboard-timeline-attention-detail',
				text: ` (${item.detail})`,
			});
		}
	}

	private renderTimelineCard(
		containerEl: HTMLElement,
		goal: GoalOverviewItem,
		config: QuestlineConfig,
	): void {
		const wrap = containerEl.createDiv({
			cls: 'questline-dashboard-timeline-card-wrap',
		});
		const card = this.noteLink(
			wrap,
			goal.path,
			`Open goal ${goal.name}`,
			'questline-dashboard-timeline-card',
		);
		const date = dueDateParts(goal);
		const dateBox = card.createDiv({
			cls: 'questline-dashboard-timeline-date',
		});
		dateBox.createSpan({
			cls: 'questline-dashboard-timeline-date-month',
			text: date.month,
		});
		dateBox.createSpan({
			cls: 'questline-dashboard-timeline-date-day',
			text: date.day,
		});
		dateBox.createSpan({
			cls: 'questline-dashboard-timeline-date-relative',
			text: date.relative,
		});
		this.linkDueElement(dateBox, goal);

		const body = card.createDiv({
			cls: 'questline-dashboard-timeline-card-body',
		});
		body.createSpan({
			cls: 'questline-dashboard-timeline-card-title',
			text: goal.name,
		});
		renderProgressRow(
			body,
			goal.counts.percent,
			`Goal progress: ${goal.name}`,
			config.progressBarStyle,
		);

		const meta = body.createDiv({
			cls: 'questline-dashboard-timeline-meta',
		});
		if (goal.category) {
			meta.createSpan({ text: goal.category });
		}
		meta.createSpan({
			text: `${goal.counts.completed} / ${goal.counts.total} tasks`,
		});
		meta.createSpan({
			text: countLabel(goal.projectCount, 'project', 'projects'),
		});
		if (goal.hours !== null && goal.hours > 0) {
			meta.createSpan({
				text: `${formatTrackedHours(goal.hours, config.trackedTimeFormat)} tracked`,
			});
		}

		const actions = wrap.createDiv({
			cls: 'questline-dashboard-timeline-card-actions',
		});
		renderGoalActions(actions, goal, this.goalActionContext(config));
	}

	private renderTimelineProjects(
		containerEl: HTMLElement,
		projects: readonly ProjectOverviewItem[],
		config: QuestlineConfig,
	): void {
		const section = containerEl.createEl('section', {
			cls: 'questline-dashboard-timeline-projects',
		});
		section.createEl('h3', {
			cls: 'questline-dashboard-timeline-projects-title',
			text: `Active projects (${projects.length})`,
		});

		if (projects.length === 0) {
			renderEmpty(section, 'No active projects.');

			return;
		}

		const strip = section.createDiv({
			cls: 'questline-dashboard-timeline-project-strip',
		});
		for (const project of projects) {
			const wrap = strip.createDiv({
				cls: 'questline-dashboard-project-chip-wrap',
			});
			const chip = this.noteLink(
				wrap,
				project.path,
				`Open project ${project.name}`,
				'questline-dashboard-project-chip ' +
					statusClass(project.status),
			);
			chip.createSpan({
				cls: 'questline-dashboard-project-chip-dot',
			});
			const body = chip.createDiv({
				cls: 'questline-dashboard-project-chip-body',
			});
			body.createSpan({
				cls: 'questline-dashboard-project-chip-name',
				text: project.name,
			});

			const meta = [
				project.status ?? 'No status',
				`${project.counts.percent}%`,
				`${project.counts.completed}/${project.counts.total} tasks`,
			];
			if (project.hours !== null) {
				meta.push(
					formatTrackedHours(
						project.hours,
						config.trackedTimeFormat,
					),
				);
			}
			body.createSpan({
				cls: 'questline-dashboard-project-chip-meta',
				text: meta.join(' · '),
			});
			renderProjectActions(
				wrap,
				project,
				this.projectActionContext(config),
				true,
			);
		}
	}
	private renderHeaderBar(containerEl: HTMLElement): void {
		const header = containerEl.createDiv({
			cls: 'questline-dashboard-header-bar',
		});
		header.createEl('h2', {
			cls: 'questline-dashboard-title',
			text: 'Dashboard',
		});

		const actions = header.createDiv({
			cls: 'questline-dashboard-actions',
		});
		this.addActionButton(
			actions,
			'New goal',
			null,
			() => {
				openGoalModal(this.plugin);
			},
			true,
		);
		this.addActionButton(actions, 'New project', null, () => {
			openProjectModal(this.plugin);
		});
	}

	private renderHeader(
		containerEl: HTMLElement,
		data: DashboardData,
	): void {
		const hero = containerEl.createDiv({
			cls: 'questline-dashboard-hero',
		});
		const main = hero.createDiv({
			cls: 'questline-dashboard-hero-main',
		});
		const mark = main.createDiv({
			cls: 'questline-dashboard-hero-mark',
		});
		setIcon(mark, 'layout-dashboard');

		const text = main.createDiv({
			cls: 'questline-dashboard-hero-text',
		});
		text.createEl('h2', {
			cls: 'questline-dashboard-title',
			text: 'Dashboard',
		});
		text.createEl('p', {
			cls: 'questline-dashboard-hero-summary',
			text: summarise(data),
		});

		const actions = hero.createDiv({
			cls: 'questline-dashboard-actions',
		});
		this.addActionButton(
			actions,
			'New goal',
			'target',
			() => {
				openGoalModal(this.plugin);
			},
			true,
		);
		this.addActionButton(actions, 'New project', 'folder-plus', () => {
			openProjectModal(this.plugin);
		});
	}

	private addActionButton(
		containerEl: HTMLElement,
		label: string,
		icon: string | null,
		run: () => void,
		primary = false,
	): void {
		const button = containerEl.createEl('button', {
			cls: `questline-dashboard-action${primary ? ' mod-cta' : ''}`,
			attr: { type: 'button' },
		});
		if (icon) {
			const iconEl = button.createSpan({
				cls: 'questline-dashboard-action-icon',
			});
			setIcon(iconEl, icon);
		}
		button.createSpan({ text: label });
		button.addEventListener('click', run);
	}

	private renderStatisticsLine(
		containerEl: HTMLElement,
		stats: readonly OverviewStat[],
	): void {
		containerEl.createDiv({
			cls: 'questline-dashboard-stats-line',
			text: stats
				.map((stat) => `${stat.label}: ${stat.value}`)
				.join(' · '),
		});
	}

	private renderCompactSection(
		containerEl: HTMLElement,
		title: string,
		count: number,
	): HTMLElement {
		const section = containerEl.createEl('section', {
			cls: 'questline-dashboard-compact-section',
		});
		section.createEl('h3', {
			cls: 'questline-dashboard-compact-section-title',
			text: `${title} (${count})`,
		});

		return section;
	}

	private renderCompactAttention(
		containerEl: HTMLElement,
		items: readonly AttentionItem[],
	): void {
		if (items.length === 0) return;

		const section = this.renderCompactSection(
			containerEl,
			'Needs attention',
			items.length,
		);
		const list = section.createEl('ul', {
			cls: 'questline-dashboard-compact-list',
		});

		for (const item of items) {
			const entry = list.createEl('li', {
				cls: 'questline-dashboard-compact-item',
			});
			const row = this.noteLink(
				entry,
				item.path,
				`Open ${item.name}`,
				'questline-dashboard-compact-row',
			);
			const header = row.createDiv({
				cls: 'questline-dashboard-compact-row-header',
			});
			header.createSpan({
				cls: 'questline-dashboard-compact-title',
				text: item.name,
			});
			header.createSpan({
				cls: 'questline-dashboard-compact-meta',
				text: item.detail,
			});
		}
	}

	private renderGoalTable(
		containerEl: HTMLElement,
		goals: readonly GoalOverviewItem[],
		noGoals: boolean,
		config: QuestlineConfig,
	): void {
		const section = this.renderCompactSection(
			containerEl,
			'Goals',
			goals.length,
		);

		if (goals.length === 0) {
			renderEmpty(
				section,
				noGoals ? 'No goals yet.' : 'No active goals.',
			);

			return;
		}

		const wrap = section.createDiv({
			cls: 'questline-dashboard-table-wrap',
		});
		const table = wrap.createEl('table', {
			cls: 'questline-dashboard-table',
		});
		const headers = [
			'Goal',
			'Category',
			'Progress',
			'Tasks',
			'Projects',
			'Due',
			'Actions',
		];
		const head = table.createEl('thead').createEl('tr');
		for (const label of headers) head.createEl('th', { text: label });

		const body = table.createEl('tbody');

		for (const goal of goals) {
			const row = body.createEl('tr');
			const name = row.createEl('td');
			this.noteTextLink(
				name,
				goal.path,
				goal.name,
				`Open goal ${goal.name}`,
				'questline-dashboard-table-link',
			);
			row.createEl('td', { text: goal.category ?? '-' });

			const progress = row.createEl('td', {
				cls: 'questline-dashboard-table-progress',
			});
			renderProgressRow(
				progress,
				goal.counts.percent,
				`Goal progress: ${goal.name}`,
				config.progressBarStyle,
			);

			row.createEl('td', {
				cls: 'questline-dashboard-table-number',
				text: `${goal.counts.completed} / ${goal.counts.total}`,
			});
			row.createEl('td', {
				cls: 'questline-dashboard-table-number',
				text: String(goal.projectCount),
			});

			const due = row.createEl('td');
			const badge = dueBadge(goal);
			if (badge) {
				const dueBadgeEl = due.createSpan({
					cls:
						'questline-dashboard-due ' +
						`questline-dashboard-due--${badge.urgency}`,
					text: badge.text,
				});
				this.linkDueElement(dueBadgeEl, goal);
			} else {
				due.createSpan({
					cls: 'questline-dashboard-table-number',
					text: '-',
				});
			}

			const actions = row.createEl('td', {
				cls: 'questline-dashboard-table-actions',
			});
			renderGoalActions(
				actions,
				goal,
				this.goalActionContext(config),
			);
		}
	}

	private renderProjectTable(
		containerEl: HTMLElement,
		projects: readonly ProjectOverviewItem[],
		config: QuestlineConfig,
	): void {
		const section = this.renderCompactSection(
			containerEl,
			'Active projects',
			projects.length,
		);

		if (projects.length === 0) {
			renderEmpty(section, 'No active projects.');

			return;
		}

		const wrap = section.createDiv({
			cls: 'questline-dashboard-table-wrap',
		});
		const table = wrap.createEl('table', {
			cls: 'questline-dashboard-table',
		});
		const headers = ['Project', 'Goals', 'Status', 'Progress', 'Tasks'];
		if (config.useTimekeep) headers.push('Hours');
		headers.push('Actions');

		const head = table.createEl('thead').createEl('tr');
		for (const label of headers) head.createEl('th', { text: label });

		const body = table.createEl('tbody');

		for (const project of projects) {
			const row = body.createEl('tr');
			const name = row.createEl('td');
			this.noteTextLink(
				name,
				project.path,
				project.name,
				`Open project ${project.name}`,
				'questline-dashboard-table-link',
			);
			const goalCell = row.createEl('td');
			this.renderGoalLinks(
				goalCell,
				project.goals,
				'questline-dashboard-table-link',
			);
			row.createEl('td', { text: project.status ?? 'No status' });

			const progress = row.createEl('td', {
				cls: 'questline-dashboard-table-progress',
			});
			renderProgressRow(
				progress,
				project.counts.percent,
				`Project progress: ${project.name}`,
				config.progressBarStyle,
			);

			row.createEl('td', {
				cls: 'questline-dashboard-table-number',
				text: `${project.counts.completed} / ${project.counts.total}`,
			});

			if (config.useTimekeep) {
				row.createEl('td', {
					cls: 'questline-dashboard-table-number',
					text:
						project.hours !== null
							? formatTrackedHours(
									project.hours,
									config.trackedTimeFormat,
								)
							: '-',
				});
			}

			const actions = row.createEl('td', {
				cls: 'questline-dashboard-table-actions',
			});
			renderProjectActions(
				actions,
				project,
				this.projectActionContext(config),
			);
		}
	}

	private renderAttention(
		containerEl: HTMLElement,
		items: readonly AttentionItem[],
	): void {
		if (items.length === 0) return;

		const urgent = items.some((item) => item.kind === 'overdue-goal');
		const panel = containerEl.createDiv({
			cls:
				'questline-dashboard-attention' +
				(urgent ? ' questline-dashboard-attention--urgent' : ''),
		});
		const header = panel.createDiv({
			cls: 'questline-dashboard-attention-header',
		});
		const icon = header.createSpan({
			cls: 'questline-dashboard-attention-icon',
		});
		setIcon(icon, 'alert-triangle');
		header.createSpan({
			cls: 'questline-dashboard-attention-title',
			text: 'Needs attention',
		});
		header.createSpan({
			cls: 'questline-dashboard-count',
			text: String(items.length),
		});

		const list = panel.createEl('ul', {
			cls: 'questline-dashboard-list',
		});

		for (const item of items) {
			const entry = list.createEl('li', {
				cls: 'questline-dashboard-item',
			});
			const row = this.noteLink(
				entry,
				item.path,
				`Open ${item.name}`,
				'questline-dashboard-row questline-dashboard-attention-row',
			);
			const rowHeader = row.createDiv({
				cls: 'questline-dashboard-row-header',
			});
			rowHeader.createSpan({
				cls: 'questline-dashboard-row-title',
				text: item.name,
			});
			rowHeader.createSpan({
				cls:
					'questline-dashboard-badge ' +
					(item.kind === 'overdue-goal'
						? 'questline-dashboard-badge--urgent'
						: 'questline-dashboard-badge--warning'),
				text: item.detail,
			});
		}
	}

	private renderGoals(
		containerEl: HTMLElement,
		goals: readonly GoalOverviewItem[],
		config: QuestlineConfig,
	): void {
		const visible = activeGoals(goals);
		const section = this.renderSection(
			containerEl,
			'Goals',
			visible.length,
		);

		if (visible.length === 0) {
			renderEmpty(
				section,
				goals.length === 0 ? 'No goals yet.' : 'No active goals.',
			);

			return;
		}

		this.renderGoalCategoryGroups(section, visible, config);
	}

	private renderGoalCategoryGroups(
		containerEl: HTMLElement,
		goals: readonly GoalOverviewItem[],
		config: QuestlineConfig,
	): void {
		for (const group of groupGoalsByCategory(goals)) {
			const category = categoryClass(group.category);
			const heading = containerEl.createDiv({
				cls: `questline-dashboard-category ${category}`,
			});
			heading.createSpan({
				cls: 'questline-dashboard-category-dot',
			});
			heading.createEl('h4', {
				cls: 'questline-dashboard-category-title',
				text: group.category ?? 'No category',
			});
			heading.createSpan({
				cls: 'questline-dashboard-count',
				text: String(group.goals.length),
			});

			const grid = containerEl.createDiv({
				cls: 'questline-dashboard-cards',
			});
			for (const goal of group.goals) {
				this.renderGoalCard(grid, goal, config);
			}
		}
	}

	private renderGoalCard(
		containerEl: HTMLElement,
		goal: GoalOverviewItem,
		config: QuestlineConfig,
		showCategory = false,
	): void {
		const card = containerEl.createDiv({
			cls: 'questline-dashboard-card',
		});
		card.addEventListener('click', (event) => {
			revealOrOpen(this.plugin.app, goal.path, event);
		});

		const header = card.createDiv({
			cls: 'questline-dashboard-card-header',
		});
		const titleLink = this.noteTextLink(
			header,
			goal.path,
			goal.name,
			`Open goal ${goal.name}`,
			'questline-dashboard-card-title',
		);
		titleLink.addEventListener('click', (event) => {
			event.stopPropagation();
		});
		if (goal.archived) {
			header.createSpan({
				cls: 'questline-goals-archived-badge',
				text: 'Archived',
			});
		}
		const actions = header.createDiv({
			cls: 'questline-card-actions',
		});
		const badge = dueBadge(goal);
		if (badge) {
			const due = actions.createSpan({
				cls:
					'questline-dashboard-due ' +
					`questline-dashboard-due--${badge.urgency}`,
				text: badge.text,
			});
			this.linkDueElement(due, goal);
		}
		renderGoalActions(actions, goal, this.goalActionContext(config));

		renderProgressRow(
			card,
			goal.counts.percent,
			`Goal progress: ${goal.name}`,
			config.progressBarStyle,
		);

		const meta = card.createDiv({ cls: 'questline-dashboard-meta' });
		if (showCategory) {
			addMetaItem(meta, 'tag', goal.category ?? 'No category');
		}
		addMetaItem(
			meta,
			'list-checks',
			`${goal.counts.completed} / ${goal.counts.total} tasks`,
		);
		addMetaItem(
			meta,
			'folder',
			countLabel(goal.projectCount, 'project', 'projects'),
		);
		if (goal.hours !== null && goal.hours > 0) {
			addMetaItem(
				meta,
				'clock',
				`${formatTrackedHours(goal.hours, config.trackedTimeFormat)} tracked`,
			);
		}
	}

	private renderProjects(
		containerEl: HTMLElement,
		projects: readonly ProjectOverviewItem[],
		config: QuestlineConfig,
	): void {
		const section = this.renderSection(
			containerEl,
			'Active projects',
			projects.length,
		);

		if (projects.length === 0) {
			renderEmpty(section, 'No active projects.');

			return;
		}

		const grid = section.createDiv({
			cls: 'questline-dashboard-projects',
		});
		for (const project of projects) {
			this.renderProjectCard(grid, project, config);
		}
	}

	private renderParkedSection(
		containerEl: HTMLElement,
		projects: readonly ProjectOverviewItem[],
		config: QuestlineConfig,
	): void {
		if (projects.length === 0) return;

		const section = this.renderSection(
			containerEl,
			'Parked',
			projects.length,
		);
		section.addClass('questline-dashboard-parked');
		const list = section.createDiv({
			cls: 'questline-dashboard-parked-list',
		});

		for (const project of projects) {
			this.renderParkedCard(list, project, config);
		}
	}

	private renderParkedCard(
		containerEl: HTMLElement,
		project: ProjectOverviewItem,
		config: QuestlineConfig,
	): void {
		const parked = project.parked;
		if (!parked) return;

		const card = containerEl.createDiv({
			cls:
				'questline-parked-card ' +
				statusClass(project.status) +
				(parked.stale ? ' is-stale' : ''),
		});
		const main = card.createDiv({ cls: 'questline-parked-main' });
		main.createSpan({
			cls: `questline-dashboard-status ${statusClass(project.status)}`,
			text: parked.label,
		});
		const name = this.noteLink(
			main,
			project.path,
			`Open project ${project.name}`,
			'questline-parked-name',
		);
		name.setText(project.name);
		main.createSpan({
			cls: 'questline-parked-age',
			text: parkedAgeText(parked),
		});
		if (parked.stale) {
			main.createSpan({
				cls: 'questline-parked-stale',
				text: 'Stale',
			});
		}

		if (parked.reason) {
			card.createDiv({
				cls: 'questline-parked-reason',
				text: parked.reason,
			});
		}

		const actions = card.createDiv({ cls: 'questline-parked-actions' });
		if (parked.kind === 'on_hold') {
			const resume = actions.createEl('button', {
				cls: 'questline-parked-resume',
				text: 'Resume',
				attr: { type: 'button' },
			});
			resume.addEventListener('click', (event) => {
				event.preventDefault();
				event.stopPropagation();
				void setProjectStatus(
					this.plugin,
					project.path,
					project.name,
					project.status,
					config.startedStatus,
				);
			});
		}
		renderProjectActions(
			actions,
			project,
			this.projectActionContext(config),
		);
	}

	private renderProjectsBoard(
		containerEl: HTMLElement,
		projects: readonly ProjectOverviewItem[],
		config: QuestlineConfig,
	): void {
		const sorted = sortGoalProjects(
			projects,
			'name',
			'asc',
			config.projectStatuses,
		);
		const columns = boardColumns(
			sorted,
			config.projectStatuses,
			(project) => project.status,
			'No status',
		);

		renderBoard(containerEl, columns, {
			laneClass: (column) => statusClass(column.value),
			emptyText: 'No projects',
			direction: config.boardDirection,
			isLaneCollapsed: (column) =>
				this.collapsedProjectLanes.has(column.value ?? ''),
			onToggleLane: (column, collapsed) => {
				const key = column.value ?? '';
				if (collapsed) this.collapsedProjectLanes.add(key);
				else this.collapsedProjectLanes.delete(key);
			},
			toolbarEl: this.projectBoardToolbar ?? undefined,
			renderCard: (cards, project) => {
				this.renderProjectCard(
					cards,
					project,
					config,
					true,
					true,
					true,
				);
			},
		});

		this.bindBoardDrop(containerEl, 'project');
		this.setupBoardKeyboard(containerEl);
	}

	private renderProjectCard(
		containerEl: HTMLElement,
		project: ProjectOverviewItem,
		config: QuestlineConfig,
		interactive = true,
		fullMeta = false,
		draggable = false,
	): void {
		const card = containerEl.createDiv({
			cls:
				'questline-dashboard-card questline-dashboard-project-card ' +
				statusClass(project.status) +
				(interactive ? '' : ' is-static') +
				(draggable ? ' questline-board-card' : ''),
		});
		if (draggable) {
			card.setAttr('tabindex', '-1');
			card.setAttr('role', 'button');
			card.setAttr(
				'aria-label',
				`Project ${project.name}. Enter opens the note, Space opens Move to.`,
			);
			card.setAttr('data-board-path', project.path);
		}
		if (interactive) {
			card.addEventListener('click', (event) => {
				if (draggable && !this.canOpenBoardCard()) return;

				revealOrOpen(this.plugin.app, project.path, event);
			});
		}

		const header = card.createDiv({
			cls: 'questline-dashboard-card-header',
		});
		const title = header.createEl('a', {
			cls: 'internal-link questline-dashboard-card-title',
			text: project.name,
			attr: { href: project.path },
		});
		title.addEventListener('click', (event) => {
			if (draggable && !this.canOpenBoardCard()) {
				event.preventDefault();
				event.stopPropagation();

				return;
			}

			event.stopPropagation();
			revealOrOpen(this.plugin.app, project.path, event);
		});
		header.createSpan({
			cls: 'questline-dashboard-status',
			text: project.status ?? 'No status',
		});
		const actions = header.createDiv({
			cls: 'questline-card-actions',
		});
		renderProjectActions(
			actions,
			project,
			this.projectActionContext(config),
			false,
			false,
			true,
		);
		if (draggable) {
			this.createBoardMoveButton(actions, {
				kind: 'project',
				path: project.path,
				lane: project.status,
				name: project.name,
			});
		}

		if (project.subtitle) {
			card.createDiv({
				cls: 'questline-dashboard-subtitle',
				text: project.subtitle,
			});
		}

		renderProgressRow(
			card,
			project.counts.percent,
			`Project progress: ${project.name}`,
			config.progressBarStyle,
		);

		const meta = card.createDiv({ cls: 'questline-dashboard-meta' });
		if (project.goals.length === 0) {
			addMetaItem(meta, 'unlink', 'No goal');
		} else {
			for (const goal of project.goals) {
				const item = meta.createSpan({
					cls: 'questline-dashboard-meta-item',
				});
				const icon = item.createSpan({
					cls: 'questline-dashboard-meta-icon',
				});
				setIcon(icon, 'target');
				const goalLink = this.noteTextLink(
					item,
					goal.path,
					`Goal: ${goal.name}`,
					`Open goal ${goal.name}`,
					'questline-dashboard-goal-link',
					() => !draggable || this.canOpenBoardCard(),
				);
				goalLink.addEventListener('click', (event) => {
					event.stopPropagation();
				});
			}
		}
		addMetaItem(
			meta,
			'list-checks',
			`${project.counts.completed} / ${project.counts.total} tasks`,
		);
		if (project.authors.length > 0 || fullMeta) {
			const item = meta.createSpan({
				cls: 'questline-dashboard-meta-item',
			});
			const icon = item.createSpan({
				cls: 'questline-dashboard-meta-icon',
			});
			setIcon(icon, 'user');
			renderAuthors(
				item,
				project.authors,
				config,
				this.plugin.app,
				project.path,
			);
		}
		if (project.hours !== null && (project.hours > 0 || fullMeta)) {
			addMetaItem(
				meta,
				'clock',
				`${formatTrackedHours(project.hours, config.trackedTimeFormat)} tracked`,
			);
		}
		if (project.work) {
			const period = workPeriodText(project.work);
			if (period) addMetaItem(meta, 'calendar-clock', period);
		}
		if (project.completed && fullMeta) {
			addMetaItem(
				meta,
				'check-circle',
				`Completed ${lifecycleDateText(project.completed)}`,
			);
		}

		if (draggable) {
			this.enableBoardDrag(
				card,
				'project',
				project.path,
				project.status,
				project.name,
			);
		}
	}

	private editGoalAt(path: string): void {
		const goal = this.plugin.getIndex().goalByPath.get(path);
		if (!goal) {
			new Notice('This goal is no longer in the index.');

			return;
		}

		openGoalEditor(this.plugin, goal);
	}

	private editProjectAt(path: string): void {
		const project = this.plugin.getIndex().projectByPath.get(path);
		if (!project) {
			new Notice('This project is no longer in the index.');

			return;
		}

		openProjectEditor(this.plugin, project);
	}

	private createEditButton(
		containerEl: HTMLElement,
		label: string,
		onClick: () => void,
	): void {
		const button = containerEl.createEl('button', {
			cls: 'questline-edit-action',
			attr: {
				type: 'button',
				'aria-label': label,
				title: 'Edit',
			},
		});
		setIcon(button, 'pencil');
		button.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			onClick();
		});
	}

	private createBoardMoveButton(
		containerEl: HTMLElement,
		ref: BoardCardState,
	): void {
		const button = containerEl.createEl('button', {
			cls: 'questline-board-move',
			attr: {
				type: 'button',
				'aria-label': `Move ${ref.name} to another lane`,
				'aria-haspopup': 'menu',
				'aria-expanded': 'false',
				title: 'Move to…',
			},
		});
		setIcon(button, 'move');
		button.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.toggleBoardMoveMenu(button, ref);
		});
	}

	private toggleBoardMoveMenu(
		trigger: HTMLElement,
		ref: BoardCardState,
	): void {
		if (this.boardMenu?.trigger === trigger) {
			this.closeBoardMoveMenu(false);

			return;
		}

		this.closeBoardMoveMenu(false);
		const board = trigger.closest('.questline-board');
		if (!board) return;

		const lanes = Array.from(
			board.querySelectorAll<HTMLElement>('.questline-board-lane'),
		).map((lane) => ({
			value:
				lane.dataset.laneNone === 'true'
					? null
					: lane.dataset.lane || null,
			label:
				lane
					.querySelector<HTMLElement>(
						'.questline-board-lane-title',
					)
					?.textContent?.trim() ?? '',
		}));
		const options = boardMoveOptions(lanes, ref.lane);

		const menu = activeDocument.body.createDiv({
			cls: 'questline-board-move-menu',
			attr: { role: 'menu', tabindex: '-1' },
		});
		const items: HTMLButtonElement[] = [];

		for (const option of options) {
			const item = menu.createEl('button', {
				cls: 'questline-board-move-item',
				text: option.label,
				attr: {
					type: 'button',
					role: 'menuitem',
				},
			});
			item.addEventListener('click', () => {
				this.closeBoardMoveMenu(true);
				void this.moveBoardItem(ref.kind, ref, option.value);
			});
			items.push(item);
		}

		if (items.length === 0) {
			menu.createDiv({
				cls: 'questline-board-move-empty',
				text: 'No other lanes',
			});
		}

		const triggerRect = trigger.getBoundingClientRect();
		menu.setCssProps({
			'--questline-menu-left': `${triggerRect.left}px`,
			'--questline-menu-top': `${triggerRect.bottom + 4}px`,
		});
		const menuRect = menu.getBoundingClientRect();
		const left = Math.max(
			8,
			Math.min(triggerRect.left, window.innerWidth - menuRect.width - 8),
		);
		let top = triggerRect.bottom + 4;
		if (top + menuRect.height > window.innerHeight - 8) {
			top = Math.max(8, triggerRect.top - menuRect.height - 4);
		}
		menu.setCssProps({
			'--questline-menu-left': `${left}px`,
			'--questline-menu-top': `${top}px`,
		});

		const onPointerDown = (event: PointerEvent): void => {
			const target = event.target;
			if (
				target instanceof Node &&
				(menu.contains(target) || trigger.contains(target))
			) {
				return;
			}

			this.closeBoardMoveMenu(false);
		};
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === 'Escape') {
				event.preventDefault();
				this.closeBoardMoveMenu(true);

				return;
			}

			if (
				!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(
					event.key,
				) ||
				items.length === 0
			) {
				return;
			}

			event.preventDefault();
			const index = items.indexOf(
				activeDocument.activeElement as HTMLButtonElement,
			);
			let next = 0;
			if (event.key === 'ArrowDown') {
				next = index < 0 ? 0 : (index + 1) % items.length;
			} else if (event.key === 'ArrowUp') {
				next = index <= 0 ? items.length - 1 : index - 1;
			} else if (event.key === 'End') {
				next = items.length - 1;
			}

			items[next]?.focus();
		};
		const onFocusOut = (event: FocusEvent): void => {
			const next = event.relatedTarget;
			if (
				next instanceof Node &&
				(menu.contains(next) || trigger.contains(next))
			) {
				return;
			}

			this.closeBoardMoveMenu(false);
		};
		const onDismiss = (): void => {
			this.closeBoardMoveMenu(false);
		};

		activeDocument.addEventListener('pointerdown', onPointerDown, true);
		window.addEventListener('scroll', onDismiss, true);
		window.addEventListener('resize', onDismiss);
		menu.addEventListener('keydown', onKeyDown);
		menu.addEventListener('focusout', onFocusOut);

		this.boardMenu = {
			menu,
			trigger,
			cleanup: () => {
				activeDocument.removeEventListener(
					'pointerdown',
					onPointerDown,
					true,
				);
				window.removeEventListener('scroll', onDismiss, true);
				window.removeEventListener('resize', onDismiss);
				menu.removeEventListener('keydown', onKeyDown);
				menu.removeEventListener('focusout', onFocusOut);
			},
		};
		trigger.setAttr('aria-expanded', 'true');
		(items[0] ?? menu).focus();
	}

	private closeBoardMoveMenu(refocus: boolean): void {
		const state = this.boardMenu;
		if (!state) return;

		this.boardMenu = null;
		state.cleanup();
		state.menu.remove();
		state.trigger.setAttr('aria-expanded', 'false');
		if (refocus) {
			const card = state.trigger.closest<HTMLElement>(
				'.questline-board-card',
			);
			(card ?? state.trigger).focus();
		}
	}

	private setupBoardKeyboard(containerEl: HTMLElement): void {
		const cards = Array.from(
			containerEl.querySelectorAll<HTMLElement>(
				'.questline-board-card',
			),
		);
		if (cards.length === 0) return;

		cards.forEach((card, index) => {
			card.setAttr('tabindex', index === 0 ? '0' : '-1');
			card
				.querySelectorAll<HTMLElement>('a, button')
				.forEach((element) => element.setAttr('tabindex', '-1'));
			card.addEventListener('focus', () => {
				for (const other of cards) {
					other.setAttr(
						'tabindex',
						other === card ? '0' : '-1',
					);
				}
			});
			card.addEventListener('keydown', (event) => {
				this.handleBoardCardKey(event, card, containerEl);
			});
		});
	}

	private handleBoardCardKey(
		event: KeyboardEvent,
		card: HTMLElement,
		containerEl: HTMLElement,
	): void {
		if (event.target !== card) return;

		if (event.key === 'Tab') {
			const cards = Array.from(
				containerEl.querySelectorAll<HTMLElement>(
					'.questline-board-card',
				),
			);
			if (cards.length > 0) {
				event.preventDefault();
				const index = Math.max(0, cards.indexOf(card));
				const step = event.shiftKey ? -1 : 1;
				const next = (index + step + cards.length) % cards.length;
				cards[next]?.focus();
			}

			return;
		}

		if (event.key === 'Escape') {
			event.preventDefault();
			this.leaveBoardFocus();

			return;
		}

		if (event.key === 'Enter') {
			event.preventDefault();
			if (!this.canOpenBoardCard()) return;

			const path = card.dataset.boardPath;
			if (path) revealOrOpen(this.plugin.app, path, event);

			return;
		}

		if (event.key === ' ' || event.key === 'Spacebar') {
			event.preventDefault();
			card.querySelector<HTMLElement>('.questline-board-move')?.click();

			return;
		}

		if (
			!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(
				event.key,
			)
		) {
			return;
		}

		event.preventDefault();
		this.moveBoardFocus(card, containerEl, event.key);
	}

	private leaveBoardFocus(): void {
		const board = this.contentEl.querySelector<HTMLElement>(
			'.questline-board',
		);
		if (!board) return;

		const focusables = Array.from(
			this.contentEl.querySelectorAll<HTMLElement>(
				'button, input, select, textarea, [tabindex="0"], a[href]',
			),
		).filter(
			(element) =>
				!board.contains(element) &&
				!element.hasAttribute('disabled') &&
				element.tabIndex >= 0,
		);
		const last = focusables[focusables.length - 1];
		last?.focus();
	}

	private moveBoardFocus(		card: HTMLElement,
		containerEl: HTMLElement,
		key: string,
	): void {
		const lane = card.closest<HTMLElement>('.questline-board-lane');
		if (!lane) return;

		const lanes = Array.from(
			containerEl.querySelectorAll<HTMLElement>(
				'.questline-board-lane',
			),
		);
		const cardsIn = (element: HTMLElement): HTMLElement[] =>
			Array.from(
				element.querySelectorAll<HTMLElement>(
					'.questline-board-card',
				),
			);
		const laneIndex = lanes.indexOf(lane);

		if (key === 'ArrowLeft' || key === 'ArrowRight') {
			const index = cardsIn(lane).indexOf(card);
			const step = key === 'ArrowRight' ? 1 : -1;

			for (let i = laneIndex + step; i >= 0 && i < lanes.length; i += step) {
				const adjacent = lanes[i];
				if (!adjacent) continue;

				const candidates = cardsIn(adjacent);
				if (candidates.length === 0) continue;

				const target =
					candidates[
						Math.min(Math.max(index, 0), candidates.length - 1)
					];
				target?.focus();

				return;
			}

			return;
		}

		const cards = cardsIn(lane);
		const index = cards.indexOf(card);
		if (key === 'ArrowUp') {
			cards[Math.max(0, index - 1)]?.focus();
		} else if (key === 'ArrowDown') {
			cards[Math.min(cards.length - 1, index + 1)]?.focus();
		} else if (key === 'Home') {
			cards[0]?.focus();
		} else if (key === 'End') {
			cards[cards.length - 1]?.focus();
		}
	}

	private enableBoardDrag(
		card: HTMLElement,
		kind: BoardKind,
		path: string,
		lane: string | null,
		name: string,
	): void {
		card.setAttr('draggable', 'true');
		card.addEventListener('dragstart', (event) => {
			this.boardDrag = { kind, path, lane, name };
			this.boardDragEndedAt = Date.now();
			card.addClass('is-dragging');
			if (event.dataTransfer) {
				event.dataTransfer.effectAllowed = 'move';
				event.dataTransfer.setData('text/plain', path);
			}
		});
		card.addEventListener('dragend', () => {
			card.removeClass('is-dragging');
			this.boardDrag = null;
			this.boardDragEndedAt = Date.now();
			this.clearBoardDropTargets();
		});
	}

	private canOpenBoardCard(): boolean {
		return Date.now() - this.boardDragEndedAt >= 250;
	}

	private bindBoardDrop(
		containerEl: HTMLElement,
		kind: BoardKind,
	): void {
		containerEl
			.querySelectorAll<HTMLElement>('.questline-board-lane')
			.forEach((lane) => {
				lane.addEventListener('dragover', (event) => {
					const drag = this.boardDrag;
					if (!drag || drag.kind !== kind) return;

					event.preventDefault();
					if (event.dataTransfer) {
						event.dataTransfer.dropEffect = 'move';
					}
					lane.addClass('is-drop-target');
				});
				lane.addEventListener('dragleave', (event) => {
					const related = event.relatedTarget;
					if (related instanceof Node && lane.contains(related)) return;

					lane.removeClass('is-drop-target');
				});
				lane.addEventListener('drop', (event) => {
					const drag = this.boardDrag;
					if (!drag || drag.kind !== kind) return;

					event.preventDefault();
					this.clearBoardDropTargets();
					this.boardDragEndedAt = Date.now();
					const target =
						lane.dataset.laneNone === 'true'
							? null
							: lane.dataset.lane || null;
					this.boardDrag = null;
					void this.moveBoardItem(kind, drag, target);
				});
			});
	}

	private clearBoardDropTargets(): void {
		this.contentEl
			.querySelectorAll<HTMLElement>(
				'.questline-board-lane.is-drop-target',
			)
			.forEach((lane) => lane.removeClass('is-drop-target'));
	}

	private async moveBoardItem(
		kind: BoardKind,
		drag: BoardCardState,
		target: string | null,
	): Promise<void> {
		if (this.boardWritePending) return;

		const patch = boardMovePatch(kind, drag.lane, target);
		if (!patch) return;

		const file = this.plugin.app.vault.getAbstractFileByPath(drag.path);
		if (!(file instanceof TFile)) {
			new Notice(`Could not find the ${kind} note.`);

			return;
		}

		const nextStatus = kind === 'project' ? (patch.set.status ?? '') : '';
		const config = this.plugin.getConfig();
		const now = new Date();

		this.boardWritePending = true;
		try {
			let reason: string | null = null;
			let dates: LifecycleDateOverrides = {};
			if (kind === 'project') {
				const decision = await decideParkedReason(
					this.plugin.app,
					drag.name,
					config,
					drag.lane,
					nextStatus,
				);
				if (!decision.proceed) return;

				reason = decision.reason;
				const started =
					this.plugin
						.getIndex()
						.projectByPath.get(drag.path)?.fields.started ?? null;
				const completed = await decideCompletedDates(
					this.plugin.app,
					drag.name,
					config,
					drag.lane,
					nextStatus,
					started,
					now,
					drag.path,
				);
				if (completed === null) return;

				dates = completed;
			}

			await this.plugin.app.fileManager.processFrontMatter(
				file,
				(frontmatter: Record<string, unknown>) => {
					applyBoardMove(frontmatter, patch);
					if (kind === 'project') {
						applyLifecycleDates(
							frontmatter,
							drag.lane,
							nextStatus,
							config,
							now,
							this.journal,
							reason,
							dates,
						);
					}
				},
			);

			if (kind === 'project') {
				await ensureWorkStart(
					this.plugin.app,
					file,
					drag.lane,
					nextStatus,
					config,
					this.journal,
					now,
				);
			}

			if (kind === 'project' && dates.work) {
				try {
					await writeProjectWork(
						this.plugin.app,
						drag.path,
						config,
						dates.work,
						this.journal,
					);
				} catch {
					new Notice(
						'Moved the project, but could not write its work period.',
					);
				}
			}

			if (kind === 'project') {
				try {
					await logStatusChange(
						this.plugin.app,
						drag.path,
						drag.lane,
						nextStatus,
						reason,
						config,
						now,
						this.journal,
					);
				} catch {
					new Notice(
						'Moved the project, but could not write its status history.',
					);
				}
			}
		} catch {
			new Notice(`Could not move the ${kind}.`);
		} finally {
			this.boardWritePending = false;
		}
	}

	private renderSection(
		containerEl: HTMLElement,
		title: string,
		count: number,
	): HTMLElement {
		const section = containerEl.createEl('section', {
			cls: 'questline-dashboard-section',
		});
		const header = section.createDiv({
			cls: 'questline-dashboard-section-header',
		});
		header.createEl('h3', {
			cls: 'questline-dashboard-section-title',
			text: title,
		});
		header.createSpan({
			cls: 'questline-dashboard-count',
			text: String(count),
		});

		return section;
	}

	private noteLink(
		containerEl: HTMLElement,
		path: string,
		label: string,
		cls: string,
		guard?: () => boolean,
	): HTMLElement {
		const link = containerEl.createEl('a', {
			cls: `internal-link ${cls}`,
			attr: { href: path, 'aria-label': label },
		});
		link.addEventListener('click', (event) => {
			if (guard && !guard()) {
				event.preventDefault();

				return;
			}

			revealOrOpen(this.plugin.app, path, event);
		});

		return link;
	}

	private noteTextLink(
		containerEl: HTMLElement,
		path: string,
		text: string,
		label: string,
		cls: string,
		guard?: () => boolean,
	): HTMLElement {
		const link = this.noteLink(containerEl, path, label, cls, guard);
		link.setText(text);

		return link;
	}

	private renderGoalLinks(
		containerEl: HTMLElement,
		goals: readonly ProjectGoalLink[],
		cls: string,
	): void {
		if (goals.length === 0) {
			containerEl.createSpan({
				cls: 'questline-projects-none',
				text: '-',
			});

			return;
		}

		goals.forEach((goal, index) => {
			if (index > 0) containerEl.createSpan({ text: ', ' });

			this.noteTextLink(
				containerEl,
				goal.path,
				goal.name,
				`Open goal ${goal.name}`,
				cls,
			);
		});
	}
}

export function registerDashboardView(plugin: QuestlinePlugin): void {
	plugin.registerView(
		DASHBOARD_VIEW_TYPE,
		(leaf) => new QuestlineDashboardView(leaf, plugin),
	);
	plugin.addRibbonIcon('target', 'Open dashboard', () => {
		void openDashboard(plugin);
	});
	plugin.addCommand({
		id: 'open-dashboard',
		name: 'Open dashboard',
		callback: () => {
			void openDashboard(plugin);
		},
	});
	plugin.addCommand({
		id: 'open-logs',
		name: 'Open logs',
		callback: () => {
			void openDashboard(plugin, 'logs');
		},
	});
	plugin.addCommand({
		id: 'search-log-projects',
		name: 'Search log projects',
		checkCallback: (checking) => {
			const view =
				plugin.app.workspace.getActiveViewOfType(
					QuestlineDashboardView,
				);
			if (!view?.isLogsTab()) return false;

			if (!checking) view.openProjectSearch();

			return true;
		},
	});
	plugin.addCommand({
		id: 'focus-board',
		name: 'Focus board',
		checkCallback: (checking) => {
			const view =
				plugin.app.workspace.getActiveViewOfType(
					QuestlineDashboardView,
				);
			if (!view?.hasBoard()) return false;

			if (!checking) view.focusBoard();

			return true;
		},
	});
}

/** Focus the open dashboard, or open it in a new main-workspace tab. */
export async function openDashboard(
	plugin: QuestlinePlugin,
	tab: DashboardTab = 'dashboard',
): Promise<void> {
	const { workspace } = plugin.app;
	const show = (leaf: WorkspaceLeaf): void => {
		const view = leaf.view;
		if (view instanceof QuestlineDashboardView) view.showTab(tab);
	};
	const [existing] = workspace.getLeavesOfType(DASHBOARD_VIEW_TYPE);

	if (existing) {
		await workspace.revealLeaf(existing);
		show(existing);

		return;
	}

	const leaf = workspace.getLeaf('tab');
	await leaf.setViewState({ type: DASHBOARD_VIEW_TYPE, active: true });
	show(leaf);
}
