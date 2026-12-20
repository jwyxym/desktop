import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";
import { TextBox } from "../lib/text-box";

interface Props {
	path : string;
	branch : string;
	head : string | null;
	branches : string[];
	initialName : string;
	onDismiss : () => void;
	onCreated : () => void;
}

export const NewBranch = ({ path, branch, head, branches, initialName, onDismiss, onCreated } : Props) : React.JSX.Element => {
	const [input, setInput] = useState<string>(initialName);
	const [busy, setBusy] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const name : string = input.trim();
	const duplicate : boolean = branches.includes(name);
	const ready : boolean = !!head && !!name && !duplicate && !busy;
	const submit = async () : Promise<void> => {
		if (!ready) return;
		setBusy(true);
		try {
			await invoke("history_action", { path, branch, head, sha : head, action : { kind : "branch", name } });
			onCreated();
		} catch (reason : unknown) {
			setError(String(reason));
			setBusy(false);
		}
	};
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="new-branch" title="Create a branch" onSubmit={submit} onDismissed={onDismiss}
			loading={busy} disabled={busy} dismissDisabled={busy}>
			<DialogContent>
				{head ? <>
					<TextBox label="Branch name" value={input} autoFocus required
						onValueChanged={(value : string) : void => { setInput(value); setError(""); }} />
					<p>The new branch will start at <strong>{branch}</strong> ({head.slice(0, 8)}).
						Desktop will switch to it and keep your local changes.</p>
					{duplicate && <p role="alert">A local branch with this name already exists.</p>}
					{error && <p role="alert" className="selectable-text">{error}</p>}
				</> : <p>Make your first commit before creating another branch.</p>}
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup okButtonText="Create branch" okButtonDisabled={!ready} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
