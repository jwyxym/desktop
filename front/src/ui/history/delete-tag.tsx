import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog, DialogStackContext } from "../dialog/dialog";
import { DialogContent } from "../dialog/content";
import { DialogFooter } from "../dialog/footer";
import { Button } from "../lib/button";

type Source = "local" | "origin" | "upstream";
const sources : Source[] = ["local", "origin", "upstream"];
interface TagList {
	destination : string;
	tags : Record<string, string>;
}
type Status = TagList | string | null;
interface Props {
	path : string;
	sha : string;
	dismiss : (message : string) => void;
}

const tagId = (result : Status | undefined, name : string) : string | undefined =>
	result && typeof result !== "string" && Object.prototype.hasOwnProperty.call(result.tags, name)
		? result.tags[name] : undefined;

export const DeleteTag = ({ path, sha, dismiss } : Props) : React.JSX.Element => {
	const [results, setResults] = useState<Partial<Record<Source, Status>>>({});
	const [choice, setChoice] = useState<string>("");
	const [selected, setSelected] = useState<Source[]>(["local"]);
	const [revision, setRevision] = useState<number>(0);
	const [busy, setBusy] = useState<boolean>(false);
	const [failure, setFailure] = useState<string>("");
	const [done, setDone] = useState<string>("");
	useEffect(() : (() => void) => {
		let active : boolean = true;
		for (const source of sources) {
			const report = (result : Status) : void => {
				if (active) setResults((previous : Partial<Record<Source, Status>>) : Partial<Record<Source, Status>> =>
					({ ...previous, [source] : result }));
			};
			invoke<TagList | null>("commit_tags", { path, sha, source })
				.then(report).catch((error : unknown) : void => report(String(error)));
		}
		return () : void => { active = false; };
	}, [path, sha, revision]);
	const names : string[] = [...new Set(sources.flatMap((source : Source) : string[] => {
		const result : Status | undefined = results[source];
		return result && typeof result !== "string" ? Object.keys(result.tags) : [];
	}))];
	const name : string = choice || names[0] || "";
	const targets : Source[] = selected.filter((source : Source) : boolean => !!tagId(results[source], name));
	const pending : boolean = sources.some((source : Source) : boolean => results[source] === undefined);
	const refresh = () : void => {
		setResults({});
		setChoice("");
		setSelected(["local"]);
		setFailure("");
		setRevision((previous : number) : number => previous + 1);
	};
	const remove = async () : Promise<void> => {
		if (busy || !targets.length || failure) return;
		setBusy(true);
		const deleted : Source[] = [];
		// Keep the local tag if any requested push fails.
		for (const source of (["origin", "upstream", "local"] as Source[])) {
			if (!targets.includes(source)) continue;
			const result : Status | undefined = results[source];
			if (!result || typeof result === "string") continue;
			try {
				await invoke("delete_tag", { path, sha, source, name, oid : result.tags[name], destination : result.destination });
				deleted.push(source);
			} catch (reason : unknown) {
				setFailure(source + ": " + String(reason) + " Refresh to check the current tags.");
				setBusy(false);
				break;
			}
		}
		const message : string = deleted.length ? "Deleted " + name + " from " + deleted.join(", ") + "." : "";
		if (deleted.length === targets.length) dismiss(message);
		else if (message) setDone(message);
	};
	return <DialogStackContext.Provider value={{ isTopMost : true }}>
		<Dialog id="delete-tag" title="Delete tag" type="warning" onDismissed={() : void => dismiss(done)}
			disabled={busy} dismissDisabled={busy} loading={busy}>
			<DialogContent>
				<p>Choose a tag on commit <strong>{sha.slice(0, 8)}</strong> and where to delete it.</p>
				{names.length ? <select aria-label="Tag" value={name} disabled={!!failure} onChange={(event : React.ChangeEvent<HTMLSelectElement>) : void => {
					setChoice(event.target.value);
					setSelected(["local"]);
				}}>
					{names.map((tag : string) : React.JSX.Element => <option key={tag} value={tag}>{tag}</option>)}
				</select> : <p role="status">{pending ? "Checking tags…" : "No matching tags found."}</p>}
				{sources.map((source : Source) : React.JSX.Element => {
					const result : Status | undefined = results[source];
					const available : boolean = !!tagId(result, name);
					const status : string = result === undefined ? "Checking…" : result === null ? "Not configured" :
						typeof result === "string" ? result : available ? "" : "Not on this commit";
					return <label key={source}>
						<input type="checkbox" disabled={!available || !!failure} checked={targets.includes(source)}
							onChange={(event : React.ChangeEvent<HTMLInputElement>) : void => {
								setChoice(name);
								setSelected(event.target.checked ? [...targets, source] : targets.filter((item : Source) : boolean => item !== source));
							}} />
						{source === "local" ? "Delete local tag" : "Delete from " + source}
						{status && <small>{status}</small>}
					</label>;
				})}
				{targets.some((target : Source) : boolean => target !== "local") && <p>Deleting a remote tag affects everyone using that repository.</p>}
				{done && <p role="status">{done}</p>}
				{failure && <p role="alert">{failure}</p>}
			</DialogContent>
			<DialogFooter>
				<Button onClick={refresh}>Refresh</Button>
				<div className="button-group">
					<Button className="delete-confirm" disabled={!targets.length || !!failure} onClick={remove}>Delete</Button>
					<Button onClick={() : void => dismiss(done)}>Cancel</Button>
				</div>
			</DialogFooter>
		</Dialog>
	</DialogStackContext.Provider>;
};
