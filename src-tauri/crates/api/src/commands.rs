use std::{
	collections::BTreeMap,
	env,
	num::NonZeroU32,
	path::{Path, PathBuf},
	process::Command,
	sync::{Arc, Mutex, MutexGuard},
	time::Duration,
};

use desktop_db::Database;
use desktop_git::{CloneJob, CloneProgress, watch::{self, RepositoryWatcher}, workspace::{self, HistoryAction, Workspace, push::{self, PushRequest, PushStatus}, tags::{TagList, TagSource}}};
use tokio::{task::{self, JoinHandle}, time::{self, Interval}};
use rfd::{AsyncFileDialog, FileHandle};
use desktop_gh::{RepositorySecrets, SecretInfo, auth::{self, Login}};
use tauri::{Emitter, State, WebviewWindow, ipc::Channel};

#[derive(Default)]
pub struct ActiveWatch(Mutex<Option<(String, Option<RepositoryWatcher>)>>);

#[tauri::command]
pub async fn watch_repository(window: WebviewWindow, state: State<'_, ActiveWatch>, path: PathBuf, id: String) -> Result<(), String> {
	// Reserve the subscription before opening the repository. A later switch or
	// cancellation must win even if the original watcher takes longer to start.
	*state.0.lock().map_err(|_| "Watcher unavailable")? = Some((id.clone(), None));
	let subscription: String = id.clone();
	let watcher: RepositoryWatcher = in_repository(path, move |root| {
		watch::start(&root, move |refs| {
			let _ = window.emit("repository-changed", (&subscription, refs));
		})
	}).await?;
	let mut active: MutexGuard<'_, Option<(String, Option<RepositoryWatcher>)>> = state.0.lock().map_err(|_| "Watcher unavailable")?;
	if let Some((current, slot)) = active.as_mut() {
		if *current == id { *slot = Some(watcher); }
	}
	Ok(())
}

#[tauri::command]
pub async fn unwatch_repository(state: State<'_, ActiveWatch>, id: String) -> Result<(), String> {
	let mut active: MutexGuard<'_, Option<(String, Option<RepositoryWatcher>)>> = state.0.lock().map_err(|_| "Watcher unavailable")?;
	if active.as_ref().is_some_and(|(current, _)| *current == id) { *active = None; }
	Ok(())
}

#[tauri::command]
pub async fn repository_groups() -> Result<Vec<(String, Option<String>)>, String> {
	tauri::async_runtime::spawn_blocking(|| {
		let saved: Vec<String> = Database::open_local()?.repositories().map_err(|error| error.to_string())?;
		Ok(saved.into_iter().map(|path: String| {
			let github: Option<String> = workspace::github_repository(Path::new(&path));
			(path, github)
		}).collect())
	}).await.map_err(|error: tauri::Error| error.to_string())?
}

async fn in_repository<T, F>(path: PathBuf, operation: F) -> Result<T, String>
where
	T: Send + 'static,
	F: FnOnce(PathBuf) -> Result<T, String> + Send + 'static,
{
	in_saved_path(path, move |root| {
		desktop_git::existing_worktree(&root)?;
		operation(root)
	}).await
}

async fn in_saved_path<T, F>(path: PathBuf, operation: F) -> Result<T, String>
where
	T: Send + 'static,
	F: FnOnce(PathBuf) -> Result<T, String> + Send + 'static,
{
	tauri::async_runtime::spawn_blocking(move || {
		let saved: Vec<String> = Database::open_local()?.repositories().map_err(|error| error.to_string())?;
		if !saved.iter().any(|entry| PathBuf::from(entry) == path) {
			return Err("Select a registered repository.".into());
		}
		operation(path)
	}).await.map_err(|error: tauri::Error| error.to_string())?
}

// Called only by Git operations running on the blocking worker pool.
fn git_token() -> Result<Option<String>, String> {
	tokio::runtime::Handle::current().block_on(auth::token(&get_proxy()?))
}

