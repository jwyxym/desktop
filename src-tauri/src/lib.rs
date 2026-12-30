use desktop_api::commands::ActiveClone;
use tauri::{Manager, WindowEvent};


#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
	tauri::Builder::default()
		.manage(ActiveClone::default())
		.manage(desktop_api::commands::ActiveWatch::default())
		.on_window_event(|window, event| {
			if let WindowEvent::CloseRequested { api, .. } = event {
				if window.state::<ActiveClone>().cancel_on_close() {
					api.prevent_close();
				}
			}
		})
		.manage(desktop_api::Login::default())
		.invoke_handler(tauri::generate_handler![
			desktop_api::commands::get_confirmations,
			desktop_api::commands::save_confirmations,
			desktop_api::commands::get_proxy,
			desktop_api::commands::save_proxy,
			desktop_api::commands::test_proxy,
			desktop_api::commands::github_account,
			desktop_api::commands::github_login,
			desktop_api::commands::github_cancel_login,
			desktop_api::commands::github_sign_out,
			desktop_api::commands::github_page,
			desktop_api::commands::history_action,
			desktop_api::commands::undo_commit,
			desktop_api::commands::commit_tags,
			desktop_api::commands::push_status,
			desktop_api::commands::push_repository,
			desktop_api::commands::delete_tag,
			desktop_api::commands::view_commit_on_github,
			desktop_api::commands::show_in_explorer,
			desktop_api::commands::open_in_editor,
			desktop_api::commands::repository_url,
			desktop_api::commands::repository_groups,
			desktop_api::commands::switch_branch,
			desktop_api::commands::repository_operation,
			desktop_api::commands::list_worktrees,
			desktop_api::commands::init_repository,
			desktop_api::commands::open_repository_tool,
			desktop_api::commands::branch_info,
			desktop_api::commands::preview_branch_deletion,
			desktop_api::commands::delete_branch,
			desktop_api::commands::list_pull_requests,
			desktop_api::commands::create_pull_request,
			desktop_api::commands::stash_all_changes,
			desktop_api::commands::restore_stash,
			desktop_api::commands::merge_branch,
			desktop_api::commands::resolve_merge,
			desktop_api::commands::remove_repository,
			desktop_api::commands::select_repository,
			desktop_api::commands::repository_workspace,
			desktop_api::commands::watch_repository,
			desktop_api::commands::unwatch_repository,
			desktop_api::commands::repository_diff,
			desktop_api::commands::image_diff,
			desktop_api::commands::list_commit_files,
			desktop_api::commands::commit_file_diff,
			desktop_api::commands::commit_files,
			desktop_api::commands::discard_changes,
			desktop_api::commands::choose_existing_repository,
			desktop_api::commands::add_existing_repository,
			desktop_api::commands::list_repositories,
			desktop_api::commands::clone_repository,
			desktop_api::commands::cancel_clone,
			desktop_api::commands::choose_clone_parent,
			desktop_api::commands::list_repository_secrets,
			desktop_api::commands::delete_repository_secret,
			desktop_api::commands::set_repository_secret
		])
		.run(tauri::generate_context!())
		.expect("failed to run desktop application");
}
