use std::{
	collections::HashSet,
	path::{Path, PathBuf},
	sync::{Arc, Mutex, MutexGuard, mpsc::{self, Receiver, RecvTimeoutError, SyncSender}},
	thread,
	time::{Duration, Instant},
};

use gix::{AttributeStack, Repository, Worktree, bstr::BStr};
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

pub type RepositoryWatcher = RecommendedWatcher;

#[derive(Default)]
struct Batch {
	files: HashSet<PathBuf>,
	local: bool,
	refs: bool,
}

impl Batch {
	fn record(&mut self, path: &Path, root: &Path, git: &Path, common: &Path) {
		if let Ok(relative) = path.strip_prefix(git).or_else(|_| path.strip_prefix(common)) {
			if relative.extension().is_some_and(|ext| ext == "lock") { return; }
			if relative.starts_with("refs") || relative.starts_with("reftable")
				|| matches!(relative.to_str(), Some("HEAD" | "packed-refs" | "config" | "config.worktree" | "shallow" | "")) {
				self.refs = true;
			} else if relative == Path::new("index") || relative.starts_with("info") || relative == Path::new("MERGE_HEAD") {
				self.local = true;
			}
		} else if let Ok(relative) = path.strip_prefix(root) {
			if relative == Path::new(".git") || relative.as_os_str().is_empty() {
				self.refs = true;
			} else if self.files.len() >= 4096 {
				self.local = true;
			} else if !self.local && !self.refs {
				self.files.insert(relative.to_owned());
			}
		}
	}

	fn visible(&self, root: &Path) -> gix::Result<bool> {
		if self.refs || self.local { return Ok(true); }
		if self.files.is_empty() { return Ok(false); }
		let repo: Repository = gix::open(root)?;
		let Some(tree): Option<Worktree<'_>> = repo.worktree() else { return Ok(true) };
		let index: gix::worktree::Index = repo.index_or_empty()?;
		let mut excludes: AttributeStack<'_> = tree.excludes(None)?;
		for file in &self.files {
			let name: String = file.to_string_lossy().replace('\\', "/");
			if index.entry_by_path(BStr::new(&name)).is_some() || !excludes.at_path(file, None)?.is_excluded() {
				return Ok(true);
			}
		}
		Ok(false)
	}
}

pub fn start(root: &Path, emit: impl Fn(bool) + Send + 'static) -> Result<RepositoryWatcher, String> {
	let root: PathBuf = dunce::canonicalize(root).map_err(|error| error.to_string())?;
	let repo: Repository = gix::open(&root).map_err(|error| error.to_string())?;
	let git: PathBuf = dunce::canonicalize(repo.git_dir()).map_err(|error| error.to_string())?;
	let common: PathBuf = dunce::canonicalize(repo.common_dir()).map_err(|error| error.to_string())?;
	let batch: Arc<Mutex<Batch>> = Arc::default();
	let pending: Arc<Mutex<Batch>> = Arc::clone(&batch);
	let (tx, rx): (SyncSender<()>, Receiver<()>) = mpsc::sync_channel(1);
	let roots: [PathBuf; 3] = [root.clone(), common.clone(), git.clone()];
	let base: PathBuf = root.clone();
	let mut watcher: RecommendedWatcher = RecommendedWatcher::new(move |result: notify::Result<Event>| {
		let Ok(mut changes) = pending.lock() else { return };
		match result {
			Ok(event) if event.need_rescan() => changes.refs = true,
			Ok(event) if matches!(event.kind, EventKind::Access(_)) => return,
			Ok(event) => {
				for path in event.paths { changes.record(&path, &base, &git, &common); }
			}
			Err(_) => changes.refs = true,
		}
		if changes.local || changes.refs || !changes.files.is_empty() { let _ = tx.try_send(()); }
	}, Config::default().with_follow_symlinks(false)).map_err(|error| error.to_string())?;
	// Linked worktrees can have their index and shared refs outside the checkout.
	for (i, dir) in roots.iter().enumerate() {
		if roots[..i].iter().any(|other| dir.starts_with(other)) { continue; }
		watcher.watch(dir, RecursiveMode::Recursive).map_err(|error| error.to_string())?;
	}
	thread::Builder::new().name("repository-events".into()).spawn(move || {
		while rx.recv().is_ok() {
			let start: Instant = Instant::now();
			while start.elapsed() < Duration::from_millis(1500) {
				match rx.recv_timeout(Duration::from_millis(300)) {
					Ok(()) => continue,
					Err(RecvTimeoutError::Timeout) => break,
					Err(RecvTimeoutError::Disconnected) => return,
				}
			}
			let changes: Batch = {
				let mut guard: MutexGuard<'_, Batch> = match batch.lock() { Ok(value) => value, Err(_) => return };
				std::mem::take(&mut *guard)
			};
			if changes.visible(&root).unwrap_or(true) { emit(changes.refs); }
		}
	}).map_err(|error| error.to_string())?;
	Ok(watcher)
}
