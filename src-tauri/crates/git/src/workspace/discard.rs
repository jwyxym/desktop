use std::{
	collections::{BTreeMap, HashSet},
	fs,
	io::ErrorKind,
	path::{Component, Path, PathBuf},
	process::{Command, ExitStatus, Output},
};
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;

use gix::Repository;
#[cfg(windows)]
use windows_sys::Win32::UI::Shell::{
	FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, SHFILEOPSTRUCTW, SHFileOperationW,
};

use super::{Workspace, git, inspect, preview, with_input, with_paths};

fn paths(root: &Path, args: &[&str]) -> Result<HashSet<String>, String> {
	let output: Output = git(root).args(args).output().map_err(|error| error.to_string())?;
	if !output.status.success() { return Err("Cannot verify the repository file list.".into()); }
	let names: String = String::from_utf8(output.stdout).map_err(|_| "Unsupported file name encoding.")?;
	Ok(names.split_terminator('\0').map(str::to_owned).collect())
}

#[cfg(windows)]
fn remove_new_files(files: &[PathBuf]) -> Result<(), String> {
	if files.is_empty() { return Ok(()); }
	let mut names: Vec<u16> = Vec::new();
	for file in files {
		names.extend(file.as_os_str().encode_wide());
		names.push(0);
	}
	names.push(0);
	let mut operation: SHFILEOPSTRUCTW = SHFILEOPSTRUCTW {
		wFunc: FO_DELETE,
		pFrom: names.as_ptr(),
		fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16,
		..Default::default()
	};
	// SAFETY: the double-NUL-terminated list of absolute files lives through this synchronous call.
	let code: i32 = unsafe { SHFileOperationW(&mut operation) };
	if code != 0 || operation.fAnyOperationsAborted != 0 {
		return Err("Windows could not remove every new file. Review the remaining changes.".into());
	}
	Ok(())
}

#[cfg(not(windows))]
fn remove_new_files(files: &[PathBuf]) -> Result<(), String> {
	for path in files {
		fs::remove_file(path).map_err(|error| error.to_string())?;
	}
	Ok(())
}

// Build a forward patch against the working file. Only context and additions
// advance the working line number. A zero-length range starts after its anchor.
fn line_patch(name: &str, diff: &str, index: usize, exists: bool) -> Result<String, String> {
	let invalid: &str = "Select a changed text line and try again.";
	if name.contains(['"', '\\', '\r', '\n', '\t']) || diff.contains(['\u{fffd}', '\0']) {
		return Err("Cannot safely apply a line patch to this file.".into());
	}
	let mut lines: std::str::Split<'_, char> = diff.split('\n');
	let mut right: usize = 0;
	for row in 0..=index {
		let line: &str = lines.next().ok_or(invalid)?;
		if line.starts_with("@@ -") {
			let range: &str = line.split(' ').nth(2).and_then(|value| value.strip_prefix('+')).ok_or(invalid)?;
			let (start, count): (&str, &str) = range.split_once(',').unwrap_or((range, "1"));
			right = start.parse::<usize>().map_err(|_| invalid)? + usize::from(count == "0");
			continue;
		}
		if right == 0 { continue; }
		if row != index {
			if line.starts_with([' ', '+']) { right += 1; }
			continue;
		}
		let before: usize = right - 1;
		let change: String = match line.as_bytes().first() {
			Some(b'+') if exists => format!("@@ -{right},1 +{before},0 @@\n-{}", &line[1..]),
			Some(b'-') => format!("@@ -{before},0 +{right},1 @@\n+{}", &line[1..]),
			_ => return Err(invalid.into()),
		};
		let old: String = if exists { format!("\"a/{name}\"") } else { "/dev/null".into() };
		let no_newline: bool = lines.next().is_some_and(|next| next.starts_with("\\ "))
			&& (line.starts_with('+') || !lines.any(|next| next.starts_with(['+', ' '])));
		let marker: &str = if no_newline { "\\ No newline at end of file\n" } else { "" };
		return Ok(format!("--- {old}\n+++ \"b/{name}\"\n{change}\n{marker}"));
	}
	Err(invalid.into())
}

