import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";
import { Row } from "../lib/row";
import { TextBox } from "../lib/text-box";
import { Button } from "../lib/button";

interface Props {
	onAdded : (root : string) => void;
	onDismissed : () => void;
}

export const AddExistingRepository = ({ onAdded, onDismissed } : Props) : React.JSX.Element => {
	const [path, setPath] = useState<string>("");
	const [error, setError] = useState<string>("");
	const [busy, setBusy] = useState<boolean>(false);
	const updatePath = (value : string) : void => {
		setError("");
		setPath(value);
	};
	const showFilePicker = async () : Promise<void> => {
		try {
			const folder : string | null = await invoke("choose_existing_repository");
			if (folder) updatePath(folder);
		} catch (reason : unknown) {
			setError(String(reason));
		}
	};
	const addRepository = async () : Promise<void> => {
		if (busy || !path.trim()) return;
		setBusy(true);
		try {
			const root : string = await invoke("add_existing_repository", { path : path.trim().replace(/^"(.*)"$/, "$1") });
			onAdded(root);
		} catch (reason : unknown) {
			setError(String(reason));
		} finally {
			setBusy(false);
		}
	};
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="add-existing-repository" title="Add local repository" onSubmit={addRepository}
			onDismissed={onDismissed} disabled={busy} dismissDisabled={busy} loading={busy}>
			<DialogContent>
				<Row>
					<TextBox value={path} label="Local path" placeholder="repository path" autoFocus
						onValueChanged={updatePath} ariaDescribedBy={error ? "add-existing-repository-path-error" : undefined} />
					<Button onClick={showFilePicker}>Choose…</Button>
				</Row>
				{error && <div id="add-existing-repository-path-error" className="selectable-text" role="alert">{error}</div>}
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup okButtonText="Add repository" okButtonDisabled={busy || !path.trim()} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
