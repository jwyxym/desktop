import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { RepositoryActions } from "./no-repositories/no-repositories-view";
import { Toolbar } from "./toolbar/toolbar";
import { ToolbarButton, ToolbarButtonStyle } from "./toolbar/button";
import { TabBar } from "./tab-bar";
import { TextBox } from "./lib/text-box";
import { Button } from "./lib/button";
import { Dialog, DialogStackContext } from "./dialog/dialog";
import { DialogContent } from "./dialog/content";
import { DialogFooter } from "./dialog/footer";
import { OkCancelButtonGroup } from "./dialog/ok-cancel-button-group";
import { Octicon, repo, gitBranch, gitMerge, sync, arrowUp, triangleDown, triangleUp, diffAdded, diffModified, diffRemoved } from "./octicons";
import { githubError, reconnect, signInRequired } from "./window/github-session";
import { PushDialog, branchPending, pushSelection, type PushStatus } from "./push";
import { Branches } from "./branches/branches";
import { MergeBranch } from "./branches/merge-branch";
import { MergeConflicts, type MergeState } from "./branches/merge-conflicts";
import { NewBranch } from "./branches/new-branch";
import { OperationDialog } from "./branches/operation-dialog";
import { DeleteBranch } from "./branches/delete-branch";
import { StashAndSwitchBranch, type Destination, type Strategy } from "./branches/stash-and-switch-branch-dialog";
import { MissingRepository } from "./missing-repository";
import { Diff, DiffFind, type DiscardLine } from "./diff";
import { ImageDiff, isImage } from "./image-diff";
import { CommitDetails } from "./history/commit-details";
import { CommitList, type Commit, type HistoryMetadata } from "./history/commit-list";
import { UndoCommit, UndoDialog } from "./history/undo-commit";
import { DiscardDialog, type DiscardRequest } from "./changes/discard-changes";
import type { Confirmations } from "./window/settings";
import { RepositoriesList, openInEditor, repositoryMenu } from "./repositories-list/repositories-list";
import { copyAction, showMenu, type MenuAction } from "./lib/action-menu";
import { useRepositoryWatch } from "./lib/repository-watch";

interface Snapshot {
	merge : MergeState | null;
	stash : string | null;
	can_stash : boolean;
	metadata : HistoryMetadata;
	branch : string;
	head : string | null;
	files : Record<string, string>;
	history : Commit[];
	branches : string[];
	remotes : string[];
}
interface Props extends RepositoryActions {
	onWorktree : (path : string) => Promise<void>;
	confirmations : Confirmations;
	path : string;
	onLocate : (folder : string) => Promise<void>;
	onHome : () => void;
}

const basename = (path : string) : string => path.split(/[\\/]/).pop() || path;
const canCommit = (kind : string) : boolean => kind !== "mixed" && kind !== "conflict";

