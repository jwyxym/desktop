import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { RepositoryActions } from "./no-repositories/no-repositories-view";
import { Toolbar } from "./toolbar/toolbar";
import { ToolbarButton, ToolbarButtonStyle } from "./toolbar/button";
import { TabBar } from "./tab-bar";
import { TextBox } from "./lib/text-box";
import { Button } from "./lib/button";
import { Octicon, repo, gitBranch, gitMerge, sync, triangleDown, triangleUp, search, diffAdded, diffModified, diffRemoved } from "./octicons";
import { Row } from "./lib/row";
import { MergeBranch } from "./branches/merge-branch";
import { MissingRepository } from "./missing-repository";
import { CommitList, type Commit, type HistoryMetadata } from "./history/commit-list";
import { RepositoriesList, repositoryMenu } from "./repositories-list/repositories-list";
import { copyAction, showMenu } from "./lib/action-menu";

interface Snapshot {
	metadata : HistoryMetadata;
	branch : string;
	head : string | null;
	files : Record<string, string>;
	history : Commit[];
	branches : string[];
	remotes : string[];
}
interface Props extends RepositoryActions {
	path : string;
	onLocate : (folder : string) => Promise<void>;
	onHome : () => void;
}

const basename = (path : string) : string => path.split(/[\\/]/).pop() || path;
const canCommit = (kind : string) : boolean => kind !== "mixed" && kind !== "conflict";