async fn check_or_push(path: PathBuf, request: Option<PushRequest>) -> Result<Option<PushStatus>, String> {
	let proxy: String = get_proxy()?;
	let git_proxy: String = proxy.clone();
	let (result, rejected): (Option<PushStatus>, Option<String>) = in_repository(path, move |root| {
		let mut used: Option<String> = None;
		let status: Result<Option<PushStatus>, String> = push::inspect(&root, &git_proxy, || {
			used = git_token()?;
			Ok(used.clone())
		}, request);
		if used.is_some() && status.as_ref().is_err_and(|reason| reason == push::GITHUB_AUTH_FAILED) {
			return Ok((None, used));
		}
		Ok((status?, None))
	}).await?;
	if let Some(value) = rejected {
		auth::verify_session(&proxy, &value).await?;
		return Err("GitHub verified your account but Git authentication failed. Check the push URL, repository access and proxy.".into());
	}
	Ok(result)
}

#[tauri::command]
pub async fn push_status(path: PathBuf, cached: Option<bool>) -> Result<Option<PushStatus>, String> {
	if cached == Some(true) {
		return in_repository(path, |root| push::cached(&root)).await;
	}
	check_or_push(path, None).await
}

#[tauri::command]
pub async fn push_repository(path: PathBuf, request: PushRequest) -> Result<(), String> {
	check_or_push(path, Some(request)).await.map(|_| ())
}

#[tauri::command]
pub async fn commit_tags(path: PathBuf, sha: String, source: String) -> Result<Option<TagList>, String> {
	in_repository(path, move |root| {
		let proxy: String = if source == "local" { String::new() } else { get_proxy()? };
		TagSource::open(&root, &source, &proxy, git_token)?.map(|location| location.list(&sha)).transpose()
	}).await
}

#[tauri::command]
pub async fn delete_tag(path: PathBuf, sha: String, source: String, name: String, oid: String, destination: String) -> Result<(), String> {
	in_repository(path, move |root| {
		let proxy: String = if source == "local" { String::new() } else { get_proxy()? };
		let location: TagSource<'_> = TagSource::open(&root, &source, &proxy, git_token)?.ok_or("Remote no longer configured.")?;
		location.delete(&sha, &name, &oid, &destination)
	}).await
}

#[tauri::command]
pub async fn undo_commit(path: PathBuf, branch: String, head: String, offline: bool) -> Result<(String, String), String> {
	in_repository(path, move |root| {
		// Local HEAD, branch, remote-tracking refs and index are always checked by undo_commit.
		if !offline {
			if let Some(status) = push::inspect(&root, &get_proxy()?, git_token, None)
				.map_err(|reason| if reason == push::GITHUB_AUTH_FAILED { "Cannot verify remote history. Check GitHub sign-in.".to_owned() } else { reason })? {
				if !status.is_unpushed(&head) {
					return Err("This commit is no longer pending push. Refresh the repository.".into());
				}
			}
		}
		workspace::undo_commit(&root, &branch, &head)
	}).await
}

#[tauri::command]
pub async fn history_action(path: PathBuf, branch: String, head: String, sha: String, action: HistoryAction) -> Result<(), String> {
	in_repository(path, move |root| workspace::apply_history_action(&root, &branch, &head, &sha, action)).await
}

#[tauri::command]
pub async fn view_commit_on_github(path: PathBuf, sha: String) -> Result<(), String> {
	if !matches!(sha.len(), 40 | 64) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
		return Err("Invalid commit ID".into());
	}
	in_repository(path, move |root| {
		let target: String = workspace::github_repository(&root).ok_or("No GitHub origin configured.")?;
		open::that(format!("https://github.com/{target}/commit/{sha}")).map_err(|error| error.to_string())
	}).await
}

#[tauri::command]
pub async fn repository_url(path: PathBuf) -> Result<String, String> {
	in_repository(path, |root| workspace::origin_url(&root)).await
}

#[tauri::command]
pub async fn show_in_explorer(path: PathBuf) -> Result<(), String> {
	in_repository(path, |root| {
		let windows: PathBuf = PathBuf::from(env::var_os("SystemRoot").ok_or("Windows directory not found.")?);
		Command::new(windows.join("explorer.exe")).arg(root).spawn()
			.map(|_| ()).map_err(|error| format!("Cannot open Explorer: {error}"))
	}).await
}

fn valid_editor(path: &Path) -> bool {
	path.is_absolute() && path.is_file() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
}

