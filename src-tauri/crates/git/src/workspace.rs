use std::{
	collections::BTreeMap,
	io::{Read, Take, Write},
	path::{Component, Path},
	process::{Child, ChildStdin, ChildStdout, Command, ExitStatus, Output, Stdio},
};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

use gix::{
	diff::index::Change,
	status::{Item, UntrackedFiles, index_worktree::iter::Summary},
	Repository,
};
use serde::Serialize;

pub fn origin_url(root: &Path) -> Result<String, String> {
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	let origin: gix::Remote<'_> = repo.find_remote("origin").map_err(|_| "No origin remote configured.")?;
	let mut url: gix::Url = origin.url(gix::remote::Direction::Fetch).ok_or("No origin URL configured.")?.clone();
	url.set_password(None);
	if url.scheme != gix::url::Scheme::Ssh {
		url.set_user(None);
	}
	let address: String = url.to_bstring().to_string();
	Ok(address.split(['?', '#']).next().unwrap_or_default().to_owned())
}

/// Group GitHub repositories without sending remote URLs or credentials to the UI.
pub fn github_repository(path: &Path) -> Option<String> {
	let repo: Repository = gix::open(path).ok()?;
	let remote: gix::Remote<'_> = repo.find_remote("origin").ok()?;
	let url: &gix::Url = remote.url(gix::remote::Direction::Fetch)?;
	if !url.host()?.eq_ignore_ascii_case("github.com") {
		return None;
	}
	let location: String = url.path.to_string();
	let (owner, project): (&str, &str) = location.trim_matches('/').split_once('/')?;
	let name: &str = project.strip_suffix(".git").unwrap_or(project);
	if owner.is_empty() || !owner.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
		|| matches!(name, "" | "." | "..")
		|| !name.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c)) {
		return None;
	}
	Some(format!("{owner}/{name}"))
}

#[derive(Serialize)]
pub struct Workspace {
	branch: String,
	head: Option<String>,
	files: BTreeMap<String, String>,
	history: Vec<(String, String, String)>,
	branches: Vec<String>,
	remotes: Vec<String>,
	metadata: HistoryMetadata,
}

mod history;
use history::HistoryMetadata;
pub use history::{HistoryAction, apply_history_action};

fn inspect(repo: &Repository, include_history: bool) -> gix::Result<Workspace> {
	let head: Option<String> = repo.head()?.id().map(|id| id.to_string());
	let branch: String = repo.head_name()?.map(|name| name.shorten().to_string())
		.unwrap_or_else(|| format!("Detached {}", head.as_deref().unwrap_or_default().chars().take(8).collect::<String>()));
	let mut files: BTreeMap<String, String> = BTreeMap::new();
	let status: gix::status::Iter = repo.status(gix::progress::Discard)?
		.untracked_files(UntrackedFiles::Files).into_iter([])?;
	for result in status {
		let item: Item = result?;
		let path: String = item.location().to_string();
		let kind: &str = match item {
			Item::IndexWorktree(change) => match change.summary() {
				None => continue,
				Some(Summary::Added) => "untracked",
				Some(Summary::IntentToAdd) => "added",
				Some(Summary::Removed) => "deleted",
				Some(Summary::Conflict) => "conflict",
				_ => "modified",
			},
			Item::TreeIndex(change) => match change {
				Change::Addition { .. } => "added",
				Change::Deletion { .. } => "deleted",
				_ => "modified",
			},
		};
		files.entry(path).and_modify(|entry| *entry = "mixed".into()).or_insert_with(|| kind.into());
	}
	let mut history: Vec<(String, String, String)> = Vec::new();
	let mut metadata: HistoryMetadata = HistoryMetadata::default();
	if include_history && head.is_some() {
		for result in repo.head_id()?.ancestors().all()?.take(100) {
			let commit: gix::Commit<'_> = result?.object()?;
			let title: String = commit.message_raw()?.to_string().lines().next().unwrap_or_default().to_owned();
			metadata.parents.insert(commit.id.to_string(), commit.parent_ids().map(|id| id.to_string()).collect());
			history.push((commit.id.to_string(), title, commit.author()?.name.to_string()));
		}
		metadata.load(repo)?;
	}
	let mut branches: Vec<String> = Vec::new();
	for reference in repo.references()?.local_branches()? {
		branches.push(reference?.name().shorten().to_string());
	}
	let mut remotes: Vec<String> = Vec::new();
	for result in repo.references()?.remote_branches()? {
		let reference: gix::Reference<'_> = result?;
		if reference.try_id().is_some() {
			remotes.push(reference.name().shorten().to_string());
		}
	}
	Ok(Workspace { branch, head, files, history, branches, remotes, metadata })
}

