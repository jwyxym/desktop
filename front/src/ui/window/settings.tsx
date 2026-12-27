import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";

export const defaults : Record<"line" | "file" | "all" | "push" | "publish" | "pushTag" | "pull" | "update" |
	"remove" | "stash" | "undo" | "reset" | "checkout" | "revert" | "deleteBranch" | "resolve" | "abort" | "secret", boolean> = {
	line : true, file : true, all : true, push : false, publish : true, pushTag : true, pull : true,
	update : true, remove : true, stash : true, undo : true, reset : true, checkout : true, revert : true,
	deleteBranch : true, resolve : true, abort : true, secret : true,
};
export type Confirmations = typeof defaults;
export const ConfirmationContext : React.Context<Confirmations> = React.createContext(defaults);

// A single invocation per explicit action, including React Strict Mode effect replays.
export const ImmediateAction = ({ submit } : { submit : () => Promise<void> }) : React.JSX.Element => {
	const started : React.MutableRefObject<boolean> = React.useRef(false);
	React.useEffect(() : void => {
		if (started.current) return;
		started.current = true;
		void submit();
	}, [submit]);
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="action-progress" title="Working..." loading disabled dismissDisabled onDismissed={() : void => {}}>
			<DialogContent><span role="status">Running operation...</span></DialogContent>
		</Dialog>
	</DialogStackContext.Provider>;
};

interface Props {
	confirmations : Confirmations;
	onSave : (values : Confirmations) => void;
	close : () => void;
}

export const Settings = ({ confirmations, onSave, close } : Props) : React.JSX.Element => {
	const [values, setValues] = useState<Confirmations>(confirmations);
	const [busy, setBusy] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const save = async () : Promise<void> => {
		if (busy) return;
		setBusy(true);
		try {
			await invoke("save_confirmations", { values });
			onSave(values);
			close();
		} catch (reason : unknown) {
			setError(String(reason));
			setBusy(false);
		}
	};
	const option = (key : keyof Confirmations, label : string) : React.JSX.Element =>
		<label><input type="checkbox" checked={values[key]} disabled={busy}
			onChange={(event : React.ChangeEvent<HTMLInputElement>) : void =>
				setValues({ ...values, [key] : event.currentTarget.checked })} />{label}</label>;
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="desktop-settings" title="Settings" onSubmit={save} onDismissed={close} dismissDisabled={busy}>
			<DialogContent>
				<strong>Confirmations</strong>
				<p>Ask before checked actions in all repositories. Unchecked actions run immediately.</p>
				<div className="confirmation-options">
					<strong>Sync</strong>
					{option("push", "Push commits to an existing branch")}
					{option("publish", "Publish a new branch")}
					{option("pushTag", "Push a single tag (may trigger a release)")}
					{option("pull", "Pull changes")}
					{option("update", "Merge the default branch into the current branch")}
					<small>When multiple items can be pushed, choose what to include.</small>
					<strong>Changes</strong>
					{option("stash", "Stash all changes")}
					{option("line", "Discard a single line")}
					{option("file", "Discard changes to one file")}
					{option("all", "Discard multiple files or all changes")}
					<small>Discard all includes unchecked files and files hidden by the filter.</small>
					<strong>History</strong>
					{option("undo", "Undo the latest unpushed commit")}
					{option("reset", "Reset to a commit")}
					{option("checkout", "Check out a commit in detached HEAD mode")}
					{option("revert", "Revert a commit")}
					<strong>Repositories and branches</strong>
					{option("remove", "Remove a repository from the list")}
					{option("deleteBranch", "Delete a merged local branch with no remote counterpart")}
					{option("resolve", "Replace conflict edits with the selected version")}
					{option("abort", "Abort a merge")}
					{option("secret", "Permanently delete a GitHub Actions secret")}
				</div>
				{error && <p role="alert">{error}</p>}
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup okButtonText="Save" okButtonDisabled={busy} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