#[tauri::command]
pub async fn open_in_editor(path: PathBuf, choose: bool, file: Option<String>) -> Result<(), String> {
	let saved: Option<PathBuf> = if choose {
		None
	} else {
		Database::open_local()?.editor().map_err(|error| error.to_string())?.map(PathBuf::from)
			.filter(|editor| valid_editor(editor))
	};
	let remember: bool = saved.is_none();
	let editor: PathBuf = if let Some(executable) = saved {
		executable
	} else {
		let selected: Option<FileHandle> = AsyncFileDialog::new()
			.set_title("Choose an editor to open this repository")
			.add_filter("Editor executable", &["exe"]).pick_file().await;
		let Some(file) = selected else { return Ok(()) };
		file.path().to_owned()
	};
	in_repository(path, move |root| {
		if !valid_editor(&editor) {
			return Err("Choose an existing editor .exe file.".into());
		}
		let target: PathBuf = match file {
			Some(name) => workspace::conflicts::regular_path(&root, &name)?,
			None => root,
		};
		Command::new(&editor).arg(target).spawn().map_err(|error| format!("Cannot start editor: {error}"))?;
		if remember {
			Database::open_local()?.save_editor(editor.to_str().ok_or("Invalid editor path.")?)
				.map_err(|error| error.to_string())?;
		}
		Ok(())
	}).await
}

#[tauri::command]
pub async fn merge_branch(path: PathBuf, branch: String, head: String, source: String, remote: bool) -> Result<String, String> {
	in_repository(path, move |root| workspace::merge_branch(&root, &branch, &head, &source, remote)).await
}

#[tauri::command]
pub async fn resolve_merge(
	path: PathBuf, branch: String, head: String, incoming: String, action: workspace::conflicts::Resolution, file: Option<String>,
) -> Result<(), String> {
	in_repository(path, move |root| workspace::conflicts::resolve(&root, &branch, &head, &incoming, action, file)).await
}

#[tauri::command]
pub async fn preview_branch_deletion(path: PathBuf, name: String, remote: bool) -> Result<workspace::delete_branch::BranchDeletion, String> {
	in_repository(path, move |root| workspace::delete_branch::preview(&root, &name, remote)).await
}

#[tauri::command]
pub async fn delete_branch(path: PathBuf, request: workspace::delete_branch::BranchDeletion, delete_remote: bool, force: bool) -> Result<(), String> {
	in_repository(path, move |root| workspace::delete_branch::delete(&root, request, delete_remote, force, get_proxy, git_token)).await
}

#[tauri::command]
pub async fn repository_operation(path: PathBuf, request: workspace::operations::Request) -> Result<String, String> {
	in_repository(path, move |root| workspace::operations::execute(&root, request, get_proxy, git_token)).await
}

#[tauri::command]
pub async fn list_worktrees(path: PathBuf) -> Result<Vec<String>, String> {
	in_repository(path, |root| workspace::operations::worktrees(&root)).await
}

#[tauri::command]
pub async fn init_repository(path: PathBuf) -> Result<String, String> {
	tauri::async_runtime::spawn_blocking(move || {
		workspace::operations::init(&path)?;
		let root: String = desktop_git::existing_worktree(&path)?;
		Database::open_local()?.add_repository(&root).map_err(|error| error.to_string())?;
		Ok(root)
	}).await.map_err(|error: tauri::Error| error.to_string())?
}

#[tauri::command]
pub async fn open_repository_tool(path: PathBuf, tool: String, branch: String) -> Result<(), String> {
	in_repository(path, move |root| {
		if tool == "shell" {
			let system: PathBuf = env::var_os("SystemRoot").ok_or("Windows directory not found.").map(PathBuf::from)?;
			let mut shell: Command = Command::new(system.join("System32/cmd.exe"));
			#[cfg(windows)]
			{
				use std::os::windows::process::CommandExt;
				shell.creation_flags(0x00000010); // CREATE_NEW_CONSOLE
			}
			return shell.arg("/d").current_dir(root)
				.spawn().map(|_| ()).map_err(|error| error.to_string());
		}
		if tool == "copilot" {
			let executable: PathBuf = [("LOCALAPPDATA", "Programs/GitHub Copilot/github.exe"), ("ProgramFiles", "GitHub Copilot/github.exe")]
				.into_iter().filter_map(|(key, name)| env::var_os(key).map(|dir| PathBuf::from(dir).join(name)))
				.find(|path| path.is_absolute() && path.is_file()).ok_or("GitHub Copilot was not found in the default Windows installation folders.")?;
			return Command::new(executable).arg("open").arg(root).spawn().map(|_| ()).map_err(|error| error.to_string());
		}
		let repo: String = workspace::github_repository(&root).ok_or("No GitHub origin configured.")?;
		let mut url: tauri::Url = format!("https://github.com/{repo}").parse().map_err(|_| "Invalid repository URL.")?;
		match tool.as_str() {
			"github" => {}
			"issue" => { url.path_segments_mut().map_err(|_| "Invalid URL.")?.extend(["issues", "new"]); }
			"compare-web" | "branch-web" => {
				let page: &str = if tool == "compare-web" { "compare" } else { "tree" };
				url.path_segments_mut().map_err(|_| "Invalid URL.")?.extend([page, &branch]);
			}
			_ => return Err("Unknown repository tool.".into()),
		}
		open::that(url.as_str()).map_err(|error| error.to_string())
	}).await
}

