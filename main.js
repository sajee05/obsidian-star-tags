const { Plugin, ItemView, PluginSettingTab, Setting, AbstractInputSuggest } = require("obsidian");

const VIEW_TYPE = "star-tags-view";

const DEFAULT_SETTINGS = {
	trackedTags: ["todo"]
};

class StarView extends ItemView {
	constructor(leaf, plugin) {
		super(leaf);
		this.plugin = plugin;
		this.results = new Map(); // Stores file.path -> { file, hits }
		this.debounceTimer = null;
	}

	getViewType() { return VIEW_TYPE; }
	getDisplayText() { return "Star Tags"; }
	getIcon() { return "star"; }

	async onOpen() {
		this.containerEl.children[1].empty();
		this.rootEl = this.containerEl.children[1].createDiv({ cls: "star-tags-container" });
		
		this.rootEl.style.padding = "10px";
		this.rootEl.style.overflowY = "auto";
		this.rootEl.style.height = "100%";

		const loadingEl = this.rootEl.createDiv({ text: "Scanning vault...", cls: "star-tags-empty" });
		loadingEl.style.color = "var(--text-muted)";
		loadingEl.style.textAlign = "center";
		loadingEl.style.marginTop = "20px";

		await this.scanVault();
	}

	onClose() {
		if (this.debounceTimer) clearTimeout(this.debounceTimer);
		return Promise.resolve();
	}

	requestRender() {
		if (this.debounceTimer) clearTimeout(this.debounceTimer);
		this.debounceTimer = setTimeout(() => {
			this.debounceTimer = null;
			this.renderResults();
		}, 300);
	}

	async scanVault() {
		this.results.clear();
		const files = this.app.vault.getMarkdownFiles();
		
		for (const file of files) {
			await this.updateFile(file);
		}
		this.renderResults();
	}

	async updateFile(file) {
		const hits = await this.getFileHits(file);
		if (hits.length > 0) {
			this.results.set(file.path, { file, hits });
		} else {
			this.results.delete(file.path);
		}
	}

	async getFileHits(file) {
		const cache = this.app.metadataCache.getFileCache(file);
		if (!cache || !cache.tags) return [];

		const trackedTagsLower = this.plugin.settings.trackedTags.map(t => "#" + t.toLowerCase());
		
		const fileTags = cache.tags.filter(t => trackedTagsLower.includes(t.tag.toLowerCase()));
		if (fileTags.length === 0) return [];

		const content = await this.app.vault.cachedRead(file);
		const lines = content.split("\n");
		const hits = [];

		for (const t of fileTags) {
			const lineNum = t.position.start.line;
			const line = lines[lineNum];
			if (line === undefined) continue;

			// Extract text following the tag for context
			const context = line
				.substring(t.position.end.col)
				.replace(/^[\s:—–-]+/, "")
				.trim();

			hits.push({
				tag: t.tag.substring(1), 
				line: lineNum,
				context: context || line.trim()
			});
		}

		return hits;
	}

	renderResults() {
		if (!this.rootEl) return;
		this.rootEl.empty();

		if (this.results.size === 0) {
			const emptyState = this.rootEl.createDiv({ cls: "star-tags-empty", text: "No tracked tags found in vault." });
			emptyState.style.color = "var(--text-muted)";
			emptyState.style.textAlign = "center";
			emptyState.style.marginTop = "20px";
			return;
		}

		// Sort files alphabetically by path
		const paths = Array.from(this.results.keys()).sort();

		for (const path of paths) {
			const { file, hits } = this.results.get(path);

			const fileHeader = this.rootEl.createDiv({ cls: "star-tags-filename", text: file.name });
			fileHeader.style.fontWeight = "bold";
			fileHeader.style.marginTop = "14px";
			fileHeader.style.marginBottom = "6px";
			fileHeader.style.color = "var(--text-normal)";
			fileHeader.style.cursor = "pointer";
			fileHeader.addEventListener("click", () => this.jumpToLine(file, 0));

			for (const hit of hits) {
				const row = this.rootEl.createDiv({ cls: "star-tags-row" });
				row.style.display = "flex";
				row.style.gap = "8px";
				row.style.alignItems = "flex-start";
				row.style.cursor = "pointer";
				row.style.marginBottom = "6px";
				row.style.paddingLeft = "10px";
				row.style.fontSize = "0.9em";
				row.style.lineHeight = "1.4";

				// Add visual-only Checkbox for '#todo' in the sidebar
				if (hit.tag.toLowerCase() === "todo") {
					const cb = row.createEl("input", { type: "checkbox" });
					cb.style.marginTop = "2px";
					cb.style.cursor = "pointer";
					cb.style.flexShrink = "0";

					// Prevent the click from triggering the file jump
					cb.addEventListener("click", (e) => e.stopPropagation());
				}

				const tagSpan = row.createSpan({ text: hit.tag.toUpperCase() });
				tagSpan.style.color = "var(--text-accent)";
				tagSpan.style.fontWeight = "600";
				tagSpan.style.flexShrink = "0";

				const lineSpan = row.createSpan({ text: ":" + (hit.line + 1) });
				lineSpan.style.color = "var(--text-muted)";
				lineSpan.style.flexShrink = "0";

				const contextSpan = row.createSpan({ text: hit.context });
				contextSpan.style.color = "var(--text-normal)";
				contextSpan.style.wordBreak = "break-word";

				// Trigger native line jump and flash animation
				row.addEventListener("click", () => this.jumpToLine(file, hit.line));
			}
		}
	}

