import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Diff, DiffFind } from "../diff";
import { ImageDiff, isImage } from "../image-diff";
import { copyAction, showMenu } from "../lib/action-menu";
import { Octicon, diffAdded, diffModified, diffRemoved, gitCommit } from "../octicons";
import type { Commit } from "./commit-list";
import { openInEditor } from "../repositories-list/repositories-list";

interface ChangedFile {
	path : string;
	previous : string | null;
	status : string;
}

interface CommitFiles {
	files : ChangedFile[];
	additions : number;
	deletions : number;
}

interface Props {
	path : string;
	commit : Commit;
	finding : boolean;
	closeFind : () => void;
}

const statuses : Record<string, string> = {
	A : "Added", M : "Modified", D : "Deleted", R : "Renamed", C : "Copied", T : "Type changed",
};

const FileList = React.memo(({ files, selected, select, open } : {
	files : ChangedFile[];
	selected : number;
	select : (index : number) => void;
	open : (file : string) => void;
}) : React.JSX.Element => {
	const navigate = (event : React.KeyboardEvent<HTMLDivElement>) : void => {
		const positions : Record<string, number> = { ArrowUp : selected - 1, ArrowDown : selected + 1, Home : 0, End : files.length - 1 };
		if (!(event.key in positions)) return;
		event.preventDefault();
		const index : number = Math.max(0, Math.min(files.length - 1, positions[event.key]));
		select(index);
		(event.currentTarget.children[index] as HTMLButtonElement)?.focus();
	};
	return <div className="workspace-list committed-files" role="listbox" aria-label="Changed files" onKeyDown={navigate}>
		{files.map((item : ChangedFile, index : number) : React.JSX.Element => {
			const status : string = statuses[item.status] ?? "Modified";
			const name : string = item.previous ? item.previous + " → " + item.path : item.path;
			return <button key={item.path} type="button" role="option" aria-selected={selected === index}
				tabIndex={selected === index ? 0 : -1} className={selected === index ? "current" : ""}
				title={status + " · " + name} aria-label={status + " " + name} onClick={() : void => select(index)}
				onDoubleClick={() : void => open(item.path)}
				onContextMenu={(event : React.MouseEvent) : void => showMenu(event, [copyAction("Copy path", item.path)])}>
				<span><bdi>{name}</bdi></span>
				{item.previous ? <strong aria-hidden="true">→</strong> :
					<Octicon className={status.toLowerCase()} symbol={item.status === "A" ? diffAdded : item.status === "D" ? diffRemoved : diffModified} />}
			</button>;
		})}
	</div>;
});

export const CommitDetails = ({ path, commit, finding, closeFind } : Props) : React.JSX.Element => {
	const [revision, summary, author] : Commit = commit;
	const [details, setDetails] = useState<CommitFiles | null>(null);
	const [error, setError] = useState<string>("");
	const [openError, setOpenError] = useState<string>("");
	const [selected, select] = useState<number>(0);
	const [preview, setPreview] = useState<{ file : ChangedFile; text : string } | null>(null);
	const file : ChangedFile | undefined = details?.files[selected];
	const text : string = preview && preview.file === file ? preview.text : "Loading diff…";
	useEffect(() : (() => void) => {
		let active : boolean = true;
		invoke<CommitFiles>("list_commit_files", { path, revision }).then((result : CommitFiles) : void => {
			if (active) setDetails(result);
		}).catch((reason : unknown) : void => { if (active) setError(String(reason)); });
		return () : void => { active = false; };
	}, [path, revision]);
	useEffect(() : (() => void) | undefined => {
		if (!file || isImage(file.path)) return;
		let active : boolean = true;
		invoke<string>("commit_file_diff", { path, revision, file : file.path, previous : file.previous })
			.then((patch : string) : void => {
				if (active) setPreview({ file, text : patch || "No text changes." });
			}).catch((reason : unknown) : void => { if (active) setPreview({ file, text : String(reason) }); });
		return () : void => { active = false; };
	}, [path, revision, file]);
	return <section className="workspace-preview commit-details">
		<div className="commit-summary selectable-text">
			<strong title={summary}>{summary}</strong>
			<div><span>{author}</span><Octicon symbol={gitCommit} /><code title={revision}>{revision.slice(0, 8)}</code>
				{details && <><b className="insertions">+{details.additions}</b><b className="removals">−{details.deletions}</b></>}
			</div>
		</div>
		{openError && <div className="workspace-notice" role="alert">{openError}</div>}
		{error ? <p role="alert">{error}</p> : !details ? <h2>Loading changed files…</h2> :
			!file ? <h2>No files changed in this commit</h2> : <div className="commit-panes">
				<div className="commit-file-column">
					<header>{details.files.length} changed {details.files.length === 1 ? "file" : "files"}</header>
					<FileList files={details.files} selected={selected} select={select} open={(name : string) : void => {
						setOpenError("");
						void openInEditor(path, false, name).catch((reason : unknown) : void => setOpenError(String(reason)));
					}} />
				</div>
				<section className="workspace-preview">
					<header className="selectable-text" title={file.path}>{file.path}</header>
					{finding && !isImage(file.path) && <DiffFind text={text} close={closeFind} />}
					{isImage(file.path) ? <ImageDiff path={path} file={file.path} revision={revision} previous={file.previous} /> :
						<Diff key={file.path} text={text} />}
				</section>
			</div>}
	</section>;
};
