import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";

export type Confirmations = Record<"line" | "file" | "all", boolean>;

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
			await invoke("save_discard_confirmations", values);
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
				<strong>Discard confirmations</strong>
				<p>Ask for confirmation before discarding changes in any repository.</p>
				{option("line", "Discard a single line")}
				{option("file", "Discard changes to one file")}
				{option("all", "Discard all changes")}
				<small>Discard all includes unchecked files and files hidden by the filter.</small>
				{(!values.line || !values.file || !values.all) &&
					<p role="status">Unchecked actions take effect immediately and cannot be undone in Desktop.</p>}
				{error && <p role="alert">{error}</p>}
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup okButtonText="Save" okButtonDisabled={busy} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
