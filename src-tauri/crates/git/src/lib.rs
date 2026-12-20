pub mod workspace;
pub mod watch;

use gix::{credentials::{helper::Action, protocol::Outcome}, sec::identity::Credentials};
use prodash::{progress::{Key, Task}, tree::Root};
use serde::Serialize;
use same_file::Handle;
use std::{
	fs, io::{self, ErrorKind}, thread, time::Duration,
	num::NonZeroU32,
	path::{Path, PathBuf},
	sync::{Arc, atomic::{AtomicBool, Ordering}},
};

/// Only register the selected working tree, never an unrelated parent repository.
pub fn existing_worktree(path: &Path) -> Result<String, String> {
	if !path.is_absolute() || !path.is_dir() {
		return Err("Choose an existing folder or enter its absolute path.".into());
	}
	let root: PathBuf = dunce::canonicalize(path).map_err(|_| "Cannot access this directory.")?;
	let repository: gix::Repository = gix::open(&root)
		.map_err(|_| "Cannot open this folder as a Git repository. Select its working tree root.")?;
	let worktree: &Path = repository.workdir().ok_or("Bare repositories have no working tree.")?;
	if dunce::canonicalize(worktree).map_err(|_| "Cannot access the working tree.")? != root {
		return Err("Select the working tree root instead of the Git metadata folder.".into());
	}
	root.into_os_string().into_string().map_err(|_| "Unsupported characters in repository path.".into())
}

/// Clone a repository into a path that does not already exist.
pub fn clone_repository(url: &str, destination: &Path, depth: Option<NonZeroU32>) -> Result<(), String> {
	CloneJob::default().run(url, destination, depth, None, "")
}

pub fn github_https(url: &str) -> bool {
	url.starts_with("https://github.com/")
}

#[derive(Clone, Copy, Serialize, PartialEq)]
pub struct CloneProgress {
	stage: &'static str,
	current: usize,
	total: Option<usize>,
	bytes: usize,
}

// Only an exclusively created directory belongs to this operation.
struct IncompleteClone<'a> {
	path: &'a Path,
	identity: Option<Handle>,
}

impl IncompleteClone<'_> {
	fn cleanup(&mut self) -> io::Result<()> {
		let Some(identity) = self.identity.take() else { return Ok(()); };
		for attempt in 0..4 {
			match Handle::from_path(self.path) {
				Ok(current) if current == identity => {}
				Ok(_) => return Err(io::Error::other("The destination was replaced.")),
				Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
				Err(error) => return Err(error),
			}
			match fs::remove_dir_all(self.path) {
				Ok(()) => return Ok(()),
				Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
				Err(error) if attempt == 3 => return Err(error),
				Err(_) => thread::sleep(Duration::from_millis(100)),
			}
		}
		Ok(())
	}
}

impl Drop for IncompleteClone<'_> {
	fn drop(&mut self) {
		self.cleanup().ok();
	}
}

pub struct CloneJob {
	interrupted: AtomicBool,
	tree: Arc<Root>,
}

impl Default for CloneJob {
	fn default() -> Self {
		Self { interrupted: AtomicBool::new(false), tree: Root::new() }
	}
}

impl CloneJob {
	pub fn cancel(&self) {
		self.interrupted.store(true, Ordering::SeqCst);
	}

	pub fn progress(&self) -> CloneProgress {
		let mut tasks: Vec<(Key, Task)> = Vec::new();
		self.tree.sorted_snapshot(&mut tasks);
		let mut report: CloneProgress = CloneProgress { stage: "Connecting", current: 0, total: None, bytes: 0 };
		// Use gix's stable task IDs. Remote progress text may contain arbitrary data.
		let mut priority: u8 = 0;
		for (_, task) in tasks {
			let Some(value) = task.progress else { continue; };
			let current: usize = value.step.load(Ordering::Relaxed);
			let (rank, stage): (u8, &str) = match &task.id {
				b"CLCF" => (5, "Checking out files"),
				b"IWRO" => (4, "Resolving objects"),
				b"IWIO" if current > 0 => (3, "Receiving objects"),
				b"BWRB" if current > 0 => {
					report.bytes = current;
					(2, "Downloading")
				}
				b"FERP" => (1, "Preparing objects"),
				_ => continue,
			};
			if rank > priority {
				priority = rank;
				report.stage = stage;
				report.current = current;
				report.total = value.done_at.filter(|total| *total > 0);
			}
		}
		report
	}

