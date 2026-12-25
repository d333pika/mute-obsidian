"use strict";
const { Plugin, PluginSettingTab, Setting, Notice, setIcon } = require("obsidian");

const DEFAULT_SETTINGS = {
	isMuted: false,
	muteAudio: true,
	muteNotices: true,
	showUnmuteNotice: true,
	showStatusBar: true,
	muteIframesByUnload: true,
	mutedIframeHosts: ["tumblr.com", "pinterest.com"],
};

function hostMatches(urlStr, hosts) {
	if (!urlStr || !Array.isArray(hosts) || hosts.length === 0) return false;
	try {
		const { hostname } = new URL(urlStr);
		return hosts.some((h) => {
			const clean = String(h || "").trim().toLowerCase().replace(/^\.+/, "");
			if (!clean) return false;
			return hostname === clean || hostname.endsWith(`.${clean}`);
		});
	} catch {
		return false;
	}
}

class MutePlugin extends Plugin {
	async onload() {
		await this.loadSettings();
		this.mediaObserver = null;

		this.ribbonIconEl = this.addRibbonIcon(
			this.settings.isMuted ? "volume-x" : "volume-2",
			"Toggle Mute",
			() => this.toggleMute()
		);

		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.onClickEvent(() => this.toggleMute());

		this.addCommand({
			id: "toggle-mute",
			name: "Toggle Mute (Audio & Notifications)",
			callback: () => this.toggleMute(),
		});

		this.addSettingTab(new MuteSettingTab(this.app, this));

		this.mediaObserver = new MutationObserver(() => {
			if (this.settings.isMuted && this.settings.muteAudio) {
				this.applyMediaMute(true);
			}
		});
		this.mediaObserver.observe(document.body, {
			childList: true,
			subtree: true,
		});

		this.updateUIAndState();
	}

	onunload() {
		document.body.classList.remove("is-obsidian-muted");
		this.applyMediaMute(false);
		if (this.mediaObserver) {
			this.mediaObserver.disconnect();
			this.mediaObserver = null;
		}
	}

	async toggleMute() {
		this.settings.isMuted = !this.settings.isMuted;
		await this.saveSettings();
		this.updateUIAndState();

		if (!this.settings.isMuted && this.settings.showUnmuteNotice) {
			new Notice("Obsidian unmuted");
		}
	}

	updateUIAndState() {
		const muted = this.settings.isMuted;

		if (muted && this.settings.muteNotices) {
			document.body.classList.add("is-obsidian-muted");
		} else {
			document.body.classList.remove("is-obsidian-muted");
		}

		this.applyMediaMute(muted && this.settings.muteAudio);

		if (this.ribbonIconEl) {
			this.ribbonIconEl.empty();
			this.ribbonIconEl.setAttr("aria-label", muted ? "Unmute" : "Mute");
			setIcon(this.ribbonIconEl, muted ? "volume-x" : "volume-2");
		}

		if (this.statusBarEl) {
			const shouldShow = muted && this.settings.showStatusBar;
			this.statusBarEl.setText(shouldShow ? "Muted" : "");
			this.statusBarEl.toggleClass("mute-status-active", shouldShow);
			this.statusBarEl.style.display = shouldShow ? "" : "none";
		}
	}

	applyMediaMute(shouldMute) {
		const visitedDocs = new WeakSet();

		const muteInRoot = (root) => {
			if (!root || typeof root.querySelectorAll !== "function") return;
			if (visitedDocs.has(root)) return;
			visitedDocs.add(root);

			root.querySelectorAll("audio, video").forEach((el) => {
				if (typeof el.muted === "boolean") {
					el.muted = shouldMute;
				}
			});

			root.querySelectorAll("iframe").forEach((iframe) => {
				if (!iframe.dataset.muteLoadBound) {
					iframe.dataset.muteLoadBound = "1";
					iframe.addEventListener("load", () => {
						if (this.settings.isMuted && this.settings.muteAudio) {
							this.applyMediaMute(true);
						}
					});
				}

				let handledSameOrigin = false;
				try {
					const doc = iframe.contentDocument;
					if (doc) {
						muteInRoot(doc);
						handledSameOrigin = true;
					}
				} catch {
					// Cross-origin iframe: cannot access inner DOM
				}

				if (handledSameOrigin) return;

				const candidateSrc = iframe.dataset.savedSrc || iframe.src;
				const isTargetedHost = hostMatches(candidateSrc, this.settings.mutedIframeHosts);

				if (shouldMute && this.settings.muteIframesByUnload && isTargetedHost) {
					if (!iframe.dataset.savedSrc && iframe.src && iframe.src !== "about:blank") {
						iframe.dataset.savedSrc = iframe.src;
						iframe.src = "about:blank";
					}
				} else if (!shouldMute && iframe.dataset.savedSrc) {
					iframe.src = iframe.dataset.savedSrc;
					delete iframe.dataset.savedSrc;
				}
			});
		};

		muteInRoot(document);
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
		if (!Array.isArray(this.settings.mutedIframeHosts)) {
			this.settings.mutedIframeHosts = DEFAULT_SETTINGS.mutedIframeHosts.slice();
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

class MuteSettingTab extends PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("h2", { text: "Mute Settings" });

		new Setting(containerEl)
			.setName("Mute audio and video")
			.setDesc("Silence all embedded HTML5 audio and video elements when mute is active.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.muteAudio)
					.onChange(async (value) => {
						this.plugin.settings.muteAudio = value;
						await this.plugin.saveSettings();
						this.plugin.updateUIAndState();
					})
			);

		new Setting(containerEl)
			.setName("Unload targeted cross-origin iframes")
			.setDesc("Replace matching iframe embeds with about:blank while muted (reloads on unmute).")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.muteIframesByUnload)
					.onChange(async (value) => {
						this.plugin.settings.muteIframesByUnload = value;
						await this.plugin.saveSettings();
						this.plugin.updateUIAndState();
					})
			);

		new Setting(containerEl)
			.setName("Muted iframe domains")
			.setDesc("Comma-separated hostnames to unload while muted.")
			.addText((text) =>
				text
					.setPlaceholder("tumblr.com, pinterest.com")
					.setValue(this.plugin.settings.mutedIframeHosts.join(", "))
					.onChange(async (value) => {
						this.plugin.settings.mutedIframeHosts = value
							.split(",")
							.map((s) => s.trim().toLowerCase())
							.filter(Boolean);
						await this.plugin.saveSettings();
						this.plugin.updateUIAndState();
					})
			);

		new Setting(containerEl)
			.setName("Suppress notifications")
			.setDesc("Hide Obsidian Notice pop-ups (toasts) while mute is active.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.muteNotices)
					.onChange(async (value) => {
						this.plugin.settings.muteNotices = value;
						await this.plugin.saveSettings();
						this.plugin.updateUIAndState();
					})
			);

		new Setting(containerEl)
			.setName("Show unmute confirmation")
			.setDesc("Display a brief \"Obsidian unmuted\" notice when turning mute off.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showUnmuteNotice)
					.onChange(async (value) => {
						this.plugin.settings.showUnmuteNotice = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Show status bar indicator")
			.setDesc("Display a \"Muted\" badge in the bottom status bar when active.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showStatusBar)
					.onChange(async (value) => {
						this.plugin.settings.showStatusBar = value;
						await this.plugin.saveSettings();
						this.plugin.updateUIAndState();
					})
			);
	}
}

module.exports = MutePlugin;
