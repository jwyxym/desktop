pub mod auth;

#[derive(Deserialize, Serialize)]
pub struct PullRequest {
	number: u64,
	title: String,
	head: PullHead,
}

#[derive(Deserialize, Serialize)]
struct PullHead {
	label: String,
	sha: String,
}

pub async fn pulls(repository: &str, proxy: &str) -> Result<Vec<PullRequest>, String> {
	let client: Client = auth::client(proxy)?;
	let token: Option<String> = auth::token()?;
	let mut result: Vec<PullRequest> = Vec::new();
	for page in 1.. {
		let mut request: RequestBuilder = client.get(format!("https://api.github.com/repos/{repository}/pulls?state=open&per_page=100&page={page}"));
		if let Some(value) = &token { request = request.bearer_auth(value); }
		let response: Response = request.send().await.map_err(|_| "Cannot load pull requests. Check your connection and proxy.")?;
		if response.status().as_u16() == 401 {
			if let Some(value) = &token {
				let account: Response = client.get("https://api.github.com/user").bearer_auth(value)
					.send().await.map_err(|_| "GitHub returned 401. Cannot verify the account. Check your proxy.")?;
				if account.status().is_success() {
					return Err("GitHub verified your account but rejected this repository request (401). Check repository access.".into());
				}
				if account.status().as_u16() == 401 && auth::token()? == token {
					return Err("github_reauthentication_required".into());
				}
			}
			return Err("GitHub returned 401. Check your sign-in and proxy.".into());
		}
		if !response.status().is_success() { return Err(format!("GitHub returned {}. Check your sign-in and repository access.", response.status())); }
		let items: Vec<PullRequest> = response.json().await.map_err(|_| "Invalid GitHub pull request response.")?;
		let done: bool = items.len() < 100;
		result.extend(items);
		if done { break; }
	}
	Ok(result)
}

use base64::{engine::general_purpose::STANDARD, Engine};
use crypto_box::{aead::OsRng, PublicKey};
use octocrab::models::repos::secrets::CreateRepositorySecret;
use reqwest::{Client, RequestBuilder, Response};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
pub struct SecretInfo {
	name: String,
	updated_at: String,
}

#[derive(Deserialize)]
struct SecretPage {
	total_count: usize,
	secrets: Vec<SecretInfo>,
}

pub struct RepositorySecrets {
	client: Client,
	base: String,
	token: String,
}

impl RepositorySecrets {
	pub fn new(proxy: &str, token: String, target: &str) -> Result<Self, String> {
		if token.trim().is_empty() { return Err("Sign in or enter a GitHub token.".into()); }
		Ok(Self {
			client: auth::client(proxy)?,
			base: format!("https://api.github.com/repos/{target}/actions/secrets"),
			token,
		})
	}

	fn url(&self, name: &str) -> Result<String, String> {
		if name.is_empty() || name.starts_with(|c: char| c.is_ascii_digit())
			|| !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
			|| name.to_ascii_uppercase().starts_with("GITHUB_") {
			return Err("Invalid Actions secret name.".into());
		}
		Ok(format!("{}/{name}", self.base))
	}

	async fn send(&self, request: RequestBuilder) -> Result<Response, String> {
		let response: Response = request.bearer_auth(&self.token).send().await
			.map_err(|_| "Cannot contact GitHub. Check your proxy.")?;
		match response.status().as_u16() {
			200..=299 => Ok(response),
			401 => Err("GitHub rejected the token. Sign in again or check your token.".into()),
			403 => Err("GitHub denied access. Check repository Secrets permissions and API limits.".into()),
			404 => Err("Repository or secret not found. Check your access and refresh the list.".into()),
			status => Err(format!("GitHub Secrets request failed (HTTP {status}).")),
		}
	}

	pub async fn list(&self) -> Result<Vec<SecretInfo>, String> {
		let mut secrets: Vec<SecretInfo> = Vec::new();
		for page in 1.. {
			let response: Response = self.send(self.client.get(format!("{}?per_page=100&page={page}", self.base))).await?;
			let batch: SecretPage = response.json().await.map_err(|_| "Invalid GitHub Secrets response.")?;
			if batch.secrets.is_empty() { break; }
			secrets.extend(batch.secrets);
			if secrets.len() >= batch.total_count { break; }
		}
		secrets.sort_by(|a, b| a.name.cmp(&b.name));
		secrets.dedup_by(|a, b| a.name == b.name);
		Ok(secrets)
	}

	pub async fn delete(&self, name: &str) -> Result<(), String> {
		self.send(self.client.delete(self.url(name)?)).await?;
		Ok(())
	}

	pub async fn set(&self, name: &str, value: &str) -> Result<(), String> {
		let url: String = self.url(name)?;
		if value.is_empty() { return Err("Enter a secret value.".into()); }
		let response: Response = self.send(self.client.get(format!("{}/public-key", self.base))).await?;
		let key: octocrab::models::PublicKey = response.json().await.map_err(|_| "Invalid repository key.")?;
		let key_bytes: Vec<u8> = STANDARD.decode(&key.key).map_err(|_: base64::DecodeError| "GitHub 公钥格式无效".to_owned())?;
		let public_key: PublicKey = PublicKey::from_slice(&key_bytes).map_err(|_: std::array::TryFromSliceError| "GitHub 公钥长度无效".to_owned())?;
		let encrypted: Vec<u8> = public_key.seal(&mut OsRng, value.as_bytes()).map_err(|_| "无法加密 Secret".to_owned())?;
		let encrypted_value: String = STANDARD.encode(encrypted);
		let secret: CreateRepositorySecret<'_> = CreateRepositorySecret { key_id: &key.key_id, encrypted_value: &encrypted_value };
		self.send(self.client.put(url).json(&secret)).await?;
		Ok(())
	}
}
