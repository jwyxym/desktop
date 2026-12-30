import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { TabBar } from "./tab-bar";

export const isImage = (file : string) : boolean => /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif)$/i.test(file);
interface ImageData { data : string; bytes : number; }
interface Images { previous : ImageData | null; current : ImageData | null; }
interface Size { width : number; height : number; }
interface Props { path : string; file : string; revision ?: string; previous ?: string | null; refresh ?: unknown; }
const bytes = (value : number) : string => value < 1024 ? value + " B" : (value / 1024).toFixed(1) + " KiB";

const Comparison = ({ images } : { images : Images }) : React.JSX.Element => {
	const [mode, setMode] = useState<number>(0);
	const [amount, setAmount] = useState<number>(50);
	const [sizes, setSizes] = useState<Record<string, Size>>({});
	const [failed, setFailed] = useState<boolean>(false);
	const { previous, current } = images;
	const both : boolean = !!previous && !!current;
	const picture = (item : ImageData, side : string) : React.JSX.Element =>
		<img src={item.data} alt={side === "previous" ? "Before change" : "After change"} draggable={false}
			onError={() : void => setFailed(true)} onLoad={(event : React.SyntheticEvent<HTMLImageElement>) : void => {
				const image : HTMLImageElement = event.currentTarget;
				setSizes((old : Record<string, Size>) : Record<string, Size> => ({
					...old, [side] : { width : image.naturalWidth, height : image.naturalHeight },
				}));
			}} />;
	const info = (item : ImageData, side : string) : React.JSX.Element =>
		<footer>W: {sizes[side]?.width ?? "—"} px · H: {sizes[side]?.height ?? "—"} px · Size: {bytes(item.bytes)}</footer>;
	const width : number = Math.max(sizes.previous?.width ?? 1, sizes.current?.width ?? 1);
	const height : number = Math.max(sizes.previous?.height ?? 1, sizes.current?.height ?? 1);
	return <div className="image-diff">
		{both && <TabBar selectedIndex={mode} onTabClicked={setMode}>
			<span>2-up</span><span>Swipe</span><span>Onion skin</span><span>Difference</span>
		</TabBar>}
		{failed && <p role="alert">This image could not be decoded by the browser.</p>}
		<div className="image-diff-body">
			{!both || mode === 0 ? <div className="image-two-up">
				{previous && <section className="image-before"><h3>Deleted</h3><div className="image-checker">{picture(previous, "previous")}</div>{info(previous, "previous")}</section>}
				{current && <section className="image-after"><h3>Added</h3><div className="image-checker">{picture(current, "current")}</div>{info(current, "current")}</section>}
			</div> : <div className="image-overlay-wrap">
				<div className="image-overlay image-checker" style={{ width : "min(100%, " + width + "px)", aspectRatio : width + " / " + height }}>
					{picture(previous!, "previous")}
					<div className="image-layer" style={mode === 1 ? { clipPath : "inset(0 " + (100 - amount) + "% 0 0)" } :
						mode === 2 ? { opacity : amount / 100 } : { mixBlendMode : "difference" }}>
						{picture(current!, "current")}
					</div>
					{mode === 1 && <i className="image-divider" style={{ left : amount + "%" }} />}
				</div>
				<div className="image-comparison-info"><span>Before</span><span>After</span></div>
			</div>}
			{both && (mode === 1 || mode === 2) && <label className="image-slider">
				{mode === 1 ? "Reveal" : "Opacity"}
				<input aria-label={mode === 1 ? "Reveal after image" : "After image opacity"} type="range" min={0} max={100} value={amount}
					onChange={(event : React.ChangeEvent<HTMLInputElement>) : void => setAmount(Number(event.currentTarget.value))} />
				{amount}%
			</label>}
			{both && <p className="image-summary">Diff: {current!.bytes === previous!.bytes ? "No size difference" :
				(current!.bytes > previous!.bytes ? "+" : "−") + bytes(Math.abs(current!.bytes - previous!.bytes))}</p>}
			{!previous && !current && <p>No image found at this path.</p>}
		</div>
	</div>;
};

export const ImageDiff = ({ path, file, revision, previous, refresh } : Props) : React.JSX.Element => {
	const [result, setResult] = useState<{ key : string; images ?: Images; error ?: string } | null>(null);
	const key : string = JSON.stringify([path, file, revision, previous]);
	useEffect(() : (() => void) => {
		let active : boolean = true;
		setResult(null);
		invoke<Images>("image_diff", { path, file, revision : revision ?? null, previous : previous ?? null })
			.then((images : Images) : void => { if (active) setResult({ key, images }); })
			.catch((error : unknown) : void => { if (active) setResult({ key, error : String(error) }); });
		return () : void => { active = false; };
	}, [path, file, revision, previous, key, refresh]);
	if (result?.key !== key) return <div className="image-diff"><p role="status">Loading images…</p></div>;
	if (result.error) return <div className="image-diff"><p role="alert">{result.error}</p></div>;
	return <Comparison key={key} images={result.images!} />;
};
