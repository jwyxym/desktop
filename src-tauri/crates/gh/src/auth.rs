use std::{
	process::{Output, Stdio},
	sync::{Mutex, MutexGuard},
	time::Duration,
};

use keyring::{Entry, Error};
use reqwest::{Client, ClientBuilder, Proxy, Response, Url, redirect::Policy};
use serde::Deserialize;
use tokio::{
	io::{AsyncBufReadExt, BufReader, Lines},
	process::{Child, ChildStderr, Command},
	sync::oneshot::{self, Receiver, Sender},
	time::{sleep, timeout},
};

const STORAGE_ERROR: &str = "Cannot access Windows Credential Manager.";
const NETWORK_ERROR: &str = "Cannot contact GitHub. Check your connection and proxy.";

fn entry() -> Result<Entry, String> {
	Entry::new("dev.desktop-rs.app.github.com", "Desktop Rust").map_err(|_| STORAGE_ERROR.to_owned())
}

// The webview only receives the account name, never the saved token.
fn saved() -> Result<Option<(String, String)>, String> {
	match entry()?.get_password() {
		Ok(value) => {
			let (name, token): (&str, &str) = value.split_once('\n').ok_or(STORAGE_ERROR)?;
			Ok(Some((name.to_owned(), token.to_owned())))
		}
		Err(Error::NoEntry) => Ok(None),
		Err(_) => Err(STORAGE_ERROR.into()),
	}
}

pub fn account() -> Result<Option<String>, String> {
	Ok(saved()?.map(|(name, _)| name))
}

pub fn token() -> Result<Option<String>, String> {
	Ok(saved()?.map(|(_, token)| token))
}

pub fn sign_out() -> Result<(), String> {
	match entry()?.delete_password() {
		Ok(()) | Err(Error::NoEntry) => Ok(()),
		Err(_) => Err(STORAGE_ERROR.into()),
	}
}

#[derive(Deserialize)]
struct Device {
	device_code: String,
	user_code: String,
	interval: u64,
	expires_in: u64,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum DeviceResponse {
	Success(Device),
	Failure { error: String },
}

#[derive(Deserialize)]
struct Authorization {
	access_token: Option<String>,
	error: Option<String>,
}

#[derive(Deserialize)]
struct Account {
	login: String,
}

async fn device_flow(client: &Client, id: &str, display: &impl Fn(String)) -> Result<String, String> {
	if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_') {
		return Err("Enter the public Client ID of your OAuth app.".into());
	}
	let response: Response = client.post("https://github.com/login/device/code")
		.header("Accept", "application/json").form(&[("client_id", id), ("scope", "repo")])
		.send().await.map_err(|_| NETWORK_ERROR)?;
	let status: u16 = response.status().as_u16();
	let device: Device = match response.json::<DeviceResponse>().await {
		Ok(DeviceResponse::Success(device)) if (200..300).contains(&status) => device,
		Ok(DeviceResponse::Failure { error }) if error == "device_flow_disabled" =>
			return Err("device_flow_disabled".into()),
		Ok(DeviceResponse::Failure { error }) if error == "incorrect_client_credentials" =>
			return Err("GitHub rejected the OAuth Client ID. Check the configured ID.".into()),
		_ if status == 429 => return Err("Too many GitHub sign-in requests. Wait before retrying.".into()),
		_ => return Err(format!("Could not get a GitHub device code (HTTP {status}). Check GitHub availability and your proxy.")),
	};
	display(device.user_code);
	let mut interval: u64 = device.interval.max(5);
	timeout(Duration::from_secs(device.expires_in), async {
		loop {
			sleep(Duration::from_secs(interval)).await;
			let response: Response = client.post("https://github.com/login/oauth/access_token")
				.header("Accept", "application/json")
				.form(&[("client_id", id), ("device_code", device.device_code.as_str()),
					("grant_type", "urn:ietf:params:oauth:grant-type:device_code")])
				.send().await.map_err(|_| NETWORK_ERROR)?;
			let auth: Authorization = response.json().await.map_err(|_| "Invalid GitHub response.")?;
			if let Some(token) = auth.access_token {
				return Ok(token);
			}
			match auth.error.as_deref() {
				Some("authorization_pending") => (),
				Some("slow_down") => interval += 5,
				Some("access_denied") => return Err("Authorization declined.".into()),
				_ => return Err("GitHub authorization expired or failed. Try again.".into()),
			}
		}
	}).await.map_err(|_| "GitHub authorization expired.")?
}

pub fn validate_proxy(value: &str) -> Result<(), String> {
	if value.is_empty() { return Ok(()); }
	let message: &str = "Enter an HTTP proxy such as http://127.0.0.1:1081 without credentials or a path.";
	let url: Url = Url::parse(value).map_err(|_| message)?;
	if !value.starts_with("http://") || !url.has_host() || url.port() == Some(0)
		|| value.contains(['@', '?', '#', '\\']) || value.chars().any(char::is_whitespace)
		|| value[7..].trim_end_matches('/').contains('/') {
		return Err(message.into());
	}
	Ok(())
}

