import { ConfirmationContext, ImmediateAction, type Confirmations } from "../window/settings";
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";
import type { Destination } from "./stash-and-switch-branch-dialog";

interface Preview {
	name : string;
	local : string | null;
	unmerged : boolean;
	remote : { source : string; tip : string; destination : string } | null;
}

interface Props {
	path : string;
	branch : Destination;
	onDismiss : () => void;
	onFinish : (message : string) => void;
}

export const DeleteBranch = ({ path, branch, onDismiss, onFinish } : Props) : React.JSX.Element => {
	const [preview, setPreview] = useState<Preview | null>(null);
	const [force, setForce] = useState<boolean>(false);
	const [deleteRemote, setDeleteRemote] = useState<boolean>(false);
	const [busy, setBusy] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const { target, remote } = branch;
	useEffect(() : (() => void) => {
		let active : boolean = true;
		invoke<Preview>("preview_branch_deletion", { path, name : target, remote })
			.then((value : Preview) : void => { if (active) setPreview(value); })
			.catch((reason : unknown) : void => { if (active) setError(String(reason)); });
		return () : void => { active = false; };
	}, [path, target, remote]);
	const ready : boolean = !!preview && !busy && (!preview.unmerged || force) && (!remote || deleteRemote);
	const submit = async () : Promise<void> => {
		if (!ready) return;
		setBusy(true);
		try {
			await invoke("delete_branch", { path, request : preview, deleteRemote, force });
			onFinish("Deleted " + target + (deleteRemote && !remote ? " locally and on " + preview?.remote?.source : "") + ".");
		} catch (reason : unknown) {
			onFinish(String(reason));
		}
	};
	const confirmations : Confirmations = React.useContext(ConfirmationContext);
	if (!confirmations.deleteBranch && !remote && preview && !preview.unmerged && !preview.remote) return <ImmediateAction submit={submit} />;
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="delete-branch" title={remote ? "Delete remote branch" : "Delete branch"} type="warning"
			onSubmit={submit} onDismissed={onDismiss} disabled={busy} dismissDisabled={busy} loading={busy}>
			<DialogContent>
				<p>Delete {remote ? "remote" : "local"} branch <strong>{target}</strong>?</p>
				{!preview && !error && <p role="status">Checking branch…</p>}
				{error && <p role="alert">{error}</p>}
				{preview?.unmerged && <label>
					<input type="checkbox" checked={force} onChange={() : void => setForce(!force)} />
					Delete even though this branch has commits missing from the current branch.
				</label>}
				{preview?.remote && <label>
					<input type="checkbox" checked={deleteRemote} onChange={() : void => setDeleteRemote(!deleteRemote)} />
					<span>{remote ? "Delete" : "Also delete"} <strong>{remote ? target : preview.remote.source + "/" + target}</strong> on the remote for everyone.</span>
				</label>}
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup destructive okButtonText={remote ? "Delete remote branch" : "Delete branch"}
					okButtonDisabled={!ready} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
