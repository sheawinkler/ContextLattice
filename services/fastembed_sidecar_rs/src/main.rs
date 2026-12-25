use std::collections::HashMap;
use std::env;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::{anyhow, Context, Result};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use fastembed::{EmbeddingModel, InitOptions, TextEmbedding};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::{watch, Mutex as AsyncMutex};

#[cfg(not(target_env = "msvc"))]
#[global_allocator]
static GLOBAL_ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

#[derive(Clone)]
struct Config {
    port: u16,
    default_model: String,
    cache_dir: PathBuf,
    max_batch: usize,
}

impl Config {
    fn from_env() -> Self {
        let port = env_u16("PORT", 8080);
        let default_model = env_string("FASTEMBED_DEFAULT_MODEL", "BAAI/bge-small-en-v1.5");
        let cache_dir = PathBuf::from(env_string("FASTEMBED_CACHE_DIR", "/models"));
        let max_batch = env_usize("FASTEMBED_MAX_BATCH", 256).max(1);
        Self {
            port,
            default_model,
            cache_dir,
            max_batch,
        }
    }
}

type SharedModel = Arc<AsyncMutex<TextEmbedding>>;
type ModelReceiver = watch::Receiver<Option<Result<SharedModel, String>>>;

struct ModelSlot {
    label: String,
    loaded: ModelReceiver,
}

#[derive(Clone)]
struct AppState {
    cfg: Config,
    models: Arc<Mutex<HashMap<EmbeddingModel, ModelSlot>>>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum InputValue {
    Single(String),
    Many(Vec<String>),
}

#[derive(Deserialize)]
struct EmbedRequest {
    input: InputValue,
    #[serde(default)]
    model: Option<String>,
}

#[derive(Serialize)]
struct EmbedResponse {
    vectors: Vec<Vec<f32>>,
    model: String,
}

#[derive(Serialize)]
struct HealthResponse {
    ok: bool,
    #[serde(rename = "defaultModel")]
    default_model: String,
    #[serde(rename = "cacheDir")]
    cache_dir: String,
    #[serde(rename = "loadedModels")]
    loaded_models: Vec<String>,
}

#[derive(Serialize)]
struct ErrorResponse {
    detail: String,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            std::env::var("RUST_LOG").unwrap_or_else(|_| "fastembed_sidecar_rs=info,info".into()),
        )
        .with_target(false)
        .compact()
        .init();

    let cfg = Config::from_env();
    let state = AppState {
        cfg,
        models: Arc::new(Mutex::new(HashMap::new())),
    };

    // Readiness must mean that the configured model is loaded, not merely that
    // the HTTP listener exists. This also removes the concurrent cold-start
    // race from the first production retrieval burst.
    let default_model = state.cfg.default_model.clone();
    get_or_load_model(&state, &default_model)
        .await
        .with_context(|| format!("preload default embedding model {default_model}"))?;

    let app = Router::new()
        .route("/health", get(health))
        .route("/embed", post(embed))
        .with_state(state.clone());

    let bind = format!("0.0.0.0:{}", state.cfg.port);
    let listener = TcpListener::bind(&bind)
        .await
        .with_context(|| format!("bind {bind}"))?;
    tracing::info!(%bind, model=%state.cfg.default_model, "fastembed-sidecar-rs listening");
    axum::serve(listener, app).await.context("serve")
}

async fn health(State(state): State<AppState>) -> impl IntoResponse {
    let loaded_models = {
        let models = state.models.lock().expect("models lock");
        let mut keys: Vec<String> = models
            .values()
            .filter_map(|slot| {
                slot.loaded
                    .borrow()
                    .as_ref()?
                    .as_ref()
                    .ok()
                    .map(|_| slot.label.clone())
            })
            .collect();
        keys.sort();
        keys
    };
    (
        StatusCode::OK,
        Json(HealthResponse {
            ok: true,
            default_model: state.cfg.default_model.clone(),
            cache_dir: state.cfg.cache_dir.to_string_lossy().to_string(),
            loaded_models,
        }),
    )
}

async fn embed(State(state): State<AppState>, Json(req): Json<EmbedRequest>) -> impl IntoResponse {
    match embed_impl(state, req).await {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ErrorResponse {
                detail: format!("embedding failed: {err}"),
            }),
        )
            .into_response(),
    }
}

