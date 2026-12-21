import { ConfirmationContext, ImmediateAction, type Confirmations } from "../window/settings";
import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { copyAction, showMenu } from "../lib/action-menu";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";
import { TextBox } from "../lib/text-box";
import { DeleteTag } from "./delete-tag";
import { Octicon, arrowUp } from "../octicons";
import { relativeTime } from "../lib/relative-time";
import type { PushStatus } from "../push";

export type Commit = [sha : string, title : string, author : string, timestamp : number];
export interface HistoryMetadata {
	undoable : boolean;
	parents : Record<string, string[]>;
	tags : Record<string, string[]>;
	linear : string[];
	resettable : string[];
	unpublished : string[];
}
interface Props {
	path : string;
	push : PushStatus | null;
	github : boolean;
	selected : string | null;
	onSelect : (sha : string) => void;
	onUndo ?: () => void;
	checking : boolean;
	onRefresh : (message : string, changes : boolean) => void;
	workspace : {
		branch : string;
		head : string | null;
		branches : string[];
		history : Commit[];
		metadata : HistoryMetadata;
	};
}

const labels = {
	reset : "Reset to commit…",
	checkout : "Checkout commit",
	reorder : "Reorder commit",
	revert : "Revert changes in commit",
	branch : "Create branch from commit",
	tag : "Create Tag…",
	cherry_pick : "Cherry-pick commit…",
} as const;
type Kind = keyof typeof labels;
interface Selection {
	kind : Kind;
	commit : Commit;
}

export const CommitList = (props : Props) : React.JSX.Element => {
	const { branch, branches, head, history, metadata } = props.workspace;
	const [selection, setSelection] = useState<Selection | null>(null);
	const [tagCommit, setTagCommit] = useState<string | null>(null);
	const attached : boolean = branches.includes(branch);
	const menu = (event : React.MouseEvent, commit : Commit) : void => {
		const [sha, title] : Commit = commit;
		const tags : string[] = metadata.tags[sha] ?? [];
		const choose = (kind : Kind) => () : void => setSelection({ kind, commit });
		props.onSelect(sha);
		showMenu(event, [
			{ label : "Undo commit…", disabled : sha !== head || !props.onUndo,
				hint : sha !== head ? "Only the latest commit can be undone" :
					props.checking ? "Checking remote status. Reopen this menu after the check." :
					!attached ? "Check out a local branch first" : "Undo the latest unpushed commit and keep your changes",
				run : () : void => { if (sha === head) props.onUndo?.(); } },
			{ label : labels.reset, run : choose("reset"), disabled : !attached || !metadata.resettable.includes(sha),
				hint : "Reset only unpublished commits on the current branch" },
			{ label : labels.checkout, run : choose("checkout"), disabled : sha === head },
			{ label : labels.reorder, run : choose("reorder"), disabled : !attached || metadata.linear.length < 2 || !metadata.linear.includes(sha),
				hint : "Reorder within the current linear history" },
			{ label : labels.revert, run : choose("revert"), disabled : !attached },
			{ label : labels.branch, run : choose("branch"), separator : true },
			{ label : labels.tag, run : choose("tag") },
			{ label : "Delete tag…", run : () : void => setTagCommit(sha) },
			{ label : labels.cherry_pick, run : choose("cherry_pick"), disabled : !branches.some((name : string) : boolean => name !== branch),
				hint : "Apply to another local branch" },
			{ ...copyAction("Copy SHA", sha), separator : true },
			{ ...copyAction(tags.length > 1 ? "Copy tags" : "Copy tag", tags.join(" ")), disabled : !tags.length },
			copyAction("Copy summary", title),
			{ label : "View on GitHub", disabled : !props.github || metadata.unpublished.includes(sha),
				run : () : Promise<void> => invoke("view_commit_on_github", { path : props.path, sha }) },
		]);
	};
	return <>
		<div className="workspace-list history">
			{history.map((commit : Commit) : React.JSX.Element => {
				const [sha, title, author, timestamp] : Commit = commit;
				const date : Date = new Date(timestamp * 1000);
				const tags : string[] = metadata.tags[sha] ?? [];
				const remote : string = props.push?.remote ?? "origin";
				const pending : boolean = (props.push?.unpublished ?? metadata.unpublished).includes(sha);
				const pendingTags : string[] = tags.filter((tag : string) : boolean => !!props.push && Object.prototype.hasOwnProperty.call(props.push.tags, tag));
				const hint : string = [
					pending ? "Commit not pushed to " + remote : "",
					pendingTags.length ? "Tags not pushed to " + remote + ": " + pendingTags.join(", ") : "",
				].filter(Boolean).join("\n");
				return <button key={sha} className={props.selected === sha ? "current" : ""}
					onClick={() : void => props.onSelect(sha)} onContextMenu={(event : React.MouseEvent) : void => menu(event, commit)}>
					{hint && <i className="unpushed-indicator" role="img" aria-label={hint} title={hint}><Octicon symbol={arrowUp} /></i>}
					<span>{title}</span>
					{tags.length > 0 && <b className="commit-tag" title={tags.join(", ")}>{tags.join(", ")}</b>}
					<small title={author + " · " + date.toLocaleString()}>{author} · <time>{relativeTime(timestamp)}</time></small>
				</button>;
			})}
		</div>
		{selection && <HistoryDialog {...props} {...selection} dismiss={() : void => setSelection(null)} />}
		{tagCommit && <DeleteTag path={props.path} sha={tagCommit} dismiss={(message : string) : void => {
			setTagCommit(null);
			if (message) props.onRefresh(message, false);
		}} />}
	</>;
};

