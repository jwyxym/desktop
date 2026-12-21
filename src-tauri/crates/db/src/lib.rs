use std::{
	collections::BTreeMap,
	env, fs,
	path::{Path, PathBuf},
};

use rusqlite::{Connection, OptionalExtension, Result, Rows, Statement, Transaction, params};

/// Application database; authentication secrets belong in a system credential store.
pub struct Database {
	connection: Connection,
}

impl Database {
	pub fn open_local() -> Result<Self, String> {
		let exe: PathBuf = env::current_exe().map_err(|error| error.to_string())?;
		let dir: PathBuf = exe.parent().ok_or("Cannot locate the executable directory.")?.join("config");
		fs::create_dir_all(&dir).map_err(|error| format!("Cannot create {}: {error}", dir.display()))?;
		let path: PathBuf = dir.join("desktop.sqlite3");
		Self::open(&path).map_err(|error| format!("Cannot open {}: {error}", path.display()))
	}

	/// Open the local database and initialize its schema.
	pub fn open(path: &Path) -> Result<Self> {
		let connection: Connection = Connection::open(path)?;
		connection.execute_batch(
			"CREATE TABLE IF NOT EXISTS repositories (path TEXT PRIMARY KEY NOT NULL);
			CREATE TABLE IF NOT EXISTS active_repository (id INTEGER PRIMARY KEY CHECK (id = 1), path TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS recent_repositories (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT UNIQUE NOT NULL);
			CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);",
		)?;
		Ok(Self { connection })
	}

	pub fn confirmations(&self) -> Result<BTreeMap<String, bool>> {
		let mut statement: Statement<'_> = self.connection.prepare(
			"SELECT substr(key, 9), value FROM settings WHERE key GLOB 'confirm_*' AND value IN ('0', '1')",
		)?;
		let mut settings: BTreeMap<String, bool> = BTreeMap::new();
		let mut rows: Rows<'_> = statement.query([])?;
		while let Some(row) = rows.next()? {
			let key: String = row.get(0)?;
			let value: String = row.get(1)?;
			settings.insert(key.strip_prefix("discard_").unwrap_or(&key).into(), value == "1");
		}
		Ok(settings)
	}

	pub fn save_confirmations(&mut self, values: BTreeMap<String, bool>) -> Result<()> {
		let transaction: Transaction<'_> = self.connection.transaction()?;
		for (key, value) in values {
			let prefix: &str = match key.as_str() {
				"line" | "file" | "all" => "confirm_discard_",
				_ => "confirm_",
			};
			transaction.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
				params![format!("{prefix}{key}"), value])?;
		}
		transaction.commit()
	}

	pub fn proxy(&self) -> Result<Option<String>> {
		self.connection.query_row("SELECT value FROM settings WHERE key = 'proxy'", [], |row| row.get(0)).optional()
	}

	pub fn save_proxy(&self, proxy: &str) -> Result<()> {
		self.connection.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('proxy', ?1)", [proxy])?;
		Ok(())
	}

	pub fn editor(&self) -> Result<Option<String>> {
		self.connection.query_row("SELECT value FROM settings WHERE key = 'editor'", [], |row| row.get(0)).optional()
	}

	pub fn save_editor(&self, executable: &str) -> Result<()> {
		self.connection.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('editor', ?1)", [executable])?;
		Ok(())
	}

	/// Remember a repository path.
	pub fn add_repository(&mut self, path: &str) -> Result<()> {
		self.activate(path, None)
	}

	/// A saved path can be selected even if its drive is offline.
	pub fn select_repository(&mut self, saved: &str, replacement: &str) -> Result<Vec<String>> {
		self.activate(replacement, Some(saved))?;
		self.repositories()
	}

	fn activate(&mut self, path: &str, saved: Option<&str>) -> Result<()> {
		let tx: Transaction<'_> = self.connection.transaction()?;
		if let Some(previous) = saved {
			tx.query_row("SELECT 1 FROM repositories WHERE path = ?1", [previous], |_| Ok(()))?;
			if previous != path {
				tx.execute("DELETE FROM repositories WHERE path = ?1", [previous])?;
				tx.execute("DELETE FROM recent_repositories WHERE path = ?1", [previous])?;
			}
		}
		tx.execute("INSERT OR IGNORE INTO repositories (path) VALUES (?1)", [path])?;
		tx.execute("INSERT OR REPLACE INTO active_repository (id, path) VALUES (1, ?1)", [path])?;
		tx.execute("INSERT OR REPLACE INTO recent_repositories (path) VALUES (?1)", [path])?;
		tx.commit()
	}

	/// Forget a saved path, even if the directory has already moved.
	pub fn remove_repository(&mut self, path: &str) -> Result<Vec<String>> {
		let tx: Transaction<'_> = self.connection.transaction()?;
		tx.execute("DELETE FROM repositories WHERE path = ?1", [path])?;
		tx.execute("DELETE FROM active_repository WHERE path = ?1", [path])?;
		tx.execute("DELETE FROM recent_repositories WHERE path = ?1", [path])?;
		tx.execute(
			"INSERT OR IGNORE INTO active_repository (id, path)
			 SELECT 1, path FROM repositories LEFT JOIN recent_repositories USING (path)
			 ORDER BY recent_repositories.id DESC, path LIMIT 1",
			[],
		)?;
		tx.commit()?;
		self.repositories()
	}

	/// Return previously saved repository paths.
	pub fn repositories(&self) -> Result<Vec<String>> {
		let mut statement: Statement<'_> = self.connection.prepare(
			"SELECT path FROM repositories LEFT JOIN recent_repositories USING (path)
			 ORDER BY path = (SELECT path FROM active_repository WHERE id = 1) DESC, recent_repositories.id DESC, path"
		)?;
		statement.query_map([], |row: &rusqlite::Row<'_>| row.get(0))?.collect()
	}
}
