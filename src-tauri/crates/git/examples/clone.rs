use std::{
	env,
	error::Error,
	num::NonZeroU32,
	path::PathBuf,
};

fn main() -> Result<(), Box<dyn Error>> {
	let source: String = env::args().nth(1).ok_or("missing source")?;
	let destination: PathBuf = PathBuf::from(env::args().nth(2).ok_or("missing destination")?);
	let depth: Option<NonZeroU32> = match env::args().nth(3) {
		Some(value) => Some(NonZeroU32::new(value.parse()?).ok_or("depth must be positive")?),
		None => None,
	};
	desktop_git::clone_repository(&source, &destination, depth)?;
	println!("克隆完成：{}", destination.display());
	Ok(())
}
