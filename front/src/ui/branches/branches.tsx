import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { TabBar } from "../tab-bar";
import { Row } from "../lib/row";
import { Button } from "../lib/button";
import { TextBox } from "../lib/text-box";
import { copyAction, showMenu } from "../lib/action-menu";
import { Octicon, check, gitBranch, gitMerge, gitPullRequest, search, sync } from "../octicons";
import type { Destination } from "./stash-and-switch-branch-dialog";
import emptyPullRequests from "../../../static/common/empty-no-pull-requests.svg";

interface Props {
	path : string;
	workspace : { branch : string; branches : string[]; remotes : string[]; head : string | null };
	disabled : boolean;
	onNew : (name : string) => void;
	onSelect : (target : Destination) => void;
	onDelete : (target : Destination) => void;
	onRename : (name : string) => void;
	onMerge : () => void;
}
interface BranchInfo {
	default : string | null;
	times : Record<string, number>;
	repositories : Record<string, string>;
}
interface PullRequest {
	number : number;
	title : string;
	head : { label : string; sha : string };
}

const relativeTime = (timestamp : number) : string => {
	if (!timestamp) return "";
	const seconds : number = Date.now() / 1000 - timestamp;
	const units : [number, string][] = [[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"]];
	for (const [duration, unit] of units) {
		const count : number = Math.floor(seconds / duration);
		if (count >= 1) return count + " " + unit + (count === 1 ? "" : "s") + " ago";
	}
	return "just now";
};

export const Branches = ({ path, workspace, disabled, onNew, onSelect, onDelete, onRename, onMerge } : Props) : React.JSX.Element => {
	const { branch, branches, remotes, head } = workspace;
	const [tab, setTab] = useState<number>(0);
	const [filter, setFilter] = useState<string>("");
	const [info, setInfo] = useState<BranchInfo | null>(null);
	const [infoError, setInfoError] = useState<string>("");
	const [remote, setRemote] = useState<string>("origin");
	const [pulls, setPulls] = useState<PullRequest[]>([]);
	const [version, setVersion] = useState<number>(0);
	const [loading, setLoading] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const repos : Record<string, string> = info?.repositories ?? {};
	const source : string = repos[remote] ? remote : Object.keys(repos)[0] ?? "";
	const repo : string = repos[source];
	const query : string = filter.trim().toLowerCase();
	useEffect(() : (() => void) => {
		const reload = () : void => setVersion((value : number) : number => value + 1);
		window.addEventListener("github-auth-changed", reload);
		return () : void => window.removeEventListener("github-auth-changed", reload);
	}, []);
	useEffect(() : (() => void) => {
		let active : boolean = true;
		invoke<BranchInfo>("branch_info", { path }).then((value : BranchInfo) : void => {
			if (active) { setInfo(value); setInfoError(""); }
		}).catch((reason : unknown) : void => { if (active) setInfoError(String(reason)); });
		return () : void => { active = false; };
	}, [path, workspace]);
	useEffect(() : (() => void) | undefined => {
		if (!tab || !repo) return;
		let active : boolean = true;
		setError("");
		setLoading(true);
		setPulls([]);
		invoke<PullRequest[]>("list_pull_requests", { path, source }).then((items : PullRequest[]) : void => {
			if (active) setPulls(items);
		}).catch((reason : unknown) : void => {
			if (!active) return;
			setError(String(reason));
			if (reason === "github_reauthentication_required") window.dispatchEvent(new Event("github-auth-rejected"));
		})
			.finally(() : void => { if (active) setLoading(false); });
		return () : void => { active = false; };
	}, [path, tab, source, repo, version]);
	const time = (name : string, remote : boolean) : number => info?.times[(remote ? "refs/remotes/" : "refs/heads/") + name] ?? 0;
	const group = (title : string, names : string[], remote : boolean = false) : React.JSX.Element | null => {
		const matches : string[] = names.filter((name : string) : boolean => name.toLowerCase().includes(query));
		if (!matches.length) return null;
		return <section><h3>{title}</h3>
			{matches.map((name : string) : React.JSX.Element => {
				const current : boolean = !remote && name === branch;
				return <button type="button" className="branch-item" key={name} aria-current={current}
					title={remote ? "Create a local tracking branch from " + name : name} disabled={disabled}
					onClick={() : void => onSelect({ target : name, remote })}
					onContextMenu={(event : React.MouseEvent) : void => showMenu(event, [
						copyAction("Copy branch name", name),
						...(remote ? [] : [{ label : "Rename branch…", disabled, run : () : void => onRename(name) }]),
						{ label : remote ? "Delete remote branch…" : "Delete branch…", separator : true,
							disabled : disabled || current, hint : current ? "Switch to another branch first" : undefined,
							run : () : void => onDelete({ target : name, remote }) },
					])}>
					<Octicon symbol={current ? check : gitBranch} /><span>{name}</span><time>{relativeTime(time(name, remote))}</time>
				</button>;
			})}
		</section>;
	};
	const local : Set<string> = new Set(branches);
	const others : string[] = branches.filter((name : string) : boolean => name !== info?.default)
		.sort((a : string, b : string) : number => Number(b === branch) - Number(a === branch) || time(b, false) - time(a, false));
	const tracking : string[] = remotes.filter((name : string) : boolean => !local.has(name.slice(name.indexOf("/") + 1)));
	const groups : (React.JSX.Element | null)[] = [
		group("Default branch", branches.filter((name : string) : boolean => name === info?.default)),
		group("Recent branches", others.slice(0, 5)),
		group("Other branches", others.slice(5)),
		group("Remote branches", tracking, true),
	];
	const filtered : PullRequest[] = pulls.filter((pr : PullRequest) : boolean =>
		("#" + pr.number + " " + pr.title + " " + pr.head.label).toLowerCase().includes(query));
	const create = () : void => {
		void invoke("create_pull_request", { path, source, branch }).catch((reason : unknown) : void => setError(String(reason)));
	};
	return <div className="workspace-menu branch">
		<TabBar selectedIndex={tab} onTabClicked={(index : number) : void => { setTab(index); setFilter(""); }}>
			<span>Branches</span><span>Pull requests</span>
		</TabBar>
		<Row className="branch-filter-row">
			<TextBox key={tab} type="search" ariaLabel={tab ? "Filter pull requests" : "Filter branches"} placeholder="Filter"
				autoFocus prefixedIcon={search} value={filter} onValueChanged={setFilter} displayClearButton onSearchCleared={() : void => setFilter("")} />
			{!tab ? <Button disabled={disabled} onClick={() : void => onNew(filter.trim())}>New branch</Button> :
				<Button ariaLabel="Refresh pull requests" disabled={loading || !repo} onClick={() : void => setVersion(version + 1)}><Octicon symbol={sync} /></Button>}
		</Row>
		<div className="branch-scroll">
			{infoError && <p role="alert">{infoError}</p>}
			{!tab ? groups.some(Boolean) ? groups.map((item : React.JSX.Element | null, i : number) : React.JSX.Element =>
				<React.Fragment key={i}>{item}</React.Fragment>) : <p>No matching branches</p> : <>
				{Object.keys(repos).length > 1 && <select aria-label="Pull request repository" value={source}
					onChange={(event : React.ChangeEvent<HTMLSelectElement>) : void => setRemote(event.target.value)}>
					{Object.entries(repos).map(([key, name] : [string, string]) : React.JSX.Element =>
						<option key={key} value={key}>{key} · {name}</option>)}
				</select>}
				{!repo && info ? <p>No GitHub remote configured.</p> : error === "github_reauthentication_required" ?
					<p role="alert">GitHub rejected your saved credentials (401).<br />
						<Button onClick={() : void => { window.dispatchEvent(new Event("github-reauthorize")); }}>Sign in again</Button>
					</p> : error ? <p role="alert">{error}</p> :
					loading || !info ? <p role="status">Loading pull requests…</p> : filtered.length ?
						filtered.map((pr : PullRequest) : React.JSX.Element => <button type="button" className="branch-item" key={pr.number}
							title={"Check out #" + pr.number} disabled={disabled} onClick={() : void => onSelect({
								target : "pr/" + source + "/" + pr.number, remote : false, pull : { source, number : pr.number, sha : pr.head.sha },
							})}>
							<Octicon symbol={gitPullRequest} /><span>{pr.title}<small>#{pr.number} · {pr.head.label}</small></span>
						</button>) : <div className="no-pull-requests">
							<img src={emptyPullRequests} alt="" />
							{query ? <strong>Sorry, I can't find that pull request!</strong> : <>
								<strong>You're all set!</strong>
								<div>No open pull requests in <code>{repo}</code></div>
								{branch === info.default ? <p>Would you like to <button onClick={() : void => onNew("")}>create a new branch</button>?</p>
									: <p>Would you like to <button onClick={create}>create a pull request</button> from the current branch?</p>}
							</>}
						</div>}
			</>}
		</div>
		{head && local.has(branch) && <Row className="merge-button-row">
			<Button className="merge-button" disabled={disabled} onClick={onMerge}>
				<Octicon className="icon" symbol={gitMerge} />Choose a branch to merge into <strong>{branch}</strong>
			</Button>
		</Row>}
	</div>;
};
