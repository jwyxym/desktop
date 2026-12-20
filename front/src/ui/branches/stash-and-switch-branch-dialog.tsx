import React, { useState } from "react";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { OkCancelButtonGroup } from "../dialog/ok-cancel-button-group";

export type Strategy = "leave" | "bring";
export interface Destination {
	target : string;
	remote : boolean;
	pull ?: { source : string; number : number; sha : string };
}

interface Props {
	branch : string;
	target : string;
	canStash : boolean;
	busy : boolean;
	onDismiss : () => void;
	onSwitch : (strategy : Strategy) => Promise<void>;
}

export const StashAndSwitchBranch = ({ branch, target, canStash, busy, onDismiss, onSwitch } : Props) : React.JSX.Element => {
	const [choice, setChoice] = useState<Strategy>(canStash ? "leave" : "bring");
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="stash-changes" title="Switch branch" onSubmit={() : Promise<void> => onSwitch(choice)}
			onDismissed={onDismiss} loading={busy} disabled={busy} dismissDisabled={busy}>
			<DialogContent>
				<fieldset className="vertical-segmented-control">
					<legend>You have changes on this branch. What would you like to do with them?</legend>
					<label>
						<input type="radio" name="strategy" checked={choice === "leave"} disabled={!canStash || busy}
							onChange={() : void => setChoice("leave")} />
						<span><strong>Leave my changes on {branch}</strong>
							<small>{canStash ? "Stash all changes, including untracked files. Restore them from Changes when you return."
								: "Stashing requires a local branch with a commit."}</small></span>
					</label>
					<label>
						<input type="radio" name="strategy" checked={choice === "bring"} disabled={busy}
							onChange={() : void => setChoice("bring")} />
						<span><strong>Bring my changes to {target}</strong>
							<small>Your work will follow you unless the switch would overwrite local changes.</small></span>
					</label>
				</fieldset>
			</DialogContent>
			<DialogFooter>
				<OkCancelButtonGroup okButtonText="Switch branch" okButtonDisabled={busy} cancelButtonDisabled={busy} />
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
