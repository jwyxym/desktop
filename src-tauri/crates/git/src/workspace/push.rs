use std::{collections::BTreeMap, path::Path, process::{Command, Output}};

use serde::{Deserialize, Serialize};

use super::{git, tags::TagSource};

#[derive(Serialize)]
pub struct PushStatus {
	cached: bool,
	remote: String,
	branch: String,
	target: String,
	head: String,
	destination: String,
	tip: Option<String>,
	ahead: usize,
	unpublished: Vec<String>,
	blocked: bool,
	tags: BTreeMap<String, String>,
	conflicts: Vec<String>,
}

#[derive(Deserialize)]
pub struct PushRequest {
	head: String,
	branch: String,
	target: String,
	destination: String,
	tip: Option<String>,
	include_branch: bool,
	tags: BTreeMap<String, String>,
}

impl PushStatus {
	pub fn is_unpushed(&self, head: &str) -> bool {
		self.head == head && self.unpublished.iter().any(|id| id == head)
	}
}

fn read(command: &mut Command) -> Result<String, String> {
	let output: Output = command.output().map_err(|error| error.to_string())?;
	if !output.status.success() {
		// Never expose Git stderr, which may contain credential-bearing URLs.
		let error: String = String::from_utf8_lossy(&output.stderr).to_lowercase();
		let reason: &str = if error.contains("authentication failed") || error.contains("401") || error.contains("403") || error.contains("permission denied") {
			"Remote access denied. Check sign-in and repository permissions."
		} else if error.contains("schannel") || error.contains("ssl") || error.contains("certificate") {
			"Git could not establish a secure connection. Check TLS and proxy settings."
		} else if error.contains("proxy") || error.contains("could not resolve") || error.contains("failed to connect") || error.contains("timed out") {
			"Git could not reach the remote. Check network and proxy settings."
		} else {
			"Cannot check push status. Check the remote, network and access permissions."
		};
		return Err(reason.into());
	}
	String::from_utf8(output.stdout).map_err(|_| "Unsupported reference encoding.".into())
}

pub fn inspect(root: &Path, proxy: &str, token: impl FnOnce() -> Result<Option<String>, String>, request: Option<PushRequest>) -> Result<Option<PushStatus>, String> {
	inspect_refs(root, proxy, token, request, false)
}

pub fn cached(root: &Path) -> Result<Option<PushStatus>, String> {
	inspect_refs(root, "", || Ok(None), None, true)
}