#[tauri::command]
pub async fn branch_info(path: PathBuf) -> Result<workspace::BranchInfo, String> {
	in_repository(path, |root| workspace::branch_info(&root)).await
}

#[tauri::command]
pub async fn list_pull_requests(path: PathBuf, source: String) -> Result<Vec<desktop_gh::PullRequest>, String> {
	let repo: String = in_repository(path, move |root| workspace::github_remote(&root, &source).ok_or("No GitHub remote.".into())).await?;
	desktop_gh::pulls(&repo, &get_proxy()?).await
}

#[tauri::command]
pub async fn create_pull_request(path: PathBuf, source: String, branch: String) -> Result<(), String> {
	in_repository(path, move |root| {
		let repo: String = workspace::github_remote(&root, &source).ok_or("No GitHub remote.")?;
		let origin: String = workspace::github_repository(&root).unwrap_or_else(|| repo.clone());
		let mut url: tauri::Url = format!("https://github.com/{repo}/compare/").parse().map_err(|_| "Invalid GitHub URL.")?;
		let target: String = if origin == repo { branch } else { format!("{}:{branch}", origin.split('/').next().unwrap_or_default()) };
		url.path_segments_mut().map_err(|_| "Invalid GitHub URL.")?.pop_if_empty().push(&target);
		url.set_query(Some("expand=1"));
		open::that(url.as_str()).map_err(|error| error.to_string())
	}).await
}

#[tauri::command]
pub async fn switch_branch(path: PathBuf, request: workspace::SwitchRequest) -> Result<(), String> {
	in_repository(path, move |root| workspace::switch_branch(&root, request, get_proxy, git_token)).await
}

#[tauri::command]
pub async fn stash_all_changes(path: PathBuf, branch: String, head: String, files: BTreeMap<String, String>) -> Result<(), String> {
	in_repository(path, move |root| workspace::stash_all_changes(&root, &branch, &head, &files).map(|_| ())).await
}

#[tauri::command]
pub async fn restore_stash(path: PathBuf, branch: String, head: String, id: String) -> Result<(), String> {
	in_repository(path, move |root| workspace::restore_stash(&root, &branch, &head, &id)).await
}

#[tauri::command]
pub async fn remove_repository(path: String) -> Result<Vec<String>, String> {
	tauri::async_runtime::spawn_blocking(move || Database::open_local()?.remove_repository(&path).map_err(|error| error.to_string()))
		.await.map_err(|error: tauri::Error| error.to_string())?
}

#[tauri::command]
pub async fn repository_workspace(path: PathBuf) -> Result<Option<Workspace>, String> {
	in_saved_path(path, |root| {
		if !root.try_exists().map_err(|error| error.to_string())?
			|| !root.is_dir() || !root.join(".git").try_exists().map_err(|error| error.to_string())? {
			return Ok(None);
		}
		desktop_git::existing_worktree(&root)?;
		workspace::snapshot(&root).map(Some)
	}).await
}

#[tauri::command]
pub async fn select_repository(path: String, replacement: Option<PathBuf>) -> Result<Vec<String>, String> {
	tauri::async_runtime::spawn_blocking(move || {
		let root: String = match replacement {
			Some(folder) => desktop_git::existing_worktree(&folder)?,
			None => path.clone(),
		};
		Database::open_local()?.select_repository(&path, &root).map_err(|error| error.to_string())
	}).await.map_err(|error: tauri::Error| error.to_string())?
}

