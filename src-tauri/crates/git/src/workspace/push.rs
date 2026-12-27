use std::{collections::BTreeMap, path::Path, process::{Command, Output}};

use serde::{Deserialize, Serialize};
use base64::{Engine, engine::general_purpose::STANDARD};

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
	upstream: Option<TrackingCounts>,
	unpublished: Vec<String>,
	blocked: bool,
	tags: BTreeMap<String, String>,
	conflicts: Vec<String>,
}

#[derive(Serialize)]
struct TrackingCounts {
	ahead: usize,
	behind: usize,
}

// Pull follows the fetched upstream, which can differ from the push URL.
// An unpublished branch or an upstream not fetched yet has no counts.
fn tracking_counts(root: &Path, head: &str) -> Option<TrackingCounts> {
	let range: String = format!("{head}...@{{upstream}}");
	let counts: String = read("rev-list", git(root).args(["rev-list", "--left-right", "--count", &range, "--"])).ok()?;
	let (ahead, behind): (&str, &str) = counts.trim().split_once('\t')?;
	Some(TrackingCounts { ahead: ahead.parse().ok()?, behind: behind.parse().ok()? })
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

pub const GITHUB_AUTH_FAILED: &str = "github_git_auth_failed";

// Include only server rejection messages, never the command line or request headers.
fn rejection_details(output: &Output, command: &Command) -> String {
	let mut text: String = String::from_utf8_lossy(&output.stderr).into_owned();
	for (key, value) in command.get_envs() {
		if key != "DESKTOP_GITHUB_AUTH" { continue; }
		if let Some(header) = value.and_then(|value| value.to_str()) {
			text = text.replace(header, "[redacted]");
			if let Some(encoded) = header.strip_prefix("Authorization: Basic ") {
				text = text.replace(encoded, "[redacted]");
				if let Ok(decoded) = STANDARD.decode(encoded) {
					if let Ok(pair) = String::from_utf8(decoded) {
						if let Some((_, token)) = pair.split_once(':') {
							if !token.is_empty() { text = text.replace(token, "[redacted]"); }
						}
					}
				}
			}
		}
	}
	let lines: Vec<String> = text.lines().filter(|line| {
		line.starts_with("remote:") || line.contains("[remote rejected]")
	}).take(16).map(|line| {
		line.split_whitespace().map(|word| {
			if word.contains("://") || word.contains('@') ||
				["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"].iter().any(|prefix| word.contains(prefix)) {
				"[redacted]".to_owned()
			} else { word.chars().filter(|c| !c.is_control()).take(300).collect() }
		}).collect::<Vec<String>>().join(" ")
	}).collect();
	lines.join("\n")
}

pub(super) fn checked(step: &str, command: &mut Command) -> Result<Output, String> {
	let output: Output = command.env("LC_ALL", "C").output()
		.map_err(|error| format!("git {step} could not start: {error}"))?;
	if output.status.success() { return Ok(output); }
	let error: String = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
	let has = |patterns: &[&str]| -> bool { patterns.iter().any(|pattern| error.contains(pattern)) };
	let reason: &str = if has(&["407", "proxy authentication"]) {
		"Proxy authentication required."
	} else if has(&["authentication failed", "invalid username", "invalid credentials", "error: 401",
		"could not read username", "could not read password", "terminal prompts disabled",
		"user interactivity", "unable to get password from user", "unable to get username from user"]) {
		if command.get_envs().any(|(key, value)| key == "DESKTOP_GITHUB_AUTH" && value.is_some()) {
			return Err(GITHUB_AUTH_FAILED.into());
		}
		"Git needs credentials and cannot prompt in the background. Sign in or check the remote credentials."
	} else if has(&["repository not found", "error: 404"]) {
		"Repository not found or inaccessible. Check the push URL and account access."
	} else if has(&["workflow"]) && has(&["scope", "permission"]) {
		"GitHub requires workflow permission to push Actions workflow changes. Sign in again and authorize workflow access."
	} else if has(&["support for password", "write access", "403", "permission denied", "access denied"]) {
		"Remote access denied. Check account permissions or the SSH key."
	} else if has(&["protected branch", "repository rule", "gh006", "gh013"]) {
		"Push rejected by the server. Check branch protection and repository rules."
	} else if has(&["non-fast-forward", "fetch first", "stale info"]) {
		"Remote history changed. Fetch and review the branch before pushing."
	} else if has(&["remote rejected", "hook declined"]) {
		"The server rejected this push. Check workflow permissions, repository rules or server hooks."
	} else if has(&["schannel", "ssl", "tls", "certificate"]) {
		"Secure connection failed. Check TLS and proxy settings."
	} else if has(&["http/2", "http2", "curl 92"]) {
		"HTTP/2 stream failed. Check the proxy connection."
	} else if has(&["could not resolve", "name resolution"]) {
		"Cannot resolve the remote or proxy host."
	} else if has(&["timed out", "timeout", "too slow"]) {
		"Connection timed out. Check the network and proxy."
	} else if has(&["proxy", "failed to connect", "connection refused", "connection reset", "empty reply", "recv failure", "unexpected disconnect", "remote end hung up"]) {
		"Connection interrupted. Check the network and proxy."
	} else if has(&["error: 5", "bad gateway", "service unavailable"]) {
		"Remote or proxy server unavailable. Retry later."
	} else if has(&["redirect", "error: 301", "error: 302"]) {
		"Remote redirected the request. Check the configured push URL."
	} else if has(&["config-env", "unknown option", "unknown switch"]) {
		"Git does not support the requested options. Check the installed Git version."
	} else if has(&["bad object", "bad revision", "unknown revision", "invalid object"]) {
		"Missing or invalid Git object. Fetch and check the local references."
	} else {
		"Git returned an unrecognized error."
	};
	let details: String = if step == "push" { rejection_details(&output, command) } else { String::new() };
	Err(format!("git {step} failed ({}). {reason}{}", output.status,
		if details.is_empty() { String::new() } else { format!("\n\n{details}") }))
}

fn read(step: &str, command: &mut Command) -> Result<String, String> {
	String::from_utf8(checked(step, command)?.stdout).map_err(|_| format!("git {step}: unsupported reference encoding."))
}

pub fn inspect(root: &Path, proxy: &str, token: impl FnOnce() -> Result<Option<String>, String>, request: Option<PushRequest>) -> Result<Option<PushStatus>, String> {
	inspect_refs(root, proxy, token, request, false)
}

pub fn cached(root: &Path) -> Result<Option<PushStatus>, String> {
	inspect_refs(root, "", || Ok(None), None, true)
}

fn inspect_refs(root: &Path, proxy: &str, token: impl FnOnce() -> Result<Option<String>, String>, request: Option<PushRequest>, cached: bool) -> Result<Option<PushStatus>, String> {
	let branch_ref: String = read("symbolic-ref", git(root).args(["symbolic-ref", "-q", "HEAD"]))?.trim().to_owned();
	let branch: &str = branch_ref.strip_prefix("refs/heads/").ok_or("Select a local branch.")?;
	let head: String = read("rev-parse", git(root).args(["rev-parse", "--verify", "HEAD"]))?.trim().to_owned();
	let tracking: String = read("for-each-ref", git(root).args(["for-each-ref", "--format=%(refname)%09%(upstream:remotename)%09%(upstream:remoteref)", &branch_ref]))?;
	let upstream: Option<(&str, &str)> = tracking.lines()
		.filter_map(|line| line.split_once('\t')).find(|(name, _)| *name == branch_ref)
		.and_then(|(_, value)| value.split_once('\t')).filter(|(remote, _)| !remote.is_empty());
	let (remote, target_ref): (&str, &str) = upstream.unwrap_or(("origin", &branch_ref));
	let target: &str = target_ref.strip_prefix("refs/heads/").ok_or("Invalid tracking branch.")?;
	if !matches!(remote, "origin" | "upstream") { return Err("Unsupported tracking remote.".into()); }
	let Some(source) = TagSource::open(root, remote, proxy, token)? else {
		return if request.is_some() { Err("Push remote is no longer configured.".into()) } else { Ok(None) };
	};
	let url: &str = source.push_url().ok_or("Missing push URL.")?;
	let refs: String = if cached { String::new() } else {
		read("ls-remote", source.command().args(["ls-remote", "--refs", "--", url, target_ref, "refs/tags/*"]))?
	};
	let advertised: BTreeMap<&str, &str> = refs.lines().filter_map(|line| line.split_once('\t'))
		.map(|(id, name)| (name, id)).collect();
	let tip: Option<String> = if cached {
		// Only the tracking branch is cached. Local tags do not indicate remote tag presence.
		let tracking_ref: String = format!("refs/remotes/{remote}/{target}");
		let local: String = read("for-each-ref", git(root).args(["for-each-ref", "--format=%(objectname)%09%(refname)", &tracking_ref]))?;
		local.lines().filter_map(|line| line.split_once('\t')).find(|(_, name)| *name == tracking_ref)
			.map(|(id, _)| id.to_owned())
	} else {
		advertised.get(target_ref).map(|id| id.to_string())
	};
	let mut status: PushStatus = PushStatus {
		cached,
		remote: remote.into(), branch: branch.into(), target: target.into(), head: head.clone(),
		destination: source.destination(), tip, ahead: 0, unpublished: Vec::new(),
		upstream: upstream.and_then(|_| tracking_counts(root, &head)),
		blocked: false, tags: BTreeMap::new(), conflicts: Vec::new(),
	};
	let local: String = if cached { String::new() } else {
		read("tag", git(root).args(["tag", "--merged", &head, "--format=%(objectname)%09%(refname)"]))?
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
		status.ahead = read("rev-list", git(root).args(["rev-list", "--count"]).args(&range))?.trim().parse().map_err(|_| "Invalid commit count.")?;
		status.unpublished = read("rev-list", git(root).args(["rev-list", "--max-count=100"]).args(&range))?.lines().map(str::to_owned).collect();
	}
	if let Some(selection) = request {
		if selection.head != head || selection.branch != branch || selection.target != target || selection.destination != status.destination
			|| selection.tip != status.tip || selection.tags.iter().any(|(name, id)| status.tags.get(name) != Some(id)) {
			return Err("Branch, remote or tags changed. Refresh before pushing.".into());
		}
		if !selection.include_branch && selection.tags.is_empty() { return Err("Select a branch or tag.".into()); }
		if read("rev-parse", git(root).args(["rev-parse", "--verify", &branch_ref]))?.trim() != head {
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
		checked("push", &mut command)?;
	}
	Ok(Some(status))
}
