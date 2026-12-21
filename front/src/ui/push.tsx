import { githubError, reconnect, signInRequired } from "./window/github-session";
import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "./dialog/dialog";
import { DialogContent } from "./dialog/content";
import { DialogFooter } from "./dialog/footer";
import { OkCancelButtonGroup } from "./dialog/ok-cancel-button-group";

export interface PushStatus {
	cached : boolean;
	remote : string;
	branch : string;
	target : string;
	head : string;
	destination : string;
	tip : string | null;
	ahead : number;
	upstream : { ahead : number; behind : number } | null;
	unpublished : string[];
	blocked : boolean;
	tags : Record<string, string>;
	conflicts : string[];
}

export const branchPending = (status : PushStatus) : boolean => !status.blocked && status.tip !== status.head;

export const pushSelection = async (path : string, status : PushStatus, branch : boolean, tags : string[]) : Promise<void> => {
	const { head, branch : local, target, destination, tip } = status;
	const selected : Record<string, string> = Object.fromEntries(tags.map((name : string) : [string, string] => [name, status.tags[name]]));
	try {
		await invoke("push_repository", { path, request : { head, branch : local, target, destination, tip, include_branch : branch, tags : selected } });
	} catch (reason : unknown) {
		throw githubError(reason);
	}
};

interface Props {
	path : string;
	status : PushStatus;
	close : (message ?: string) => void;
}

export const PushDialog = ({ path, status, close } : Props) : React.JSX.Element => {
	const names : string[] = Object.keys(status.tags);
	const [branch, setBranch] = useState<boolean>(branchPending(status));
	const [tags, setTags] = useState<string[]>(names.length === 1 && !branchPending(status) ? names : []);
	const [busy, setBusy] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const ready : boolean = !busy && (branch || tags.length > 0);
	const submit = async () : Promise<void> => {
		if (!ready) return;
		setBusy(true);
		setError("");
		try {
			await pushSelection(path, status, branch, tags);
			close("Pushed to " + status.remote + ".");
		} catch (reason : unknown) {
			if (reason === signInRequired) {
				close();
				reconnect();
				return;
			}
			setError(String(reason));
			setBusy(false);
		}
	};
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="push-repository" title={"Push to " + status.remote} onSubmit={submit} onDismissed={() : void => close()}
			loading={busy} disabled={busy} dismissDisabled={busy}>
			<DialogContent>
				{status.cached && <p>Based on the last fetched state. The remote branch will be checked again before pushing. Tag status is unavailable.</p>}
				{branchPending(status) && <label>
					<input type="checkbox" checked={branch} onChange={() : void => setBranch(!branch)} />
					{status.tip ? "Push" : "Publish"} {status.branch} → {status.remote}/{status.target} ({status.ahead} {status.ahead === 1 ? "commit" : "commits"})
				</label>}
				{status.blocked && <p>The remote branch has changes. Only tags can be pushed here.</p>}
				{names.length > 0 && <>
					<p>Tags on this branch that are missing from {status.remote}</p>
					<div className="push-tags">{names.map((name : string) : React.JSX.Element =>
						<label key={name}><input type="checkbox" checked={tags.includes(name)}
							onChange={(event : React.ChangeEvent<HTMLInputElement>) : void => setTags(event.target.checked
								? [...tags, name] : tags.filter((item : string) : boolean => item !== name))} />{name}</label>)}</div>
					<small>Pushing a tag publishes its commit history and may trigger a release.</small>
				</>}
				{status.conflicts.length > 0 && <p>Already exists with a different target, skipped: {status.conflicts.join(", ")}</p>}
				{error && <p role="alert">{error}</p>}
			</DialogContent>
			<DialogFooter><OkCancelButtonGroup okButtonText="Push" okButtonDisabled={!ready} cancelButtonDisabled={busy} /></DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
