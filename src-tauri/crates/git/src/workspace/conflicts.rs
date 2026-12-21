use std::{
	collections::BTreeMap,
	fs,
	path::{Component, Path, PathBuf},
	process::Output,
};

use gix::Repository;
use serde::{Deserialize, Serialize};

use super::{git, history::run};

#[derive(Default, Serialize)]
pub struct Conflict {
	ours: bool,
	theirs: bool,
	special: bool,
	markers: Option<usize>,
}

#[derive(Serialize)]
pub struct MergeState {
	incoming: String,
	pub(super) files: BTreeMap<String, Conflict>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Resolution { Ours, Theirs, Stage, Continue, Abort }

pub fn regular_path(root: &Path, name: &str) -> Result<PathBuf, String> {
	let base: PathBuf = dunce::canonicalize(root).map_err(|error| error.to_string())?;
	let file: PathBuf = base.join(name);
	if name.is_empty() || Path::new(name).components().any(|part| !matches!(part, Component::Normal(_)))
		|| !file.is_file() || dunce::canonicalize(&file).ok().as_ref() != Some(&file) {
		return Err("This file is missing or is not a regular file in the working tree. It may have been deleted or renamed.".into());
	}
	Ok(file)
}

fn markers(path: &Path) -> Option<usize> {
	if fs::metadata(path).ok()?.len() > 8 * 1024 * 1024 { return None; }
	let bytes: Vec<u8> = fs::read(path).ok()?;
	if bytes.contains(&0) { return None; }
	Some(bytes.split(|byte| *byte == b'\n').filter(|&line| {
		line.starts_with(b"<<<<<<<") || line.starts_with(b">>>>>>>") || line == b"=======" || line == b"=======\r"
	}).count())
}

pub(super) fn unmerged(root: &Path) -> Result<BTreeMap<String, Conflict>, String> {
	let result: Output = git(root).args(["ls-files", "--unmerged", "-z"]).output().map_err(|error| error.to_string())?;
	if !result.status.success() { return Err("Cannot inspect merge conflicts.".into()); }
	let entries: String = String::from_utf8(result.stdout).map_err(|_| "Unsupported conflict path encoding.")?;
	let mut files: BTreeMap<String, Conflict> = BTreeMap::new();
	for entry in entries.split_terminator('\0') {
		let (info, name): (&str, &str) = entry.split_once('\t').ok_or("Invalid unmerged entry.")?;
		let file: &mut Conflict = files.entry(name.to_owned()).or_default();
		file.ours |= info.ends_with(" 2");
		file.theirs |= info.ends_with(" 3");
		file.special |= !info.starts_with("100");
	}
	for (name, file) in &mut files {
		if !file.special && let Ok(path) = regular_path(root, name) { file.markers = markers(&path); }
	}
	Ok(files)
}

pub(super) fn state(root: &Path, repo: &Repository) -> Result<Option<MergeState>, String> {
	let path: PathBuf = repo.git_dir().join("MERGE_HEAD");
	if !path.try_exists().map_err(|error| error.to_string())? { return Ok(None); }
	let incoming: String = fs::read_to_string(path).map_err(|error| error.to_string())?.trim().to_owned();
	Ok(Some(MergeState { incoming, files: unmerged(root)? }))
}

pub fn editor_path(root: &Path, name: &str) -> Result<PathBuf, String> {
	if !unmerged(root)?.contains_key(name) { return Err("This file is no longer conflicted.".into()); }
	regular_path(root, name)
}

pub fn resolve(root: &Path, branch: &str, head: &str, incoming: &str, action: Resolution, file: Option<String>) -> Result<(), String> {
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	let merge: MergeState = state(root, &repo)?.ok_or("This merge has already ended.")?;
	if merge.incoming != incoming || repo.head_id().map_err(|error| error.to_string())?.to_string() != head
		|| repo.head_name().map_err(|error| error.to_string())?.is_none_or(|name| name.shorten().to_string() != branch) {
		return Err("The current merge changed. Refresh before continuing.".into());
	}
	match action {
		Resolution::Abort => { run(git(root).args(["merge", "--abort"]))?; }
		Resolution::Continue => {
			if !merge.files.is_empty() { return Err("Resolve each conflicted file first.".into()); }
			let check: Output = git(root).env("LC_ALL", "C").args(["diff", "--cached", "--check", "--no-ext-diff"])
				.output().map_err(|error| error.to_string())?;
			if !matches!(check.status.code(), Some(0 | 2)) || String::from_utf8_lossy(&check.stdout).contains("leftover conflict marker") {
				return Err(format!("Check staged files before committing.\n{}", String::from_utf8_lossy(&check.stdout)));
			}
			run(git(root).args(["commit", "--no-edit"]))?;
		}
		Resolution::Stage | Resolution::Ours | Resolution::Theirs => {
			let name: String = file.ok_or("Select a conflicted file.")?;
			let conflict: &Conflict = merge.files.get(&name).ok_or("This file is no longer conflicted.")?;
			if conflict.special { return Err("Resolve links and submodules using Git.".into()); }
			if conflict.markers.is_some_and(|count| count > 0) && matches!(action, Resolution::Stage) {
				return Err("Remove the remaining conflict markers before marking this file resolved.".into());
			}
			if matches!(action, Resolution::Ours) && !conflict.ours || matches!(action, Resolution::Theirs) && !conflict.theirs {
				run(git(root).args(["rm", "--", &name]))?;
			} else {
				if !matches!(action, Resolution::Stage) {
					let side: &str = if matches!(action, Resolution::Ours) { "--ours" } else { "--theirs" };
					run(git(root).args(["checkout", side, "--", &name]))?;
				}
				if root.join(&name).try_exists().map_err(|error| error.to_string())? { regular_path(root, &name)?; }
				run(git(root).args(["add", "--", &name]))?;
			}
		}
	}
	Ok(())
}
