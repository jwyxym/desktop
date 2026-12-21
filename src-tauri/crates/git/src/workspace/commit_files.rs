use std::{path::Path, process::{Command, Output}, str::SplitTerminator};

use serde::Serialize;

use super::{git, read_preview};

#[derive(Serialize)]
pub struct CommitFiles {
	files: Vec<ChangedFile>,
	additions: u64,
	deletions: u64,
}

#[derive(Serialize)]
struct ChangedFile {
	path: String,
	previous: Option<String>,
	status: char,
}

fn diff_tree(root: &Path, revision: &str) -> Result<Command, String> {
	if !matches!(revision.len(), 40 | 64) || !revision.bytes().all(|b| b.is_ascii_hexdigit()) {
		return Err("Invalid commit ID.".into());
	}
	let mut command: Command = git(root);
	// Use the same comparison for both panes, including merges and initial commits.
	command.args(["diff-tree", "--no-commit-id", "-r", "--root", "--diff-merges=first-parent",
		"--find-renames", "--no-ext-diff", "--no-textconv", "--submodule=short"]);
	Ok(command)
}

pub fn list(root: &Path, revision: &str) -> Result<CommitFiles, String> {
	let output: Output = diff_tree(root, revision)?.args(["--raw", "--numstat", "-z", revision, "--"])
		.output().map_err(|error| error.to_string())?;
	if !output.status.success() { return Err("Cannot read changed files for this commit.".into()); }
	let text: String = String::from_utf8(output.stdout).map_err(|_| "Unsupported file name encoding.")?;
	let mut fields: SplitTerminator<'_, char> = text.split_terminator('\0');
	let mut result: CommitFiles = CommitFiles { files: Vec::new(), additions: 0, deletions: 0 };
	const INVALID: &str = "Unexpected Git file list.";
	// Git writes all raw records first, then numstat records. With -z even
	// tabs and newlines inside paths are preserved, including both rename paths.
	while let Some(record) = fields.next() {
		if record.starts_with(':') {
			let status: char = record.split_whitespace().last().and_then(|s| s.chars().next()).ok_or(INVALID)?;
			let previous: Option<String> = if matches!(status, 'R' | 'C') {
				Some(fields.next().ok_or(INVALID)?.to_owned())
			} else { None };
			let path: String = fields.next().ok_or(INVALID)?.to_owned();
			result.files.push(ChangedFile { path, previous, status });
		} else {
			let (added, rest): (&str, &str) = record.split_once('\t').ok_or(INVALID)?;
			let (deleted, path): (&str, &str) = rest.split_once('\t').ok_or(INVALID)?;
			if path.is_empty() { fields.nth(1).ok_or(INVALID)?; }
			if added != "-" { result.additions += added.parse::<u64>().map_err(|_| INVALID)?; }
			if deleted != "-" { result.deletions += deleted.parse::<u64>().map_err(|_| INVALID)?; }
		}
	}
	Ok(result)
}

pub fn preview(root: &Path, revision: &str, file: &str, previous: Option<&str>) -> Result<String, String> {
	let mut command: Command = diff_tree(root, revision)?;
	command.args(["--patch", revision, "--"]);
	if let Some(old) = previous { command.arg(old); }
	read_preview(command.arg(file))
}