	pub fn run(&self, url: &str, destination: &Path, depth: Option<NonZeroU32>, token: Option<String>, proxy: &str) -> Result<(), String> {
		if url.trim().is_empty() || destination.as_os_str().is_empty() {
			return Err("Enter a repository URL and destination.".into());
		}
		if self.interrupted.load(Ordering::SeqCst) { return Err("Clone cancelled.".into()); }
		fs::create_dir(destination).map_err(|error| format!("Cannot create destination: {error}"))?;
		let identity: Handle = Handle::from_path(destination).map_err(|error| {
			fs::remove_dir(destination).ok();
			error.to_string()
		})?;
		let mut guard: IncompleteClone<'_> = IncompleteClone { path: destination, identity: Some(identity) };
		let result: Result<(), String> = self.transfer(url, destination, depth, token, proxy);
		// Interrupted gix checkout can still return Ok with a partial worktree.
		let failure: String = if self.interrupted.load(Ordering::SeqCst) {
			"Clone cancelled.".into()
		} else if let Err(error) = result {
			error
		} else {
			guard.identity = None;
			return Ok(());
		};
		guard.cleanup().map_err(|error| format!("{failure} Cannot clean up {}: {error}", destination.display()))?;
		Err(failure)
	}

	fn transfer(&self, url: &str, destination: &Path, depth: Option<NonZeroU32>, token: Option<String>, proxy: &str) -> Result<(), String> {
		let mut prepare: gix::clone::PrepareFetch = gix::prepare_clone(url, destination)
			.map_err(|error: gix::Error| error.to_string())?;
		if let Some(depth) = depth {
			prepare = prepare.with_shallow(gix::remote::fetch::Shallow::DepthAtRemote(depth));
		}
		let mut overrides: Vec<String> = Vec::new();
		if !proxy.is_empty() && (url.starts_with("https://") || url.starts_with("http://")) {
			overrides.push(format!("http.proxy={proxy}"));
		}
		if let Some(password) = token.filter(|_| github_https(url)) {
			overrides.extend(["http.followRedirects=false".to_owned(), "http.sslVerify=true".to_owned()]);
			prepare = prepare
				.configure_connection(move |connection| {
					let password: String = password.clone();
					connection.set_credentials(move |action: Action| {
						let Action::Get(context) = action else { return Ok(None); };
						if !context.url.as_ref().is_some_and(|url| github_https(&url.to_string())) {
							return Ok(None);
						}
						Ok(Some(Outcome {
							credentials: Credentials::UsernamePassword {
								username: "x-access-token".into(), password: password.clone(), oauth_refresh_token: None,
							},
							next: context.into(),
						}))
					});
					Ok(())
				});
		}
		if self.interrupted.load(Ordering::SeqCst) { return Err("Clone cancelled.".into()); }
		let (mut checkout, _): (gix::clone::PrepareCheckout, _) = prepare
			.with_in_memory_config_overrides(overrides)
			.fetch_then_checkout(self.tree.add_child("Fetch"), &self.interrupted)
			.map_err(|error: gix::Error| error.to_string())?;
		if self.interrupted.load(Ordering::SeqCst) { return Err("Clone cancelled.".into()); }
		let (_, outcome): (gix::Repository, gix::worktree::state::checkout::Outcome) = checkout
			.main_worktree(self.tree.add_child("Checkout"), &self.interrupted)
			.map_err(|error: gix::Error| error.to_string())?;
		if !outcome.collisions.is_empty() || !outcome.errors.is_empty() || !outcome.delayed_paths_unknown.is_empty() || !outcome.delayed_paths_unprocessed.is_empty() {
			return Err(format!("Checkout incomplete: {} collisions, {} errors, {} filter failures.", outcome.collisions.len(), outcome.errors.len(), outcome.delayed_paths_unknown.len() + outcome.delayed_paths_unprocessed.len()));
		}
		Ok(())
	}
}
