import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { RepositoryActions } from "./no-repositories/no-repositories-view";
import { Toolbar } from "./toolbar/toolbar";
import { ToolbarButton, ToolbarButtonStyle } from "./toolbar/button";
import { TabBar } from "./tab-bar";
import { TextBox } from "./lib/text-box";
import { Button } from "./lib/button";
import { Octicon, repo, gitBranch, sync, arrowUp, triangleDown, triangleUp, diffAdded, diffModified, diffRemoved } from "./octicons";
import { PushDialog, branchPending, type PushStatus } from "./push";
import { Branches } from "./branches/branches";
import { MergeBranch } from "./branches/merge-branch";
import { MergeConflicts, type MergeState } from "./branches/merge-conflicts";
import { NewBranch } from "./branches/new-branch";
import { DeleteBranch } from "./branches/delete-branch";
import { StashAndSwitchBranch, type Destination, type Strategy } from "./branches/stash-and-switch-branch-dialog";
import { MissingRepository } from "./missing-repository";
import { CommitList, type Commit, type HistoryMetadata } from "./history/commit-list";
import { UndoCommit, UndoDialog } from "./history/undo-commit";
import { DiscardDialog, type DiscardRequest } from "./changes/discard-changes";
import type { Confirmations } from "./window/settings";
import { RepositoriesList, repositoryMenu } from "./repositories-list/repositories-list";
import { copyAction, showMenu } from "./lib/action-menu";
import { useRepositoryWatch } from "./lib/repository-watch";

interface Snapshot {
	merge : MergeState | null;
	stash : string | null;
	metadata : HistoryMetadata;
	branch : string;
	head : string | null;
	files : Record<string, string>;
	history : Commit[];
	branches : string[];
	remotes : string[];
}
interface Props extends RepositoryActions {
	confirmations : Confirmations;
	path : string;
	onLocate : (folder : string) => Promise<void>;
	onHome : () => void;
}

const basename = (path : string) : string => path.split(/[\\/]/).pop() || path;
const canCommit = (kind : string) : boolean => kind !== "mixed" && kind !== "conflict";

type DiscardLine = (index : number) => void;
const Diff = React.memo(({ text, onDiscard } : { text : string; onDiscard ?: DiscardLine }) : React.JSX.Element => {
	let left : number = 0;
	let right : number = 0;
	let inHunk : boolean = false;
	const lines : string[] = text.split("\n");
	return <div className="diff-lines selectable-text">
		{lines.slice(0, 5000).map((line : string, i : number) : React.JSX.Element | null => {
			const match : RegExpMatchArray | null = line.match(/^@@ -(\d+).*? \+(\d+)/);
			if (line.startsWith("diff --git ")) inHunk = false;
			if (match) {
				left = Number(match[1]);
				right = Number(match[2]);
				inHunk = true;
			}
			if (!inHunk && /^(index |--- |\+\+\+ )/.test(line)) return null;
			const code : boolean = inHunk && /^[ +\-]/.test(line);
			const added : boolean = code && line[0] === "+";
			const removed : boolean = code && line[0] === "-";
			return <div key={i} className={match ? "hunk" : added ? "added" : removed ? "deleted" : ""}
				onContextMenu={onDiscard && (added || removed) ? (event : React.MouseEvent) : void => showMenu(event, [
					{ label : "Discard line…", run : () : void => onDiscard(i) },
				]) : undefined}>
				<span>{code && !added ? left++ : ""}</span><span>{code && !removed ? right++ : ""}</span>{line}
			</div>;
		})}
		{lines.length > 5000 && <p>Preview limited to 5,000 lines.</p>}
	</div>;
});

