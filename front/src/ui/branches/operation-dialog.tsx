import { ConfirmationContext, ImmediateAction, type Confirmations } from "../window/settings";
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";
import { Button } from "../lib/button";
import { TextBox } from "../lib/text-box";

const titles : Record<string, string> = {
	init : "Create repository", worktrees : "Worktrees", worktree : "Create worktree", rename : "Rename branch",
	compare : "Compare branches", preview : "Preview pull request", squash : "Squash and merge",
	rebase : "Rebase current branch", update : "Update from default branch", delete : "Delete branch",
	pull : "Pull changes", "stash-diff" : "Stashed changes",
};

interface Props {
	action : string;
	path : string;
	original ?: string;
	workspace ?: { branch : string; branches : string[]; remotes : string[]; head : string | null };
	onClose : (message ?: string) => void;
	onOpen : (root : string) => Promise<void>;
	onDelete ?: (name : string) => Promise<void>;
}

export const OperationDialog = ({ action, path, original, workspace, onClose, onOpen, onDelete } : Props) : React.JSX.Element => {
	const { branch, head, branches, remotes } = workspace ?? { branch : "", head : null, branches : [], remotes : [] };
	const [name, setName] = useState<string>(original ?? "");
	const [folder, setFolder] = useState<string>("");
	const [target, setTarget] = useState<string>("");
	const [trees, setTrees] = useState<string[]>([]);
	const [busy, setBusy] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const [result, setResult] = useState<string>("");
	const init : boolean = action === "init";
	const rename : boolean = action === "rename";
	const named : boolean = rename || action === "worktree";
	const needsFolder : boolean = init || action === "worktree";
	const compare : boolean = action === "compare" || action === "preview";
	const needsTarget : boolean = compare || ["squash", "rebase", "update", "delete"].includes(action);
	const local : string[] = branches.filter((item : string) : boolean => item !== branch);
	const readOnly : boolean = action === "worktrees" || action === "stash-diff";
	const duplicate : boolean = named && branches.includes(name.trim());
	const ready : boolean = !busy && (!named || (!!name.trim() && !duplicate)) && (!needsFolder || !!folder) && (!needsTarget || !!target);
	useEffect(() : (() => void) => {
		let active : boolean = true;
		const load = async () : Promise<void> => {
			try {
				if (action === "worktrees") {
					const items : string[] = await invoke("list_worktrees", { path });
					if (active) setTrees(items);
				} else if (action === "stash-diff") {
					const text : string = await invoke("repository_operation", { path, request : { action, branch, head, value : "" } });
					if (active) setResult(text);
				} else if (action === "preview" || action === "update") {
					const info : { default : string | null } = await invoke("branch_info", { path });
					if (!active) return;
					if (!info.default || info.default === branch) {
						if (action === "update") setError("No different default branch found.");
					} else if (branches.includes(info.default)) setTarget("refs/heads/" + info.default);
					else if (remotes.includes("origin/" + info.default)) setTarget("refs/remotes/origin/" + info.default);
					else setError("Default branch unavailable. Fetch and try again.");
				}
			} catch (reason : unknown) { if (active) setError(String(reason)); }
		};
		void load();
		return () : void => { active = false; };
	}, [action, branch, head, path, branches, remotes]);
	const choose = async () : Promise<void> => {
		try {
			const selected : string | null = await invoke("choose_clone_parent");
			if (selected) setFolder(selected);
		} catch (reason : unknown) { setError(String(reason)); }
	};
	const submit = async () : Promise<void> => {
		if (!ready || readOnly) return;
		setBusy(true);
		setError("");
		try {
			if (action === "delete") { await onDelete?.(target); return; }
			if (init) { await onOpen(await invoke<string>("init_repository", { path : folder })); return; }
			if (action === "update") {
				const remote : boolean = target.startsWith("refs/remotes/");
				onClose(await invoke<string>("merge_branch", { path, head, branch, remote, source : target.replace(/^refs\/(heads|remotes)\//, "") }));
				return;
			}
			const value : string = named ? name.trim() : target;
			const text : string = await invoke("repository_operation", { path, request : { action, branch, head, value, folder, original } });
			if (compare) setResult(text);
			else if (action === "worktree") await onOpen(text);
			else if (action === "pull") onClose("");
			else if (action === "rename") onClose(text);
			else onClose(titles[action] + " completed.");
		} catch (reason : unknown) { setError(String(reason)); }
		finally { setBusy(false); }
	};
	const confirmations : Confirmations = React.useContext(ConfirmationContext);
	if ((action === "pull" || action === "update") && !confirmations[action] && (ready || busy) && !error) return <ImmediateAction submit={submit} />;
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id={action} className="repository-operation" title={titles[action]} onDismissed={() : void => onClose()}
			onSubmit={submit} disabled={busy} loading={busy} dismissDisabled={busy}>
			<DialogContent>
				{rename && <p>Rename local branch <strong>{original}</strong>. Remote branches will keep their names.</p>}
				{named && <TextBox autoFocus label="New branch name" value={name} onValueChanged={setName} required />}
				{duplicate && name.trim() !== original && <p role="alert">A branch with this name already exists.</p>}
				{needsFolder && <>
					<p>{init ? "Create a Git repository with an initial branch named main." : "Create a linked checkout from " + branch + "."}</p>
					<TextBox label="Empty folder" value={folder} onValueChanged={setFolder} required />
					<Button onClick={choose}>Choose…</Button>
				</>}
				{action === "pull" && <p>Fetch and fast-forward <strong>{branch}</strong> from its upstream. Diverged branches require a separate merge.</p>}
				{action === "rebase" && <p>Replay commits on <strong>{branch}</strong> onto the selected branch. This rewrites commit history.</p>}
				{action === "squash" && <p>Stage the combined changes on <strong>{branch}</strong> for a single commit.</p>}
				{action === "delete" && <p>Switch to another local branch before reviewing deletion of <strong>{branch}</strong>.
					{local.length === 0 && " Create another branch first."}</p>}
				{compare && <p>Compare <strong>{branch}</strong> with the selected base using the last fetched commits.</p>}
				{needsTarget && <select aria-label="Branch" value={target} disabled={action === "update"}
					onChange={(event : React.ChangeEvent<HTMLSelectElement>) : void => { setTarget(event.target.value); setResult(""); }}>
					<option disabled value="">Choose a branch</option>
					{local.map((item : string) : React.JSX.Element => <option key={item} value={action === "delete" ? item : "refs/heads/" + item}>{item}</option>)}
					{action !== "delete" && remotes.map((item : string) : React.JSX.Element =>
						<option key={"remote:" + item} value={"refs/remotes/" + item}>{item}</option>)}
				</select>}
				{trees.map((tree : string) : React.JSX.Element => <Button key={tree} onClick={() : void => {
					void onOpen(tree).catch((reason : unknown) : void => setError(String(reason)));
				}}>{tree}</Button>)}
				{result && <pre className="selectable-text">{result}</pre>}
				{error && <p className="selectable-text" role="alert">{error}</p>}
			</DialogContent>
			<DialogFooter>
				{readOnly ? <div className="button-group"><Button onClick={() : void => onClose()}>Close</Button></div> :
					<OkCancelButtonGroup okButtonText={action === "delete" ? "Switch and review…" : titles[action]} okButtonDisabled={!ready} cancelButtonDisabled={busy} />}
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
