use std::{fs, path::Path, process::Command};

use gix::Repository;
use serde::Deserialize;

use super::{Workspace, branches::latest, git, history::run, inspect, tags::TagSource};

fn empty_directory(path: &Path) -> Result<(), String> {
	if !path.is_absolute() || !path.is_dir() || fs::read_dir(path).map_err(|error| error.to_string())?.next().is_some() {
		return Err("Choose an existing empty folder.".into());
	}
	Ok(())
}

pub fn init(path: &Path) -> Result<(), String> {
	empty_directory(path)?;
	run(git(path).args(["init", "-b", "main"]))?;
	Ok(())
}

pub fn worktrees(root: &Path) -> Result<Vec<String>, String> {
	let output: String = run(git(root).args(["worktree", "list", "--porcelain", "-z"]))?;
	Ok(output.split('\0').filter_map(|field| field.strip_prefix("worktree ").map(str::to_owned)).collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Operation { Rename, Worktree, Compare, Preview, Squash, Rebase, Fetch, Pull, StashDiff }

#[derive(Deserialize)]
pub struct Request {
	action: Operation,
	branch: String,
	head: Option<String>,
	value: String,
	folder: Option<String>,
	original: Option<String>,
}

pub fn execute(
	root: &Path, request: Request, proxy: impl FnOnce() -> Result<String, String>,
	token: impl FnOnce() -> Result<Option<String>, String>,
) -> Result<String, String> {
	let Request { action, branch, head, value, folder, original } = request;
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	let current: Workspace = inspect(&repo, false).map_err(|error| error.to_string())?;
	if current.branch != branch || current.head != head { return Err("The checkout changed. Refresh first.".into()); }
	if matches!(action, Operation::StashDiff) {
		let id: String = latest(root, &branch)?.ok_or("No stashed changes for this branch.")?;
		return super::read_preview(git(root).args(["stash", "show", "--include-untracked", "--no-ext-diff", "--no-textconv", "--stat", "--patch", &id]));
	}
	if matches!(action, Operation::Compare | Operation::Preview | Operation::Squash | Operation::Rebase) {
		let target: String = if current.branches.iter().any(|name| value == format!("refs/heads/{name}")) ||
			current.remotes.iter().any(|name| value == format!("refs/remotes/{name}")) { value.clone() }
			else { return Err("Choose an existing branch.".into()); };
		let range: String = format!("{target}...HEAD");
		if matches!(action, Operation::Compare | Operation::Preview) {
			let summary: String = run(git(root).args(["log", "--left-right", "--oneline", "-100", &range, "--"]))?;
			let diff: String = run(git(root).args(["diff", "--stat", "--no-ext-diff", "--no-textconv", &range, "--"]))?;
			return Ok(format!("Left (<) selected branch  ·  Right (>) current branch\n{summary}\n\nChanges introduced by the current branch\n{diff}"));
		}
	}
	if repo.state().is_some() { return Err("Finish the current Git operation first.".into()); }
	if matches!(action, Operation::Pull | Operation::Rebase | Operation::Squash) && !current.files.is_empty() {
		return Err("Commit or stash local changes before continuing.".into());
	}
	if !matches!(action, Operation::Fetch | Operation::Worktree | Operation::Rename) && !current.branches.contains(&branch) {
		return Err("Select a local branch with a commit first.".into());
	}
	match action {
		Operation::Fetch | Operation::Pull => {
			let tracking: String = run(git(root).args(["for-each-ref", "--format=%(upstream:remotename)", &format!("refs/heads/{branch}")]))?;
			let configured: String = run(git(root).args(["remote"]))?;
			let available: Vec<&str> = configured.lines().collect();
			let default: &str = if available.contains(&"origin") { "origin" } else {
				available.first().copied().ok_or("No fetch remote configured.")?
			};
			let mut remotes: Vec<&str> = Vec::new();
			if matches!(action, Operation::Fetch) {
				// Match Desktop's order: current, default, then fork upstream.
				for name in [tracking.as_str(), default, "upstream"] {
					if available.contains(&name) && !remotes.contains(&name) { remotes.push(name); }
				}
			} else {
				if !available.contains(&tracking.as_str()) {
					return Err("The branch has no upstream. Publish or set its tracking branch first.".into());
				}
				remotes.push(&tracking);
			}
			let proxy: String = proxy()?;
			let mut locations: Vec<(&str, String)> = Vec::new();
			for remote in &remotes {
				let url: String = run(git(root).args(["remote", "get-url", remote])).map_err(|_| format!("Cannot read fetch URL for {remote}."))?;
				locations.push((remote, url));
			}
			let credentials: Option<String> = if locations.iter().any(|(_, url)| crate::github_https(url)) { token()? } else { None };
			for (remote, url) in &locations {
				let github: bool = crate::github_https(url);
				let mut fetch: Command = TagSource::github_fetch(root, &proxy, if github { credentials.clone() } else { None });
				super::push::checked("fetch", fetch.args(["fetch", "--prune", "--recurse-submodules=on-demand", "--", remote]))
					.map_err(|error| format!("Fetching {remote} failed. {}", if error == super::push::GITHUB_AUTH_FAILED {
						"Git authentication failed. Check GitHub sign-in.".to_owned()
					} else { error }))?;
			}
			if matches!(action, Operation::Fetch) { return Ok(format!("Fetched {}.", remotes.join(", "))); }
			if tracking.is_empty() { return Err("The branch has no upstream. Publish or set its tracking branch first.".into()); }
			if run(git(root).args(["symbolic-ref", "--short", "HEAD"]))? != branch || Some(run(git(root).args(["rev-parse", "HEAD"]))?) != head {
				return Err("Checkout changed during fetch. Pull stopped.".into());
			}
			run(git(root).args(["merge", "--ff-only", "--no-stat", "--no-autostash", "--no-overwrite-ignore", "--", "@{upstream}"]))?;
			Ok(String::new())
		}
		Operation::Rename | Operation::Worktree => {
			if value.starts_with('-') || value == "HEAD" || run(git(root).args(["check-ref-format", &format!("refs/heads/{value}")])).is_err() {
				return Err("Invalid branch name.".into());
			}
			if matches!(action, Operation::Rename) {
				let old: String = original.unwrap_or(branch);
				if !current.branches.contains(&old) || current.branches.contains(&value) { return Err("Check the original and new branch names.".into()); }
				if latest(root, &old)?.is_some() || latest(root, &value)?.is_some() { return Err("Restore stashed changes before renaming this branch.".into()); }
				run(git(root).args(["branch", "-m", "--", &old, &value]))?;
				Ok(format!("Renamed {old} to {value}."))
			} else {
				let directory: String = folder.ok_or("Choose an empty worktree folder.")?;
				empty_directory(Path::new(&directory))?;
				run(git(root).args(["worktree", "add", "-b", &value, "--", &directory, "HEAD"]))?;
				Ok(directory)
			}
		}
		Operation::Squash => {
			run(git(root).args(["merge-tree", "--write-tree", "HEAD", &value]))
				.map_err(|_| "Cannot squash cleanly. Review conflicts before continuing.")?;
			run(git(root).args(["merge", "--squash", "--no-autostash", "--no-overwrite-ignore", "--", &value]))
		}
		Operation::Rebase => run(git(root).env("GIT_EDITOR", "true").args(["rebase", "--no-autostash", "--no-update-refs", "--", &value])),
		Operation::Compare | Operation::Preview | Operation::StashDiff => unreachable!(),
	}
}