async fn embed_impl(state: AppState, req: EmbedRequest) -> Result<EmbedResponse> {
    let model_name = resolve_model_name(&state.cfg.default_model, req.model.as_deref());
    let inputs = normalize_inputs(req.input, state.cfg.max_batch)?;

    let shared = get_or_load_model(&state, &model_name).await?;
    let count = inputs.len();
    let mut vectors = with_model(shared, move |model| {
        model
            .embed(inputs, None)
            .map_err(|err| anyhow!(err.to_string()))
    })
    .await?;

    if vectors.len() < count {
        return Err(anyhow!(
            "embedding returned {} vectors for {} inputs",
            vectors.len(),
            count
        ));
    }
    vectors.truncate(count);

    Ok(EmbedResponse {
        vectors,
        model: model_name,
    })
}

// Keep the wait in the async scheduler. The worker owns the lock until
// inference exits, even if the caller disconnects after submission.
async fn with_model<T, R>(
    model: Arc<AsyncMutex<T>>,
    run: impl FnOnce(&mut T) -> Result<R> + Send + 'static,
) -> Result<R>
where
    T: Send + 'static,
    R: Send + 'static,
{
    let mut guard = model.lock_owned().await;
    tokio::task::spawn_blocking(move || run(&mut guard))
        .await
        .context("join embedding worker")?
}

// Only the first caller schedules a load. Every waiter sees that same
// result, even if the first request disconnects. A failed load releases
// the slot for a new request, never for an abandoned waiter.
fn subscribe_model(
    state: &AppState,
    name: &str,
    load: impl FnOnce(EmbeddingModel, PathBuf) -> Result<TextEmbedding> + Send + 'static,
) -> Result<ModelReceiver> {
    let model = parse_embedding_model(name)
        .ok_or_else(|| anyhow!("unsupported model {name} for fastembed-sidecar-rs"))?;
    let registry = state.models.clone();
    let mut models = state.models.lock().expect("models lock");
    if let Some(slot) = models.get(&model) {
        return Ok(slot.loaded.clone());
    }
    let (tx, rx) = watch::channel(None);
    models.insert(
        model.clone(),
        ModelSlot {
            label: name.to_owned(),
            loaded: rx.clone(),
        },
    );
    let cache_dir = state.cfg.cache_dir.clone();
    let key = model.clone();
    tokio::spawn(async move {
        let result = tokio::task::spawn_blocking(move || load(model, cache_dir))
            .await
            .context("join model loader")
            .and_then(|r| r)
            .map(|loaded| Arc::new(AsyncMutex::new(loaded)))
            .map_err(|err| err.to_string());
        if result.is_err() {
            registry.lock().expect("models lock").remove(&key);
        }
        tx.send_replace(Some(result));
    });
    Ok(rx)
}

async fn get_or_load_model(state: &AppState, model_name: &str) -> Result<SharedModel> {
    let mut rx = subscribe_model(state, model_name, load_model)?;
    let ready = rx
        .wait_for(Option::is_some)
        .await
        .context("model load cancelled")?;
    ready
        .as_ref()
        .expect("load result")
        .clone()
        .map_err(anyhow::Error::msg)
}

fn load_model(model: EmbeddingModel, cache_dir: PathBuf) -> Result<TextEmbedding> {
    let opts = InitOptions::new(model)
        .with_cache_dir(cache_dir)
        .with_show_download_progress(false);
    TextEmbedding::try_new(opts).context("fastembed init")
}

fn parse_embedding_model(name: &str) -> Option<EmbeddingModel> {
    match name.trim().to_ascii_lowercase().as_str() {
        "baai/bge-small-en-v1.5" | "bge-small-en-v1.5" => Some(EmbeddingModel::BGESmallENV15),
        "baai/bge-base-en-v1.5" | "bge-base-en-v1.5" => Some(EmbeddingModel::BGEBaseENV15),
        "baai/bge-large-en-v1.5" | "bge-large-en-v1.5" => Some(EmbeddingModel::BGELargeENV15),
        "sentence-transformers/all-minilm-l6-v2" | "all-minilm-l6-v2" => {
            Some(EmbeddingModel::AllMiniLML6V2)
        }
        "nomic-ai/nomic-embed-text-v1" | "nomic-embed-text-v1" => {
            Some(EmbeddingModel::NomicEmbedTextV1)
        }
        "nomic-ai/nomic-embed-text-v1.5" | "nomic-embed-text-v1.5" => {
            Some(EmbeddingModel::NomicEmbedTextV15)
        }
        _ => None,
    }
}

