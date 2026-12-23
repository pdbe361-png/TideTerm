#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod actions;
mod assistant;
mod assistant_history;
mod assistant_profiles;
mod audit;
mod backup;
mod batch;
mod batch_catalog;
mod batch_history;
mod batch_plan;
mod batch_run;
mod browse;
mod clipboard;
mod commands;
mod completion;
mod crash;
mod deploy_catalog;
mod deploy_history;
mod deploy_plan;
mod deploy_remote;
mod deploy_rollback;
mod deploy_run;
mod desktop;
mod diagnostics;
mod drafts;
mod editor_versions;
mod external_edit;
mod file_bulk;
mod file_state;
mod hello;
mod identity;
mod jobs;
mod journal;
mod library;
mod links;
mod local;
mod local_editor;
mod locale;
mod lock;
mod log_center;
mod maintenance;
mod metrics;
mod migration;
mod monitor;
mod monitor_archive;
mod monitor_data;
mod notice;
mod online;
mod openssh_config;
mod organizer;
mod placement;
mod plan;
mod protection;
mod proxy;
mod recovery;
mod redaction;
mod release;
mod remote;
mod resume;
mod scope;
mod scroll;
mod search;
mod secure;
mod session;
mod sftp;
mod snippets;
mod ssh;
mod ssh_route;
mod storage;
mod sync;
mod text_encoding;
mod transfer_completion;
mod transfer_control;
mod tunnel;
mod tunnel_catalog;
mod window;
mod workspace;
use commands::*;
use tauri::Manager;
fn main() {
    let options = scope::Options::parse().expect("Invalid TideTerm profile arguments");
    if let Some(path) = options
        .early_webview_directory()
        .expect("Unable to initialize independent profile")
    {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", path);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let dir = app.path().app_local_data_dir()?;
            #[cfg(debug_assertions)]
            let dir = std::env::var_os("TIDETERM_TEST_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(dir);
            let scope = scope::Scope::new(options, &dir)?;
            let dir = scope.directory().to_path_buf();
            if let Some(window) = app.get_webview_window("main") {
                let title = format!("TideTerm {}", env!("CARGO_PKG_VERSION"));
                if scope.options.isolated() {
                    let location = if scope.options.portable {
                        "便携"
                    } else {
                        "独立配置"
                    };
                    let name = if scope.options.name.is_empty() {
                        "默认"
                    } else {
                        &scope.options.name
                    };
                    window.set_title(&format!("{title} · {location} · {name}"))?;
                } else {
                    window.set_title(&title)?;
                }
            }
            #[cfg(debug_assertions)]
            if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
                if let Some(w) = app.get_webview_window("main") {
                    w.set_title("TideTerm  ·  自动测试  ·  使用临时数据")?;
                    if let Ok(display) = w.available_monitors() {
                        let left = display.iter().map(|m| m.position().x).min().unwrap_or(0);
                        w.set_position(tauri::PhysicalPosition::new(left - 4500, 0))?;
                    }
                }
            }
            std::fs::create_dir_all(&dir)?;
            diagnostics::init(&dir);
            let safety = tauri::async_runtime::block_on(backup::Safety::start(dir))?;
            let mut store =
                tauri::async_runtime::block_on(storage::Storage::new(&safety.active()))?;
            if scope.options.isolated() {
                tauri::async_runtime::block_on(store.isolate_credentials())?;
            }
            app.manage(scope);
            if !safety.isolated {
                if tauri::async_runtime::block_on(backup::automatic_snapshot(&store, &safety.base))
                    .is_err()
                {
                    diagnostics::record(diagnostics::Record::Error);
                }
                let snapshot_store = store.clone();
                let snapshot_base = safety.base.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
                        if backup::automatic_snapshot(&snapshot_store, &snapshot_base)
                            .await
                            .is_err()
                        {
                            diagnostics::record(diagnostics::Record::Error);
                        }
                    }
                });
            }
            app.manage(crash::Windows::new(&safety.active()));
            app.manage(safety);
            tauri::async_runtime::spawn(scroll::prune_periodically(store.db.clone()));
            app.manage(store.clone());
            let security = tauri::async_runtime::block_on(lock::Security::load(&store))
                .map_err(std::io::Error::other)?;
            app.manage(security);
            let desktop_preferences = tauri::async_runtime::block_on(
                sqlx::query_scalar::<_, String>("SELECT body FROM terminal_preferences WHERE id=1")
                    .fetch_optional(&store.db),
            )
            .unwrap_or_default();
            locale::initialize(desktop_preferences.as_deref());
            locale::refresh_title(app.handle());
            let active_dir = app.state::<backup::Safety>().active();
            app.manage(log_center::LogCenter::new(&active_dir));
            app.manage(assistant::AiState::default());
            let detached = app.state::<scope::Scope>().options.entry.is_some();
            app.manage(placement::Placement::initialize(
                app.handle(),
                &active_dir,
                desktop_preferences.as_deref(),
                detached,
            ));
            tauri::async_runtime::spawn(placement::flush_periodically(app.handle().clone()));
            app.manage(desktop::DesktopIntegration::initialize(
                app.handle(),
                desktop_preferences,
            ));
            app.manage(clipboard::Clipboard::default());
            app.manage(maintenance::Maintenance::default());
            app.manage(online::OnlineState::default());
            app.manage(external_edit::ExternalEdits::default());
            app.manage(monitor::MonitorState::default());
            app.manage(batch_run::BatchState::default());
            app.manage(deploy_run::DeployState::default());
            tauri::async_runtime::spawn(lock::observe(app.handle().clone()));
            app.manage(session::Sessions::new(store));
            Ok(())
        })
        .on_page_load(|webview, page| {
            // Each process owns a single webview. A reload destroys its IPC
            // listeners, so cancel the previous generation before mounting Vue.
            if matches!(page.event(), tauri::webview::PageLoadEvent::Started) {
                if let Some(logs) = webview.try_state::<log_center::LogCenter>() {
                    logs.cancel_all();
                }
                if let Some(ai) = webview.try_state::<assistant::AiState>() {
                    ai.cancel_all();
                }
                if let Some(monitor) = webview.try_state::<monitor::MonitorState>() {
                    monitor.cancel_all();
                }
                if let Some(batch) = webview.try_state::<batch_run::BatchState>() {
                    batch.cancel_all("reload");
                }
                if let Some(deploy) = webview.try_state::<deploy_run::DeployState>() {
                    deploy.cancel_all("reload");
                }
                if let Some(sessions) = webview.try_state::<session::Sessions>() {
                    sessions.stop_all();
                }
            }
        })
        .on_window_event(|window, event| {
            if matches!(
                event,
                tauri::WindowEvent::Moved(_)
                    | tauri::WindowEvent::Resized(_)
                    | tauri::WindowEvent::ScaleFactorChanged { .. }
            ) {
                if let (Some(placement), Some(view)) = (
                    window.try_state::<placement::Placement>(),
                    window.app_handle().get_webview_window(window.label()),
                ) {
                    placement.capture(&view);
                }
            }
            // A native close request can still be cancelled in the WebView.
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(logs) = window.try_state::<log_center::LogCenter>() {
                    logs.cancel_all();
                }
                if let Some(ai) = window.try_state::<assistant::AiState>() {
                    ai.cancel_all();
                }
                if let Some(monitor) = window.try_state::<monitor::MonitorState>() {
                    monitor.cancel_all();
                }
                if let Some(batch) = window.try_state::<batch_run::BatchState>() {
                    batch.cancel_all("windowClosed");
                }
                if let Some(deploy) = window.try_state::<deploy_run::DeployState>() {
                    deploy.cancel_all("windowClosed");
                }
                if let Some(placement) = window.try_state::<placement::Placement>() {
                    placement.flush();
                }
                if let Some(integration) = window.try_state::<desktop::DesktopIntegration>() {
                    integration.stop(window.app_handle());
                }
                if let Some(clipboard) = window.try_state::<clipboard::Clipboard>() {
                    clipboard.cleanup();
                }
                if let Some(edits) = window.try_state::<external_edit::ExternalEdits>() {
                    edits.stop_all();
                }
                window.state::<session::Sessions>().stop_all();
                window.state::<crash::Windows>().finish();
                diagnostics::record(diagnostics::Record::Shutdown);
            }
        })
        .invoke_handler({
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                migration::migration_export,
                migration::migration_import,
                migration::migration_sync,
                migration::migration_sync_read,
                assistant::ai_settings,
                assistant::ai_save,
                assistant::ai_models,
                assistant_profiles::ai_profiles,
                assistant_profiles::ai_profile_create,
                assistant_profiles::ai_profile_select,
                assistant_profiles::ai_profile_delete,
                assistant_history::ai_history_policy,
                assistant_history::ai_history_recent,
                assistant_history::ai_history_list,
                assistant_history::ai_history_get,
                assistant_history::ai_history_rename,
                assistant_history::ai_history_delete,
                assistant_history::ai_history_clear,
                assistant::ai_prepare,
                assistant::ai_send,
                assistant::ai_cancel,
                log_center::log_policy,
                log_center::log_policy_save,
                log_center::log_start,
                log_center::log_stop,
                log_center::log_stop_connection,
                log_center::log_sources,
                log_center::log_query,
                log_center::log_bookmark,
                log_center::log_remove,
                log_center::log_import_text,
                log_center::log_import_archive,
                log_center::log_export,
                lock::security_status,
                lock::security_configure,
                lock::security_lock,
                lock::security_unlock,
                lock::security_unlock_hello,
                hello::security_hello_availability,
                locale::ui_language,
                placement::window_display_info,
                placement::window_move_primary,
                placement::window_move_display,
                #[cfg(debug_assertions)]
                placement::window_placement_fixture,
                clipboard::copy_text,
                export_terminal_output,
                #[cfg(debug_assertions)]
                clipboard::clipboard_fixture,
                open_session,
                completion::allow_hints,
                completion::read_hints,
                diagnostics::resources,
                diagnostics::report_lag,
                ssh::probe_connections,
                crash::checkpoint_window,
                crash::pending_windows,
                crash::last_window_layout,
                crash::remember_window_layout,
                window::window_entry,
                scope::scope_info,
                scope::open_scope,
                release::check_release,
                release::verify_release,
                maintenance::maintenance_status,
                maintenance::maintenance_select_setup,
                maintenance::maintenance_prepare_uninstall,
                maintenance::maintenance_run,
                maintenance::maintenance_open_directory,
                online::online_check,
                online::online_history,
                online::online_download,
                online::online_cancel,
                desktop::desktop_configure,
                desktop::desktop_hide,
                #[cfg(all(windows, debug_assertions))]
                desktop::desktop_fixture,
                window::open_window,
                notice::command_notice,
                notice::monitor_notice,
                journal::journal,
                journal::journal_policies,
                journal::archived_output,
                links::open_http,
                backup::export_backup,
                backup::restore_backup,
                identity::host_pins,
                identity::forget_host_pin,
                audit::audit_status,
                audit::audit_enabled,
                audit::audit_clear,
                audit::audit_risk,
                jobs::run_job,
                jobs::stop_job,
                batch::batch_profiles,
                batch_catalog::batch_catalog_list,
                batch_catalog::batch_catalog_put,
                batch_catalog::batch_catalog_delete,
                batch_run::batch_preview,
                batch_run::batch_discard_preview,
                batch_run::batch_start,
                batch_run::batch_status,
                batch_run::batch_output,
                batch_run::batch_control,
                batch_history::batch_history_list,
                batch_history::batch_history_read,
                batch_history::batch_history_output,
                batch_history::batch_history_export,
                deploy_catalog::deploy_template_list,
                deploy_catalog::deploy_template_versions,
                deploy_catalog::deploy_template_read,
                deploy_catalog::deploy_template_save,
                deploy_catalog::deploy_template_archive,
                deploy_plan::deploy_choose_artifact,
                deploy_run::deploy_preview,
                deploy_run::deploy_rollback_preview,
                deploy_run::deploy_discard_preview,
                deploy_run::deploy_start,
                deploy_run::deploy_status,
                deploy_run::deploy_control,
                deploy_history::deploy_history_list,
                deploy_history::deploy_history_read,
                deploy_history::deploy_history_export,
                organizer::ops_list,
                organizer::startup_workspace,
                organizer::ops_put,
                organizer::ops_delete,
                snippets::snippets,
                snippets::save_snippet,
                snippets::reorder_snippets,
                snippets::remove_snippet,
                storage::settings,
                storage::terminal_preferences,
                storage::set_tab_close_confirmation,
                storage::save_settings,
                workspace::workspace_preferences,
                workspace::update_workspace,
                session::output_peak,
                tunnel::start_forward,
                tunnel::stop_forward,
                tunnel::tunnel_list,
                tunnel::tunnel_start,
                tunnel::tunnel_restore,
                tunnel::tunnel_stop,
                tunnel_catalog::tunnel_templates,
                tunnel_catalog::tunnel_template_save,
                tunnel_catalog::tunnel_template_remove,
                metrics::sample_system,
                monitor::monitor_start,
                monitor::monitor_stop,
                monitor::monitor_status,
                monitor_archive::monitor_archive_settings,
                monitor_archive::monitor_archive_record,
                monitor_archive::monitor_archive_query,
                monitor_archive::monitor_archive_ack,
                monitor_archive::monitor_archive_export,
                monitor_archive::monitor_presets,
                monitor_archive::monitor_preset_put,
                monitor_archive::monitor_preset_delete,
                monitor_archive::monitor_webhook_config,
                monitor_archive::monitor_webhook_test,
                editor_versions::editor_history,
                editor_versions::editor_history_read,
                editor_versions::editor_merge_preview,
                remote::remote_text,
                remote::external_text,
                external_edit::external_edit_list,
                external_edit::external_edit_open,
                external_edit::external_edit_retry,
                external_edit::external_edit_rebind,
                external_edit::external_edit_compare,
                external_edit::external_edit_accept,
                external_edit::external_edit_reopen,
                external_edit::external_edit_finish,
                local_editor::local_editors,
                local_editor::choose_local_editor,
                drafts::editor_draft,
                remote::remote_block,
                browse::ls_local,
                browse::choose_directory,
                plan::choose_uploads,
                plan::transfer_plan,
                sync::cancel_scan,
                sync::sync_plan,
                sync::sync_remove,
                sftp::ls_remote,
                file_state::file_folders,
                recovery::queue_files,
                recovery::forget_files,
                recovery::interrupted_files,
                scroll::scroll_history,
                backup::isolated_storage,
                backup::config_snapshots,
                actions::file_action,
                file_bulk::file_bulk_preview,
                file_bulk::file_bulk_apply,
                file_bulk::file_link_target,
                actions::directory_mode_preview,
                actions::directory_mode_apply,
                transfer_control::transfer_preferences,
                transfer_control::save_transfer_preferences,
                transfer_control::transfer_load,
                search::search_files,
                search::search_context,
                sftp::relay::relay_plan,
                sftp::transfer,
                sftp::choose_file,
                sftp::cancel_transfer,
                storage::profiles,
                storage::save_profile,
                storage::remove_profile,
                library::session_templates,
                library::connection_stats,
                library::check_connection,
                library::trash,
                library::recover_profile,
                select_key,
                reply,
                write_input,
                resize_pty,
                ack,
                close_session,
                shutdown_sessions,
                active_tasks
            ];
            move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
                let locked = invoke
                    .message
                    .webview()
                    .try_state::<lock::Security>()
                    .is_some_and(|state| state.locked());
                if locked && !lock::allowed_while_locked(invoke.message.command()) {
                    invoke.resolver.reject("locked");
                    true
                } else {
                    handler(invoke)
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Failed to start TideTerm");
}