pub fn switch_branch(root: &Path, target: &str, remote: bool) -> Result<(), String> {
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	let current: Workspace = inspect(&repo, false).map_err(|error| error.to_string())?;
	let candidates: &[String] = if remote { &current.remotes } else { &current.branches };
	if !candidates.iter().any(|name| name == target) {
		return Err("This branch no longer exists. Refresh the repository.".into());
	}
	let mut command: Command = git(root);
	command.args(["switch", "--no-guess", "--no-overwrite-ignore"]);
	if remote {
		command.args(["--track", "--"]).arg(format!("refs/remotes/{target}"));
	} else {
		command.args(["--", target]);
	}
	let output: Output = command.output().map_err(|error| format!("Cannot start Git: {error}"))?;
	if !output.status.success() {
		return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
	}
	Ok(())
}

/// Merge an existing local or remote-tracking ref without switching or fetching.
pub fn merge_branch(root: &Path, branch: &str, head: &str, source: &str, remote: bool) -> Result<String, String> {
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	let current: Workspace = inspect(&repo, false).map_err(|error| error.to_string())?;
	if !current.branches.contains(&current.branch) || current.branch != branch || current.head.as_deref() != Some(head) {
		return Err("The current branch or HEAD changed. Refresh and choose the merge target again.".into());
	}
	if repo.state().is_some() || current.files.values().any(|kind| kind != "untracked") {
		return Err("Finish the current Git operation and commit or stash tracked changes before merging.".into());
	}
	let reference: String = if remote && current.remotes.iter().any(|name| name == source) {
		format!("refs/remotes/{source}")
	} else if !remote && source != branch && current.branches.iter().any(|name| name == source) {
		format!("refs/heads/{source}")
	} else {
		return Err("Select another existing branch to merge.".into());
	};
	let output: Output = git(root)
		.args(["merge", "--no-edit", "--no-autostash", "--no-overwrite-ignore", "--", &reference])
		.output().map_err(|error| format!("Cannot start Git: {error}"))?;
	if !output.status.success() {
		let details: String = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
		if repo.git_dir().join("MERGE_HEAD").exists() {
			return Err(format!("Merge in progress. Resolve conflicts in Git or run git merge --abort.\n{}", details.trim()));
		}
		return Err(details.trim().to_owned());
	}
	let updated: Repository = gix::open(root).map_err(|error| error.to_string())?;
	if updated.head_id().map_err(|error| error.to_string())?.to_string() == head {
		return Ok(format!("{branch} is already up to date with {source}."));
	}
	Ok(format!("Merged {source} into {branch}."))
}

pub fn snapshot(root: &Path) -> Result<Workspace, String> {
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	inspect(&repo, true).map_err(|error| error.to_string())
}

fn git(root: &Path) -> Command {
	let mut command: Command = Command::new("git");
	#[cfg(windows)]
	command.creation_flags(0x08000000);
	command.current_dir(root).args(["--no-pager", "--literal-pathspecs", "-c", "color.ui=false"])
		.env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null());
	command
}

