use std::{
	env,
	num::NonZeroU32,
	path::{Path, PathBuf},
	process::Command,
	sync::{Arc, Mutex, MutexGuard},
	time::Duration,
};

use desktop_db::Database;
use desktop_git::{CloneJob, CloneProgress, workspace::{self, HistoryAction, Workspace}};
use tokio::{task::{self, JoinHandle}, time::{self, Interval}};
use rfd::{AsyncFileDialog, FileHandle};
use desktop_gh::{RepositorySecrets, SecretInfo, auth::{self, Login}};
use tauri::{State, WebviewWindow, ipc::Channel, menu::{Menu, PredefinedMenuItem}};

#[tauri::command]
pub fn edit_context_menu(window: WebviewWindow) -> tauri::Result<()> {
	let menu: Menu<_> = Menu::with_items(&window, &[
		&PredefinedMenuItem::cut(&window, None)?,
		&PredefinedMenuItem::copy(&window, None)?,
		&PredefinedMenuItem::paste(&window, None)?,
		&PredefinedMenuItem::select_all(&window, None)?,
	])?;
	window.popup_menu(&menu)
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
pub async fn open_in_editor(path: PathBuf, choose: bool) -> Result<(), String> {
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
		Command::new(&editor).arg(root).spawn().map_err(|error| format!("Cannot start editor: {error}"))?;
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
pub async fn switch_branch(path: PathBuf, target: String, remote: bool) -> Result<(), String> {
	in_repository(path, move |root| workspace::switch_branch(&root, &target, remote)).await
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
pub async fn repository_diff(path: PathBuf, file: Option<String>, revision: Option<String>) -> Result<String, String> {
	in_repository(path, move |root| workspace::preview(&root, file, revision)).await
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
		let token: Option<String> = if desktop_git::github_https(&url) { auth::token()? } else { None };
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
		None => auth::token()?.ok_or("Sign in to GitHub first.")?,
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
pub fn github_sign_out() -> Result<(), String> {
	auth::sign_out()
}

#[tauri::command]
pub async fn github_login(login: State<'_, Login>, method: String, code: Channel<String>) -> Result<String, String> {
	login.start(&get_proxy()?, &method, "Ov23lijxslszYUpAVXDq", move |value: String| {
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
