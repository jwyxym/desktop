import React from "react";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";

export interface DiscardRequest {
	branch : string;
	head : string | null;
	files : Record<string, string>;
	all ?: boolean;
	line ?: [number, string];
}

interface Props {
	busy : boolean;
	request : DiscardRequest;
	onDismiss : () => void;
	onSubmit : () => Promise<void>;
}

export const DiscardDialog = ({ busy, request, onDismiss, onSubmit } : Props) : React.JSX.Element => {
	const { files, all, line } = request;
	const names : string[] = Object.keys(files);
	const label : string = line ? "Discard line" : all ? "Discard all changes" : "Discard changes";
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="discard-changes" title={label + "?"} type="warning" onSubmit={onSubmit} onDismissed={onDismiss}
			loading={busy} disabled={busy} dismissDisabled={busy}>
			<DialogContent>
				{all && <p>This includes all {names.length} changed files, even unchecked files and files hidden by the filter.</p>}
				{!all && !line && <p>Discard changes to these {names.length} {names.length === 1 ? "file" : "files"}?</p>}
				<ul>{names.map((name : string) : React.JSX.Element => <li key={name}>{name}</li>)}</ul>
				{line ? <>
					<p>Only this line will change. Added lines are removed and deleted lines are restored.</p>
					<pre>{line[1].split("\n")[line[0]]}</pre>
				</> : <p>Staged and unstaged changes will be lost. Tracked files will be restored to HEAD.
					New files will be removed and may not be recoverable.</p>}
				{!line && <p>Selected submodules return to the commit recorded in HEAD. Tracked changes inside them are discarded;
					untracked files inside submodules are kept.</p>}
				<p><strong>This cannot be undone in Desktop.</strong></p>
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup okButtonText={label} destructive okButtonDisabled={busy} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
