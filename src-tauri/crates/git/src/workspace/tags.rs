use std::{
	collections::{BTreeMap, hash_map::DefaultHasher},
	hash::{Hash, Hasher},
	path::Path,
	process::{Command, Output},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;

use super::git;

#[derive(Serialize)]
pub struct TagList {
	// Bind a selection to the push destination without exposing credentials to the UI.
	destination: String,
	tags: BTreeMap<String, String>,
}

pub struct TagSource<'a> {
	root: &'a Path,
	source: &'a str,
	url: Option<String>,
	proxy: &'a str,
	token: Option<String>,
}

impl<'a> TagSource<'a> {
	pub(super) fn github_fetch(root: &'a Path, proxy: &'a str, token: Option<String>) -> Command {
		Self { root, source: "origin", url: None, proxy, token }.command()
	}

	pub fn open(root: &'a Path, source: &'a str, proxy: &'a str, token: impl FnOnce() -> Result<Option<String>, String>) -> Result<Option<Self>, String> {
		let mut result: Self = Self { root, source, url: None, proxy, token: None };
		match source {
			"local" => return Ok(Some(result)),
			"origin" | "upstream" => {}
			_ => return Err("Invalid tag source.".into()),
		}
		let output: Output = git(root).args(["remote", "get-url", "--push", "--all", source])
			.output().map_err(|error| error.to_string())?;
		if output.status.code() == Some(2) { return Ok(None); }
		if !output.status.success() { return Err("Cannot read push URL.".into()); }
		let urls: String = String::from_utf8(output.stdout).map_err(|_| "Invalid remote URL.")?;
		let url: &str = urls.lines().next().filter(|value| !value.is_empty()).ok_or("Empty remote URL.")?;
		if urls.lines().count() != 1 { return Err("Multiple push URLs. Manage tags in Git.".into()); }
		if crate::github_https(url) { result.token = token()?; }
		result.url = Some(url.to_owned());
		Ok(Some(result))
	}

	pub(super) fn command(&self) -> Command {
		let mut command: Command = git(self.root);
		command.args(["-c", "credential.interactive=false", "-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=30"])
			.env("GCM_INTERACTIVE", "Never")
			.env("GIT_ALLOW_PROTOCOL", "https:http:ssh:git:file");
		if !self.proxy.is_empty() {
			command.args(["-c", &format!("http.proxy={}", self.proxy)]);
			// Use the same transport for ref discovery and upload through the proxy.
			command.args(["-c", "http.https://github.com/.version=HTTP/1.1"]);
		}
		if let Some(token) = &self.token {
			let auth: String = STANDARD.encode(format!("x-access-token:{token}"));
			// The app supplies credentials for this request. Do not let Git
			// Credential Manager prompt or replace them with another account.
			command.env("DESKTOP_GITHUB_AUTH", format!("Authorization: Basic {auth}"))
				.args(["-c", "credential.helper=", "-c", "http.followRedirects=false", "-c", "http.sslVerify=true",
					"-c", "http.https://github.com/.extraHeader=",
					"--config-env=http.https://github.com/.extraHeader=DESKTOP_GITHUB_AUTH"]);
		}
		command
	}

	pub(super) fn destination(&self) -> String {
		let mut destination: DefaultHasher = DefaultHasher::new();
		(self.source, &self.url).hash(&mut destination);
		format!("{:016x}", destination.finish())
	}

	pub(super) fn push_url(&self) -> Option<&str> {
		self.url.as_deref()
	}

	pub fn list(&self, sha: &str) -> Result<TagList, String> {
		if !matches!(sha.len(), 40 | 64) || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
			return Err("Invalid commit ID.".into());
		}
		let mut command: Command = self.command();
		if let Some(url) = &self.url {
			command.args(["ls-remote", "--tags", "--", url]);
		} else {
			command.args(["show-ref", "--tags", "--dereference"]);
		}
		let output: Output = command.output().map_err(|error| error.to_string())?;
		if !output.status.success() && !(self.url.is_none() && output.status.code() == Some(1)) {
			return Err("Cannot check tags. Check connectivity and read access.".into());
		}
		let mut tags: BTreeMap<String, String> = BTreeMap::new();
		let mut peeled: BTreeMap<String, String> = BTreeMap::new();
		// Keep the unpeeled object ID for compare-and-delete of annotated tags.
		for line in output.stdout.split(|byte| *byte == b'\n') {
			let Ok(text) = std::str::from_utf8(line) else { continue; };
			let Some((oid, reference)) = text.trim_end().split_once([' ', '\t']) else { continue; };
			let Some(name) = reference.strip_prefix("refs/tags/") else { continue; };
			if let Some(tag) = name.strip_suffix("^{}") {
				peeled.insert(tag.to_owned(), oid.to_owned());
			} else {
				tags.insert(name.to_owned(), oid.to_owned());
			}
		}
		tags.retain(|name, oid| peeled.get(name).unwrap_or(oid) == sha);
		Ok(TagList { destination: self.destination(), tags })
	}

	pub fn delete(&self, sha: &str, name: &str, oid: &str, destination: &str) -> Result<(), String> {
		let reference: String = format!("refs/tags/{name}");
		if !git(self.root).args(["check-ref-format", &reference]).output().map_err(|error| error.to_string())?.status.success() {
			return Err("Invalid tag name.".into());
		}
		let current: TagList = self.list(sha)?;
		if current.destination != destination || current.tags.get(name).map(String::as_str) != Some(oid) {
			return Err("Tag or destination changed. Refresh and try again.".into());
		}
		let mut command: Command = self.command();
		if let Some(url) = &self.url {
			command.args(["push", "--no-follow-tags", "--recurse-submodules=no",
				&format!("--force-with-lease={reference}:{oid}"), "--", url, &format!(":{reference}")]);
		} else {
			command.args(["update-ref", "--no-deref", "-d", &reference, oid]);
		}
		let output: Output = command.output().map_err(|error| error.to_string())?;
		if output.status.success() { return Ok(()); }
		if self.url.is_some() {
			Err("Push failed. Check write access, tag protection and whether the tag changed.".into())
		} else {
			Err("Could not delete local tag. Check permissions and refresh.".into())
		}
	}
}
