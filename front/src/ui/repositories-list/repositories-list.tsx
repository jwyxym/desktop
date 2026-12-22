import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { RepositoryActions } from "../no-repositories/no-repositories-view";
import { copyAction, MenuAction, showMenu } from "../lib/action-menu";
import { Button } from "../lib/button";
import { TextBox } from "../lib/text-box";
import { Octicon, repo, search, triangleDown } from "../octicons";

export const openInEditor = (path : string, choose : boolean = false, file ?: string) : Promise<void> =>
	invoke("open_in_editor", { path, choose, file });

interface Props extends RepositoryActions {
	path : string;
	changed : boolean;
	onClose : () => void;
	onHome : () => void;
}

export const repositoryMenu = (event : React.MouseEvent, path : string, actions : RepositoryActions, close ?: () => void) : void => {
	const target : string | null | undefined = actions.targets.get(path);
	const items : MenuAction[] = [
		{ label : "Show in Explorer", run : () : Promise<void> => invoke("show_in_explorer", { path }) },
		{ label : "Open in editor", run : () : Promise<void> => openInEditor(path) },
		{ label : "Choose editor and open…", run : () : Promise<void> => openInEditor(path, true) },
		copyAction("Copy repo name", path.split(/[\\/]/).pop() || path),
		{ label : "Copy repo URL", run : async () : Promise<void> => {
			const url : string = await invoke<string>("repository_url", { path });
			await navigator.clipboard.writeText(url);
		} },
		copyAction("Copy local path", path),
	];
	if (target) {
		items.push({ label : "Show Secrets…", run : () : void => { close?.(); actions.onSecret(path, target); } });
	}
	items.push({ label : "Remove…", run : () : void => { close?.(); actions.onRemove(path); } });
	showMenu(event, items);
};

export const RepositoriesList = (props : Props) : React.JSX.Element => {
	const [query, setQuery] = useState<string>("");
	const filter : string = query.trim().toLowerCase();
	const groups : Map<string, string[]> = new Map();
	const add = (key : string, path : string) : void => {
		if (!groups.has(key)) groups.set(key, []);
		groups.get(key)!.push(path);
	};
	for (const path of props.repositories) {
		const target : string = props.targets.get(path) ?? "";
		if (!(path + " " + target).toLowerCase().includes(filter)) continue;
		add(target.split("/")[0] || "Local", path);
	}
	const showAdd = (event : React.MouseEvent) : void => showMenu(event, [
		{ label : "New repository…", run : () : void => { props.onClose(); props.onCreate(); } },
		{ label : "Clone repository…", run : () : void => { props.onClose(); props.onClone(); } },
		{ label : "Add local repository…", run : () : void => { props.onClose(); props.onAdd(); } },
	]);
	const group = (title : string, paths : string[]) : React.JSX.Element =>
		<section key={title} aria-label={title}>
			<h3 className="filter-list-group-header">{title}</h3>
			{paths.map((path : string) : React.JSX.Element =>
				<button key={path} className="repository-list-item" title={path} aria-current={path === props.path}
					onContextMenu={(event : React.MouseEvent) : void => repositoryMenu(event, path, props, props.onClose)}
					onClick={() : void => { props.onClose(); props.onOpen(path); }}>
					<Octicon className="icon-for-repository" symbol={repo} />
					<span className="name">{path.split(/[\\/]/).pop()}</span>
					{path === props.path && props.changed && <i aria-label="Local changes" />}
				</button>)}
		</section>;
	return <div className="repository-list foldout">
		<div className="filter-field-row">
			<TextBox type="search" placeholder="Filter" ariaLabel="Filter repositories" prefixedIcon={search}
				autoFocus displayClearButton value={query} onValueChanged={setQuery} onSearchCleared={() : void => setQuery("")} />
			<Button className="new-repository-button" ariaHaspopup="menu" onClick={showAdd}>Add <Octicon symbol={triangleDown} /></Button>
		</div>
		<div className="repository-groups">
			{!filter && group("Recent", props.repositories.slice(0, 3))}
			{Array.from(groups.keys()).sort().map((title : string) : React.JSX.Element => group(title, groups.get(title)!))}
			{!groups.size && <p>No matching repositories</p>}
		</div>
		<button className="welcome-link" onClick={props.onHome}>Welcome screen</button>
	</div>;
};