pub(crate) fn client(proxy: &str) -> Result<Client, String> {
	validate_proxy(proxy)?;
	let mut builder: ClientBuilder = Client::builder().user_agent("Desktop-Rust").redirect(Policy::none())
		.connect_timeout(Duration::from_secs(8)).timeout(Duration::from_secs(30));
	if !proxy.is_empty() {
		builder = builder.proxy(Proxy::all(proxy).map_err(|_| "Invalid proxy address.")?);
	}
	builder.build().map_err(|_| NETWORK_ERROR.into())
}

pub async fn test_proxy(proxy: &str) -> Result<(), String> {
	let http: Client = client(proxy)?;
	for url in ["https://github.com/login/device", "https://api.github.com/"] {
		let response: Response = http.get(url).send().await.map_err(|_| format!("Cannot reach {url}. Check your HTTP proxy."))?;
		if !response.status().is_success() && !(url.starts_with("https://github.com/") && response.status().is_redirection()) {
			return Err(format!("{url} returned HTTP {}", response.status()));
		}
	}
	Ok(())
}

fn cli(proxy: &str) -> Command {
	let mut command: Command = Command::new("gh");
	#[cfg(windows)]
	command.creation_flags(0x08000000);
	if !proxy.is_empty() {
		command.env("HTTPS_PROXY", proxy).env("HTTP_PROXY", proxy).env_remove("NO_PROXY");
	}
	command.env_remove("GH_TOKEN").env_remove("GITHUB_TOKEN")
		.env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1").env("NO_COLOR", "1")
		.stdin(Stdio::null()).kill_on_drop(true);
	command
}

async fn cli_flow(proxy: &str, browser: bool, display: &impl Fn(String)) -> Result<String, String> {
	let missing: &str = "GitHub CLI was not found. Install gh or use a personal OAuth app.";
	if browser {
		let mut child: Child = cli(proxy).args(["auth", "login", "--hostname", "github.com", "--web", "--scopes", "repo"])
			.stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|_| missing)?;
		let mut lines: Lines<BufReader<ChildStderr>> = BufReader::new(child.stderr.take().ok_or(missing)?).lines();
		while let Some(line) = lines.next_line().await.map_err(|_| "Cannot read GitHub CLI sign-in status.")? {
			// Forward only the one-time user code. Never display raw CLI output.
			if let Some(code) = line.split_whitespace().find(|part| part.len() == 9 && part.as_bytes()[4] == b'-'
				&& part.bytes().enumerate().all(|(i, c)| i == 4 || c.is_ascii_uppercase() || c.is_ascii_digit())) {
				display(code.to_owned());
			}
		}
		if !child.wait().await.map_err(|_| missing)?.success() {
			return Err("GitHub CLI sign-in failed. Retry or connect an existing gh account.".into());
		}
	}
	let output: Output = cli(proxy).args(["auth", "token", "--hostname", "github.com"])
		.output().await.map_err(|_| missing)?;
	if !output.status.success() || output.stdout.is_empty() {
		return Err("No GitHub CLI account found. Use browser sign-in.".into());
	}
	Ok(String::from_utf8(output.stdout).map_err(|_| "Invalid CLI response.")?.trim().to_owned())
}

#[derive(Default)]
pub struct Login {
	cancel: Mutex<Option<Sender<()>>>,
}

impl Login {
	pub fn cancel(&self) {
		if let Ok(mut pending) = self.cancel.lock() {
			if let Some(sender) = pending.take() {
				sender.send(()).ok();
			}
		}
	}

	pub async fn start(&self, proxy: &str, method: &str, id: &str, display: impl Fn(String)) -> Result<String, String> {
		let (sender, receiver): (Sender<()>, Receiver<()>) = oneshot::channel();
		{
			let mut pending: MutexGuard<'_, Option<Sender<()>>> = self.cancel.lock().map_err(|_| "Login unavailable.")?;
			if pending.is_some() { return Err("Sign-in is already running.".into()); }
			*pending = Some(sender);
		}
		let result: Result<String, String> = tokio::select! {
			biased;
			_ = receiver => return Err("Login cancelled.".into()),
			result = timeout(Duration::from_secs(960), authorize(proxy, method, id, display)) =>
				result.unwrap_or_else(|_| Err("Sign-in timed out.".into())),
		};
		self.cancel.lock().map_err(|_| "Login unavailable.")?.take();
		result
	}
}

async fn authorize(proxy: &str, method: &str, id: &str, display: impl Fn(String)) -> Result<String, String> {
	let client: Client = client(proxy)?;
	let token: String = match method {
		"oauth" => device_flow(&client, id, &display).await?,
		"browser" | "existing" => cli_flow(proxy, method == "browser", &display).await?,
		_ => return Err("Unknown sign-in method.".into()),
	};
	let response: Response = client.get("https://api.github.com/user").bearer_auth(&token)
		.send().await.map_err(|_| NETWORK_ERROR)?;
	if !response.status().is_success() {
		return Err("GitHub could not verify the account. Please sign in again.".into());
	}
	let user: Account = response.json().await.map_err(|_| "Invalid GitHub account.")?;
	entry()?.set_password(&format!("{}\n{token}", user.login)).map_err(|_| STORAGE_ERROR)?;
	Ok(user.login)
}
