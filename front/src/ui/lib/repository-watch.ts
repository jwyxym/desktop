import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type Event, type UnlistenFn } from "@tauri-apps/api/event";

type Change = "files" | "refs";

// Keep a single pending refresh while a snapshot is loading or a dialog is
// reviewing a particular checkout. Ref changes take priority over file edits.
export const useRepositoryWatch = (path : string, missing : boolean, paused : boolean,
	refresh : (refs : boolean) => void) : string => {
	const [pending, setPending] = useState<Change | null>(null);
	const [error, setError] = useState<string>("");
	useEffect(() : (() => void) | undefined => {
		setError("");
		setPending(null);
		if (missing) return;
		const id : string = crypto.randomUUID();
		let active : boolean = true;
		let unlisten : UnlistenFn | undefined;
		const queue = (refs : boolean) : void => {
			if (active) setPending((old : Change | null) : Change => refs || old === "refs" ? "refs" : "files");
		};
		const start = async () : Promise<void> => {
			try {
				const stop : UnlistenFn = await listen<[string, boolean]>("repository-changed",
					({ payload } : Event<[string, boolean]>) : void => {
						if (payload[0] === id) queue(payload[1]);
					});
				if (!active) { stop(); return; }
				unlisten = stop;
				await invoke("watch_repository", { id, path });
				// Cover edits between the initial snapshot and watcher registration.
				queue(false);
			} catch (reason : unknown) {
				if (active) setError("Automatic refresh unavailable. " + String(reason));
			}
		};
		void start();
		return () : void => {
			active = false;
			if (unlisten) {
				unlisten();
				void invoke("unwatch_repository", { id }).catch(console.error);
			}
		};
	}, [path, missing]);

	useEffect(() : (() => void) | undefined => {
		if (!pending || paused || missing) return;
		const selector : string = "dialog[open]:not(#merge-conflicts)";
		const dialog : HTMLDialogElement | null = document.querySelector(selector);
		if (dialog) {
			const observer : MutationObserver = new MutationObserver(() : void => {
				if (!document.querySelector(selector)) {
					observer.disconnect();
					setPending(null);
					refresh(pending === "refs");
				}
			});
			observer.observe(document.body, { childList : true, subtree : true, attributes : true, attributeFilter : ["open"] });
			return () : void => observer.disconnect();
		}
		setPending(null);
		refresh(pending === "refs");
	}, [pending, paused, missing, refresh]);
	return error;
};