fn inspect_refs(root: &Path, proxy: &str, token: impl FnOnce() -> Result<Option<String>, String>, request: Option<PushRequest>, cached: bool) -> Result<Option<PushStatus>, String> {
	let branch_ref: String = read(git(root).args(["symbolic-ref", "-q", "HEAD"]))?.trim().to_owned();
	let branch: &str = branch_ref.strip_prefix("refs/heads/").ok_or("Select a local branch.")?;
	let head: String = read(git(root).args(["rev-parse", "--verify", "HEAD"]))?.trim().to_owned();
	let tracking: String = read(git(root).args(["for-each-ref", "--format=%(refname)%09%(upstream:remotename)%09%(upstream:remoteref)", &branch_ref]))?;
	let (remote, target_ref): (&str, &str) = tracking.lines()
		.filter_map(|line| line.split_once('\t')).find(|(name, _)| *name == branch_ref)
		.and_then(|(_, value)| value.split_once('\t')).filter(|(remote, _)| !remote.is_empty())
		.unwrap_or(("origin", &branch_ref));
	let target: &str = target_ref.strip_prefix("refs/heads/").ok_or("Invalid tracking branch.")?;
	if !matches!(remote, "origin" | "upstream") { return Err("Unsupported tracking remote.".into()); }
	let Some(source) = TagSource::open(root, remote, proxy, token)? else {
		return if request.is_some() { Err("Push remote is no longer configured.".into()) } else { Ok(None) };
	};
	let url: &str = source.push_url().ok_or("Missing push URL.")?;
	let refs: String = if cached { String::new() } else {
		read(source.command().args(["ls-remote", "--refs", "--", url, target_ref, "refs/tags/*"]))?
	};
	let advertised: BTreeMap<&str, &str> = refs.lines().filter_map(|line| line.split_once('\t'))
		.map(|(id, name)| (name, id)).collect();
	let tip: Option<String> = if cached {
		// Only the tracking branch is cached. Local tags do not indicate remote tag presence.
		let tracking_ref: String = format!("refs/remotes/{remote}/{target}");
		let local: String = read(git(root).args(["for-each-ref", "--format=%(objectname)%09%(refname)", &tracking_ref]))?;
		local.lines().filter_map(|line| line.split_once('\t')).find(|(_, name)| *name == tracking_ref)
			.map(|(id, _)| id.to_owned())
	} else {
		advertised.get(target_ref).map(|id| id.to_string())
	};
	let mut status: PushStatus = PushStatus {
		cached,
		remote: remote.into(), branch: branch.into(), target: target.into(), head: head.clone(),
		destination: source.destination(), tip, ahead: 0, unpublished: Vec::new(),
		blocked: false, tags: BTreeMap::new(), conflicts: Vec::new(),
	};
	let local: String = if cached { String::new() } else {
		read(git(root).args(["tag", "--merged", &head, "--format=%(objectname)%09%(refname)"]))?
	};
	for (id, reference) in local.lines().filter_map(|line| line.split_once('\t')) {
		let Some(name) = reference.strip_prefix("refs/tags/") else { continue; };
		match advertised.get(reference) {
			Some(remote_id) if *remote_id != id => status.conflicts.push(name.into()),
			None => { status.tags.insert(name.into(), id.into()); }
			_ => {}
		}
	}
	if status.tip.as_deref() != Some(&head) {
		let mut range: Vec<&str> = vec![&head, "--not"];
		let exclude: String = format!("--remotes={remote}");
		if let Some(id) = &status.tip {
			let ancestry: Output = git(root).args(["merge-base", "--is-ancestor", id, &head])
				.output().map_err(|error| error.to_string())?;
			status.blocked = !ancestry.status.success();
			// A diverged branch can still have unpushed commits. If the remote tip
			// isn't available locally, fall back to the last fetched remote refs.
			if matches!(ancestry.status.code(), Some(0 | 1)) {
				range.push(id);
			} else {
				range.push(&exclude);
			}
		} else {
			range.push(&exclude);
		}
		status.ahead = read(git(root).args(["rev-list", "--count"]).args(&range))?.trim().parse().map_err(|_| "Invalid commit count.")?;
		status.unpublished = read(git(root).args(["rev-list", "--max-count=100"]).args(&range))?.lines().map(str::to_owned).collect();
	}
	if let Some(selection) = request {
		if selection.head != head || selection.branch != branch || selection.target != target || selection.destination != status.destination
			|| selection.tip != status.tip || selection.tags.iter().any(|(name, id)| status.tags.get(name) != Some(id)) {
			return Err("Branch, remote or tags changed. Refresh before pushing.".into());
		}
		if !selection.include_branch && selection.tags.is_empty() { return Err("Select a branch or tag.".into()); }
		if read(git(root).args(["rev-parse", "--verify", &branch_ref]))?.trim() != head {
			return Err("Branch changed during the remote check. Refresh before pushing.".into());
		}
		let mut command: Command = source.command();
		command.args(["-c", &format!("remote.{remote}.mirror=false"), "push", "--atomic", "--no-follow-tags", "--recurse-submodules=no"]);
		if selection.include_branch {
			if status.blocked { return Err("Fetch and integrate remote changes before pushing.".into()); }
			if status.tip.is_none() { command.arg("--set-upstream"); }
		}
		command.args(["--", remote]);
		if selection.include_branch {
			command.arg(format!("{branch_ref}:{target_ref}"));
		}
		for (name, id) in selection.tags {
			command.arg(format!("{id}:refs/tags/{name}"));
		}
		let result: Output = command.output().map_err(|error| error.to_string())?;
		if !result.status.success() {
			return Err("Push failed. Check write access, branch or tag protection, and remote changes.".into());
		}
	}
	Ok(Some(status))
}
