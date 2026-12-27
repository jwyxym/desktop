import React, { useEffect, useState } from "react";
import { Button } from "./lib/button";
import { showMenu } from "./lib/action-menu";

export type DiscardLine = (index : number) => void;
export const DiffFind = ({ text, close } : { text : string; close : () => void }) : React.JSX.Element => {
	const [query, setQuery] = useState<string>("");
	const [index, setIndex] = useState<number>(0);
	const [count, setCount] = useState<number>(0);
	useEffect(() : (() => void) => {
		const rows : HTMLElement[] = query ? Array.from(document.querySelectorAll<HTMLElement>(".diff-lines > div"))
			.filter((row : HTMLElement) : boolean => (row.lastChild?.textContent ?? "").toLowerCase().includes(query.toLowerCase())) : [];
		setCount(rows.length);
		const row : HTMLElement | undefined = rows[index % rows.length];
		row?.classList.add("found-line");
		row?.scrollIntoView({ block : "center" });
		return () : void => row?.classList.remove("found-line");
	}, [text, query, index]);
	const step = (by : number) : void => { if (count) setIndex((index + by + count) % count); };
	return <div className="diff-find">
		<input type="search" placeholder="Find in diff" value={query} autoFocus
			onChange={(event : React.ChangeEvent<HTMLInputElement>) : void => { setQuery(event.target.value); setIndex(0); }}
			onKeyDown={(event : React.KeyboardEvent) : void => { if (event.key === "Enter") step(event.shiftKey ? -1 : 1); }} />
		<span>{count ? index % count + 1 : 0} / {count}</span>
		<Button onClick={() : void => step(-1)}>Previous</Button><Button onClick={() : void => step(1)}>Next</Button>
		<Button onClick={close}>Close</Button>
	</div>;
};
export const Diff = React.memo(({ text, onDiscard } : { text : string; onDiscard ?: DiscardLine }) : React.JSX.Element => {
	let left : number = 0;
	let right : number = 0;
	let inHunk : boolean = false;
	const lines : string[] = text.split("\n");
	const patch : boolean = text.startsWith("diff --git ");
	if (patch && !text.includes("\n@@ -")) {
		const binary : boolean = /^(Binary files |GIT binary patch)/m.test(text);
		return <div className="diff-lines"><p>{binary ? "Binary file. No text preview available." : "No text changes."}</p></div>;
	}
	return <div className="diff-lines selectable-text">
		{lines.slice(0, 5000).map((line : string, i : number) : React.JSX.Element | null => {
			const match : RegExpMatchArray | null = line.match(/^@@ -(\d+).*? \+(\d+)/);
			if (line.startsWith("diff --git ")) inHunk = false;
			if (match) {
				left = Number(match[1]);
				right = Number(match[2]);
				inHunk = true;
			}
			// Keep the original patch indices for single-line discard.
			if (!inHunk && (patch || /^(index |--- |\+\+\+ )/.test(line))) return null;
			const code : boolean = inHunk && /^[ +\-]/.test(line);
			const added : boolean = code && line[0] === "+";
			const removed : boolean = code && line[0] === "-";
			return <div key={i} className={match ? "hunk" : added ? "added" : removed ? "deleted" : ""}
				onContextMenu={onDiscard && (added || removed) ? (event : React.MouseEvent) : void => showMenu(event, [
					{ label : "Discard line…", run : () : void => onDiscard(i) },
				]) : undefined}>
				<span>{code && !added ? left++ : ""}</span><span>{code && !removed ? right++ : ""}</span>
				<code>{match ? line.replace(/^(@@ .*? @@).*$/, "$1") : line}</code>
			</div>;
		})}
		{lines.length > 5000 && <p>Preview limited to 5,000 lines.</p>}
	</div>;
});
