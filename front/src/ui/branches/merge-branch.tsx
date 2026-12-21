import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";
import { TextBox } from "../lib/text-box";
import { search } from "../octicons";

interface Props {
	path : string;
	branch : string;
	head : string;
	branches : string[];
	remotes : string[];
	initialRemote ?: string;
	close : (result ?: string) => void;
}

interface Source {
	name : string;
	remote : boolean;
}

export const MergeBranch = ({ path, branch, head, branches, remotes, initialRemote, close } : Props) : React.JSX.Element => {
	const [filter, setFilter] = useState<string>("");
	const [source, setSource] = useState<Source | null>(initialRemote && remotes.includes(initialRemote)
		? { name : initialRemote, remote : true } : null);
	const [busy, setBusy] = useState<boolean>(false);
	const submit = async () : Promise<void> => {
		if (!source || busy) return;
		setBusy(true);
		try {
			close(await invoke<string>("merge_branch", { path, branch, head, source : source.name, remote : source.remote }));
		} catch (reason : unknown) {
			close(String(reason));
		}
	};
	const group = (title : string, names : string[], remote : boolean) : React.JSX.Element | null => {
		const matches : string[] = names.filter((name : string) : boolean =>
			(remote || name !== branch) && name.toLowerCase().includes(filter.trim().toLowerCase()));
		if (!matches.length) return null;
		return <section>
			<h3>{title}</h3>
			{matches.map((name : string) : React.JSX.Element => {
				const selected : boolean = source?.name === name && source.remote === remote;
				return <button type="button" key={name} className="branch-item" aria-pressed={selected}
					onClick={() : void => setSource({ name, remote })}>
					<span aria-hidden="true">{selected ? "✓" : ""}</span>{name}
				</button>;
			})}
		</section>;
	};
	const upstream : React.JSX.Element | null = group("Upstream", remotes.filter((name : string) : boolean => name.startsWith("upstream/")), true);
	const local : React.JSX.Element | null = group("Local branches", branches, false);
	const other : React.JSX.Element | null = group("Remote branches", remotes.filter((name : string) : boolean => !name.startsWith("upstream/")), true);
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="merge-branch" title={"Merge into " + branch} onDismissed={() : void => close()}
			disabled={busy} loading={busy} dismissDisabled={busy} onSubmit={submit}>
			<DialogContent>
				<TextBox type="search" ariaLabel="Filter merge sources" autoFocus placeholder="Filter branches"
					prefixedIcon={search} value={filter} onValueChanged={(value : string) : void => { setFilter(value); setSource(null); }} />
				<div className="branch-scroll">
					{upstream}{local}{other}
					{!upstream && !local && !other && <p>No matching branches</p>}
				</div>
				<p>{source ? <>Merge {source.remote ? "remote-tracking" : "local"} branch <strong>{source.name}</strong> into <strong>{branch}</strong>?</>
					: "Choose a source branch. Remote branches use the last fetched commits."}</p>
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup okButtonText="Merge" okButtonDisabled={!source || busy} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
