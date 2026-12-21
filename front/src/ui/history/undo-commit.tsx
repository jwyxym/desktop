import { ConfirmationContext, ImmediateAction, type Confirmations } from "../window/settings";
import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "../lib/button";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";
import type { Commit } from "./commit-list";

interface UndoProps {
	commit : Commit;
	onUndo : () => void;
}

export const UndoCommit = ({ commit, onUndo } : UndoProps) : React.JSX.Element =>
	<div id="undo-commit" role="group" aria-label="Undo commit">
		<div className="commit-info">
			<div className="ago">Unpushed commit · {commit[0].slice(0, 8)}</div>
			<div className="summary" title={commit[1]}>{commit[1]}</div>
		</div>
		<div className="actions"><Button size="small" onClick={onUndo}>Undo</Button></div>
	</div>;

interface UndoDialogProps {
	path : string;
	branch : string;
	commit : Commit;
	parents : number;
	hasDraft : boolean;
	offline : boolean;
	onDismiss : () => void;
	onSuccess : (summary : string, description : string) => void;
}

export const UndoDialog = (props : UndoDialogProps) : React.JSX.Element => {
	const [busy, setBusy] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const [head, title] : Commit = props.commit;
	const submit = async () : Promise<void> => {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			const [summary, body] : [string, string] = await invoke("undo_commit", {
				path : props.path, branch : props.branch, head, offline : props.offline,
			});
			props.onSuccess(summary, body);
		} catch (reason : unknown) {
			setError(String(reason));
			setBusy(false);
		}
	};
	const confirmations : Confirmations = React.useContext(ConfirmationContext);
	if (!confirmations.undo && !error) return <ImmediateAction submit={submit} />;
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="undo-commit-dialog" title="Undo commit?" type="warning" onSubmit={submit} onDismissed={props.onDismiss}
			loading={busy} disabled={busy} dismissDisabled={busy}>
			<DialogContent>
				<p><strong>{title}</strong> · {head.slice(0, 8)}</p>
				<p>Undo the latest commit on <strong>{props.branch}</strong> and keep your changes on disk.</p>
				{props.offline && <p>Remote unavailable. Push status is based on the last fetched references. Only your local branch will change.</p>}
				{props.parents === 0 && <p>This is the first commit. The branch will have no commits.</p>}
				{props.parents > 1 && <p>This merge will be undone relative to its first parent.</p>}
				{props.hasDraft && <p>The original commit message will replace your current draft.</p>}
				{error && <p className="selectable-text" role="alert">{error}</p>}
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup okButtonText="Undo commit" destructive okButtonDisabled={busy} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
