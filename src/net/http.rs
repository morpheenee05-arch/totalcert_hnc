//! HTTP-клиент с ретраями, потоковой загрузкой и проверкой контрольных сумм.
//!
//! Клиент дешёвый на клонирование (внутри `Arc`), пул соединений общий —
//! это принципиально для Maven-резолвера, который тянет сотни мелких POM.

use std::path::Path;
use std::time::Duration;

use futures_util::StreamExt;
use serde::de::DeserializeOwned;
use tokio::io::AsyncWriteExt;

use crate::checksum::Checksum;
use crate::error::{Error, IoResultExt, Result};
use crate::fsx;
use crate::progress::Task;

const USER_AGENT: &str = concat!("jbootstrap/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone)]
pub struct HttpClientConfig {
    pub connect_timeout: Duration,
    /// Таймаут на весь запрос. Для скачивания JDK намеренно большой.
    pub request_timeout: Duration,
    pub max_retries: u32,
    pub concurrency: usize,
    /// HTTP proxy: `user:pass@host:port` or `http://user:pass@host:port`.
    pub proxy: Option<String>,
}

impl Default for HttpClientConfig {
    fn default() -> Self {
        Self {
            connect_timeout: Duration::from_secs(15),
            request_timeout: Duration::from_secs(1800),
            max_retries: 3,
            concurrency: 12,
            proxy: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct HttpClient {
    inner: reqwest::Client,
    max_retries: u32,
    concurrency: usize,
}

impl HttpClient {
    pub fn new(config: HttpClientConfig) -> Result<Self> {
        let mut builder = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(config.connect_timeout)
            .timeout(config.request_timeout)
            .pool_max_idle_per_host(config.concurrency);

        if let Some(raw) = config.proxy.as_deref().filter(|s| !s.trim().is_empty()) {
            let proxy = crate::net::proxy::build_proxy(raw)?;
            tracing::info!(proxy = %crate::net::proxy::redact_proxy_url(raw), "HTTP proxy enabled");
            // Drop system proxies so only the configured proxy is used (JRE/GitHub).
            builder = builder.no_proxy().proxy(proxy);
        }

        let inner = builder.build().map_err(|source| Error::Http {
            url: "<client-builder>".into(),
            source,
        })?;

        Ok(Self {
            inner,
            max_retries: config.max_retries,
            concurrency: config.concurrency,
        })
    }

    /// Рекомендуемое число параллельных запросов — резолвер использует его
    /// как ширину `buffer_unordered`.
    pub fn concurrency(&self) -> usize {
        self.concurrency
    }

    /// `Ok(None)` — ресурс отсутствует (404/410). Это штатная ситуация:
    /// артефакт ищется по нескольким репозиториям по очереди.
    pub async fn get_bytes(&self, url: &str) -> Result<Option<Vec<u8>>> {
        let Some(response) = self.send(url).await? else {
            return Ok(None);
        };
        let bytes = response.bytes().await.map_err(|source| Error::Http {
            url: url.to_string(),
            source,
        })?;
        Ok(Some(bytes.to_vec()))
    }

    /// Текстовый ресурс — используется для файлов `.sha1` рядом с артефактами.
    pub async fn get_text(&self, url: &str) -> Result<Option<String>> {
        let Some(bytes) = self.get_bytes(url).await? else {
            return Ok(None);
        };
        Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
    }

    pub async fn get_json<T: DeserializeOwned>(&self, url: &str) -> Result<Option<T>> {
        let Some(bytes) = self.get_bytes(url).await? else {
            return Ok(None);
        };
        let value = serde_json::from_slice(&bytes)
            .map_err(|e| Error::Manifest(format!("некорректный JSON от {url}: {e}")))?;
        Ok(Some(value))
    }

    /// POST с JSON-телом. Ответ возвращается как текст — для Bot API этого
    /// достаточно, чтобы разобрать причину отказа.
    ///
    /// В отличие от GET здесь нет ретраев: повтор POST не всегда безопасен,
    /// а единственный текущий потребитель (телеметрия) не должен задерживать
    /// выход из процесса.
    pub async fn post_json<T: serde::Serialize>(&self, url: &str, body: &T) -> Result<String> {
        let response = self
            .inner
            .post(url)
            .json(body)
            .send()
            .await
            .map_err(|source| Error::Http {
                url: url.to_string(),
                source,
            })?;

        let status = response.status();
        let text = response.text().await.map_err(|source| Error::Http {
            url: url.to_string(),
            source,
        })?;

        if status.is_success() {
            Ok(text)
        } else {
            // Тело ответа Bot API объясняет отказ куда лучше, чем голый код.
            Err(Error::Launch(format!(
                "{url} вернул HTTP {}: {}",
                status.as_u16(),
                text.trim()
            )))
        }
    }

    /// Потоковое скачивание в файл с проверкой контрольной суммы.
    ///
    /// Данные пишутся во временный файл-сосед и переезжают на место только
    /// после успешной проверки — частично скачанный или битый артефакт
    /// никогда не попадёт в кэш.
    pub async fn download(
        &self,
        url: &str,
        target: &Path,
        checksum: Option<&Checksum>,
        task: Option<&dyn Task>,
    ) -> Result<()> {
        fsx::ensure_parent(target)?;
        let staged = fsx::temp_sibling(target);

        if let Err(e) = self.stream_to_file(url, &staged, task).await {
            fsx::cleanup(&staged);
            return Err(e);
        }

        if let Some(expected) = checksum {
            let staged_for_check = staged.clone();
            let expected = expected.clone();
            // Хеширование сотен мегабайт — блокирующая CPU-работа,
            // ей не место в асинхронном исполнителе.
            let verified =
                tokio::task::spawn_blocking(move || expected.verify_file(&staged_for_check))
                    .await
                    .map_err(|e| Error::Launch(format!("сбой фоновой задачи проверки: {e}")))?;

            if let Err(e) = verified {
                fsx::cleanup(&staged);
                return Err(e);
            }
        }

        fsx::promote(&staged, target)
    }

    async fn stream_to_file(
        &self,
        url: &str,
        staged: &Path,
        task: Option<&dyn Task>,
    ) -> Result<()> {
        let response = self.send(url).await?.ok_or_else(|| Error::HttpStatus {
            url: url.to_string(),
            status: 404,
        })?;

        if let (Some(len), Some(task)) = (response.content_length(), task) {
            task.set_total(len);
        }

        let mut file = tokio::fs::File::create(staged)
            .await
            .ctx("не удалось создать файл", staged)?;
        let mut stream = response.bytes_stream();

        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|source| Error::Http {
                url: url.to_string(),
                source,
            })?;
            file.write_all(&chunk)
                .await
                .ctx("не удалось записать в", staged)?;
            if let Some(task) = task {
                task.inc(chunk.len() as u64);
            }
        }

        file.flush()
            .await
            .ctx("не удалось сбросить буфер", staged)?;
        Ok(())
    }

    /// GET с экспоненциальной паузой между попытками.
    /// `Ok(None)` означает «ресурса нет», а не ошибку.
    async fn send(&self, url: &str) -> Result<Option<reqwest::Response>> {
        let mut attempt: u32 = 0;

        loop {
            let last_error = match self.inner.get(url).send().await {
                Ok(response) => {
                    let status = response.status();
                    if status.is_success() {
                        return Ok(Some(response));
                    }
                    if status == reqwest::StatusCode::NOT_FOUND
                        || status == reqwest::StatusCode::GONE
                    {
                        return Ok(None);
                    }
                    let error = Error::HttpStatus {
                        url: url.to_string(),
                        status: status.as_u16(),
                    };
                    // Повторяем только то, что может само пройти: 5xx и 429.
                    if !status.is_server_error() && status != reqwest::StatusCode::TOO_MANY_REQUESTS
                    {
                        return Err(error);
                    }
                    error
                }
                Err(source) => {
                    if source.is_builder() {
                        return Err(Error::Http {
                            url: url.to_string(),
                            source,
                        });
                    }
                    Error::Http {
                        url: url.to_string(),
                        source,
                    }
                }
            };

            attempt += 1;
            if attempt > self.max_retries {
                return Err(last_error);
            }

            let backoff = Duration::from_millis(250 * 2u64.pow(attempt - 1));
            tracing::debug!(url, attempt, ?backoff, error = %last_error, "повтор запроса");
            tokio::time::sleep(backoff).await;
        }
    }
}