#[tauri::command]
pub async fn list_commit_files(path: PathBuf, revision: String) -> Result<workspace::commit_files::CommitFiles, String> {
	in_repository(path, move |root| workspace::commit_files::list(&root, &revision)).await
}

#[tauri::command]
pub async fn commit_file_diff(path: PathBuf, revision: String, file: String, previous: Option<String>) -> Result<String, String> {
	in_repository(path, move |root| workspace::commit_files::preview(&root, &revision, &file, previous.as_deref())).await
}

#[tauri::command]
pub async fn repository_diff(path: PathBuf, file: String) -> Result<String, String> {
	in_repository(path, move |root| workspace::preview(&root, &file)).await
}

#[tauri::command]
pub async fn image_diff(path: PathBuf, file: String, revision: Option<String>, previous: Option<String>) -> Result<workspace::images::Images, String> {
	in_repository(path, move |root| workspace::images::preview(&root, &file, revision.as_deref(), previous.as_deref())).await
}

#[tauri::command]
pub async fn discard_changes(
	path: PathBuf, branch: String, head: Option<String>, files: BTreeMap<String, String>, line: Option<(usize, String)>,
) -> Result<(), String> {
	in_repository(path, move |root| workspace::discard_changes(&root, &branch, head, files, line)).await
}

#[tauri::command]
pub async fn commit_files(path: PathBuf, branch: String, head: Option<String>, paths: Vec<String>, message: String) -> Result<(), String> {
	in_repository(path, move |root| workspace::commit(&root, branch, head, paths, message)).await
}

#[tauri::command]
pub async fn list_repositories() -> Result<Vec<String>, String> {
	tauri::async_runtime::spawn_blocking(|| Database::open_local()?.repositories().map_err(|error| error.to_string()))
		.await.map_err(|error: tauri::Error| error.to_string())?
}

#[tauri::command]
pub async fn add_existing_repository(path: PathBuf) -> Result<String, String> {
	tauri::async_runtime::spawn_blocking(move || {
		let root: String = desktop_git::existing_worktree(&path)?;
		Database::open_local()?.add_repository(&root).map_err(|error| error.to_string())?;
		Ok(root)
	}).await.map_err(|error: tauri::Error| error.to_string())?
}

#[tauri::command]
pub async fn choose_existing_repository() -> Option<PathBuf> {
	let folder: FileHandle = AsyncFileDialog::new()
		.set_title("Choose an existing Git repository")
		.pick_folder().await?;
	Some(folder.path().to_owned())
}

#[tauri::command]
pub async fn choose_clone_parent() -> Option<PathBuf> {
	let folder: FileHandle = AsyncFileDialog::new()
		.set_title("Choose the parent folder for the repository")
		.pick_folder().await?;
	Some(folder.path().to_owned())
}

struct RunningClone {
	id: u32,
	job: Arc<CloneJob>,
	closing: bool,
}

type CloneSlot = Option<RunningClone>;

#[derive(Default)]
pub struct ActiveClone(Mutex<CloneSlot>);

impl ActiveClone {
	pub fn cancel_on_close(&self) -> bool {
		let Ok(mut slot) = self.0.lock() else { return false; };
		let Some(running) = slot.as_mut() else { return false; };
		running.closing = true;
		running.job.cancel();
		true
	}
}

#[tauri::command]
pub fn cancel_clone(active: State<'_, ActiveClone>, id: u32) -> Result<(), String> {
	let slot: MutexGuard<'_, CloneSlot> = active.0.lock().map_err(|_| "Clone unavailable.")?;
	if let Some(running) = slot.as_ref() {
		if running.id == id { running.job.cancel(); }
	}
	Ok(())
}

