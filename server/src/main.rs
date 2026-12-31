use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use letstrain_server::api;
use letstrain_server::state::AppState;
use letstrain_server::worker::terminate_worker;

#[tokio::main]
async fn main() {
    let addr_str = std::env::var("LETSTRAIN_ADDR").unwrap_or_else(|_| "127.0.0.1:8787".to_string());
    let addr: SocketAddr = addr_str
        .parse()
        .unwrap_or_else(|_| panic!("LETSTRAIN_ADDR 형식이 올바르지 않습니다: {addr_str}"));

    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let dist_dir = std::env::var("LETSTRAIN_DIST")
        .map(PathBuf::from)
        .unwrap_or_else(|_| root.join("dist"));
    if !dist_dir.join("index.html").is_file() {
        eprintln!("경고: 프런트엔드 빌드 결과가 없습니다({}). 먼저 `npm run build`를 실행하세요.", dist_dir.display());
    }

    let data_dir = api::data_dir();
    let _ = std::fs::create_dir_all(data_dir.join("logs"));
    let _ = std::fs::create_dir_all(data_dir.join("diagnostics"));

    let state = Arc::new(AppState::default());
    let app = api::router(state.clone(), dist_dir);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .unwrap_or_else(|e| panic!("서버를 바인딩하지 못했습니다({addr}): {e}"));
    println!("Letstrain server listening on http://{addr}");

    let shutdown_state = state.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            let handles = {
                let mut st = shutdown_state.lock();
                let mut handles = Vec::new();
                for job in st.jobs.iter_mut() {
                    job.snapshot.finish_stopped();
                    if let Some(handle) = job.worker.take() {
                        handles.push(handle);
                    }
                }
                handles
            };
            let threads: Vec<_> = handles
                .into_iter()
                .map(|handle| std::thread::spawn(move || terminate_worker(handle, 5000)))
                .collect();
            let _ = tokio::task::spawn_blocking(move || {
                for thread in threads {
                    let _ = thread.join();
                }
            })
            .await;
            std::process::exit(0);
        }
    });

    axum::serve(listener, app).await.expect("서버 실행 중 오류");
}
