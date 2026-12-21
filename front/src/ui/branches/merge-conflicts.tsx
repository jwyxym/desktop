import { ConfirmationContext, type Confirmations } from "../window/settings";
import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";
import { Button } from "../lib/button";

interface Conflict {
	ours : boolean;
	theirs : boolean;
	special : boolean;
	markers : number | null;
}
export interface MergeState {
	incoming : string;
	files : Record<string, Conflict>;
}
interface Props {
	path : string;
	branch : string;
	head : string;
	merge : MergeState;
	onHide : () => void;
	onRefresh : (message ?: string) => void;
}
type Confirmation = { action : "ours" | "theirs" | "abort"; file ?: string; label : string };

export const MergeConflicts = ({ path, branch, head, merge, onHide, onRefresh } : Props) : React.JSX.Element => {
	const [busy, setBusy] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const [confirm, setConfirm] = useState<Confirmation | null>(null);
	const names : string[] = Object.keys(merge.files);
	const [initial] = useState<number>(names.length);
	const run = async (action : Confirmation["action"] | "stage" | "continue" | "edit", file ?: string) : Promise<void> => {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			if (action === "edit") {
				await invoke("open_in_editor", { path, choose : false, file });
				return;
			}
			await invoke("resolve_merge", { path, branch, head, incoming : merge.incoming, action, file : file ?? null });
			onRefresh(action === "abort" ? "Merge aborted." : action === "continue" ? "Merge completed." : undefined);
		} catch (reason : unknown) {
			setError(String(reason));
			onRefresh();
		} finally {
			setConfirm(null);
			setBusy(false);
		}
	};
	const confirmations : Confirmations = React.useContext(ConfirmationContext);
	const request = (choice : Confirmation) : void => {
		if (choice.action === "abort" ? confirmations.abort : confirmations.resolve) setConfirm(choice);
		else void run(choice.action, choice.file);
	};
	const dismiss = () : void => { if (confirm) setConfirm(null); else onHide(); };
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		{confirm ? <Dialog key="confirm" id="merge-confirm" type="warning" title={confirm.label + "?"}
			onSubmit={() : Promise<void> => run(confirm.action, confirm.file)} onDismissed={dismiss}
			disabled={busy} loading={busy} dismissDisabled={busy}>
			<DialogContent>
				{confirm.action === "abort" ? <p>Abort the merge into <strong>{branch}</strong>? Your conflict resolutions may be lost.</p>
					: <p>This will replace any manual edits to <strong>{confirm.file}</strong> and stage the result.</p>}
			</DialogContent>
			<DialogFooter><OkCancelButtonGroup destructive okButtonText={confirm.label} /></DialogFooter>
		</Dialog> : <Dialog key="resolve" id="merge-conflicts" title="Resolve conflicts" onDismissed={dismiss}
			disabled={busy} loading={busy} dismissDisabled={busy}>
			<DialogContent>
				<p>Merge <code>{merge.incoming.slice(0, 8)}</code> into <strong>{branch}</strong></p>
				{names.length ? <>
					<p role="status">{names.length} unresolved {names.length === 1 ? "file" : "files"}{initial > names.length && " · " + (initial - names.length) + " resolved"}</p>
					<div className="conflict-list">{names.map((name : string) : React.JSX.Element => {
						const file : Conflict = merge.files[name];
						const ours : string = file.ours ? "Use current version" : "Delete (current)";
						const theirs : string = file.theirs ? "Use incoming version" : "Delete (incoming)";
						return <section key={name}>
							<strong className="selectable-text">{name}</strong>
							{file.special ? <p>Resolve this link or submodule in Git, then refresh.</p> : <>
								<small>{!file.ours ? "Deleted on the current branch" : !file.theirs ? "Deleted on the incoming branch"
									: file.markers === 0 ? "No conflict markers found. Review and mark resolved."
									: file.markers === null ? "Review the file or select a version." : "Remove conflict markers and save your edits."}</small>
								<div className="conflict-actions">
									<Button size="small" onClick={() : Promise<void> => run("edit", name)}>Open in editor</Button>
									<Button size="small" disabled={!!file.markers} onClick={() : Promise<void> => run("stage", name)}>Mark resolved</Button>
									<Button size="small" onClick={() : void => request({ action : "ours", file : name, label : ours })}>{ours}</Button>
									<Button size="small" onClick={() : void => request({ action : "theirs", file : name, label : theirs })}>{theirs}</Button>
								</div>
							</>}
						</section>;
					})}</div>
				</> : <p role="status">All conflicts resolved. Continue to commit the staged changes and complete the merge.</p>}
				{error && <p className="selectable-text" role="alert">{error}</p>}
			</DialogContent>
			<DialogFooter>
				<div className="conflict-actions">
					<Button onClick={() : void => request({ action : "abort", label : "Abort merge" })}>Abort merge…</Button>
					<Button onClick={() : void => onRefresh()}>Refresh</Button>
					<Button onClick={dismiss}>Hide</Button>
					<Button className="button-component-primary" disabled={!!names.length} onClick={() : Promise<void> => run("continue")}>Continue merge</Button>
				</div>
			</DialogFooter>
		</Dialog>}
	</DialogStackContext.Provider>;
};
