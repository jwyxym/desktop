import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";
import { Button } from "../lib/button";
import { Row } from "../lib/row";
import { TextBox } from "../lib/text-box";

export const ProxySettings = ({ close } : { close : () => void }) : React.JSX.Element => {
	const [proxy, setProxy] = useState<string>("");
	const [busy, setBusy] = useState<boolean>(true);
	const [error, setError] = useState<string>("");
	const [message, setMessage] = useState<string>("");
	const change = (value : string) : void => {
		setProxy(value);
		setMessage("");
		setError("");
	};
	useEffect(() : void => {
		invoke<string>("get_proxy").then(change).catch((reason : unknown) : void => setError(String(reason)))
			.finally(() : void => setBusy(false));
	}, []);
	const run = async (save : boolean) : Promise<void> => {
		if (busy) return;
		setBusy(true);
		setError("");
		setMessage(save ? "Saving..." : "Connecting to GitHub...");
		try {
			await invoke(save ? "save_proxy" : "test_proxy", { proxy : proxy.trim() });
			if (save) close();
			else setMessage("GitHub and its API are reachable. Click Save to apply.");
		} catch (reason : unknown) {
			setMessage("");
			setError(String(reason));
		} finally {
			setBusy(false);
		}
	};
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="proxy-settings" title="Proxy settings" onDismissed={close} onSubmit={() : Promise<void> => run(true)}>
			<DialogContent>
				<Row>
					<TextBox label="HTTP proxy" disabled={busy}
						value={proxy} onValueChanged={change} ariaDescribedBy="proxy-hint" />
					<Button disabled={busy || !proxy} onClick={() : void => change("")}>Clear</Button>
				</Row>
				<div id="proxy-hint">Leave blank to use default network settings.</div>
				{message && <div role="status">{message}</div>}
				{error && <div role="alert" className="selectable-text">{error}</div>}
			</DialogContent>
			<DialogFooter>
				<Button disabled={busy} onClick={() : Promise<void> => run(false)}>Test connection</Button>
				<OkCancelButtonGroup okButtonText="Save" okButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
