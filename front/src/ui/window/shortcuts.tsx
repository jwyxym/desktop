import React, { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, type Window as AppWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";

type Binding = readonly [string, string, string];
const bindings : readonly Binding[] = [
	["Ctrl+N", "init", "Create a repository"],
	["Ctrl+O", "add", "Add a local repository"],
	["Ctrl+Shift+O", "clone", "Clone a repository"],
	["Ctrl+,", "settings", "Settings"],
	["Ctrl+1", "changes", "Changes"],
	["Ctrl+2", "history", "History"],
	["Ctrl+Tab", "toggle", "Switch between Changes and History"],
	["Ctrl+Shift+Tab", "toggle", "Switch tabs in reverse"],
	["Ctrl+T", "repo", "Repository list"],
	["Ctrl+B", "branch", "Branches list"],
	["Ctrl+Alt+W", "worktrees", "Worktrees list"],
	["Ctrl+G", "summary", "Focus the commit summary"],
	["Ctrl+Enter", "commit", "Commit selected files in Changes"],
	["Ctrl+H", "stash-diff", "Toggle stashed changes"],
	["Ctrl+L", "filter", "Toggle the changed files filter"],
	["Ctrl+F", "find", "Find in the displayed diff"],
	["Ctrl+8", "narrow", "Narrow the sidebar"],
	["Ctrl+9", "widen", "Widen the sidebar"],
	["Ctrl+0", "reset", "Reset zoom"],
	["Ctrl+=", "zoom-in", "Zoom in"],
	["Ctrl+-", "zoom-out", "Zoom out"],
	["F11", "fullscreen", "Toggle full screen"],
	["Ctrl+P", "push", "Push or publish"],
	["Ctrl+Shift+P", "pull", "Pull (fast-forward only)"],
	["Ctrl+Shift+T", "fetch", "Fetch"],
	["Ctrl+Backspace", "remove", "Remove repository from Desktop"],
	["Ctrl+Shift+G", "github", "View repository on GitHub"],
	["Ctrl+`", "shell", "Open a command prompt"],
	["Ctrl+Shift+F", "explorer", "Show in Explorer"],
	["Ctrl+Shift+A", "editor", "Open in external editor"],
	["Ctrl+Shift+Alt+A", "choose-editor", "Choose an editor and open"],
	["Ctrl+Shift+J", "copilot", "Open in GitHub Copilot"],
	["Ctrl+I", "issue", "Create an issue on GitHub"],
	["Ctrl+Shift+W", "worktree", "Create a worktree"],
	["Ctrl+Shift+N", "new-branch", "New branch"],
	["Ctrl+Shift+R", "rename", "Rename current branch"],
	["Ctrl+Shift+D", "delete", "Switch away and review deletion of current branch"],
	["Ctrl+Shift+Backspace", "discard", "Discard all changes"],
	["Ctrl+Shift+S", "stash", "Stash all changes"],
	["Ctrl+Shift+U", "update", "Update from default branch"],
	["Ctrl+Shift+B", "compare", "Compare branches"],
	["Ctrl+Shift+M", "merge", "Merge into current branch"],
	["Ctrl+Shift+H", "squash", "Squash and merge"],
	["Ctrl+Shift+E", "rebase", "Rebase current branch"],
	["Ctrl+Shift+C", "compare-web", "Compare on GitHub"],
	["Ctrl+Alt+B", "branch-web", "View branch on GitHub"],
	["Ctrl+Alt+P", "preview", "Preview pull request"],
	["Ctrl+R", "pr", "Create a pull request"],
	["Ctrl+Alt+R", "reload", "Reload window (development)"],
	["Ctrl+Shift+I", "devtools", "Toggle developer tools (development)"],
];

const menus : Record<string, string> = { f : "File", v : "View", r : "Repository", b : "Branch", h : "Help" };
let zoom : number = 1;
const shortcut = (event : KeyboardEvent) : string | undefined => {
	if (event.metaKey || event.getModifierState("AltGraph")) return;
	const key : string = event.key === "+" ? "=" : event.key;
	const combo : string = (event.ctrlKey ? "Ctrl+" : "") + (event.shiftKey && key !== "=" ? "Shift+" : "") +
		(event.altKey ? "Alt+" : "") + (key.length === 1 ? key.toUpperCase() : key);
	return bindings.find(([keys] : Binding) : boolean => keys === combo)?.[1];
};

export const useShortcuts = (run : (action : string) => void, fail : (error : unknown) => void) : void => {
	useEffect(() : (() => void) => {
		const keyDown = (event : KeyboardEvent) : void => {
			if (event.defaultPrevented || event.isComposing || !document.hasFocus()) return;
			const modal : boolean = !!document.querySelector("dialog[open]");
			if (!modal && event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey && menus[event.key.toLowerCase()]) {
				event.preventDefault();
				if (!event.repeat) Array.from(document.querySelectorAll<HTMLButtonElement>("#desktop-app-title-bar > button"))
					.find((button : HTMLButtonElement) : boolean => button.textContent === menus[event.key.toLowerCase()])?.click();
				return;
			}
			const action : string | undefined = shortcut(event);
			if (!action || event.target instanceof Element && event.target.closest("input, textarea, [contenteditable=true]") &&
				(action === "remove" || action === "discard")) return;
			if (modal || document.querySelector(".action-menu")) {
				if (action === "stash-diff") document.querySelector<HTMLFormElement>("#stash-diff form")?.reset();
				return;
			}
			event.preventDefault();
			if (event.repeat) return;
			if (action === "fullscreen") {
				const win : AppWindow = getCurrentWindow();
				void win.isFullscreen().then((value : boolean) : Promise<void> => win.setFullscreen(!value)).catch(fail);
			} else if (action === "zoom-in" || action === "zoom-out" || action === "reset") {
				zoom = action === "reset" ? 1 : Math.min(2, Math.max(0.5, zoom + (action === "zoom-in" ? 0.1 : -0.1)));
				void getCurrentWebview().setZoom(zoom).catch(fail);
			} else if (action === "reload") {
				if (import.meta.env.DEV) window.location.reload();
			} else if (action === "devtools") {
				if (import.meta.env.DEV) void invoke("toggle_devtools").catch(fail);
			} else run(action);
		};
		window.addEventListener("keydown", keyDown);
		return () : void => window.removeEventListener("keydown", keyDown);
	}, [run, fail]);
};

export const ShortcutHelp = ({ close } : { close : () => void }) : React.JSX.Element =>
	<DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="shortcut-help" title="Keyboard shortcuts" onDismissed={close}>
			<DialogContent>
				{bindings.map(([keys, action, text] : Binding) : React.JSX.Element =>
					<div key={keys} data-command={action}><span>{text}</span><kbd>{keys}</kbd></div>)}
				<div><span>Dismiss dialog</span><kbd>Esc / Ctrl+W</kbd></div>
				<div><span>File / View / Repository / Branch / Help</span><kbd>Alt+F / V / R / B / H</kbd></div>
				<div><span>Context menu</span><kbd>Shift+F10</kbd></div>
				<div><span>Find next / previous line</span><kbd>Enter / Shift+Enter</kbd></div>
				<div><span>Undo / Redo in text fields</span><kbd>Ctrl+Z / Y</kbd></div>
				<div><span>Select all / Cut / Copy / Paste</span><kbd>Ctrl+A / X / C / V</kbd></div>
				<div><span>Close window</span><kbd>Alt+F4</kbd></div>
			</DialogContent>
		</Dialog>
	</DialogStackContext.Provider>;
