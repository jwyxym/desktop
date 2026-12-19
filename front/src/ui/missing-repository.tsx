import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { UiView } from "./ui-view";
import { Button } from "./lib/button";
import { Row } from "./lib/row";

interface Props {
	path : string;
	name : string;
	onLocate : (folder : string) => Promise<void>;
	onRemove : () => void;
	onRetry : () => void;
	checking : boolean;
}

export const MissingRepository = (props : Props) : React.JSX.Element => {
	const [locating, setLocating] = useState<boolean>(false);
	const [error, setError] = useState<string>("");
	const busy : boolean = locating || props.checking;
	const locate = async () : Promise<void> => {
		setLocating(true);
		setError("");
		try {
			const folder : string | null = await invoke("choose_existing_repository");
			if (folder) await props.onLocate(folder);
		} catch (reason : unknown) {
			setError(String(reason));
		} finally {
			setLocating(false);
		}
	};
	return <UiView id="missing-repository-view">
		<div className="title-container">
			<div className="title">Can't find "{props.name}"</div>
			<div className="details">
				It was last seen at <span className="path selectable-text">{props.path}</span>.{" "}
				<button className="check-again" disabled={busy} onClick={() : void => {
					setError("");
					props.onRetry();
				}}>{props.checking ? "Checking…" : "Check again"}</button>
			</div>
		</div>
		<Row>
			<Button type="submit" disabled={busy} onClick={locate}>Locate…</Button>
			<Button disabled={busy} onClick={props.onRemove}>Remove</Button>
		</Row>
		{error && <p role="alert" className="selectable-text">{error}</p>}
	</UiView>;
};