fn normalize_inputs(input: InputValue, max_batch: usize) -> Result<Vec<String>> {
    let iter: Box<dyn Iterator<Item = String>> = match input {
        InputValue::Single(s) => Box::new(std::iter::once(s)),
        InputValue::Many(v) => Box::new(v.into_iter()),
    };

    let mut rows: Vec<String> = Vec::new();
    for item in iter {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        rows.push(trimmed.to_string());
        if rows.len() >= max_batch {
            break;
        }
    }
    if rows.is_empty() {
        return Err(anyhow!("input must include at least one non-empty string"));
    }
    Ok(rows)
}

fn resolve_model_name(default_model: &str, requested: Option<&str>) -> String {
    let requested = requested.unwrap_or_default().trim();
    if requested.is_empty() {
        return default_model.trim().to_string();
    }
    requested.to_string()
}

fn env_string(name: &str, default: &str) -> String {
    let value = env::var(name).unwrap_or_default();
    let value = value.trim();
    if value.is_empty() {
        default.to_string()
    } else {
        value.to_string()
    }
}

fn env_u16(name: &str, default: u16) -> u16 {
    env::var(name)
        .ok()
        .and_then(|raw| raw.trim().parse::<u16>().ok())
        .unwrap_or(default)
}

fn env_usize(name: &str, default: usize) -> usize {
    env::var(name)
        .ok()
        .and_then(|raw| raw.trim().parse::<usize>().ok())
        .unwrap_or(default)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn state() -> AppState {
        AppState {
            cfg: Config {
                port: 0,
                default_model: "BAAI/bge-small-en-v1.5".into(),
                cache_dir: PathBuf::new(),
                max_batch: 16,
            },
            models: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    #[tokio::test]
    async fn cache_is_bounded_by_supported_identities() {
        let state = state();
        let fail = |_, _| Err(anyhow!("fixture needs no weights"));
        for (long, short) in [
            ("BAAI/bge-small-en-v1.5", "BGE-small-en-v1.5"),
            ("BAAI/bge-base-en-v1.5", "bge-base-en-v1.5"),
            ("BAAI/bge-large-en-v1.5", "bge-large-en-v1.5"),
            ("sentence-transformers/all-MiniLM-L6-v2", "all-minilm-l6-v2"),
            ("nomic-ai/nomic-embed-text-v1", "nomic-embed-text-v1"),
            ("nomic-ai/nomic-embed-text-v1.5", "nomic-embed-text-v1.5"),
        ] {
            let a = subscribe_model(&state, long, fail).unwrap();
            let b = subscribe_model(&state, short, fail).unwrap();
            assert!(a.same_channel(&b));
        }
        for i in 0..1000 {
            assert!(subscribe_model(&state, &format!("unknown-{i}"), fail).is_err());
        }
        // The single-thread runtime has not yielded to the loaders yet.
        assert_eq!(state.models.lock().unwrap().len(), 6);
    }

    #[tokio::test]
    async fn abandoned_waiters_cannot_restart_a_failed_load() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let state = state();
        let calls = Arc::new(AtomicUsize::new(0));
        let open = || {
            let count = calls.clone();
            subscribe_model(&state, "bge-small-en-v1.5", move |_, _| {
                count.fetch_add(1, Ordering::SeqCst);
                Err(anyhow!("offline"))
            })
            .unwrap()
        };
        let mut first = open();
        let mut second = open();
        for _ in 0..64 {
            drop(open());
        }
        for rx in [&mut first, &mut second] {
            let got = rx.wait_for(Option::is_some).await.unwrap();
            assert!(matches!(got.as_ref(),Some(Err(message)) if message=="offline"));
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(state.models.lock().unwrap().is_empty());
        let mut retry = open();
        drop(retry.wait_for(Option::is_some).await.unwrap());
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn cancelled_waiter_neither_takes_a_worker_nor_runs_inference() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .enable_time()
            .build()
            .unwrap();
        rt.block_on(async {
            let busy = Arc::new(AsyncMutex::new(0u32));
            let lock = busy.lock().await;
            let waiting = tokio::spawn(with_model(busy.clone(), |n| {
                *n += 1;
                Ok(())
            }));
            tokio::task::yield_now().await;
            let other = Arc::new(AsyncMutex::new(41u32));
            let answer =
                tokio::time::timeout(Duration::from_secs(3), with_model(other, |n| Ok(*n + 1)))
                    .await;
            waiting.abort();
            assert!(waiting.await.unwrap_err().is_cancelled());
            drop(lock);
            assert_eq!(answer.unwrap().unwrap(), 42);
            assert_eq!(with_model(busy, |n| Ok(*n)).await.unwrap(), 0);
        });
    }
}