export const Repository = (props : Props) : React.JSX.Element => {
	const { path } = props;
	const [data, setData] = useState<Snapshot | null>(null);
	const [missing, setMissing] = useState<boolean>(false);
	const [tab, setTab] = useState<number>(0);
	const [menu, setMenu] = useState<"repo" | "branch" | null>(null);
	const [newBranch, setNewBranch] = useState<string | null>(null);
	const [mergeOpen, setMergeOpen] = useState<boolean>(false);
	const [hiddenMerge, setHiddenMerge] = useState<string | null>(null);
	const [mergeMessage, setMergeMessage] = useState<string>("");
	const closeMenu = () : void => setMenu(null);
	const [filter, setFilter] = useState<string>("");
	const [chosen, setChosen] = useState<string>("");
	const [excluded, setExcluded] = useState<Set<string>>(new Set());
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
	const [loading, setLoading] = useState<boolean>(true);
	const [request, setRequest] = useState<{ background : boolean; refs : boolean }>({ background : false, refs : true });
	const [refreshing, setRefreshing] = useState<boolean>(false);
	const [refsVersion, setRefsVersion] = useState<number>(0);
	useEffect(() : (() => void) => {
		const recheck = () : void => setRefsVersion((value : number) : number => value + 1);
		window.addEventListener("github-auth-changed", recheck);
		return () : void => window.removeEventListener("github-auth-changed", recheck);
	}, []);
	const [push, setPush] = useState<PushStatus | null>(null);
	const [pushOpen, setPushOpen] = useState<boolean>(false);
	const [undo, setUndo] = useState<Commit | null>(null);
	const [discard, setDiscard] = useState<DiscardRequest | null>(null);
	const [discarding, setDiscarding] = useState<boolean>(false);
	const disabled : boolean = saving || loading || !!switching || discarding || restoring;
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
			invoke<PushStatus | null>("push_status", { path }).then((result : PushStatus | null) : void => {
				if (active && result && result.head === data.head && result.branch === data.branch) setPush(result);
			}).catch((reason : unknown) : void => { if (active) setPushError(String(reason)); })
				.finally(() : void => { if (active) setChecking(false); });
		}
		return () : void => { active = false; };
	}, [path, data?.branch, data?.head, refsVersion]);
	const refresh = React.useCallback(() : void => setRequest({ background : false, refs : true }), []);
	useEffect(() : (() => void) => {
		const execute = (event : Event) : void => {
			if (disabled) return;
			const command : string = (event as CustomEvent<string>).detail;
			if (!data && command !== "refresh") return;
			setMenu(command === "branch" ? "branch" : null);
			if (command === "branch") return;
			else if (command === "new-branch") setNewBranch("");
			else if (command === "refresh") { refresh(); props.onRefresh(); }
			else { setTab(command === "history" ? 1 : 0); setChosen(""); }
		};
		window.addEventListener("workspace-command", execute);
		return () : void => window.removeEventListener("workspace-command", execute);
	}, [disabled, data, props.onRefresh]);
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
		const escape = (event : KeyboardEvent) : void => { if (event.key === "Escape") setMenu(null); };
		window.addEventListener("keydown", escape);
		return () : void => window.removeEventListener("keydown", escape);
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
	useEffect(() : void => setDiff(""), [path, file, revision]);
	useEffect(() : (() => void) => {
		let active : boolean = true;
		if (file || revision) {
			invoke<string>("repository_diff", { path, file, revision }).then((result : string) : void => {
				if (active) setDiff(result || "No net difference from HEAD.");
			}).catch((reason : unknown) : void => { if (active) setDiff(String(reason)); });
		}
		return () : void => { active = false; };
	}, [path, file, revision, data]);
	const performDiscard = React.useCallback(async (request : DiscardRequest) : Promise<void> => {
		if (disabled) return;
		const { branch, head, files, line, all } = request;
		setDiscarding(true);
		setMergeMessage("");
		try {
			await invoke("discard_changes", { path, branch, head, files, line : line ?? null });
			if (!line) {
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
		const scope : keyof Confirmations = request.line ? "line" : request.all ? "all" : "file";
		if (props.confirmations?.[scope] === false) void performDiscard(request);
		else setDiscard(request);
	}, [props.confirmations, performDiscard]);
	const discardLine : DiscardLine = React.useCallback((index : number) : void => {
		if (data && file) requestDiscard({ branch : data.branch, head : data.head, files : { [file] : data.files[file] }, line : [index, diff] });
	}, [data, file, diff, requestDiscard]);
	const rows : React.JSX.Element[] = React.useMemo(() : React.JSX.Element[] => visible.map((name : string) : React.JSX.Element => {
		const kind : string = data!.files[name];
		const added : boolean = kind === "added" || kind === "untracked";
		return <div key={name} className={file === name ? "current" : ""}
			onContextMenu={(event : React.MouseEvent) : void => showMenu(event, [
				{ label : "Discard changes…", disabled : disabled || kind === "conflict", run : () : void =>
					requestDiscard({ branch : data!.branch, head : data!.head, files : { [name] : kind } }) },
				copyAction("Copy relative path", name),
				copyAction("Copy full path", path + "\\" + name.replaceAll("/", "\\")),
			])}>
			<input type="checkbox" aria-label={"Include " + name} disabled={saving || !canCommit(kind)}
				checked={canCommit(kind) && !excluded.has(name)} onChange={() : void => {
					const next : Set<string> = new Set(excluded);
					if (next.has(name)) next.delete(name); else next.add(name);
					setExcluded(next);
				}} />
			<button title={name + " (" + kind + ")"} onClick={() : void => setChosen(name)}>
				<span>{name}</span>
				<Octicon className={added ? "added" : kind} symbol={added ? diffAdded : kind === "deleted" ? diffRemoved : diffModified} />
			</button>
		</div>;
	}), [visible, data, file, saving, disabled, excluded, path, requestDiscard]);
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
	const canPush : boolean = !!push && (branchPending(push) || tagCount > 0);
	const details : string = push ? [
		push.ahead && !push.blocked ? push.ahead + (push.ahead === 1 ? " commit" : " commits") : "",
		tagCount ? tagCount + (tagCount === 1 ? " tag" : " tags") : "",
	].filter(Boolean).join(" · ") || push.target : "";
	const refreshAll = () : void => { closeMenu(); setMergeMessage(""); refresh(); props.onRefresh(); };
	const undoable : Commit | undefined = !disabled && !checking && !data?.merge && data?.head &&
		data.metadata.undoable && data.branches.includes(data.branch) && (!push || push.unpublished.includes(data.head))
		? data.history.find(([id] : Commit) : boolean => id === data.head) : undefined;
	return <main className="repository-workspace">
		<Toolbar id="desktop-app-toolbar">
			<ToolbarButton description="Current repository" title={basename(path)} tooltip={path} icon={repo} ariaExpanded={menu === "repo"}
				onContextMenu={(event : React.MouseEvent) : void => repositoryMenu(event, path, props, closeMenu)}
				disabled={saving || !!switching || discarding} onClick={() : void => setMenu(menu === "repo" ? null : "repo")}><Octicon symbol={menu === "repo" ? triangleUp : triangleDown} /></ToolbarButton>
			<ToolbarButton description={switching ? "Switching to…" : "Current branch"} title={switching ?? data?.branch ?? "—"} icon={gitBranch}
				disabled={disabled || !data}
				ariaExpanded={menu === "branch"} onClick={() : void => { setMenu(menu === "branch" ? null : "branch"); }}><Octicon symbol={menu === "branch" ? triangleUp : triangleDown} /></ToolbarButton>
			{canPush && push ? <>
				<ToolbarButton title={push.tip === null ? "Publish branch" : "Push " + push.remote} description={details}
					icon={arrowUp} tooltip={"Push to " + push.remote + "/" + push.target} style={ToolbarButtonStyle.Subtitle}
					disabled={disabled} onClick={() : void => { closeMenu(); setPushOpen(true); }} />
				<ToolbarButton className="refresh-push" ariaLabel="Refresh" tooltip="Refresh" icon={sync} disabled={disabled} onClick={refreshAll} />
			</> : <ToolbarButton title={loading ? "Refreshing…" : "Refresh"} icon={sync}
				description={checking ? "Checking remote…" : pushError ? "Remote unavailable" : push?.conflicts.length ? "Tag conflict" :
					push?.blocked ? "Remote has changes" : push ? "Up to date" : "Local changes"}
				tooltip={pushError || push?.conflicts.join(", ")} style={ToolbarButtonStyle.Subtitle} disabled={disabled} onClick={refreshAll} />}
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
		{pushOpen && push && <PushDialog path={path} status={push} close={(message ?: string) : void => {
			setPushOpen(false);
			if (message) { setPush(null); setMergeMessage(message); setLoading(true); refresh(); props.onRefresh(); }
		}} />}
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
					onMerge={() : void => { closeMenu(); setMergeOpen(true); }} />}
		</>}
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
						<TextBox type="search" placeholder="Filter" ariaLabel="Filter changed files" value={filter} onValueChanged={setFilter} />
						<label onContextMenu={(event : React.MouseEvent) : void => showMenu(event, [
							{ label : "Discard all changes…", disabled : disabled || !files.length || Object.values(data?.files ?? {}).includes("conflict"),
								run : () : void => requestDiscard({ branch : data!.branch, head : data!.head, files : data!.files, all : true }) },
						])}><input type="checkbox" disabled={saving || !eligible.length} checked={eligible.length > 0 && selected.length === eligible.length}
							ref={(el : HTMLInputElement | null) : void => { if (el) el.indeterminate = selected.length > 0 && selected.length < eligible.length; }}
							onChange={() : void => setExcluded(new Set(selected.length === eligible.length ? eligible : []))} />
							{files.length} changed {files.length === 1 ? "file" : "files"}
						</label>
					</div>
					<div className="workspace-list">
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
			<section className="workspace-preview">
				{file || revision ? <>
					<header className="selectable-text">{file ?? commit?.[1]}</header>
					<Diff key={file ?? revision} text={diff || "Loading diff…"}
						onDiscard={file && data && !disabled && canCommit(data.files[file]) ? discardLine : undefined} />
				</> : <h2>{loading ? "Loading repository…" : !data ? "Repository unavailable" : !changes ? "No commits yet" :
					files.length ? "No matching files" : "No local changes"}</h2>}
			</section>
		</div>}
	</main>;
};