const Diff = React.memo(({ text } : { text : string }) : React.JSX.Element => {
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
			return <div key={i} className={match ? "hunk" : added ? "added" : removed ? "deleted" : ""}>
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
	const [branchFilter, setBranchFilter] = useState<string>("");
	const [mergeOpen, setMergeOpen] = useState<boolean>(false);
	const [mergeMessage, setMergeMessage] = useState<string>("");
	const closeMenu = () : void => setMenu(null);
	const [filter, setFilter] = useState<string>("");
	const [chosen, setChosen] = useState<string>("");
	const [excluded, setExcluded] = useState<Set<string>>(new Set());
	const [summary, setSummary] = useState<string>("");
	const [description, setDescription] = useState<string>("");
	const [diff, setDiff] = useState<string>("");
	const [error, setError] = useState<string>("");
	const [saving, setSaving] = useState<boolean>(false);
	const [switching, setSwitching] = useState<string | null>(null);
	const [loading, setLoading] = useState<boolean>(true);
	const [version, setVersion] = useState<number>(0);
	const refresh = () : void => setVersion((value : number) : number => value + 1);
	useEffect(() : (() => void) => {
		const execute = (event : Event) : void => {
			if (switching || saving || loading) return;
			const command : string = (event as CustomEvent<string>).detail;
			if (!data && command !== "refresh") return;
			setMenu(command === "branch" ? "branch" : null);
			if (command === "branch") setBranchFilter("");
			else if (command === "refresh") { refresh(); props.onRefresh(); }
			else { setTab(command === "history" ? 1 : 0); setChosen(""); }
		};
		window.addEventListener("workspace-command", execute);
		return () : void => window.removeEventListener("workspace-command", execute);
	}, [switching, saving, loading, data, props.onRefresh]);
	useEffect(() : (() => void) => {
		let active : boolean = true;
		setLoading(true);
		setError("");
		invoke<Snapshot | null>("repository_workspace", { path }).then((result : Snapshot | null) : void => {
			if (active) {
				setMissing(result === null);
				setData(result);
				if (result === null) { setMenu(null); setMergeOpen(false); }
			}
		}).catch((reason : unknown) : void => {
			if (active) { setMissing(false); setData(null); setError(String(reason)); }
		}).finally(() : void => { if (active) setLoading(false); });
		return () : void => { active = false; };
	}, [path, version]);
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
	useEffect(() : (() => void) => {
		let active : boolean = true;
		setDiff("");
		if (file || revision) {
			invoke<string>("repository_diff", { path, file, revision }).then((result : string) : void => {
				if (active) setDiff(result || "No net difference from HEAD.");
			}).catch((reason : unknown) : void => { if (active) setDiff(String(reason)); });
		}
		return () : void => { active = false; };
	}, [path, file, revision, data]);
	const rows : React.JSX.Element[] = React.useMemo(() : React.JSX.Element[] => visible.map((name : string) : React.JSX.Element => {
		const kind : string = data!.files[name];
		const added : boolean = kind === "added" || kind === "untracked";
		return <div key={name} className={file === name ? "current" : ""}
			onContextMenu={(event : React.MouseEvent) : void => showMenu(event, [
				{ label : "View changes", run : () : void => setChosen(name) },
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
	}), [visible, data, file, saving, excluded, path]);
	const switchBranch = async (target : string, remote : boolean) : Promise<void> => {
		if (switching || saving || loading) return;
		setSwitching(target);
		setMergeMessage("");
		setError("");
		try {
			await invoke("switch_branch", { path, target, remote });
			setChosen("");
			setFilter("");
			setExcluded(new Set());
			setLoading(true);
			refresh();
		} catch (reason : unknown) {
			setError(String(reason));
		} finally {
			setSwitching(null);
		}
	};
	const renderBranches = (title : string, names : string[], remote : boolean) : React.JSX.Element => {
		const matches : string[] = names.filter((name : string) : boolean => name.toLowerCase().includes(branchFilter.trim().toLowerCase()));
		return <section>
			<h3>{title}</h3>
			{remote && matches.length > 0 && <small>Select to create a local tracking branch.</small>}
			{matches.length === 0 && <small>No matching branches</small>}
			{matches.map((name : string) : React.JSX.Element => {
				const current : boolean = !remote && name === data?.branch;
				const select = () : void => { closeMenu(); if (!current) void switchBranch(name, remote); };
				return <button key={name} className="branch-item" aria-current={current} onClick={select}
					onContextMenu={(event : React.MouseEvent) : void => showMenu(event, [copyAction("Copy branch name", name)])}>
					<span aria-hidden="true">{current ? "✓" : ""}</span>{name}
				</button>;
			})}
		</section>;
	};
	const submit = async () : Promise<void> => {
		if (!data || saving || switching || loading || !selected.length || !summary.trim()) return;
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
	return <main className="repository-workspace">
		<Toolbar id="desktop-app-toolbar">
			<ToolbarButton description="Current repository" title={basename(path)} tooltip={path} icon={repo} ariaExpanded={menu === "repo"}
				onContextMenu={(event : React.MouseEvent) : void => repositoryMenu(event, path, props, closeMenu)}
				disabled={saving || !!switching} onClick={() : void => setMenu(menu === "repo" ? null : "repo")}><Octicon symbol={menu === "repo" ? triangleUp : triangleDown} /></ToolbarButton>
			<ToolbarButton description={switching ? "Switching to…" : "Current branch"} title={switching ?? data?.branch ?? "—"} icon={gitBranch}
				disabled={saving || loading || !!switching || !data}
				ariaExpanded={menu === "branch"} onClick={() : void => { setBranchFilter(""); setMenu(menu === "branch" ? null : "branch"); }}><Octicon symbol={menu === "branch" ? triangleUp : triangleDown} /></ToolbarButton>
			<ToolbarButton title={loading ? "Refreshing…" : "Refresh"} description="Local changes" icon={sync}
				style={ToolbarButtonStyle.Subtitle} disabled={saving || loading || !!switching} onClick={() : void => { closeMenu(); setMergeMessage(""); refresh(); props.onRefresh(); }} />
		</Toolbar>
		{menu && <>
			<div className="flyout-cover" onClick={() : void => setMenu(null)} />
			{menu === "repo" ? <RepositoriesList {...props} changed={files.length > 0} onClose={closeMenu}
				onOpen={(target : string) : void => {
					if (target === path) { refresh(); props.onRefresh(); }
					else props.onOpen(target);
				}} /> :
				<div className="workspace-menu branch">
					<TextBox type="search" ariaLabel="Filter branches" placeholder="Filter" autoFocus prefixedIcon={search}
						value={branchFilter} onValueChanged={setBranchFilter} displayClearButton onSearchCleared={() : void => setBranchFilter("")} />
					<div className="branch-scroll">
						{renderBranches("Local branches", data?.branches ?? [], false)}
						{renderBranches("Remote branches", data?.remotes ?? [], true)}
					</div>
					{data?.head && data.branches.includes(data.branch) && <Row className="merge-button-row">
						<Button className="merge-button" onClick={() : void => { closeMenu(); setMergeOpen(true); }}>
							<Octicon className="icon" symbol={gitMerge} />
							Choose a branch to merge into <strong>{data.branch}</strong>
						</Button>
					</Row>}
				</div>}
		</>}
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
		{(error || mergeMessage || props.message) && <div className="workspace-notice" role="status">{error || mergeMessage || props.message}</div>}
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
						<label><input type="checkbox" disabled={saving || !eligible.length} checked={eligible.length > 0 && selected.length === eligible.length}
							ref={(el : HTMLInputElement | null) : void => { if (el) el.indeterminate = selected.length > 0 && selected.length < eligible.length; }}
							onChange={() : void => setExcluded(new Set(selected.length === eligible.length ? eligible : []))} />
							{files.length} changed {files.length === 1 ? "file" : "files"}
						</label>
					</div>
					<div className="workspace-list">
						{rows}
					</div>
					<div className="commit-box">
						{eligible.length !== files.length && <small>Resolve conflicts or mixed staged changes before including those files.</small>}
						<TextBox placeholder="Summary (required)" ariaLabel="Commit summary" value={summary} onValueChanged={setSummary} disabled={saving} />
						<textarea placeholder="Description" aria-label="Commit description" value={description} disabled={saving}
							onChange={(event : React.ChangeEvent<HTMLTextAreaElement>) : void => setDescription(event.target.value)} />
						<Button type="submit" disabled={saving || !!switching || loading || !summary.trim() || !selected.length} onClick={submit}>
							{saving ? "Committing…" : "Commit " + selected.length + (selected.length === 1 ? " file" : " files") + " to " + (data?.branch ?? "—")}
						</Button>
					</div>
				</> : data && <CommitList path={path} workspace={data} github={!!props.targets.get(path)}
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
					<Diff key={file ?? revision} text={diff || "Loading diff…"} />
				</> : <h2>{loading ? "Loading repository…" : !data ? "Repository unavailable" : !changes ? "No commits yet" :
					files.length ? "No matching files" : "No local changes"}</h2>}
			</section>
		</div>}
	</main>;
};