pub fn preview(root: &Path, file: Option<String>, revision: Option<String>) -> Result<String, String> {
	let mut command: Command = git(root);
	if let Some(id) = revision {
		if !matches!(id.len(), 40 | 64) || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
			return Err("Invalid commit ID".into());
		}
		command.args(["show", "--no-ext-diff", "--no-textconv", "--format=medium", &id, "--"]);
	} else {
		let name: String = file.ok_or("Select a file")?;
		let path: &Path = Path::new(&name);
		if name.is_empty() || path.components().any(|c| !matches!(c, Component::Normal(_))) {
			return Err("Invalid file path".into());
		}
		let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
		let tracked: bool = git(root).args(["ls-files", "--error-unmatch", "--", &name])
			.output().map_err(|error| error.to_string())?.status.success();
		command.args(["diff", "--no-ext-diff", "--no-textconv", "--no-renames"]);
		if !tracked && root.join(path).is_file() {
			command.args(["--no-index", "--", "/dev/null", &name]);
		} else if repo.head().map_err(|error| error.to_string())?.id().is_some() {
			command.args(["HEAD", "--", &name]);
		} else {
			command.args(["--cached", "--", &name]);
		}
	}
	let mut child: Child = command.stdout(Stdio::piped()).stderr(Stdio::null())
		.spawn().map_err(|error| format!("Cannot start Git: {error}"))?;
	let mut data: Vec<u8> = Vec::new();
	let limit: u64 = 2 * 1024 * 1024;
	let mut reader: Take<ChildStdout> = child.stdout.take().ok_or("Cannot read Git output")?.take(limit);
	reader.read_to_end(&mut data).map_err(|error| error.to_string())?;
	if data.len() as u64 == limit {
		child.kill().ok();
		child.wait().ok();
		return Ok("Diff exceeds the 2 MiB preview limit.".into());
	}
	let status: ExitStatus = child.wait().map_err(|error| error.to_string())?;
	if !status.success() && !(status.code() == Some(1) && !data.is_empty()) {
		return Err(format!("Cannot display this diff ({status})."));
	}
	Ok(String::from_utf8_lossy(&data).into_owned())
}

// NUL-delimited literal paths also avoid Windows' command-line length limit.
fn with_paths(command: &mut Command, paths: &[String]) -> Result<(), String> {
	let mut child: Child = command.args(["--pathspec-from-file=-", "--pathspec-file-nul"])
		.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
		.spawn().map_err(|error| format!("Cannot start Git: {error}"))?;
	let mut input: ChildStdin = child.stdin.take().ok_or("Cannot send Git file selection")?;
	let payload: String = paths.join("\0") + "\0";
	let sent: std::io::Result<()> = input.write_all(payload.as_bytes());
	drop(input);
	let result: Output = child.wait_with_output().map_err(|error| error.to_string())?;
	if !result.status.success() {
		return Err(String::from_utf8_lossy(&result.stderr).into_owned());
	}
	sent.map_err(|error| error.to_string())
}

pub fn commit(root: &Path, branch: String, head: Option<String>, paths: Vec<String>, message: String) -> Result<(), String> {
	if paths.is_empty() || message.trim().is_empty() {
		return Err("Select files and enter a summary.".into());
	}
	let repo: Repository = gix::open(root).map_err(|error| error.to_string())?;
	let current: Workspace = inspect(&repo, false).map_err(|error| error.to_string())?;
	if current.branch != branch || current.head != head {
		return Err("HEAD changed. Refresh and review the selection.".into());
	}
	let mut new_files: Vec<String> = Vec::new();
	for path in &paths {
		match current.files.get(path).map(String::as_str) {
			Some("untracked") => new_files.push(path.clone()),
			Some("added" | "modified" | "deleted") => (),
			_ => return Err(format!("Review staged changes or conflicts in {path} before committing.")),
		}
	}
	if !new_files.is_empty() {
		with_paths(git(root).args(["add", "--intent-to-add"]), &new_files)?;
	}
	with_paths(git(root).args(["commit", "--only", "-m", message.trim()]), &paths)
}
