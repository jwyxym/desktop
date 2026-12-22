import React, { useEffect, useState } from "react";
import { AddExistingRepository } from "./ui/add-repository/add-existing-repository";
import { Repository } from "./ui/repository";
import { createRoot } from "react-dom/client";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Button } from "./ui/lib/button";
import { NoRepositoriesView } from "./ui/no-repositories/no-repositories-view";
import { CloneGenericRepository } from "./ui/clone-repository/clone-generic-repository";
import { Dialog, DialogStackContext } from "./ui/dialog/dialog";
import { DialogFooter } from "./ui/dialog/footer";
import { DialogContent } from "./ui/dialog/content";
import { OkCancelButtonGroup } from "./ui/dialog/ok-cancel-button-group";
import { RepositorySecrets } from "./ui/repository-secrets";
import { ActionMenu } from "./ui/lib/action-menu";
import { TitleBar } from "./ui/window/title-bar";
import { OperationDialog } from "./ui/branches/operation-dialog";
import { ConfirmationContext, defaults, type Confirmations } from "./ui/window/settings";
import "../styles/desktop.scss";

type Action = "clone" | "init" | { path : string; target : string };
interface CloneProgress {
	stage : string;
	current : number;
	total : number | null;
	bytes : number;
}
interface ActionProps {
	close : (message : string) => void;
	open : (path : string) => Promise<void>;
}

const CloneDialog = ({ close, open } : ActionProps) : React.JSX.Element => {
	const [url, setUrl] = useState<string>("");
	const [path, setPath] = useState<string>("");
	const [depth, setDepth] = useState<string>("");
	const [busy, setBusy] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const [progress, setProgress] = useState<CloneProgress | null>(null);
	const [cancelling, setCancelling] = useState<boolean>(false);
	const [opening, setOpening] = useState<boolean>(false);
	const channelRef : React.MutableRefObject<Channel<CloneProgress> | null> = React.useRef<Channel<CloneProgress> | null>(null);
	const cancelClone = async () : Promise<void> => {
		const channel : Channel<CloneProgress> | null = channelRef.current;
		if (!channel || cancelling || opening) return;
		setCancelling(true);
		try {
			await invoke("cancel_clone", { id : channel.id });
		} catch (reason : unknown) {
			if (channelRef.current !== channel) return;
			setCancelling(false);
			setError(String(reason));
		}
	};
	const ready : boolean = !!(url.trim() && path.trim());

	const chooseDirectory = async () : Promise<string | undefined> => {
		try {
			const parent : string | null = await invoke("choose_clone_parent");
			if (!parent) return;
			const folder : string = url.trim().replace(/[\\/]+$/, "").split(/[\\/:]/).pop()?.replace(/\.git$/i, "") ?? "";
			const destination : string = parent.replace(/[\\/]$/, "") + "\\" +
				(/^[\w.-]+$/.test(folder) && !/^\.+$/.test(folder) ? folder : "");
			setPath(destination);
			return destination;
		} catch (reason : unknown) {
			setError(String(reason));
		}
	};

	const submit = async () : Promise<void> => {
		if (busy || !ready) return;
		setError("");
		setBusy(true);
		try {
			const limit : number | null = depth.trim() ? Number(depth) : null;
			if (limit !== null && (!/^\d+$/.test(depth.trim()) || limit < 1 || limit > 4294967295)) {
				setError("Depth must be an integer from 1 to 4294967295.");
				return;
			}
			const source : string = /^[\w.-]+\/[\w.-]+$/.test(url.trim()) ?
				"https://github.com/" + url.trim() : url.trim();
			const channel : Channel<CloneProgress> = new Channel<CloneProgress>();
			channelRef.current = channel;
			channel.onmessage = (report : CloneProgress) : void => {
				if (channelRef.current === channel) setProgress(report);
			};
			await invoke("clone_repository", { url : source, destination : path.trim(), depth : limit, progress : channel });
			channelRef.current = null;
			setOpening(true);
			await open(path.trim()).catch((reason : unknown) : void => setError("Clone completed, but could not open it: " + String(reason)));
		} catch (reason : unknown) {
			setError(String(reason));
		} finally {
			channelRef.current = null;
			setProgress(null);
			setCancelling(false);
			setOpening(false);
			setBusy(false);
		}
	};

	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog title="Clone a repository" className="clone-repository"
			onDismissed={() : void => close("")} onSubmit={submit} dismissDisabled={busy}>
			{busy ? <DialogContent className="clone-progress">
				<strong role="status">{opening ? "Opening repository" : cancelling ? "Cancelling…" : progress?.stage ?? "Connecting"}</strong>
				<progress aria-label="Clone progress" max={progress?.total || 1}
					value={opening ? progress?.total || 1 : progress?.total && !cancelling ? progress.current : undefined} />
				{progress && !opening && !cancelling && <div className="clone-counts">
					{progress.total && <span>{progress.current.toLocaleString()} / {progress.total.toLocaleString()} ({Math.min(100, Math.floor(progress.current * 100 / progress.total))}%)</span>}
					{progress.bytes > 0 && <span>{(progress.bytes / 1048576).toFixed(2)} MiB</span>}
				</div>}
				<div className="clone-path selectable-text">{path}</div>
			</DialogContent> : <CloneGenericRepository url={url} path={path} depth={depth}
				onUrlChanged={setUrl} onPathChanged={setPath} onDepthChanged={setDepth} onChooseDirectory={chooseDirectory} />}
			{error && <div className="operation-error selectable-text" role="alert">{error}</div>}
			<DialogFooter>
				{busy ? <div className="button-group">
					<Button disabled={cancelling || opening || !progress} onClick={cancelClone}>Cancel clone</Button>
				</div> : <OkCancelButtonGroup okButtonText="Clone" okButtonDisabled={!ready || busy} cancelButtonDisabled={busy} />}
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};