export const Repository = (props : Props) : React.JSX.Element => {
	const { path } = props;
	const [data, setData] = useState<Snapshot | null>(null);
	const [missing, setMissing] = useState<boolean>(false);
	const [tab, setTab] = useState<number>(0);
	const [menu, setMenu] = useState<"repo" | "branch" | null>(null);
	const [newBranch, setNewBranch] = useState<string | null>(null);
	const [operation, setOperation] = useState<{ action : string; original ?: string } | null>(null);
	const [showFilter, setShowFilter] = useState<boolean>(true);
	const [finding, setFinding] = useState<boolean>(false);
	const [focusTarget, setFocusTarget] = useState<string>("");
	React.useLayoutEffect(() : void => {
		if (!focusTarget) return;
		document.querySelector<HTMLInputElement>(focusTarget)?.focus();
		setFocusTarget("");
	}, [focusTarget]);
	const [width, setWidth] = useState<number | null>(null);
	const [pushing, setPushing] = useState<boolean>(false);
	const [fetching, setFetching] = useState<boolean>(false);
	const [mergeOpen, setMergeOpen] = useState<boolean | string>(false);
	const [hiddenMerge, setHiddenMerge] = useState<string | null>(null);
	const [mergeMessage, setMergeMessage] = useState<string>("");
	const closeMenu = () : void => setMenu(null);
	const [filter, setFilter] = useState<string>("");
	const [chosen, setChosen] = useState<string>("");
	const [excluded, setExcluded] = useState<Set<string>>(new Set());
	const [highlighted, setHighlighted] = useState<Set<string>>(new Set());
	const anchor : React.MutableRefObject<string> = React.useRef("");
	const [summary, setSummary] = useState<string>("");
	const [description, setDescription] = useState<string>("");
	const [diff, setDiff] = useState<string>("");
	const [error, setError] = useState<string>("");
	const [refreshError, setRefreshError] = useState<string>("");
	const [saving, setSaving] = useState<boolean>(false);
	const [switching, setSwitching] = useState<string | null>(null);
	const [destination, setDestination] = useState<Destination | null>(null);
	const [deletion, setDeletion] = useState<Destination | null>(null);
	const [restoring, setRestoring] = useState<boolean>(false);
	const [stashRequest, setStashRequest] = useState<Snapshot | null>(null);
	const [stashing, setStashing] = useState<boolean>(false);
	const [loading, setLoading] = useState<boolean>(true);
	const [request, setRequest] = useState<{ background : boolean; refs : boolean }>({ background : false, refs : true });
	const [refreshing, setRefreshing] = useState<boolean>(false);
	const [refsVersion, setRefsVersion] = useState<number>(0);
	useEffect(() : (() => void) => {
		const recheck = () : void => {
			setMergeMessage((message : string) : string => message === signInRequired ? "" : message);
			setRefsVersion((value : number) : number => value + 1);
		};
		window.addEventListener("github-auth-changed", recheck);
		return () : void => window.removeEventListener("github-auth-changed", recheck);
	}, []);
	const [push, setPush] = useState<PushStatus | null>(null);
	const [pushOpen, setPushOpen] = useState<PushStatus | null>(null);
	const [undo, setUndo] = useState<Commit | null>(null);
	const [discard, setDiscard] = useState<DiscardRequest | null>(null);
	const [discarding, setDiscarding] = useState<boolean>(false);
	const disabled : boolean = saving || loading || !!switching || discarding || restoring || stashing || fetching || pushing;
	const backgroundRefresh = React.useCallback((refs : boolean) : void => {
		setRefreshing(true);
		setRequest({ background : true, refs });
	}, []);
	const watchError : string = useRepositoryWatch(path, missing, disabled || refreshing, backgroundRefresh);
	const [checking, setChecking] = useState<boolean>(false);
	const [pushError, setPushError] = useState<string>("");
	useEffect(() : (() => void) => {
		let active : boolean = true;
		setPush(null);
		setPushError("");
		setChecking(false);
		if (data?.head && data.branches.includes(data.branch)) {
			setChecking(true);
			let verified : boolean = false;
			const matches = (result : PushStatus | null) : boolean => !!result && result.head === data.head && result.branch === data.branch;
			void invoke<PushStatus | null>("push_status", { path, cached : true }).then((result : PushStatus | null) : void => {
				if (active && !verified && matches(result)) setPush(result);
			}).catch(() : void => { /* The live check reports errors independently. */ });
			invoke<PushStatus | null>("push_status", { path, cached : false }).then((result : PushStatus | null) : void => {
				verified = true;
				if (active) setPush(matches(result) ? result : null);
			}).catch((reason : unknown) : void => { if (active) setPushError(githubError(reason)); })
				.finally(() : void => { if (active) setChecking(false); });
		}
		return () : void => { active = false; };
	}, [path, data?.branch, data?.head, refsVersion]);
	const refresh = React.useCallback(() : void => setRequest({ background : false, refs : true }), []);
	useEffect(() : (() => void) => {
		let active : boolean = true;
		if (!request.background) {
			setLoading(true);
			setError("");
		}
		invoke<Snapshot | null>("repository_workspace", { path }).then((result : Snapshot | null) : void => {
			if (active) {
				setMissing(result === null);
				setRefreshError("");
				setData(result);
				if (!result?.merge) setHiddenMerge(null);
				if (request.refs) setRefsVersion((value : number) : number => value + 1);
				if (result === null) { setMenu(null); setMergeOpen(false); }
			}
		}).catch((reason : unknown) : void => {
			if (active) {
				if (request.background) setRefreshError(String(reason));
				else { setMissing(false); setData(null); setError(String(reason)); }
			}
		}).finally(() : void => {
			if (active) { setLoading(false); setRefreshing(false); }
		});
		return () : void => { active = false; };
	}, [path, request]);
	useEffect(() : (() => void) => {
		const onKeyDown = (event : KeyboardEvent) : void => {
			if (event.key === "Escape") { setMenu(null); setFinding(false); }
		};
		window.addEventListener("keydown", onKeyDown);
		return () : void => window.removeEventListener("keydown", onKeyDown);
	}, []);

	const changes : boolean = tab === 0;
	const files : string[] = Object.keys(data?.files ?? {});
	const visible : string[] = React.useMemo(() : string[] => Object.keys(data?.files ?? {})
		.filter((name : string) : boolean => name.toLowerCase().includes(filter.toLowerCase())), [data, filter]);
	const eligible : string[] = files.filter((name : string) : boolean => canCommit(data!.files[name]));
	const selected : string[] = eligible.filter((name : string) : boolean => !excluded.has(name));
	const file : string | null = changes ? (visible.includes(chosen) ? chosen : visible[0] ?? null) : null;
	const commit : Commit | undefined = changes ? undefined : data?.history.find(([id] : Commit) : boolean => id === chosen) ?? data?.history[0];
	const revision : string | null = commit?.[0] ?? null;
	useEffect(() : void => setDiff(""), [path, file]);
	useEffect(() : (() => void) => {
		let active : boolean = true;
		if (file && !isImage(file)) {
			invoke<string>("repository_diff", { path, file }).then((result : string) : void => {
				if (active) setDiff(result || "No net difference from HEAD.");
			}).catch((reason : unknown) : void => { if (active) setDiff(String(reason)); });
		}
		return () : void => { active = false; };
	}, [path, file, data]);
	const performDiscard = React.useCallback(async (request : DiscardRequest) : Promise<void> => {
		if (disabled) return;
		const { branch, head, files, line, all } = request;
		setDiscarding(true);
		setMergeMessage("");
		try {
			await invoke("discard_changes", { path, branch, head, files, line : line ?? null });
			if (!line) {
				setHighlighted(new Set());
				anchor.current = "";
				setExcluded((previous : Set<string>) : Set<string> => {
					const next : Set<string> = new Set(previous);
					for (const name of Object.keys(files)) next.delete(name);
					return next;
				});
				if (all) setFilter("");
			}
		} catch (reason : unknown) {
			setMergeMessage(String(reason));
		} finally {
			setDiscard(null);
			setDiscarding(false);
			setLoading(true);
			setMenu(null);
			refresh();
			props.onRefresh();
		}
	}, [disabled, path, props.onRefresh, refresh]);
	const requestDiscard = React.useCallback((request : DiscardRequest) : void => {
		const scope : keyof Confirmations = request.line ? "line" : request.all || Object.keys(request.files).length > 1 ? "all" : "file";
		if (props.confirmations?.[scope] === false) void performDiscard(request);
		else setDiscard(request);
	}, [props.confirmations, performDiscard]);
	const discardLine : DiscardLine = React.useCallback((index : number) : void => {
		if (data && file) requestDiscard({ branch : data.branch, head : data.head, files : { [file] : data.files[file] }, line : [index, diff] });
	}, [data, file, diff, requestDiscard]);
	const batchDiscard = (names : string[]) : void => {
		if (!data || disabled || !names.length || names.some((name : string) : boolean => data.files[name] === "conflict")) return;
		requestDiscard({ branch : data.branch, head : data.head,
			files : Object.fromEntries(names.map((name : string) : [string, string] => [name, data.files[name]])) });
	};
	const checkedFiles : string[] = files.filter((name : string) : boolean => canCommit(data!.files[name]) && !excluded.has(name));
	const uncheckedFiles : string[] = files.filter((name : string) : boolean => !canCommit(data!.files[name]) || excluded.has(name));
	const discardMenu = () : MenuAction[] => [
		{ label : "Discard checked files… (" + checkedFiles.length + ")", disabled : disabled || !checkedFiles.length,
			run : () : void => batchDiscard(checkedFiles) },
		{ label : "Discard unchecked files… (" + uncheckedFiles.length + ")",
			disabled : disabled || !uncheckedFiles.length || uncheckedFiles.some((name : string) : boolean => data!.files[name] === "conflict"),
			run : () : void => batchDiscard(uncheckedFiles) },
		{ label : "Discard all changes…", separator : true,
			disabled : disabled || !files.length || Object.values(data?.files ?? {}).includes("conflict"),
			run : () : void => requestDiscard({ branch : data!.branch, head : data!.head, files : data!.files, all : true }) },
	];
	const marked : string[] = visible.filter((item : string) : boolean => highlighted.has(item));
	const rows : React.JSX.Element[] = visible.map((name : string) : React.JSX.Element => {
		const kind : string = data!.files[name];
		const added : boolean = kind === "added" || kind === "untracked";
		const targets : string[] = marked.includes(name) ? marked : [name];
		return <div key={name} className={highlighted.has(name) || (!highlighted.size && file === name) ? "current" : ""}
			onContextMenu={(event : React.MouseEvent) : void => {
				if (!marked.includes(name)) { setHighlighted(new Set([name])); anchor.current = name; setChosen(name); }
				showMenu(event, [
				{ label : targets.length > 1 ? "Discard selected files… (" + targets.length + ")" : "Discard changes…",
					disabled : disabled || targets.some((item : string) : boolean => data!.files[item] === "conflict"),
					run : () : void => batchDiscard(targets) },
				copyAction("Copy relative path", name),
				copyAction("Copy full path", path + "\\" + name.replaceAll("/", "\\")),
			]); }}>
			<input type="checkbox" aria-label={"Include " + name} disabled={saving || !canCommit(kind)}
				checked={canCommit(kind) && !excluded.has(name)} onChange={() : void => {
					const next : Set<string> = new Set(excluded);
					if (next.has(name)) next.delete(name); else next.add(name);
					setExcluded(next);
				}} />
			<button title={name + " (" + kind + ")"} aria-pressed={highlighted.has(name)}
				onClick={(event : React.MouseEvent) : void => {
					if (event.shiftKey) {
						const start : number = visible.indexOf(anchor.current || file || name);
						const end : number = visible.indexOf(name);
						const range : string[] = visible.slice(Math.min(Math.max(0, start), end), Math.max(start, end) + 1);
						setHighlighted(new Set(event.ctrlKey ? [...marked, ...range] : range));
					} else if (event.ctrlKey || event.metaKey) {
						const next : Set<string> = new Set(marked);
						if (next.has(name)) next.delete(name); else next.add(name);
						setHighlighted(next);
						anchor.current = name;
					} else { setHighlighted(new Set([name])); anchor.current = name; }
					setChosen(name);
				}}
				onDoubleClick={() : void => {
					void openInEditor(path, false, name).catch((reason : unknown) : void => setMergeMessage(String(reason)));
				}}>
				<span>{name}</span>
				<Octicon className={added ? "added" : kind} symbol={added ? diffAdded : kind === "deleted" ? diffRemoved : diffModified} />
			</button>
		</div>;
	});
	const stashAll = async (snapshot : Snapshot) : Promise<void> => {
		if (disabled || !snapshot.head) return;
		const { branch, head, files } = snapshot;
		setStashing(true);
		setMergeMessage("");
		try {
			await invoke("stash_all_changes", { path, branch, head, files });
			setTab(0);
			setChosen("");
			setFilter("");
		} catch (reason : unknown) {
			setMergeMessage(String(reason));
		} finally {
			setStashRequest(null);
			setStashing(false);
			setLoading(true);
			refresh();
		}
	};
	const restore = async () : Promise<void> => {
		if (disabled || !data?.stash || files.length) return;
		setRestoring(true);
		setMergeMessage("");
		try {
			await invoke("restore_stash", { path, branch : data.branch, head : data.head, id : data.stash });
		} catch (reason : unknown) {
			setMergeMessage(String(reason));
		} finally {
			setRestoring(false);
			refresh();
		}
	};
	const switchBranch = async ({ target, remote, pull } : Destination, strategy : Strategy | null = null) : Promise<void> => {
		if (disabled || !data || (!remote && !pull && target === data.branch)) return;
		if (files.length && !strategy) { setDestination({ target, remote, pull }); return; }
		setSwitching(target);
		setMergeMessage("");
		setError("");
		try {
			await invoke("switch_branch", { path, request : { target, remote, pull, strategy, branch : data.branch, head : data.head, files : data.files } });
			setChosen("");
			setFilter("");
			if (strategy !== "bring") setExcluded(new Set());
		} catch (reason : unknown) {
			setMergeMessage(String(reason));
		} finally {
			setDestination(null);
			setSwitching(null);
			setLoading(true);
			refresh();
		}
	};
	const submit = async () : Promise<void> => {
		if (!data || data.merge || disabled || !selected.length || !summary.trim()) return;
		setSaving(true);
		setMergeMessage("");
		setError("");
		try {
			await invoke("commit_files", { path, paths : selected, head : data.head, branch : data.branch,
				message : summary.trim() + "\n\n" + description.trim() });
			setSummary("");
			setDescription("");
			setExcluded(new Set());
			refresh();
		} catch (reason : unknown) {
			setError(String(reason));
		} finally {
			setSaving(false);
		}
	};
	const tagCount : number = push ? Object.keys(push.tags).length : 0;
	const behind : number = push?.upstream?.behind ?? 0;
	const ahead : number = push?.upstream?.ahead ?? 0;
	const diverged : boolean = behind > 0 && ahead > 0;
	const hasRemote : boolean = !!push || !!data?.remotes.length || !!props.targets.get(path);
	const canPush : boolean = !!push && (branchPending(push) || tagCount > 0);
	const details : string = push ? [
		push.ahead && !push.blocked ? push.ahead + (push.ahead === 1 ? " commit" : " commits") : "",
		tagCount ? tagCount + (tagCount === 1 ? " tag" : " tags") : "",
	].filter(Boolean).join(" · ") || push.target : "";
	const refreshAll = () : void => { closeMenu(); setMergeMessage(""); refresh(); props.onRefresh(); };
	const fetchRemote = async () : Promise<void> => {
		if (disabled) return;
		closeMenu();
		if (!data?.head || data.merge || !data.branches.includes(data.branch)) { refreshAll(); return; }
		setFetching(true);
		setError("");
		setMergeMessage("");
		try {
			await invoke("repository_operation", { path, request : {
				action : "fetch", branch : data.branch, head : data.head, value : "",
			} });
		} catch (reason : unknown) {
			setMergeMessage(githubError(reason));
		} finally {
			setFetching(false);
			refresh();
			props.onRefresh();
		}
	};
	const refreshRemote = () : void => {
		if (hasRemote) void fetchRemote();
		else refreshAll();
	};
	const finishPush = (message ?: string) : void => {
		setPushOpen(null);
		if (message) { setPush(null); setMergeMessage(message); setLoading(true); refresh(); props.onRefresh(); }
	};
	const requestPush = async (status : PushStatus) : Promise<void> => {
		if (disabled) return;
		closeMenu();
		if (pushError === signInRequired) { reconnect(); return; }
		const branch : boolean = branchPending(status);
		const tags : string[] = Object.keys(status.tags);
		const ask : boolean = branch ? (status.tip ? props.confirmations.push : props.confirmations.publish) : props.confirmations.pushTag;
		if (ask || tags.length + Number(branch) !== 1) {
			setPushOpen(status);
			return;
		}
		setPushing(true);
		setError("");
		setMergeMessage("Pushing to " + status.remote + "...");
		try {
			await pushSelection(path, status, branch, tags);
			const skipped : string = status.conflicts.length ? " Skipped conflicting tags: " + status.conflicts.join(", ") : "";
			finishPush("Pushed to " + status.remote + "." + skipped);
		} catch (reason : unknown) {
			setMergeMessage(String(reason));
			if (reason === signInRequired) reconnect();
			else refresh();
		} finally { setPushing(false); }
	};
	const undoable : Commit | undefined = !disabled && !checking && !data?.merge && data?.head &&
		data.metadata.undoable && data.branches.includes(data.branch) && (!push || push.unpublished.includes(data.head))
		? data.history.find(([id] : Commit) : boolean => id === data.head) : undefined;
	useEffect(() : (() => void) => {
		const execute = async (event : Event) : Promise<void> => {
			if (disabled) return;
			const command : string = (event as CustomEvent<string>).detail;
			if (command === "repo" || command === "branch") { setMenu(menu === command ? null : command); return; }
			closeMenu();
			if (command === "refresh") { refreshRemote(); return; }
			if (command === "remove") { props.onRemove(path); return; }
			if (!data) return;
			const { head, branch } = data;
			setError("");
			try {
				switch (command) {
					case "changes": case "history": case "toggle":
						setTab(command === "toggle" ? 1 - tab : Number(command === "history"));
						setChosen("");
						break;
					case "summary": case "filter": case "find": {
						if (command === "find") setFinding(true);
						else {
							setTab(0);
							if (command === "filter") {
								setShowFilter(!changes || !showFilter);
								if (changes && showFilter) { setFilter(""); return; }
							}
						}
						const selector : string = command === "find" ? ".diff-find input" : command === "summary" ? ".commit-box input" : ".filter-files input";
						setFocusTarget(selector);
						break;
					}
					case "narrow": case "widen": {
						const current : number = document.querySelector("main.repository-workspace aside")?.getBoundingClientRect().width ?? 280;
						setWidth(Math.max(220, Math.min(window.innerWidth * 0.6, current + (command === "widen" ? 30 : -30))));
						break;
					}
					case "commit": if (changes) await submit(); break;
					case "stash":
						if (data.can_stash && !data.merge) {
							if (props.confirmations.stash) setStashRequest(data);
							else await stashAll(data);
						}
						break;
					case "stash-diff": if (data.stash) setOperation({ action : command }); break;
					case "discard":
						if (files.length && !data.merge && !Object.values(data.files).includes("conflict")) {
							requestDiscard({ branch, head, files : data.files, all : true });
						}
						break;
					case "new-branch": if (!data.merge) setNewBranch(""); break;
					case "merge": if (head && !data.merge && data.branches.includes(branch)) setMergeOpen(true); break;
					case "editor": case "choose-editor": await openInEditor(path, command === "choose-editor"); break;
					case "explorer": await invoke("show_in_explorer", { path }); break;
					case "github": case "branch-web": case "compare-web": case "issue": case "shell": case "copilot":
						await invoke("open_repository_tool", { path, tool : command, branch });
						break;
					case "pr": await invoke("create_pull_request", { path, source : "origin", branch }); break;
					case "push":
						if (pushError === signInRequired) reconnect();
						else if (canPush && push) await requestPush(push);
						else setMergeMessage(pushError || (checking ? "Checking push status…" : "No pending push."));
						break;
					case "fetch": await fetchRemote(); break;
					case "worktrees": case "worktree": case "delete": case "compare": case "preview": case "rename":
					case "pull": case "rebase": case "squash": case "update":
						if (!data.merge) setOperation({ action : command, original : command === "rename" ? branch : undefined });
						break;
				}
			} catch (reason : unknown) { setMergeMessage(String(reason)); }
		};
		window.addEventListener("workspace-command", execute);
		return () : void => window.removeEventListener("workspace-command", execute);
	});
	return <main className="repository-workspace" style={width ? { "--sidebar" : "min(" + width + "px, 60vw)" } as React.CSSProperties : undefined}>
		<Toolbar id="desktop-app-toolbar">
			<ToolbarButton description="Current repository" title={basename(path)} tooltip={path} icon={repo} ariaExpanded={menu === "repo"}
				onContextMenu={(event : React.MouseEvent) : void => repositoryMenu(event, path, props, closeMenu)}
				disabled={saving || !!switching || discarding} onClick={() : void => setMenu(menu === "repo" ? null : "repo")}><Octicon symbol={menu === "repo" ? triangleUp : triangleDown} /></ToolbarButton>
			<ToolbarButton description={switching ? "Switching to…" : "Current branch"} title={switching ?? data?.branch ?? "—"} icon={gitBranch}
				disabled={disabled || !data}
				ariaExpanded={menu === "branch"} onClick={() : void => { setMenu(menu === "branch" ? null : "branch"); }}><Octicon symbol={menu === "branch" ? triangleUp : triangleDown} /></ToolbarButton>
			{fetching ? <ToolbarButton title="Fetching…" icon={sync} disabled description={push?.remote ?? "Remote changes"}
				style={ToolbarButtonStyle.Subtitle} /> : push && behind > 0 ? <>
				<ToolbarButton title={(diverged ? "Merge " : "Pull ") + push.remote}
					description={diverged ? behind + " behind · " + ahead + " ahead" : behind + (behind === 1 ? " commit" : " commits")}
					icon={diverged ? gitMerge : arrowUp} iconClassName={diverged ? undefined : "pull-arrow"}
					tooltip={pushError || (diverged ? "Branches have diverged. Choose a branch to merge." :
						"Pull " + push.remote + "/" + push.target + " into " + push.branch)}
					style={ToolbarButtonStyle.Subtitle} disabled={disabled || !!data?.merge}
					onClick={() : void => {
						closeMenu();
						if (pushError === signInRequired) reconnect();
						else if (diverged) setMergeOpen(push.remote + "/" + push.target);
						else setOperation({ action : "pull" });
					}} />
				<ToolbarButton className="refresh-push" ariaLabel="Refresh" tooltip="Fetch remote changes" icon={sync} disabled={disabled} onClick={refreshRemote} />
			</> : canPush && push && !push.blocked ? <>
				<ToolbarButton title={pushing ? "Pushing..." : push.tip === null ? "Publish branch" : "Push " + push.remote} description={details}
					icon={arrowUp} tooltip={pushError ? pushError + " Showing last fetched state." :
						checking ? "Showing last fetched state while checking the remote…" : "Push to " + push.remote + "/" + push.target} style={ToolbarButtonStyle.Subtitle}
					disabled={disabled} onClick={() : void => { void requestPush(push); }} />
				<ToolbarButton className="refresh-push" ariaLabel="Refresh" tooltip="Fetch remote changes" icon={sync} disabled={disabled} onClick={refreshRemote} />
			</> : <ToolbarButton title={loading ? "Refreshing…" : push ? "Fetch " + push.remote : "Refresh"} icon={sync}
				description={checking ? "Checking remote…" : pushError ? "Remote unavailable" : push?.blocked ? "Remote has changes" :
					push?.conflicts.length ? "Tag conflict" : push ? "Up to date" : "Local changes"}
				tooltip={pushError || push?.conflicts.join(", ")} style={ToolbarButtonStyle.Subtitle} disabled={disabled} onClick={refreshRemote} />}
		</Toolbar>
		{discard && <DiscardDialog busy={discarding} request={discard} onDismiss={() : void => setDiscard(null)}
			onSubmit={() : Promise<void> => performDiscard(discard)} />}
		{undo && data && <UndoDialog commit={undo} path={path} branch={data.branch} offline={!!pushError}
			parents={data.metadata.parents[undo[0]]?.length ?? 0}
			hasDraft={!!(summary || description)} onDismiss={() : void => setUndo(null)}
			onSuccess={(title : string, body : string) : void => {
				setUndo(null);
				setSummary(title);
				setDescription(body);
				setTab(0);
				setChosen("");
				setFilter("");
				setExcluded(new Set<string>());
				setPush(null);
				setLoading(true);
				refreshAll();
			}} />}
		{pushOpen && <PushDialog path={path} status={pushOpen} close={finishPush} />}
		{menu && <>
			<div className="flyout-cover" onClick={() : void => setMenu(null)} />
			{menu === "repo" ? <RepositoriesList {...props} changed={files.length > 0} onClose={closeMenu}
				onOpen={(target : string) : void => {
					if (target === path) { refresh(); props.onRefresh(); }
					else props.onOpen(target);
				}} /> :
				data && <Branches path={path} workspace={data} disabled={disabled || !!data.merge}
					onNew={(name : string) : void => { closeMenu(); setNewBranch(name); }}
					onSelect={(target : Destination) : void => { closeMenu(); void switchBranch(target); }}
					onDelete={(target : Destination) : void => { closeMenu(); setDeletion(target); }}
					onRename={(original : string) : void => { closeMenu(); setOperation({ action : "rename", original }); }}
					onMerge={() : void => { closeMenu(); setMergeOpen(true); }} />}
		</>}
		{operation && data && <OperationDialog {...operation} path={path} workspace={data}
			onOpen={async (root : string) : Promise<void> => { await props.onWorktree(root); setOperation(null); }}
			onDelete={async (target : string) : Promise<void> => {
				if (files.length) throw new Error("Commit or stash your changes before switching to delete this branch.");
				if (!data.branches.includes(data.branch)) throw new Error("Check out a local branch first.");
				await invoke("switch_branch", { path, request : { target, remote : false, strategy : null,
					branch : data.branch, head : data.head, files : data.files } });
				setOperation(null);
				setDeletion({ target : data.branch, remote : false });
				refresh();
			}}
			onClose={(message ?: string) : void => {
				setOperation(null);
				if (message !== undefined) { setMergeMessage(message); refresh(); }
			}} />}
		{stashRequest && <DialogStackContext.Provider value={{ isTopMost : true }}>
			<Dialog id="stash-all-changes" title="Stash all changes?" onSubmit={() : Promise<void> => stashAll(stashRequest)}
				onDismissed={() : void => setStashRequest(null)} disabled={stashing} loading={stashing} dismissDisabled={stashing}>
				<DialogContent>
					<p>Stash all changes on <strong>{stashRequest.branch}</strong>, including unchecked and untracked files?</p>
					<p>You can restore them from Changes on this branch.</p>
					{stashRequest.stash && <p>Your existing stash will be kept. Restore the newest stash first.</p>}
				</DialogContent>
				<DialogFooter>
					<OkCancelButtonGroup okButtonText="Stash all changes" okButtonDisabled={disabled} cancelButtonDisabled={stashing} />
				</DialogFooter>
			</Dialog>
		</DialogStackContext.Provider>}
		{deletion && <DeleteBranch path={path} branch={deletion} onDismiss={() : void => setDeletion(null)}
			onFinish={(message : string) : void => {
				setDeletion(null);
				setMergeMessage(message);
				refresh();
			}} />}
		{destination && data && <StashAndSwitchBranch branch={data.branch} target={destination.target}
			canStash={!!data.head && data.branches.includes(data.branch)} busy={!!switching}
			onSwitch={(choice : Strategy) : Promise<void> => switchBranch(destination, choice)}
			onDismiss={() : void => setDestination(null)} />}
		{newBranch !== null && data && <NewBranch path={path} branch={data.branch} head={data.head} branches={data.branches}
			initialName={newBranch} onDismiss={() : void => setNewBranch(null)} onCreated={() : void => {
				setNewBranch(null);
				setLoading(true);
				refreshAll();
			}} />}
		{mergeOpen && data?.head && <MergeBranch path={path} branch={data.branch} head={data.head}
			initialRemote={typeof mergeOpen === "string" ? mergeOpen : undefined}
			branches={data.branches} remotes={data.remotes} close={(result ?: string) : void => {
				setMergeOpen(false);
				if (result !== undefined) {
					setMergeMessage(result);
					setChosen("");
					setFilter("");
					setTab(0);
					setLoading(true);
					refresh();
				}
			}} />}
		{data?.merge && data.head && (hiddenMerge === data.merge.incoming ?
			<div className="workspace-notice merge-banner">Resolve conflicts and commit to merge into <strong>{data.branch}</strong>.
				<Button size="small" onClick={() : void => setHiddenMerge(null)}>View conflicts</Button>
			</div> : <MergeConflicts key={data.merge.incoming} path={path} branch={data.branch} head={data.head} merge={data.merge}
				onHide={() : void => setHiddenMerge(data.merge!.incoming)} onRefresh={(message ?: string) : void => {
					if (message) { setMergeMessage(message); setLoading(true); refresh(); }
					else backgroundRefresh(false);
				}} />)}
		{(error || mergeMessage || props.message || refreshError || watchError) &&
			<div className="workspace-notice" role="status">{error || mergeMessage || props.message || refreshError || watchError}</div>}
		{missing ? <MissingRepository path={path} name={basename(path)} checking={loading}
			onLocate={async (folder : string) : Promise<void> => { await props.onLocate(folder); refresh(); }}
			onRemove={() : void => props.onRemove(path)}
			onRetry={() : void => { refresh(); props.onRefresh(); }} /> : <div className="workspace-body">
			<aside>
				<TabBar selectedIndex={tab} onTabClicked={(index : number) : void => { setTab(index); setChosen(""); }}>
					<span>Changes <b>{files.length}</b></span><span>History</span>
				</TabBar>
				{changes ? <>
					<div className="filter-files">
						{showFilter && <TextBox type="search" placeholder="Filter" ariaLabel="Filter changed files" value={filter} onValueChanged={setFilter} />}
						<label onContextMenu={(event : React.MouseEvent) : void => showMenu(event, discardMenu())}>
							<input type="checkbox" disabled={saving || !eligible.length} checked={eligible.length > 0 && selected.length === eligible.length}
							ref={(el : HTMLInputElement | null) : void => { if (el) el.indeterminate = selected.length > 0 && selected.length < eligible.length; }}
							onChange={() : void => setExcluded(new Set(selected.length === eligible.length ? eligible : []))} />
							{files.length} changed {files.length === 1 ? "file" : "files"}
						</label>
					</div>
					<div className={"workspace-list changes-files" + (marked.length > 1 ? " multi-selected" : "")}
						role="group" aria-label="Changed files">
						{rows}
					</div>
					{data?.stash && <div className="branch-stash">
						<span>Stashed changes{files.length > 0 && <small>Commit or stash local changes before restoring.</small>}</span>
						<Button size="small" disabled={disabled || !!files.length} onClick={restore}>{restoring ? "Restoring…" : "Restore"}</Button>
					</div>}
					{undoable && <UndoCommit commit={undoable} onUndo={() : void => setUndo(undoable)} />}
					<div className="commit-box">
						{eligible.length !== files.length && <small>Resolve conflicts or mixed staged changes before including those files.</small>}
						<TextBox placeholder="Summary (required)" ariaLabel="Commit summary" value={summary} onValueChanged={setSummary} disabled={saving} />
						<textarea placeholder="Description" aria-label="Commit description" value={description} disabled={saving}
							onChange={(event : React.ChangeEvent<HTMLTextAreaElement>) : void => setDescription(event.target.value)} />
						<Button type="submit" disabled={disabled || !!data?.merge || !summary.trim() || !selected.length} onClick={submit}>
							{saving ? "Committing…" : "Commit " + selected.length + (selected.length === 1 ? " file" : " files") + " to " + (data?.branch ?? "—")}
						</Button>
					</div>
				</> : data && <CommitList path={path} workspace={data} github={!!props.targets.get(path)} push={push}
					checking={checking} onUndo={undoable ? () : void => setUndo(undoable) : undefined}
					selected={revision} onSelect={setChosen} onRefresh={(message : string, showChanges : boolean) : void => {
						setMergeMessage(message);
						setChosen("");
						setFilter("");
						setExcluded(new Set());
						if (showChanges) setTab(0);
						setLoading(true);
						refresh();
					}} />}
			</aside>
			{commit ? <CommitDetails key={commit[0]} path={path} commit={commit} finding={finding}
				closeFind={() : void => setFinding(false)} /> : <section className="workspace-preview">
				{finding && (!file || !isImage(file)) && <DiffFind text={diff} close={() : void => setFinding(false)} />}
				{file ? <>
					<header className="selectable-text">{file}</header>
					{isImage(file) ? <ImageDiff key={file} refresh={data}
						path={path} file={file} /> : <Diff key={file} text={diff || "Loading diff…"}
						onDiscard={file && data && !disabled && canCommit(data.files[file]) ? discardLine : undefined} />}
				</> : <h2>{loading ? "Loading repository…" : !data ? "Repository unavailable" : !changes ? "No commits yet" :
					files.length ? "No matching files" : "No local changes"}</h2>}
			</section>}
		</div>}
	</main>;
};