/// Clone a repository without blocking the window thread.
#[tauri::command]
pub async fn clone_repository(
	window: WebviewWindow, active: State<'_, ActiveClone>, progress: Channel<CloneProgress>,
	url: String, destination: String, depth: Option<u32>,
) -> Result<(), String> {
	let depth: Option<NonZeroU32> = match depth {
		Some(value) => Some(NonZeroU32::new(value).ok_or("克隆深度必须大于零")?),
		None => None,
	};
	let destination: PathBuf = PathBuf::from(destination);
	let job: Arc<CloneJob> = Arc::new(CloneJob::default());
	{
		let mut slot: MutexGuard<'_, CloneSlot> = active.0.lock().map_err(|_| "Clone unavailable.")?;
		if slot.is_some() { return Err("A clone is already running.".into()); }
		*slot = Some(RunningClone { id: progress.id(), job: job.clone(), closing: false });
	}
	let worker: Arc<CloneJob> = job.clone();
	let mut handle: JoinHandle<Result<(), String>> = task::spawn_blocking(move || {
		let token: Option<String> = if desktop_git::github_https(&url) { git_token()? } else { None };
		worker.run(&url, &destination, depth, token, &get_proxy()?)
	});
	let mut timer: Interval = time::interval(Duration::from_millis(150));
	let mut last: Option<CloneProgress> = None;
	let result: Result<(), String> = loop {
		tokio::select! {
			result = &mut handle => break result.unwrap_or_else(|_| Err("Clone worker failed.".into())),
			_ = timer.tick() => {
				let report: CloneProgress = job.progress();
				if last.as_ref() != Some(&report) {
					if progress.send(report).is_err() { job.cancel(); }
					last = Some(report);
				}
			}
		}
	};
	let finished: CloneSlot = active.0.lock().map_err(|_| "Clone unavailable.")?.take();
	if finished.is_some_and(|running| running.closing) {
		window.close().map_err(|error| error.to_string())?;
	}
	result
}

async fn repository_secrets(path: PathBuf, target: String, token: Option<String>) -> Result<RepositorySecrets, String> {
	let github: String = in_repository(path, |root| {
		workspace::github_repository(&root).ok_or_else(|| "No GitHub origin configured.".to_owned())
	}).await?;
	if github != target {
		return Err("The origin changed. Refresh and reopen the secret dialog.".into());
	}
	let token: String = match token {
		Some(value) => value,
		None => auth::token(&get_proxy()?).await?.ok_or("Sign in to GitHub first.")?,
	};
	RepositorySecrets::new(&get_proxy()?, token, &github)
}

#[tauri::command]
pub async fn list_repository_secrets(path: PathBuf, target: String, token: Option<String>) -> Result<Vec<SecretInfo>, String> {
	repository_secrets(path, target, token).await?.list().await
}

#[tauri::command]
pub async fn delete_repository_secret(path: PathBuf, target: String, token: Option<String>, name: String) -> Result<(), String> {
	repository_secrets(path, target, token).await?.delete(&name).await
}

#[tauri::command]
pub async fn set_repository_secret(path: PathBuf, target: String, token: Option<String>, name: String, value: String) -> Result<(), String> {
	repository_secrets(path, target, token).await?.set(&name, &value).await
}

#[tauri::command]
pub fn github_account() -> Result<Option<String>, String> {
	auth::account()
}

#[tauri::command]
pub async fn github_sign_out() -> Result<(), String> {
	auth::sign_out().await
}

#[tauri::command]
pub async fn github_login(login: State<'_, Login>, method: String, code: Channel<String>) -> Result<String, String> {
	login.start(&get_proxy()?, &method, move |value: String| {
		code.send(value).ok();
	}).await
}

#[tauri::command]
pub fn github_cancel_login(login: State<'_, Login>) {
	login.cancel();
}

#[tauri::command]
pub fn github_page(page: String) -> Result<(), String> {
	let url: &str = match page.as_str() {
		"device" => "https://github.com/login/device",
		"oauth-settings" => "https://github.com/settings/developers",
		"help" => "https://docs.github.com/",
		_ => return Err("Unknown page.".into()),
	};
	open::that(url).map_err(|_| "Could not open the browser.".into())
}

#[tauri::command]
pub fn get_confirmations() -> Result<BTreeMap<String, bool>, String> {
	Database::open_local()?.confirmations().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn save_confirmations(values: BTreeMap<String, bool>) -> Result<(), String> {
	Database::open_local()?.save_confirmations(values).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_proxy() -> Result<String, String> {
	let proxy: String = Database::open_local()?.proxy().map_err(|error| error.to_string())?.unwrap_or_default();
	auth::validate_proxy(&proxy)?;
	Ok(proxy)
}

#[tauri::command]
pub fn save_proxy(proxy: String) -> Result<(), String> {
	auth::validate_proxy(proxy.trim())?;
	Database::open_local()?.save_proxy(proxy.trim()).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn test_proxy(proxy: String) -> Result<(), String> {
	auth::test_proxy(proxy.trim()).await
}
