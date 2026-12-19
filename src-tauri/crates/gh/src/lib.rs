pub mod auth;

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
