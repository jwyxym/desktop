import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export interface MenuAction {
	label : string;
	disabled ?: boolean;
	separator ?: boolean;
	hint ?: string;
	run : () => void | Promise<void>;
}
interface Popup {
	x : number;
	y : number;
	items : MenuAction[];
}

export const showMenu = (event : React.MouseEvent, items : MenuAction[]) : void => {
	event.preventDefault();
	event.stopPropagation();
	const rect : DOMRect = event.currentTarget.getBoundingClientRect();
	const anchored : boolean = event.type === "click" || (!event.clientX && !event.clientY);
	const detail : Popup = { items, x : anchored ? rect.left : event.clientX, y : anchored ? rect.bottom : event.clientY };
	window.dispatchEvent(new CustomEvent("desktop-menu", { detail }));
};

export const copyAction = (label : string, text : string) : MenuAction => ({
	label, run : () : Promise<void> => navigator.clipboard.writeText(text)
});

export const ActionMenu = () : React.JSX.Element | null => {
	const [popup, setPopup] = useState<Popup | null>(null);
	const [error, setError] = useState<string>("");
	const menu : React.RefObject<HTMLDivElement> = useRef<HTMLDivElement>(null);
	useEffect(() : (() => void) => {
		const show = (event : Event) : void => setPopup((event as CustomEvent<Popup>).detail);
		const close = () : void => setPopup(null);
		const outside = (event : PointerEvent) : void => {
			if (!menu.current?.contains(event.target as Node)) close();
		};
		const context = (event : MouseEvent) : void => {
			event.preventDefault();
			if (event.target instanceof Element && event.target.closest("input, textarea, .selectable-text")) {
				void invoke("edit_context_menu").catch((reason : unknown) : void => setError(String(reason)));
			}
		};
		window.addEventListener("desktop-menu", show);
		window.addEventListener("blur", close);
		window.addEventListener("resize", close);
		document.addEventListener("pointerdown", outside, true);
		document.addEventListener("contextmenu", context);
		return () : void => {
			window.removeEventListener("desktop-menu", show);
			window.removeEventListener("blur", close);
			window.removeEventListener("resize", close);
			document.removeEventListener("pointerdown", outside, true);
			document.removeEventListener("contextmenu", context);
		};
	}, []);
	useLayoutEffect(() : void => {
		const el : HTMLDivElement | null = menu.current;
		if (!el || !popup) return;
		el.style.left = Math.max(0, Math.min(popup.x, innerWidth - el.offsetWidth - 4)) + "px";
		el.style.top = Math.max(0, Math.min(popup.y, innerHeight - el.offsetHeight - 4)) + "px";
		el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
	}, [popup]);
	if (error) return <button className="action-menu" onClick={() : void => setError("")}>{error} ×</button>;
	if (!popup) return null;
	return <div role="menu" className="action-menu" ref={menu}
		onBlur={(event : React.FocusEvent<HTMLDivElement>) : void => {
			if (!event.currentTarget.contains(event.relatedTarget)) setPopup(null);
		}}
		onKeyDown={(event : React.KeyboardEvent<HTMLDivElement>) : void => {
			event.stopPropagation();
			if (event.key === "Escape") setPopup(null);
			if (event.key === "ArrowDown" || event.key === "ArrowUp") {
				event.preventDefault();
				const buttons : HTMLButtonElement[] = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
				if (!buttons.length) return;
				const index : number = buttons.indexOf(document.activeElement as HTMLButtonElement);
				buttons[(index + buttons.length + (event.key === "ArrowDown" ? 1 : -1)) % buttons.length].focus();
			}
		}}>
		{popup.items.map((item : MenuAction) : React.JSX.Element =>
			<React.Fragment key={item.label}>
			{item.separator && <hr role="separator" />}
			<button role="menuitem" disabled={item.disabled} title={item.hint} onClick={async () : Promise<void> => {
				setPopup(null);
				try { await item.run(); } catch (reason : unknown) { setError(String(reason)); }
			}}>{item.label}</button>
			</React.Fragment>)}
	</div>;
};
