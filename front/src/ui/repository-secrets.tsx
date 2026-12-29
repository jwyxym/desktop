import { ConfirmationContext, type Confirmations } from "./window/settings";
import { githubError } from "./window/github-session";
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "./dialog/dialog";
import { DialogContent } from "./dialog/content";
import { DialogFooter } from "./dialog/footer";
import { Button } from "./lib/button";
import { TextBox } from "./lib/text-box";
import { PasswordTextBox } from "./lib/password-text-box";
import { Row } from "./lib/row";

interface Props {
	path : string;
	target : string;
	account : string | null;
	close : () => void;
}

interface SecretInfo {
	name : string;
	updated_at : string;
}

type Mode = "list" | "new" | "update" | "delete";

export const RepositorySecrets = ({ path, target, account, close } : Props) : React.JSX.Element => {
	const [mode, setMode] = useState<Mode>("list");
	const [token, setToken] = useState<string>("");
	const [name, setName] = useState<string>("");
	const [value, setValue] = useState<string>("");
	const [items, setItems] = useState<SecretInfo[] | null>(null);
	const [busy, setBusy] = useState<boolean>(false);
	const [loading, setLoading] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const [notice, setNotice] = useState<string>("");
	const [revision, setRevision] = useState<number>(0);
	const list : boolean = mode === "list";
	const deleting : boolean = mode === "delete";
	const key : string = name.trim().toUpperCase();
	const duplicate : boolean = mode === "new" && !!items?.some((item : SecretInfo) : boolean => item.name.toUpperCase() === key);
	const valid : boolean = /^[A-Z_][A-Z_0-9]*$/.test(key) && !key.startsWith("GITHUB_");
	const credentials : string | null = account ? null : token.trim();

	useEffect(() : (() => void) => {
		let active : boolean = true;
		if (account || revision > 0 && credentials) {
			setLoading(true);
			setError("");
			invoke<SecretInfo[]>("list_repository_secrets", { path, target, token : credentials })
				.then((result : SecretInfo[]) : void => { if (active) setItems(result); })
				.catch((reason : unknown) : void => { if (active) setError(githubError(reason)); })
				.finally(() : void => { if (active) setLoading(false); });
		}
		return () : void => { active = false; };
	}, [account, path, target, credentials, revision]);

	const change = (next : Mode, selected : string = "") : void => {
		setMode(next);
		setName(selected);
		setValue("");
		setError("");
		setNotice("");
	};
	const reload = () : void => {
		setItems(null);
		setRevision((previous : number) : number => previous + 1);
	};
	const confirmations : Confirmations = React.useContext(ConfirmationContext);
	const save = async (selected ?: string) : Promise<void> => {
		if (busy || loading || (selected === undefined && (list || !valid || duplicate || (!deleting && !value)))) return;
		const remove : boolean = deleting || selected !== undefined;
		const secret : string = selected ?? key;
		setBusy(true);
		setError("");
		try {
			const args : Record<string, string | null> = { path, target, token : credentials, name : secret };
			if (remove) await invoke("delete_repository_secret", args);
			else await invoke("set_repository_secret", { ...args, value });
			change("list");
			setNotice((remove ? "Deleted " : "Saved ") + secret + ".");
			reload();
		} catch (reason : unknown) {
			setError(githubError(reason));
		} finally {
			setBusy(false);
		}
	};
	const title : string = list ? "Repository secrets" : deleting ? "Delete secret?" : mode === "new" ? "New secret" : "Update secret";
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog title={title} className="repository-secret" type={deleting ? "warning" : "normal"}
			disabled={busy} loading={busy} dismissDisabled={busy} onDismissed={close}
			onSubmit={() : void => {
				if (deleting || busy || loading) return;
				if (!list) void save();
				else if (!items && credentials) reload();
			}}>
			<DialogContent>
				<p className="selectable-text"><strong>{target}</strong> / Actions secrets</p>
				{list ? <>
					{!account && <Row><PasswordTextBox label="GitHub token for this window" value={token}
						onValueChanged={(text : string) : void => {
							setToken(text); setItems(null); setRevision(0); setError(""); setNotice(""); setLoading(false);
						}} /></Row>}
					{notice && <p role="status">{notice}</p>}
					{loading ? <p role="status">Loading secrets...</p> : items && <>
						<p>GitHub only shows names and update times. Values cannot be read back.</p>
						{items.length === 0 ? <p>No repository secrets yet.</p> : <ul className="secret-list">
							{items.map((item : SecretInfo) : React.JSX.Element => <li key={item.name}>
								<div><strong className="selectable-text">{item.name}</strong>
									<small>Updated {new Date(item.updated_at).toLocaleString()}</small></div>
								<Button onClick={() : void => change("update", item.name)}>Update</Button>
								<Button className="delete-secret" onClick={() : void => {
									if (confirmations.secret) change("delete", item.name);
									else void save(item.name);
								}}>Delete</Button>
							</li>)}
						</ul>}
					</>}
				</> : deleting ? <p>Delete <strong className="selectable-text">{key}</strong> from <strong>{target}</strong> on GitHub? This cannot be undone.</p> : <>
					{mode === "new" ? <Row><TextBox label="Secret name" value={name} onValueChanged={setName} autoFocus required /></Row>
						: <p>Replace the value of <strong className="selectable-text">{key}</strong>.</p>}
					{duplicate && <p role="alert">This secret exists. Choose Update in the list.</p>}
					{name && !valid && <p role="alert">Use letters, digits and underscores. Do not start with a digit or GITHUB_.</p>}
					<label className="secret-value">
						<span>New secret value</span>
						<textarea aria-label="New secret value" value={value} rows={7} required
							autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={busy}
							onChange={(event : React.ChangeEvent<HTMLTextAreaElement>) : void => setValue(event.currentTarget.value)} />
						<small>Supports multiple lines. The value is visible while editing.</small>
					</label>
				</>}
				{error && <p className="selectable-text" role="alert">{error}</p>}
			</DialogContent>
			<DialogFooter>
				<div className="button-group">
					{list ? <>
						<Button disabled={loading || !(account || credentials)} onClick={reload}>{items ? "Refresh" : "Load secrets"}</Button>
						<Button disabled={loading || !items} onClick={() : void => change("new")}>New secret</Button>
						<Button onClick={close}>Close</Button>
					</> : <>
						{deleting ? <Button className="delete-secret" onClick={() : void => { void save(); }}>Delete secret</Button>
							: <Button type="submit" disabled={!valid || duplicate || !value}>Save secret</Button>}
						<Button onClick={() : void => change("list")}>Cancel</Button>
					</>}
				</div>
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
