import React, { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";

const closePath : string =
	'M 0,0 0,0.7 4.3,5 0,9.3 0,10 0.7,10 5,5.7 9.3,10 10,10 10,9.3 5.7,5 10,0.7 10,0 9.3,0 5,4.3 0.7,0 Z';
const restorePath : string =
	'm 2,1e-5 0,2 -2,0 0,8 8,0 0,-2 2,0 0,-8 z m 1,1 6,0 0,6 -1,0 0,-5 -5,0 z m -2,2 6,0 0,6 -6,0 z';
const maximizePath : string = 'M 0,0 0,10 10,10 10,0 Z M 1,1 9,1 9,9 1,9 Z';
const minimizePath : string = 'M 0,5 10,5 10,6 0,6 Z';


export const WindowControls = () : React.JSX.Element => {
	const [maximized, setMaximized] = useState<boolean>(false);
	useEffect(() : (() => void) => {
		const update = async () : Promise<void> => {
			if (isTauri()) setMaximized(await getCurrentWindow().isMaximized());
		};
		const resize = () : void => { update().catch(() : void => setMaximized(false)); };
		resize();
		window.addEventListener("resize", resize);
		return () : void => window.removeEventListener("resize", resize);
	}, []);
	const control = (name : string, path : string, click : () => Promise<void>) : React.JSX.Element =>
		<button aria-label={name} className={name.toLowerCase()} onClick={click}>
			<svg width="10" height="10" viewBox="0 0 10 10"><path fillRule="evenodd" d={path} /></svg>
		</button>;
	return <div className="window-controls">
		{control("Minimize", minimizePath, () : Promise<void> => getCurrentWindow().minimize())}
		{control(maximized ? "Restore" : "Maximize", maximized ? restorePath : maximizePath, () : Promise<void> => getCurrentWindow().toggleMaximize())}
		{control("Close", closePath, () : Promise<void> => getCurrentWindow().close())}
	</div>;
};
