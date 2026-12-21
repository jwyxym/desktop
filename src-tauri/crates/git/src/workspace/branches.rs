use std::{collections::BTreeMap, path::Path, process::Command};

use gix::Repository;
use serde::{Deserialize, Serialize};

use super::{Workspace, git, git_command, history::run, inspect};

#[derive(Serialize)]
pub struct BranchInfo {
	default: Option<String>,
	times: BTreeMap<String, i64>,
	repositories: BTreeMap<String, String>,
}

pub fn branch_info(root: &Path) -> Result<BranchInfo, String> {
	let refs: String = run(git(root).args(["for-each-ref", "--format=%(refname)%09%(committerdate:unix)%09%(symref)", "refs/heads", "refs/remotes"]))?;
	let mut times: BTreeMap<String, i64> = BTreeMap::new();
	let mut default: Option<String> = None;
	for row in refs.lines() {
		let mut parts: std::str::Split<'_, char> = row.split('\t');
		let name: &str = parts.next().unwrap_or_default();
		let time: i64 = parts.next().and_then(|value| value.parse().ok()).unwrap_or_default();
		if name == "refs/remotes/origin/HEAD" {
			default = parts.next().and_then(|value| value.strip_prefix("refs/remotes/origin/")).map(str::to_owned);
		}
		times.insert(name.to_owned(), time);
	}
	if default.is_none() {
		default = ["main", "master"].into_iter().find(|name| times.contains_key(&format!("refs/heads/{name}"))).map(str::to_owned);
	}
	let repositories: BTreeMap<String, String> = ["origin", "upstream"].into_iter()
		.filter_map(|source| super::github_remote(root, source).map(|name| (source.into(), name))).collect();
	Ok(BranchInfo { default, times, repositories })
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Strategy { Leave, Bring }

#[derive(Deserialize)]
pub struct SwitchRequest {
	branch: String,
	head: Option<String>,
	target: String,
	remote: bool,
	files: BTreeMap<String, String>,
	strategy: Option<Strategy>,
	pull: Option<PullTarget>,
}

#[derive(Deserialize)]
struct PullTarget {
	source: String,
	number: u64,
	sha: String,
}

fn marker(branch: &str) -> String {
	format!("!!GitHub_Desktop<{branch}>")
}

fn entries(root: &Path, branch: &str) -> Result<Vec<(usize, String)>, String> {
	let list: String = run(git(root).args(["stash", "list", "--format=%H%x09%gs"]))?;
	let suffix: String = marker(branch);
	Ok(list.lines().enumerate().filter_map(|(i, row)| {
		let (id, message): (&str, &str) = row.split_once('\t')?;
		message.ends_with(&suffix).then(|| (i, id.to_owned()))
	}).collect())
}

pub(super) fn latest(root: &Path, branch: &str) -> Result<Option<String>, String> {
	Ok(entries(root, branch)?.into_iter().next().map(|(_, id)| id))
}

fn checked(root: &Path, branch: &str, head: Option<&str>) -> Result<Workspace, String> {
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	let current: Workspace = inspect(&repo, false).map_err(|error| error.to_string())?;
	if current.branch != branch || current.head.as_deref() != head {
		return Err("The checkout changed. Refresh and try again.".into());
	}
	if repo.state().is_some() || current.files.values().any(|kind| kind == "conflict") {
		return Err("Finish the current Git operation first.".into());
	}
	Ok(current)
}

pub fn stash_all_changes(root: &Path, branch: &str, head: &str, files: &BTreeMap<String, String>) -> Result<String, String> {
	let current: Workspace = checked(root, branch, Some(head))?;
	if !current.can_stash || &current.files != files {
		return Err("The branch or file list changed. Review your changes before stashing.".into());
	}
	let previous: Option<String> = latest(root, branch)?;
	// Stash uses the :/ pathspec internally when cleaning untracked files.
	run(git_command(root).args(["stash", "push", "--include-untracked", "--message", &marker(branch)]))?;
	let id: String = latest(root, branch)?.filter(|id| Some(id) != previous.as_ref())
		.ok_or("Could not verify the new stash. Review the stash list and working tree.")?;
	if !checked(root, branch, Some(head))?.files.is_empty() {
		return Err("Changes were stashed, but some files remain in the working tree.".into());
	}
	Ok(id)
}

pub fn restore_stash(root: &Path, branch: &str, head: &str, id: &str) -> Result<(), String> {
	let current: Workspace = checked(root, branch, Some(head))?;
	if !current.files.is_empty() || latest(root, branch)?.as_deref() != Some(id) {
		return Err("Restore requires a clean working tree and the selected branch stash.".into());
	}
	run(git(root).args(["stash", "apply", "--index", id]))
		.map_err(|error| format!("Could not fully restore changes. Stash {id} was kept. {error}"))?;
	// Other tools can change stash ordering. Never assume stash@{0} is ours.
	let Some((position, _)) = entries(root, branch)?.into_iter().find(|(_, sha)| sha == id) else { return Ok(()) };
	let selector: String = format!("stash@{{{position}}}");
	if run(git(root).args(["rev-parse", "--verify", &selector]))? != id {
		return Err("Changes restored. The stash list changed, so the backup was kept.".into());
	}
	run(git(root).args(["stash", "drop", &selector]))
		.map_err(|error| format!("Changes restored, but the backup could not be removed. {error}"))?;
	Ok(())
}

pub fn switch_branch(
	root: &Path, request: SwitchRequest, proxy: impl FnOnce() -> Result<String, String>,
	token: impl FnOnce() -> Result<Option<String>, String>,
) -> Result<(), String> {
	let SwitchRequest { branch, head, target, remote, files, strategy, pull } = request;
	let current: Workspace = checked(root, &branch, head.as_deref())?;
	let candidates: &[String] = if remote { &current.remotes } else { &current.branches };
	if (pull.is_none() && !candidates.contains(&target)) || (!remote && target == branch) {
		return Err("Select a different existing branch.".into());
	}
	if files != current.files || files.is_empty() != strategy.is_none() {
		return Err("The file list changed. Review the changes and switch again.".into());
	}
	let mut saved: Option<String> = None;
	if let Some(pr) = &pull {
		let repo: String = super::github_remote(root, &pr.source).ok_or("No GitHub remote.")?;
		let expected: String = format!("pr/{}/{}", pr.source, pr.number);
		if target != expected || remote || pr.sha.len() != 40 || !pr.sha.bytes().all(|byte| byte.is_ascii_hexdigit()) {
			return Err("Invalid pull request selection.".into());
		}
		if candidates.contains(&target) {
			let tip: String = run(git(root).args(["rev-parse", "--verify", &format!("refs/heads/{target}")]))?;
			if tip != pr.sha { return Err(format!("{target} already exists at a different commit. Rename it before checking out this pull request.")); }
		} else {
			let reference: String = format!("refs/pull/{}/head", pr.number);
			let url: String = format!("https://github.com/{repo}.git");
			let mut fetch: Command = super::tags::TagSource::github_fetch(root, &proxy()?, token()?);
			run(fetch.args(["fetch", "--no-tags", "--no-recurse-submodules", "--", &url, &reference]))?;
			if run(git(root).args(["rev-parse", "--verify", "FETCH_HEAD"]))? != pr.sha {
				return Err("The pull request changed. Refresh and try again.".into());
			}
			if checked(root, &branch, head.as_deref())?.files != files {
				return Err("Local changes were detected during the fetch. Review them before switching.".into());
			}
		}
	}
	if matches!(strategy, Some(Strategy::Leave)) {
		let tip: &str = head.as_deref().ok_or("Make a commit before stashing.")?;
		saved = Some(stash_all_changes(root, &branch, tip, &files)?);
	}
	let mut command: Command = git(root);
	command.args(["switch", "--no-guess", "--no-overwrite-ignore"]);
	if let Some(pr) = pull.filter(|_| !candidates.contains(&target)) {
		command.args(["-c", &target, "--", &pr.sha]);
	} else if remote {
		command.args(["--track", "--"]).arg(format!("refs/remotes/{target}"));
	} else {
		command.args(["--", &target]);
	}
	if let Err(error) = run(&mut command) {
		if let (Some(id), Some(tip)) = (saved, head) {
			if let Err(reason) = restore_stash(root, &branch, &tip, &id) {
				return Err(format!("{error}\nCheck stash {id}. {reason}"));
			}
		}
		return Err(error);
	}
	Ok(())
}
