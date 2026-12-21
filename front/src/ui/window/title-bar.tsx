import React, { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Channel, invoke } from "@tauri-apps/api/core";
import { ProxySettings } from "./proxy-settings";
import { ShortcutHelp, useShortcuts } from "./shortcuts";
import { OperationDialog } from "../branches/operation-dialog";
import { Settings, type Confirmations } from "./settings";
import { WindowControls } from "./window-controls";
import { Octicon, markGithub } from "../octicons";
import { showMenu } from "../lib/action-menu";
import { Button } from "../lib/button";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { repositoryMenu } from "../repositories-list/repositories-list";
import type { RepositoryActions } from "../no-repositories/no-repositories-view";

interface Props extends RepositoryActions {
	onCreated : (root : string) => void;
	confirmations : Confirmations;
	onConfirmations : (values : Confirmations) => void;
	selected : string | null;
	account : string | null;
	onAccount : (name : string | null) => void;
}

export const TitleBar = (props : Props) : React.JSX.Element => {
	const { selected, account, onAccount } = props;
	const [proxyOpen, setProxyOpen] = useState<boolean>(false);
	const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
	const [help, setHelp] = useState<boolean>(false);
	const [init, setInit] = useState<boolean>(false);
	const [dialog, setDialog] = useState<boolean>(false);
	const [rejected, setRejected] = useState<boolean>(false);
	const [busy, setBusy] = useState<boolean>(false);
	const [code, setCode] = useState<string>("");
	const [error, setError] = useState<string>("");
	const fail = (reason : unknown) : void => setError(String(reason));
	useEffect(() : void => {
		invoke<string | null>("github_account").then(onAccount).catch(fail);
	}, [onAccount]);
	useEffect(() : (() => void) => {
		const invalid = () : void => setRejected(true);
		const retry = () : void => setDialog(true);
		window.addEventListener("github-auth-rejected", invalid);
		window.addEventListener("github-reauthorize", retry);
		return () : void => {
			window.removeEventListener("github-auth-rejected", invalid);
			window.removeEventListener("github-reauthorize", retry);
		};
	}, []);
	const updateAccount = (name : string | null) : void => {
		setRejected(false);
		onAccount(name);
		window.dispatchEvent(new Event("github-auth-changed"));
	};
	const login = async (method : string) : Promise<void> => {
		if (busy) return;
		setError("");
		setBusy(true);
		try {
			const channel : Channel<string> = new Channel<string>();
			channel.onmessage = (value : string) : void => setCode(value);
			updateAccount(await invoke<string>("github_login", { method, code : channel }));
			setDialog(false);
		} catch (reason : unknown) {
			if (reason !== "Login cancelled.") fail(reason);
		} finally {
			setBusy(false);
			setCode("");
		}
	};
	const close = () : void => {
		if (busy) invoke("github_cancel_login").catch(fail);
		setDialog(false);
		setError("");
	};
	const command = (detail : string) : void => { window.dispatchEvent(new CustomEvent("workspace-command", { detail })); };
	useShortcuts((action : string) : void => {
		if (action === "settings") setSettingsOpen(true);
		else if (action === "init") setInit(true);
		else if (action === "add") props.onAdd();
		else if (action === "clone") props.onClone();
		else if (selected) command(action);
	}, fail);
	return <>
		<header id="desktop-app-title-bar">
			<Octicon className="app-icon" symbol={markGithub} />
			<button onClick={(event : React.MouseEvent) : void => showMenu(event, [
				{ label : "New repository…", run : () : void => setInit(true) },
				{ label : "Clone repository...", run : props.onClone },
				{ label : "Add local repository...", run : props.onAdd },
				{ label : "Settings...", separator : true, run : () : void => setSettingsOpen(true) },
				{ label : "Proxy settings...", run : () : void => setProxyOpen(true) },
				{ label : "Close window", separator : true, run : () : Promise<void> => getCurrentWindow().close() }
			])}>File</button>
			<button disabled={!selected} onClick={(event : React.MouseEvent) : void => showMenu(event, [
				{ label : "Changes", run : () : void => command("changes") },
				{ label : "History", run : () : void => command("history") },
				{ label : "Refresh", run : () : void => command("refresh") }
			])}>View</button>
			<button disabled={!selected} onClick={(event : React.MouseEvent) : void => { if (selected) repositoryMenu(event, selected, props); }}>Repository</button>
			<button disabled={!selected} onClick={(event : React.MouseEvent) : void => showMenu(event, [
				{ label : "New branch…", run : () : void => command("new-branch") },
				{ label : "Switch branch…", run : () : void => command("branch") },
			])}>Branch</button>
			<button onClick={(event : React.MouseEvent) : void => showMenu(event, [
				{ label : "Keyboard shortcuts", run : () : void => setHelp(true) },
				{ label : "GitHub Docs", run : () : Promise<void> => invoke("github_page", { page : "help" }) }
			])}>Help</button>
			<div className="drag-space" data-tauri-drag-region="" />
			<button className="title-login" onClick={() : void => setDialog(true)}>{rejected ? "Sign in again" : account ? "@" + account : "Sign in to GitHub"}</button>
			<WindowControls />
		</header>
		{help && <ShortcutHelp close={() : void => setHelp(false)} />}
		{init && <OperationDialog action="init" path="" onClose={() : void => setInit(false)}
			onOpen={async (root : string) : Promise<void> => { props.onCreated(root); setInit(false); }} />}
		{settingsOpen && <Settings confirmations={props.confirmations} onSave={props.onConfirmations}
			close={() : void => setSettingsOpen(false)} />}
		{proxyOpen ? <ProxySettings close={() : void => setProxyOpen(false)} /> : dialog && <DialogStackContext.Provider value={{ isTopMost : true }}>
			<Dialog title={account && !rejected && !busy ? "GitHub account" : "Sign in to GitHub"} className="github-login" onDismissed={close}>
				<DialogContent>
					{account && !rejected && !busy ? <>
						<p>Saved account <strong>@{account}</strong>. Signing out removes the saved token from Desktop Rust only.</p>
						<Button onClick={() : Promise<void> => login("oauth")}>Sign in again</Button>
					</>
						: busy ? code ? <>
							<p>Enter this one-time code at github.com/login/device and authorize the app. Keep this window open.</p>
							<p className="selectable-text device-code">{code}</p>
							<Button onClick={() : Promise<void> => navigator.clipboard.writeText(code).catch(fail)}>Copy code</Button>
							<Button onClick={() : Promise<void> => invoke<void>("github_page", { page : "device" }).catch(fail)}>Open GitHub</Button>
						</> : <p role="status">Connecting to GitHub...</p> : <>
							{rejected && <p role="alert">GitHub rejected the saved credentials or the session expired. Sign in again to reconnect.</p>}
							<p>Authorize repository access for HTTPS cloning and Actions secrets. Desktop Rust stores your token in Windows Credential Manager.</p>
							<Button onClick={() : Promise<void> => login("oauth")}>Sign in with GitHub</Button>
							<details><summary>Use GitHub CLI instead</summary>
								<Button onClick={() : Promise<void> => login("existing")}>Connect existing gh account</Button>
								<Button onClick={() : Promise<void> => login("browser")}>Sign in through gh</Button>
							</details>
						</>}
					{error === "device_flow_disabled" ? <>
						<p role="alert" className="selectable-text">GitHub returned device_flow_disabled. Select this OAuth App in GitHub settings, check <strong>Enable Device Flow</strong>, then click <strong>Update application</strong> and retry sign-in.</p>
						<Button onClick={() : Promise<void> => invoke<void>("github_page", { page : "oauth-settings" }).catch(fail)}>Open OAuth Apps settings</Button>
					</> : error && <p role="alert" className="selectable-text">{error}</p>}
				</DialogContent>
				<DialogFooter>
					<div className="button-group">
						{account && !busy && <Button onClick={() : void => {
							invoke("github_sign_out").then(() : void => { updateAccount(null); close(); }).catch(fail);
						}}>Sign out</Button>}
						<Button onClick={close}>{busy ? "Cancel" : "Close"}</Button>
					</div>
				</DialogFooter>
			</Dialog>
		</DialogStackContext.Provider>}
	</>;
};
