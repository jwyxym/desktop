use std::{
	fs::File,
	io::Read,
	path::{Component, Path, PathBuf},
	process::{Child, Command, Output, Stdio},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;

use super::{git, history::run};

const LIMIT: u64 = 16 * 1024 * 1024;

#[derive(Serialize)]
pub struct Image {
	data: String,
	bytes: usize,
}

#[derive(Serialize)]
pub struct Images {
	previous: Option<Image>,
	current: Option<Image>,
}

fn validate(file: &str) -> Result<(), String> {
	if file.is_empty() || Path::new(file).components().any(|part| !matches!(part, Component::Normal(_))) {
		return Err("Invalid image path.".into());
	}
	Ok(())
}

fn image(bytes: Vec<u8>, file: &str) -> Result<Image, String> {
	if bytes.len() as u64 > LIMIT { return Err("Image exceeds the 16 MiB preview limit.".into()); }
	let extension: String = Path::new(file).extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
	let mime: &str = match extension.as_str() {
		"png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif",
		"webp" => "image/webp", "bmp" => "image/bmp", "ico" => "image/x-icon",
		"svg" => "image/svg+xml", "avif" => "image/avif",
		_ => return Err("Unsupported image format.".into()),
	};
	if bytes.starts_with(b"version https://git-lfs.github.com/spec/") {
		return Err("This image is a Git LFS pointer. Download the LFS content to preview it.".into());
	}
	Ok(Image { bytes: bytes.len(), data: format!("data:{mime};base64,{}", STANDARD.encode(bytes)) })
}

fn blob(root: &Path, tree: &str, file: &str) -> Result<Option<Image>, String> {
	let entry: Output = git(root).args(["ls-tree", "-z", tree, "--", file]).output().map_err(|error| error.to_string())?;
	if !entry.status.success() { return Err("Cannot read the image revision.".into()); }
	if entry.stdout.is_empty() { return Ok(None); }
	if !entry.stdout.starts_with(b"100644 blob ") && !entry.stdout.starts_with(b"100755 blob ") {
		return Err("Image preview requires a regular file.".into());
	}
	let object: String = format!("{tree}:{file}");
	let size: u64 = run(git(root).args(["cat-file", "-s", &object]))?.parse().map_err(|_| "Invalid image size.")?;
	if size > LIMIT { return Err("Image exceeds the 16 MiB preview limit.".into()); }
	let mut command: Command = git(root);
	let mut child: Child = command.args(["cat-file", "blob", &object]).stdout(Stdio::piped()).stderr(Stdio::null())
		.spawn().map_err(|error| error.to_string())?;
	let mut bytes: Vec<u8> = Vec::new();
	let read: Result<usize, std::io::Error> = child.stdout.take().ok_or("Cannot read image.")?.take(LIMIT + 1).read_to_end(&mut bytes);
	if read.is_err() || bytes.len() as u64 > LIMIT {
		child.kill().ok();
		child.wait().ok();
		return Err("Cannot read image within the preview limit.".into());
	}
	if !child.wait().map_err(|error| error.to_string())?.success() { return Err("Cannot read image.".into()); }
	image(bytes, file).map(Some)
}

pub fn preview(root: &Path, file: &str, revision: Option<&str>, previous: Option<&str>) -> Result<Images, String> {
	validate(file)?;
	validate(previous.unwrap_or(file))?;
	if let Some(id) = revision {
		if !matches!(id.len(), 40 | 64) || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
			return Err("Invalid image commit.".into());
		}
		let parents: String = run(git(root).args(["rev-list", "--parents", "-n", "1", id, "--"]))?;
		let parent: Option<&str> = parents.split_whitespace().nth(1);
		return Ok(Images {
			previous: parent.map(|tree| blob(root, tree, previous.unwrap_or(file))).transpose()?.flatten(),
			current: blob(root, id, file)?,
		});
	}
	let head: Output = git(root).args(["rev-parse", "--verify", "HEAD"]).output().map_err(|error| error.to_string())?;
	let old: Option<Image> = if head.status.success() { blob(root, "HEAD", previous.unwrap_or(file))? } else { None };
	let path: PathBuf = root.join(file);
	let current: Option<Image> = if path.try_exists().map_err(|error| error.to_string())? {
		let regular: PathBuf = super::conflicts::regular_path(root, file)?;
		let mut bytes: Vec<u8> = Vec::new();
		File::open(regular).map_err(|error| error.to_string())?.take(LIMIT + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
		Some(image(bytes, file)?)
	} else { None };
	Ok(Images { previous: old, current })
}
