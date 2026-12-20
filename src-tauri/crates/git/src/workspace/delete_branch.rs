use std::{path::Path, process::{ExitStatus, Output}};

use serde::{Deserialize, Serialize};

use super::{git, history::run, tags::TagSource};

#[derive(Serialize, Deserialize, PartialEq)]
pub struct BranchDeletion {
	name: String,
	local: Option<String>,
	unmerged: bool,
	remote: Option<RemoteDeletion>,
}

#[derive(Serialize, Deserialize, PartialEq)]
struct RemoteDeletion {
	source: String,
	tip: String,
	destination: String,
}

fn tip(root: &Path, reference: &str) -> Result<String, String> {
	run(git(root).args(["check-ref-format", reference]))?;
	let symbolic: ExitStatus = git(root).args(["symbolic-ref", "--quiet", "--no-recurse", reference])
		.output().map_err(|error| error.to_string())?.status;
	if symbolic.code() != Some(1) { return Err("Cannot delete a symbolic branch.".into()); }
	run(git(root).args(["show-ref", "--verify", "--hash", reference]))
		.map_err(|_| "Branch not found. Refresh the branch list.".into())
}

fn remote_info(root: &Path, source: &str, name: &str) -> Result<RemoteDeletion, String> {
	if !matches!(source, "origin" | "upstream") { return Err("Unsupported remote.".into()); }
	let reference: String = format!("refs/remotes/{source}/{name}");
	let id: String = tip(root, &reference)?;
	if run(git(root).args(["symbolic-ref", "--quiet", &format!("refs/remotes/{source}/HEAD")])).ok().as_ref() == Some(&reference) {
		return Err("Cannot delete the remote default branch.".into());
	}
	let location: TagSource<'_> = TagSource::open(root, source, "", || Ok(None))?.ok_or("No push destination.")?;
	let fetch: String = run(git(root).args(["remote", "get-url", source]))?;
	if location.push_url() != Some(fetch.as_str()) {
		return Err("The fetch and push destinations differ. Manage this branch in Git.".into());
	}
	Ok(RemoteDeletion { source: source.into(), tip: id, destination: location.destination() })
}

pub fn preview(root: &Path, name: &str, remote: bool) -> Result<BranchDeletion, String> {
	if remote {
		let (source, branch): (&str, &str) = name.split_once('/').ok_or("Invalid remote branch.")?;
		return Ok(BranchDeletion { name: name.into(), local: None, unmerged: false, remote: Some(remote_info(root, source, branch)?) });
	}
	let reference: String = format!("refs/heads/{name}");
	let id: String = tip(root, &reference)?;
	if name.starts_with('-') || !run(git(root).args(["for-each-ref", "--format=%(worktreepath)", &reference]))?.is_empty() {
		return Err("Switch away from this branch in every worktree before deleting it.".into());
	}
	let status: ExitStatus = git(root).args(["merge-base", "--is-ancestor", &id, "HEAD"]).status().map_err(|error| error.to_string())?;
	if !matches!(status.code(), Some(0 | 1)) { return Err("Cannot check whether the branch is merged.".into()); }
	let upstream: String = run(git(root).args(["for-each-ref", "--format=%(upstream)", &reference]))?;
	let source: Option<&str> = upstream.strip_prefix("refs/remotes/").and_then(|value| value.split_once('/'))
		.filter(|(_, target)| *target == name).map(|(source, _)| source);
	let linked: Option<RemoteDeletion> = source.or_else(|| upstream.is_empty().then_some("origin"))
		.and_then(|remote| remote_info(root, remote, name).ok());
	Ok(BranchDeletion { name: name.into(), local: Some(id), unmerged: !status.success(), remote: linked })
}

pub fn delete(
	root: &Path, request: BranchDeletion, delete_remote: bool, force: bool,
	proxy: impl FnOnce() -> Result<String, String>, token: impl FnOnce() -> Result<Option<String>, String>,
) -> Result<(), String> {
	let remote_only: bool = request.local.is_none();
	if preview(root, &request.name, remote_only)? != request { return Err("Branch or destination changed. Review the branch again.".into()); }
	if request.unmerged && !force { return Err("Confirm deletion of the unmerged branch.".into()); }
	if remote_only && !delete_remote { return Err("Confirm remote branch deletion.".into()); }
	if delete_remote {
		let remote: &RemoteDeletion = request.remote.as_ref().ok_or("No matching remote branch.")?;
		let proxy: String = proxy()?;
		let location: TagSource<'_> = TagSource::open(root, &remote.source, &proxy, token)?.ok_or("No push destination.")?;
		if location.destination() != remote.destination { return Err("The remote changed. Refresh first.".into()); }
		let name: &str = if remote_only { request.name.split_once('/').ok_or("Invalid remote branch.")?.1 } else { &request.name };
		let reference: String = format!("refs/heads/{name}");
		let output: Output = location.command().args(["push", "--no-follow-tags", "--recurse-submodules=no",
			&format!("--force-with-lease={reference}:{}", remote.tip), "--", location.push_url().ok_or("Missing push URL.")?,
			&format!(":{reference}")]).output().map_err(|error| error.to_string())?;
		if !output.status.success() {
			return Err("Remote deletion failed. Check access, branch protection and whether the remote branch changed. Local branches were kept.".into());
		}
		let tracking: String = format!("refs/remotes/{}/{name}", remote.source);
		let _ = run(git(root).args(["update-ref", "--no-deref", "-d", &tracking, &remote.tip]));
	}
	if let Some(id) = request.local {
		let result: Result<(), String> = (|| {
			if tip(root, &format!("refs/heads/{}", request.name))? != id { return Err("The local branch changed.".into()); }
			let flag: &str = if request.unmerged && force { "-D" } else { "-d" };
			run(git(root).args(["branch", flag, "--", &request.name]))?;
			Ok(())
		})();
		if delete_remote { return result.map_err(|error| format!("Remote branch deleted. Local deletion failed. {error}")); }
		return result;
	}
	Ok(())
}