pub fn discard_changes(
	root: &Path, branch: &str, head: Option<String>, files: BTreeMap<String, String>, line: Option<(usize, String)>,
) -> Result<(), String> {
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	if repo.state().is_some() { return Err("Finish the current Git operation before discarding changes.".into()); }
	let current: Workspace = inspect(&repo, false).map_err(|error| error.to_string())?;
	if files.is_empty() || (line.is_some() && files.len() != 1) || current.branch != branch || current.head != head {
		return Err("The checkout changed. Refresh and review the files again.".into());
	}
	if !paths(root, &["ls-files", "--unmerged", "-z"])?.is_empty() {
		return Err("Resolve conflicts before discarding changes.".into());
	}
	// A staged deletion can have an untracked replacement. HEAD, not the index,
	// determines whether the original file must be restored.
	let tracked: HashSet<String> = match head.as_deref() {
		Some(id) => paths(root, &["ls-tree", "-r", "--name-only", "-z", id])?,
		None => HashSet::new(),
	};
	let indexed: HashSet<String> = paths(root, &["ls-files", "--cached", "-z"])?;
	let mut gitlinks: BTreeMap<String, String> = BTreeMap::new();
	if let Some(id) = head.as_deref() {
		let tree: Output = git(root).args(["ls-tree", "-r", "-z", id]).output().map_err(|error| error.to_string())?;
		if !tree.status.success() { return Err("Cannot verify submodules.".into()); }
		let entries: String = String::from_utf8(tree.stdout).map_err(|_| "Unsupported submodule path encoding.")?;
		for entry in entries.split_terminator('\0') {
			if entry.starts_with("160000 commit ") {
				if let Some((metadata, name)) = entry.split_once('\t') {
					let id: &str = metadata.split_whitespace().nth(2).ok_or("Invalid submodule entry.")?;
					gitlinks.insert(name.into(), id.into());
				}
			}
		}
	}
	let untracked: HashSet<String> = paths(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
	let mut restore: Vec<String> = Vec::new();
	let mut unstage: Vec<String> = Vec::new();
	let mut remove: Vec<PathBuf> = Vec::new();
	let canonical: PathBuf = dunce::canonicalize(root).map_err(|error| error.to_string())?;
	for (name, kind) in files {
		if current.files.get(&name) != Some(&kind) || kind == "conflict" || name.is_empty()
			|| name.contains(['\0', '*', '?']) || Path::new(&name).components().any(|part| !matches!(part, Component::Normal(_))) {
			return Err(format!("Cannot discard {name}. Refresh and review the changes."));
		}
		let mut file: PathBuf = canonical.join(&name);
		if let Some(target) = gitlinks.get(&name) {
			if line.is_some() { return Err("Discard the whole submodule instead of a commit-ID line.".into()); }
			if !file.is_dir() { return Err(format!("Initialize submodule {name} before discarding it.")); }
			if file.exists() {
				let actual: PathBuf = dunce::canonicalize(&file).map_err(|error| error.to_string())?;
				if actual != file { return Err(format!("Submodule path changed: {name}")); }
				// Validate the checkout before allowing recursive restore.
				let child: Repository = gix::open(&file).map_err(|_| format!("Initialize submodule {name} before discarding it."))?;
				if child.state().is_some() { return Err(format!("Finish the Git operation inside {name} first.")); }
				let target_files: HashSet<String> = paths(&file, &["ls-tree", "-r", "--name-only", "-z", target])?;
				// Recursive restore may overwrite an untracked file if that path
				// exists in the target commit. Refuse before changing the index.
				for new in paths(&file, &["ls-files", "--others", "-z"])? {
					if target_files.iter().any(|old| old == &new || old.starts_with(&(new.clone() + "/")) ||
						new.starts_with(&(old.clone() + "/"))) {
						return Err(format!("Move untracked file {name}/{new} before restoring the submodule."));
					}
				}
			}
			restore.push(name);
			continue;
		}
		let exists: bool = match fs::symlink_metadata(&file) {
			Ok(info) if info.is_file() => {
				let actual: PathBuf = dunce::canonicalize(&file).map_err(|error| error.to_string())?;
				if actual != file { return Err(format!("Path changed: {name}")); }
				file = actual;
				true
			}
			Ok(_) => return Err(format!("Cannot discard a directory, link or submodule: {name}")),
			Err(error) if error.kind() == ErrorKind::NotFound => false,
			Err(error) => return Err(error.to_string()),
		};
		if exists && !indexed.contains(&name) && !untracked.contains(&name) {
			return Err(format!("Cannot verify the replacement file: {name}"));
		}
		if let Some((index, expected)) = &line {
			if kind == "mixed" || (exists && tracked.contains(&name) && !indexed.contains(&name)) {
				return Err("Separate staged and unstaged changes before discarding a line.".into());
			}
			let diff: String = preview(root, &name)?;
			if &diff != expected { return Err("The diff changed. Review the refreshed preview.".into()); }
			let patch: String = line_patch(&name, &diff, *index, exists)?;
			let status: ExitStatus = git(root).args(["diff", "--quiet", "--no-ext-diff", "--", &name])
				.status().map_err(|error| error.to_string())?;
			let mut command: Command = git(root);
			command.args(["apply", "--unidiff-zero", "--whitespace=nowarn"]);
			match status.code() {
				Some(0) if !untracked.contains(&name) => { command.arg("--index"); }
				Some(0 | 1) => {}
				_ => return Err("Cannot check staged changes.".into()),
			}
			return with_input(command.arg("-"), &patch);
		}
		if tracked.contains(&name) {
			restore.push(name);
		} else {
			if indexed.contains(&name) {
				unstage.push(name);
			} else if !untracked.contains(&name) {
				return Err(format!("Cannot verify new file: {name}"));
			}
			if exists { remove.push(file); }
		}
	}
	if let Some(id) = head.filter(|_| !restore.is_empty()) {
		with_paths(git(root).args(["restore", "--source", &id, "--staged", "--worktree", "--recurse-submodules"]), &restore)?;
	}
	if !unstage.is_empty() {
		with_paths(git(root).args(["rm", "--cached", "--quiet", "--force"]), &unstage)?;
	}
	remove_new_files(&remove)
}
