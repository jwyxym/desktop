use std::{
	collections::BTreeMap,
	path::Path,
	process::{Command, Output},
};

use gix::{Reference, Repository};
use serde::{Deserialize, Serialize};

use super::{Workspace, git, inspect};

#[derive(Default, Serialize)]
pub(super) struct HistoryMetadata {
	pub(super) parents: BTreeMap<String, Vec<String>>,
	tags: BTreeMap<String, Vec<String>>,
	linear: Vec<String>,
	resettable: Vec<String>,
	unpublished: Vec<String>,
}

impl HistoryMetadata {
	pub(super) fn load(&mut self, repo: &Repository) -> gix::Result<()> {
		for result in repo.references()?.tags()? {
			let mut tag: Reference<'_> = result?;
			let name: String = tag.name().shorten().to_string();
			if let Ok(id) = tag.peel_to_id() {
				let sha: String = id.to_string();
				if self.parents.contains_key(&sha) {
					self.tags.entry(sha).or_default().push(name);
				}
			}
		}
		let Some(root) = repo.workdir() else { return Ok(()) };
		let mut cursor: String = repo.head_id()?.to_string();
		// Never replay across a merge, a shallow boundary, or beyond the visible history.
		while let Some(parents) = self.parents.get(&cursor) {
			if parents.len() > 1 || self.linear.contains(&cursor) {
				break;
			}
			if let Some(parent) = parents.first() {
				if !self.parents.contains_key(parent) && repo.find_commit(gix::ObjectId::from_hex(parent.as_bytes())?).is_err() {
					break;
				}
			}
			self.linear.push(cursor.clone());
			let Some(parent) = parents.first() else { break };
			cursor = parent.clone();
		}
		// Follow the first-parent chain only up to the first published commit.
		if let Ok(local) = run(git(root).args(["rev-list", "--max-count=100", "HEAD", "--not", "--remotes"])) {
			let mut sha: String = repo.head_id()?.to_string();
			while local.lines().any(|id| id == sha) {
				let Some(parent) = self.parents.get(&sha).and_then(|ids| ids.first()) else { break };
				self.resettable.push(parent.clone());
				sha = parent.clone();
			}
		}
		if let Ok(local) = run(git(root).args(["rev-list", "--max-count=100", "HEAD", "--not", "--remotes=origin"])) {
			self.unpublished = local.lines().map(str::to_owned).collect();
		}
		Ok(())
	}
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum HistoryAction {
	Reset,
	Checkout,
	Reorder { position: usize },
	Revert { mainline: Option<usize> },
	Branch { name: String },
	Tag { name: String },
	CherryPick { target: String, mainline: Option<usize> },
}

fn run(command: &mut Command) -> Result<String, String> {
	let output: Output = command.output().map_err(|error| format!("Cannot start Git: {error}"))?;
	let text: String = String::from_utf8_lossy(&output.stdout).trim().to_owned();
	if !output.status.success() {
		return Err(format!("{text}\n{}", String::from_utf8_lossy(&output.stderr)).trim().to_owned());
	}
	Ok(text)
}

fn reorder(root: &Path, metadata: &HistoryMetadata, sha: &str, position: usize) -> Result<(), String> {
	let from: usize = metadata.linear.iter().position(|id| id == sha).ok_or("Cannot reorder across a merge.")?;
	if position >= metadata.linear.len() || position == from {
		return Err("Choose a different position in the linear history.".into());
	}
	let oldest: usize = position.max(from);
	let mut order: Vec<String> = metadata.linear[..=oldest].to_vec();
	let moved: String = order.remove(from);
	order.insert(position, moved);
	let todo: Vec<String> = order.iter().rev().map(|id| format!("pick {id}")).collect();
	let mut command: Command = git(root);
	// Git supplies the todo filename as $1. Only full object IDs from the repository enter the todo.
	command.env("GIT_SEQUENCE_EDITOR", "sh -c 'printf \"%s\\n\" \"$DESKTOP_REORDER\" > \"$1\"' desktop-reorder")
		.env("DESKTOP_REORDER", todo.join("\n"))
		.args(["rebase", "--interactive", "--no-autosquash", "--no-autostash", "--no-update-refs",
			"--no-rebase-merges", "--reapply-cherry-picks", "--empty=stop"]);
	if let Some(parent) = metadata.parents[&metadata.linear[oldest]].first() {
		command.arg(parent);
	} else {
		command.arg("--root");
	}
	run(&mut command).map_err(|error| format!("{error}\nIf a rebase stopped, resolve it or run git rebase --abort."))?;
	Ok(())
}

pub fn apply_history_action(root: &Path, branch: &str, head: &str, sha: &str, action: HistoryAction) -> Result<(), String> {
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	let current: Workspace = inspect(&repo, true).map_err(|error| error.to_string())?;
	if current.branch != branch || current.head.as_deref() != Some(head) {
		return Err("HEAD changed. Refresh and review this operation again.".into());
	}
	let metadata: &HistoryMetadata = &current.metadata;
	let parents: &[String] = metadata.parents.get(sha).ok_or("Commit is no longer in the displayed history.")?;
	let mut command: Command = git(root);
	if !matches!(action, HistoryAction::Tag { .. }) {
		if repo.state().is_some() {
			return Err("Finish the current Git operation first.".into());
		}
		if current.files.values().any(|kind| kind != "untracked") {
			return Err("Commit or stash tracked changes before changing history.".into());
		}
	}
	let attached: bool = current.branches.contains(&current.branch);
	match action {
		HistoryAction::Reset => {
			if !attached || !metadata.resettable.iter().any(|id| id == sha) {
				return Err("Only unpublished commits on the current branch can be reset.".into());
			}
			command.args(["reset", "--mixed", sha, "--"]);
		}
		HistoryAction::Checkout => {
			command.args(["switch", "--detach", "--no-overwrite-ignore", "--", sha]);
		}
		HistoryAction::Branch { ref name } | HistoryAction::Tag { ref name } => {
			let tag: bool = matches!(action, HistoryAction::Tag { .. });
			let prefix: &str = if tag { "tags" } else { "heads" };
			if name.is_empty() || name.starts_with('-') || name == "HEAD" ||
				run(git(root).args(["check-ref-format", &format!("refs/{prefix}/{name}")])).is_err() {
				return Err("Invalid branch or tag name.".into());
			}
			if tag {
				command.args(["tag", "--no-sign", "--", name, sha]);
			} else {
				command.args(["switch", "--no-overwrite-ignore", "-c", name, "--", sha]);
			}
		}
		HistoryAction::Reorder { position } => {
			if !attached { return Err("Check out a local branch first.".into()); }
			return reorder(root, metadata, sha, position);
		}
		HistoryAction::Revert { mainline } | HistoryAction::CherryPick { mainline, .. } => {
			command.arg(if matches!(action, HistoryAction::Revert { .. }) { "revert" } else { "cherry-pick" });
			if parents.len() > 1 {
				let parent: usize = mainline.filter(|index| (1..=parents.len()).contains(index))
					.ok_or("Choose a mainline parent for this merge commit.")?;
				command.arg("-m").arg(parent.to_string());
			}
			if let HistoryAction::CherryPick { target, .. } = action {
				if target == current.branch || !current.branches.contains(&target) {
					return Err("Choose a different local target branch.".into());
				}
				run(git(root).args(["switch", "--no-guess", "--no-overwrite-ignore", "--", &target]))?;
			} else if !attached {
				return Err("Check out a local branch first.".into());
			}
			command.args(["--no-edit", sha]);
		}
	}
	run(&mut command).map(|_| ())
}
