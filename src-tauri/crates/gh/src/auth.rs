use std::{
	process::{Output, Stdio},
	sync::{Mutex, MutexGuard},
	time::{Duration, SystemTime, UNIX_EPOCH},
};

use keyring::{Entry, Error};
use reqwest::{Client, ClientBuilder, Proxy, Response, Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use tokio::{
	io::{AsyncBufReadExt, BufReader, Lines},
	process::{Child, ChildStderr, Command},
	sync::{Mutex as AsyncMutex, MutexGuard as AsyncMutexGuard, oneshot::{self, Receiver, Sender}},
	time::{sleep, timeout},
};

const STORAGE_ERROR: &str = "Cannot access Windows Credential Manager.";
const NETWORK_ERROR: &str = "Cannot contact GitHub. Check your connection and proxy.";

fn entry() -> Result<Entry, String> {
	Entry::new("dev.desktop-rs.app.github.com", "Desktop Rust").map_err(|_| STORAGE_ERROR.to_owned())
}

const CLIENT_ID: &str = "Ov23lijxslszYUpAVXDq";
const REAUTHORIZE: &str = "GitHub sign-in required. Sign in again to reconnect.";
static SESSION: AsyncMutex<()> = AsyncMutex::const_new(());

#[derive(Serialize, Deserialize)]
struct Session {
	login: String,
	access: String,
	refresh: Option<String>,
	expires: Option<u64>,
	refresh_expires: Option<u64>,
}

fn now() -> u64 {
	SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

// Older versions stored just the username and access token, separated by a newline.
fn saved() -> Result<Option<Session>, String> {
	match entry()?.get_password() {
		Ok(value) if value.starts_with('{') => serde_json::from_str(&value).map(Some).map_err(|_| STORAGE_ERROR.into()),
		Ok(value) => {
			let (name, token): (&str, &str) = value.split_once('\n').ok_or(STORAGE_ERROR)?;
			Ok(Some(Session {
				login: name.into(), access: token.into(), refresh: None, expires: None, refresh_expires: None,
			}))
		}
		Err(Error::NoEntry) => Ok(None),
		Err(_) => Err(STORAGE_ERROR.into()),
	}
}

fn store(session: &Session) -> Result<(), String> {
	let value: String = serde_json::to_string(session).map_err(|_| STORAGE_ERROR)?;
	entry()?.set_password(&value).map_err(|_| STORAGE_ERROR.into())
}

pub fn account() -> Result<Option<String>, String> {
	Ok(saved()?.map(|session| session.login))
}

// GitHub rotates both tokens together. Serialize refreshes and re-read the
// credential under the lock so parallel Git and API requests share one renewal.
pub async fn token(proxy: &str) -> Result<Option<String>, String> {
	let _guard: AsyncMutexGuard<'_, ()> = SESSION.lock().await;
	let Some(session) = saved()? else { return Ok(None); };
	let time: u64 = now();
	if session.expires.is_none_or(|expiry| expiry > time + 300) {
		return Ok(Some(session.access));
	}
	let Some(refresh) = session.refresh.as_deref().filter(|_| session.refresh_expires.is_none_or(|expiry| expiry > time)) else {
		return if session.expires.is_some_and(|expiry| expiry > time) { Ok(Some(session.access)) } else { Err(REAUTHORIZE.into()) };
	};
	let response: Response = client(proxy)?.post("https://github.com/login/oauth/access_token")
		.header("Accept", "application/json")
		.form(&[("client_id", CLIENT_ID), ("grant_type", "refresh_token"), ("refresh_token", refresh)])
		.send().await.map_err(|_| NETWORK_ERROR)?;
	let status: u16 = response.status().as_u16();
	if status >= 500 || status == 429 {
		return Err(format!("GitHub could not renew the session (HTTP {status}). Retry later."));
	}
	let auth: Authorization = response.json().await.map_err(|_| "Invalid GitHub renewal response.")?;
	if auth.error.as_deref() == Some("bad_refresh_token") { return Err(REAUTHORIZE.into()); }
	if !(200..300).contains(&status) || auth.error.is_some() {
		return Err(format!("GitHub declined session renewal (HTTP {status})."));
	}
	let renewed: Session = auth.session(session.login, time)?;
	if renewed.refresh.is_none() { return Err(REAUTHORIZE.into()); }
	store(&renewed)?;
	Ok(Some(renewed.access))
}

pub async fn verify_session(proxy: &str, value: &str) -> Result<(), String> {
	let response: Response = client(proxy)?.get("https://api.github.com/user").bearer_auth(value)
		.send().await.map_err(|_| "Cannot verify GitHub sign-in. Check your proxy.")?;
	if saved()?.map(|session| session.access).as_deref() != Some(value) {
		return Err("GitHub account changed. Refresh and try again.".into());
	}
	if response.status().as_u16() == 401 {
		return Err(REAUTHORIZE.into());
	}
	if !response.status().is_success() {
		return Err(format!("Cannot verify GitHub sign-in (HTTP {}).", response.status()));
	}
	Ok(())
}

pub async fn sign_out() -> Result<(), String> {
	let _guard: AsyncMutexGuard<'_, ()> = SESSION.lock().await;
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
	refresh_token: Option<String>,
	expires_in: Option<u64>,
	refresh_token_expires_in: Option<u64>,
	error: Option<String>,
}

impl Authorization {
	fn session(self, login: String, time: u64) -> Result<Session, String> {
		let access: String = self.access_token.filter(|s| !s.is_empty()).ok_or("Missing GitHub access token.")?;
		Ok(Session {
			login, access,
			refresh: self.refresh_token.filter(|s| !s.is_empty()),
			expires: self.expires_in.map(|seconds| time.saturating_add(seconds)),
			refresh_expires: self.refresh_token_expires_in.map(|seconds| time.saturating_add(seconds)),
		})
	}
}

#[derive(Deserialize)]
struct Account {
	login: String,
}

async fn device_flow(client: &Client, display: &impl Fn(String)) -> Result<Session, String> {
	let id: &str = CLIENT_ID;
	if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_') {
		return Err("Enter the public Client ID of your OAuth app.".into());
	}
	let response: Response = client.post("https://github.com/login/device/code")
		.header("Accept", "application/json").form(&[("client_id", id), ("scope", "repo workflow offline_access")])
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
			if auth.access_token.is_some() {
				return auth.session(String::new(), now());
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
		let mut child: Child = cli(proxy).args(["auth", "login", "--hostname", "github.com", "--web", "--scopes", "repo,workflow"])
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

	pub async fn start(&self, proxy: &str, method: &str, display: impl Fn(String)) -> Result<String, String> {
		let (sender, receiver): (Sender<()>, Receiver<()>) = oneshot::channel();
		{
			let mut pending: MutexGuard<'_, Option<Sender<()>>> = self.cancel.lock().map_err(|_| "Login unavailable.")?;
			if pending.is_some() { return Err("Sign-in is already running.".into()); }
			*pending = Some(sender);
		}
		let result: Result<String, String> = tokio::select! {
			biased;
			_ = receiver => return Err("Login cancelled.".into()),
			result = timeout(Duration::from_secs(960), authorize(proxy, method, display)) =>
				result.unwrap_or_else(|_| Err("Sign-in timed out.".into())),
		};
		self.cancel.lock().map_err(|_| "Login unavailable.")?.take();
		result
	}
}

async fn authorize(proxy: &str, method: &str, display: impl Fn(String)) -> Result<String, String> {
	let client: Client = client(proxy)?;
	let mut session: Session = match method {
		"oauth" => device_flow(&client, &display).await?,
		"browser" | "existing" => Session {
			login: String::new(), access: cli_flow(proxy, method == "browser", &display).await?,
			refresh: None, expires: None, refresh_expires: None,
		},
		_ => return Err("Unknown sign-in method.".into()),
	};
	let response: Response = client.get("https://api.github.com/user").bearer_auth(&session.access)
		.send().await.map_err(|_| NETWORK_ERROR)?;
	if !response.status().is_success() {
		return Err("GitHub could not verify the account. Please sign in again.".into());
	}
	let user: Account = response.json().await.map_err(|_| "Invalid GitHub account.")?;
	session.login = user.login.clone();
	let _guard: AsyncMutexGuard<'_, ()> = SESSION.lock().await;
	store(&session)?;
	Ok(user.login)
}