const HistoryDialog = ({ path, workspace, kind, commit, dismiss, onRefresh } : Props & Selection & { dismiss : () => void }) : React.JSX.Element => {
	const { branch, head, branches, metadata, history } = workspace;
	const [sha, title] : Commit = commit;
	const [input, setInput] = useState<string>("");
	const [mainline, setMainline] = useState<number>(1);
	const [busy, setBusy] = useState<boolean>(false);
	const parents : string[] = metadata.parents[sha] ?? [];
	const merge : boolean = parents.length > 1 && (kind === "revert" || kind === "cherry_pick");
	const named : boolean = kind === "branch" || kind === "tag";
	const ready : boolean = !(named || kind === "cherry_pick" || kind === "reorder") || !!input.trim();
	const descriptions : Record<Kind, string> = {
		reset : "Move " + branch + " to this commit. Files stay on disk and later changes become unstaged.",
		checkout : "Check out this commit in detached HEAD mode. Create a branch to keep any new commits.",
		reorder : "Move this commit within " + branch + ". This rewrites commit IDs and may require a force push if already published.",
		revert : "Create a new commit on " + branch + " that reverses these changes.",
		branch : "Create and switch to a new local branch starting at this commit.",
		tag : "Create a local tag at this commit. It will not be pushed.",
		cherry_pick : "Switch to the selected branch and apply this commit. You will remain on the target branch.",
	};
	const submit = async () : Promise<void> => {
		if (!ready || busy) return;
		setBusy(true);
		try {
			const action : Record<string, string | number | null> = { kind };
			if (named) action.name = input.trim();
			if (kind === "cherry_pick") action.target = input;
			if (kind === "reorder") action.position = Number(input);
			if (merge) action.mainline = mainline;
			await invoke("history_action", { path, head, branch, sha, action });
			onRefresh(labels[kind].replace("…", "") + " completed · " + sha.slice(0, 8), kind === "reset");
		} catch (reason : unknown) {
			onRefresh(String(reason), false);
		} finally {
			dismiss();
		}
	};
	const confirmations : Confirmations = React.useContext(ConfirmationContext);
	if ((kind === "checkout" || kind === "reset" || kind === "revert") && !merge && !confirmations[kind]) return <ImmediateAction submit={submit} />;
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="history-operation" title={labels[kind].replace("…", "")} onDismissed={dismiss} onSubmit={submit}
			disabled={busy} dismissDisabled={busy} loading={busy} type={kind === "reset" || kind === "reorder" ? "warning" : "normal"}>
			<DialogContent>
				<p className="selectable-text"><strong>{title}</strong><br /><code>{sha}</code></p>
				<p>{descriptions[kind]}</p>
				{named && <TextBox label={kind === "branch" ? "Branch name" : "Tag name"} value={input} onValueChanged={setInput} autoFocus required />}
				{kind === "cherry_pick" && <label>Target branch
					<select required value={input} onChange={(event : React.ChangeEvent<HTMLSelectElement>) : void => setInput(event.target.value)}>
						<option disabled value="">Choose a branch</option>
						{branches.filter((name : string) : boolean => name !== branch).map((name : string) : React.JSX.Element =>
							<option key={name} value={name}>{name}</option>)}
					</select>
				</label>}
				{kind === "reorder" && <label>New position (newest first)
					<select required value={input} onChange={(event : React.ChangeEvent<HTMLSelectElement>) : void => setInput(event.target.value)}>
						<option disabled value="">Choose a position</option>
						{metadata.linear.map((id : string, index : number) : React.JSX.Element =>
							<option key={id} value={index} disabled={id === sha}>
								{index + 1} · {id.slice(0, 8)} · {history.find(([key] : Commit) : boolean => key === id)?.[1]}
							</option>)}
					</select>
				</label>}
				{merge && <label>Mainline parent
					<select value={mainline} onChange={(event : React.ChangeEvent<HTMLSelectElement>) : void => setMainline(Number(event.target.value))}>
						{parents.map((id : string, index : number) : React.JSX.Element =>
							<option key={id} value={index + 1}>{index + 1} · {id.slice(0, 12)}</option>)}
					</select>
				</label>}
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup okButtonText={labels[kind].replace("…", "")} okButtonDisabled={!ready || busy} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