	async jumpToLine(file, line) {
		let leaf = this.app.workspace.getMostRecentLeaf();
		
		// Determine best leaf to open into
		if (leaf && leaf.getViewState().type === VIEW_TYPE) {
			const mdLeaves = this.app.workspace.getLeavesOfType("markdown");
			leaf = mdLeaves.length > 0 ? mdLeaves[0] : this.app.workspace.getLeaf(true);
		}
		if (!leaf) leaf = this.app.workspace.getLeaf(true);
		
		// Use Obsidian native transient state to flash/highlight block matching line
		await leaf.openFile(file, { eState: { line } });
	}
}

class TagSuggest extends AbstractInputSuggest {
	constructor(app, inputEl, plugin, settingTab) {
		super(app, inputEl);
		this.plugin = plugin;
		this.settingTab = settingTab;
	}

	getSuggestions(query) {
		const tags = Object.keys(this.app.metadataCache.getTags());
		const lowerQuery = query.toLowerCase().replace(/^#/, "");
		const currentTracked = this.plugin.settings.trackedTags.map(t => t.toLowerCase());

		const suggestions = tags
			.map(t => t.replace(/^#/, ""))
			.filter(t => !currentTracked.includes(t.toLowerCase()))
			.filter(t => t.toLowerCase().includes(lowerQuery));

		if (lowerQuery && !suggestions.some(t => t.toLowerCase() === lowerQuery)) {
			suggestions.unshift(lowerQuery);
		}

		return Array.from(new Set(suggestions)).slice(0, 10);
	}

	renderSuggestion(value, el) {
		el.setText("#" + value);
	}

	selectSuggestion(value) {
		this.plugin.settings.trackedTags.push(value);
		this.plugin.saveSettings();
		this.settingTab.display();
		this.plugin.getView()?.scanVault();
		this.close();
	}
}

class StarTagsSettingTab extends PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl("h2", { text: "Star Tags Settings" });

		new Setting(containerEl)
			.setName("Currently tracked tags")
			.setDesc("Click the × to stop tracking a tag.");

		const tagsContainer = containerEl.createDiv();
		tagsContainer.style.display = "flex";
		tagsContainer.style.flexWrap = "wrap";
		tagsContainer.style.gap = "8px";
		tagsContainer.style.marginBottom = "24px";
		tagsContainer.style.padding = "0 18px";

		for (const tag of this.plugin.settings.trackedTags) {
			const pill = tagsContainer.createDiv();
			pill.style.display = "flex";
			pill.style.alignItems = "center";
			pill.style.padding = "4px 10px";
			pill.style.background = "var(--interactive-normal)";
			pill.style.border = "1px solid var(--background-modifier-border)";
			pill.style.borderRadius = "14px";
			pill.style.fontSize = "0.9em";

			pill.createSpan({ text: "#" + tag });

			const removeBtn = pill.createSpan({ text: "×" });
			removeBtn.style.marginLeft = "6px";
			removeBtn.style.cursor = "pointer";
			removeBtn.style.color = "var(--text-muted)";
			removeBtn.style.fontWeight = "bold";
			
			removeBtn.addEventListener("click", async () => {
				this.plugin.settings.trackedTags = this.plugin.settings.trackedTags.filter(t => t !== tag);
				await this.plugin.saveSettings();
				this.display();
				this.plugin.getView()?.scanVault();
			});
			
			removeBtn.addEventListener("mouseenter", () => removeBtn.style.color = "var(--text-error)");
			removeBtn.addEventListener("mouseleave", () => removeBtn.style.color = "var(--text-muted)");
		}

		if (this.plugin.settings.trackedTags.length === 0) {
			const emptySpan = tagsContainer.createSpan({ text: "No tags currently tracked." });
			emptySpan.style.color = "var(--text-muted)";
			emptySpan.style.fontStyle = "italic";
		}

		new Setting(containerEl)
			.setName("Add tracked tag")
			.setDesc("Type to search existing tags in your vault.")
			.addText(text => {
				text.setPlaceholder("e.g. bug");
				new TagSuggest(this.app, text.inputEl, this.plugin, this);
			});
	}
}

class StarTagsPlugin extends Plugin {
	async onload() {
		await this.loadSettings();

		this.registerView(VIEW_TYPE, (leaf) => new StarView(leaf, this));
		this.addSettingTab(new StarTagsSettingTab(this.app, this));

		this.addRibbonIcon("star", "Star Tags", () => this.toggleView());

		this.addCommand({
			id: "toggle-star-tags",
			name: "Toggle Star Tags panel",
			callback: () => this.toggleView(),
		});

		this.registerEvent(
			this.app.metadataCache.on("changed", async (file) => {
				const view = this.getView();
				if (view) {
					await view.updateFile(file);
					view.requestRender();
				}
			})
		);

		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				const view = this.getView();
				if (view && view.results.has(oldPath)) {
					const data = view.results.get(oldPath);
					view.results.delete(oldPath);
					view.results.set(file.path, data);
					view.requestRender();
				}
			})
		);

		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				const view = this.getView();
				if (view && view.results.has(file.path)) {
					view.results.delete(file.path);
					view.requestRender();
				}
			})
		);
	}

	onunload() {
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	getView() {
		const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE);
		if (leaves.length > 0 && leaves[0].view instanceof StarView) {
			return leaves[0].view;
		}
		return null;
	}

	async toggleView() {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE);
		if (existing.length > 0) {
			existing.forEach((leaf) => leaf.detach());
			return;
		}
		const leaf = this.app.workspace.getRightLeaf(false);
		await leaf.setViewState({ type: VIEW_TYPE, active: true });
		this.app.workspace.revealLeaf(leaf);
	}
}

module.exports = StarTagsPlugin;