const App = () : React.JSX.Element => {
	const [confirmations, setConfirmations] = useState<Confirmations>({ ...defaults, push : true });
	useEffect(() : void => {
		invoke<Partial<Confirmations>>("get_confirmations").then((saved : Partial<Confirmations>) : void =>
			setConfirmations({ ...defaults, ...saved }))
			.catch((reason : unknown) : void => setMessage("Settings unavailable. Confirmations are enabled. " + String(reason)));
	}, []);
	const [account, setAccount] = useState<string | null>(null);
	const [action, setAction] = useState<Action | "add" | null>(null);
	const [repositories, setRepositories] = useState<string[]>([]);
	const [targets, setTargets] = useState<Map<string, string | null>>(new Map());
	const [selected, setSelected] = useState<string | null>(null);
	const [removal, setRemoval] = useState<string | null>(null);
	const [removing, setRemoving] = useState<boolean>(false);
	const [removeError, setRemoveError] = useState<string>("");
	const [loading, setLoading] = useState<boolean>(true);
	const [message, setMessage] = useState<string>("");
	const [generation, setGeneration] = useState<number>(0);
	useEffect(() : (() => void) => {
		let active : boolean = true;
		if (repositories.length) {
			invoke<[string, string | null][]>("repository_groups").then((items : [string, string | null][]) : void => {
				if (active) setTargets(new Map(items));
			}).catch((reason : unknown) : void => { if (active) setMessage(String(reason)); });
		}
		return () : void => { active = false; };
	}, [repositories, generation]);
	useEffect(() : void => {
		invoke<string[]>("list_repositories").then((paths : string[]) : void => {
			setRepositories(paths);
			setSelected(paths[0] ?? null);
		}).catch((error : unknown) : void => setMessage(String(error))).finally(() : void => setLoading(false));
	}, []);
	const close = (result : string) : void => {
		setMessage(result);
		setAction(null);
	};
	const select = (root : string) : void => {
		setRepositories((current : string[]) : string[] => [root, ...current.filter((path : string) : boolean => path !== root)]);
		setSelected(root);
		close("");
	};
	const open = async (path : string) : Promise<void> => {
		select(await invoke<string>("add_existing_repository", { path }));
	};
	const selectSaved = async (path : string, replacement : string | null = null) : Promise<void> => {
		const paths : string[] = await invoke("select_repository", { path, replacement });
		setRepositories(paths);
		setSelected(paths[0] ?? null);
		setMessage("");
	};
	const remove = async (target : string | null) : Promise<void> => {
		if (!target || removing) return;
		setRemoving(true);
		try {
			const remaining : string[] = await invoke("remove_repository", { path : target });
			setRepositories(remaining);
			if (selected === target) setSelected(remaining[0] ?? null);
			setRemoval(null);
			setMessage("");
		} catch (reason : unknown) {
			if (removal) setRemoveError(String(reason)); else setMessage(String(reason));
		} finally {
			setRemoving(false);
		}
	};
	const actions = {
		onRemove : (path : string) : void => { setRemoveError(""); if (confirmations.remove) setRemoval(path); else void remove(path); },
		onClone : () : void => setAction("clone"),
		onAdd : () : void => setAction("add"),
		onCreate : () : void => setAction("init"),
		onSecret : (path : string, target : string) : void => setAction({ path, target }),
		onRefresh : () : void => setGeneration((current : number) : number => current + 1),
		onOpen : (path : string) : void => { selectSaved(path).catch((error : unknown) : void => setMessage(String(error))); },
		message, repositories, targets
	};
	return <ConfirmationContext.Provider value={confirmations}>
		<TitleBar {...actions} selected={selected} account={account} onAccount={setAccount}
			confirmations={confirmations} onConfirmations={setConfirmations} />
		<ActionMenu />
		{loading ? <p role="status">Loading repositories…</p> : selected ? <Repository key={selected} path={selected} {...actions}
			confirmations={confirmations} onWorktree={open} onLocate={(folder : string) : Promise<void> => selectSaved(selected, folder)} onHome={() : void => setSelected(null)} />
			: <NoRepositoriesView {...actions} />}
		{action === "add" ? <AddExistingRepository onDismissed={() : void => setAction(null)} onAdded={select} />
			: action === "clone" ? <CloneDialog close={close} open={open} />
			: action === "init" ? <OperationDialog action="init" path="" onClose={() : void => setAction(null)}
				onOpen={async (root : string) : Promise<void> => { await select(root); setAction(null); }} />
			: action && <RepositorySecrets {...action} account={account} close={() : void => close("")} />}
		{removal && <DialogStackContext.Provider value={{ isTopMost : true }}>
			<Dialog id="confirm-remove-repository" title="Remove repository" type="warning"
				disabled={removing} loading={removing} dismissDisabled={removing}
				onDismissed={() : void => setRemoval(null)} onSubmit={() : Promise<void> => remove(removal)}>
				<DialogContent>
					<p>Remove this repository from Desktop Rust?</p>
					<p className="selectable-text">{removal}</p>
					<p>All files and Git history will stay on disk.</p>
					{removeError && <p role="alert">{removeError}</p>}
				</DialogContent>
				<DialogFooter><OkCancelButtonGroup okButtonText="Remove" okButtonDisabled={removing} cancelButtonDisabled={removing} /></DialogFooter>
			</Dialog>
		</DialogStackContext.Provider>}
	</ConfirmationContext.Provider>;
};

const theme : MediaQueryList = window.matchMedia("(prefers-color-scheme: dark)");
const updateTheme = () : void => {
	document.body.classList.toggle("theme-dark", theme.matches);
};
theme.addEventListener("change", updateTheme);
updateTheme();
createRoot(document.getElementById("content")!).render(<App />);
