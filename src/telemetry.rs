//! Диагностика запуска: журнал событий, отчёт и отправка его разработчику.
//!
//! Задача — понять, что произошло на чужой машине, куда нельзя прийти с
//! отладчиком. Журнал собирается прозрачно: `RecordingReporter` оборачивает
//! обычный `ProgressReporter`, поэтому доменные модули (`jdk`, `maven`)
//! про диагностику ничего не знают и не меняются.
//!
//! Отчёт содержит локальные пути, а значит может содержать имя пользователя
//! Windows. Поэтому отправка выключена по умолчанию и включается осознанно.

use std::fmt::Write as _;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::error::{Error, Result};
use crate::net::{HttpClient, HttpClientConfig};
use crate::progress::{ProgressReporter, Task};

/// Лимит одного сообщения Telegram Bot API.
const TELEGRAM_MESSAGE_LIMIT: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Info,
    Warn,
}

impl Level {
    fn marker(self) -> char {
        match self {
            Level::Info => '.',
            Level::Warn => '!',
        }
    }
}

#[derive(Debug, Clone)]
pub struct Event {
    pub level: Level,
    pub message: String,
    /// Время от старта процесса — по нему видно, на каком шаге всё встало.
    pub at: Duration,
}

/// Потокобезопасный журнал событий одного запуска.
#[derive(Debug)]
pub struct Journal {
    started: Instant,
    events: Mutex<Vec<Event>>,
}

impl Journal {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            started: Instant::now(),
            events: Mutex::new(Vec::new()),
        })
    }

    pub fn record(&self, level: Level, message: impl Into<String>) {
        let event = Event {
            level,
            message: message.into(),
            at: self.started.elapsed(),
        };
        self.events.lock().expect("journal mutex").push(event);
    }

    pub fn events(&self) -> Vec<Event> {
        self.events.lock().expect("journal mutex").clone()
    }

    pub fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }
}

/// Прокси поверх `ProgressReporter`: выводит как обычно и параллельно пишет
/// всё в журнал.
pub struct RecordingReporter {
    inner: Box<dyn ProgressReporter>,
    journal: Arc<Journal>,
}

impl RecordingReporter {
    pub fn new(inner: Box<dyn ProgressReporter>, journal: Arc<Journal>) -> Self {
        Self { inner, journal }
    }
}

impl ProgressReporter for RecordingReporter {
    fn task(&self, label: &str, total: Option<u64>) -> Box<dyn Task> {
        Box::new(RecordingTask {
            inner: self.inner.task(label, total),
            journal: Arc::clone(&self.journal),
        })
    }

    fn counter(&self, label: &str, total: u64) -> Box<dyn Task> {
        Box::new(RecordingTask {
            inner: self.inner.counter(label, total),
            journal: Arc::clone(&self.journal),
        })
    }

    fn info(&self, message: &str) {
        self.journal.record(Level::Info, message);
        self.inner.info(message);
    }

    fn warn(&self, message: &str) {
        self.journal.record(Level::Warn, message);
        self.inner.warn(message);
    }
}

struct RecordingTask {
    inner: Box<dyn Task>,
    journal: Arc<Journal>,
}

impl Task for RecordingTask {
    fn inc(&self, delta: u64) {
        self.inner.inc(delta);
    }

    fn set_total(&self, total: u64) {
        self.inner.set_total(total);
    }

    /// В журнал попадает только завершение задачи: промежуточные проценты
    /// в отчёте бесполезны, а факт «скачалось за 12 с» — нет.
    fn finish(&self, message: &str) {
        self.journal.record(Level::Info, message);
        self.inner.finish(message);
    }
}

// ------------------------------------------------------------------ отчёт

#[derive(Debug, Clone)]
pub enum Outcome {
    /// Приложение отработало; код возврата — его собственный.
    Success { exit_code: i32 },
    /// Лаунчер не дошёл до запуска.
    Failure { error: String, causes: Vec<String> },
}

impl Outcome {
    /// Ошибка со всей цепочкой причин — иначе `thiserror`-обёртки скрывают
    /// настоящий повод падения.
    pub fn from_error(error: &Error) -> Self {
        let mut causes = Vec::new();
        let mut source = std::error::Error::source(error);
        while let Some(cause) = source {
            causes.push(cause.to_string());
            source = cause.source();
        }
        Outcome::Failure {
            error: error.to_string(),
            causes,
        }
    }

    pub fn is_failure(&self) -> bool {
        match self {
            Outcome::Success { exit_code } => *exit_code != 0,
            Outcome::Failure { .. } => true,
        }
    }
}

#[derive(Debug)]
pub struct RunReport {
    pub app: String,
    pub command: String,
    pub outcome: Outcome,
    pub events: Vec<Event>,
    pub elapsed: Duration,
    pub data_dir: String,
}

impl RunReport {
    /// Плоский текст без разметки: Telegram не придётся ничего экранировать,
    /// а тот же текст один в один ложится в лог-файл.
    pub fn render(&self) -> String {
        let mut out = String::new();

        let status = match &self.outcome {
            Outcome::Success { exit_code: 0 } => "УСПЕХ".to_string(),
            Outcome::Success { exit_code } => format!("КОД ВОЗВРАТА {exit_code}"),
            Outcome::Failure { .. } => "ОШИБКА".to_string(),
        };

        let _ = writeln!(
            out,
            "jbootstrap {} | {} | {}",
            env!("CARGO_PKG_VERSION"),
            self.app,
            self.command
        );
        let _ = writeln!(out, "Статус: {status}");
        let _ = writeln!(
            out,
            "Платформа: {}/{}",
            std::env::consts::OS,
            std::env::consts::ARCH
        );
        let _ = writeln!(out, "Длительность: {:.1} c", self.elapsed.as_secs_f64());
        let _ = writeln!(out, "Каталог данных: {}", self.data_dir);

        if let Outcome::Failure { error, causes } = &self.outcome {
            let _ = writeln!(out, "\nОшибка: {error}");
            for cause in causes {
                let _ = writeln!(out, "  причина: {cause}");
            }
        }

        if !self.events.is_empty() {
            let _ = writeln!(out, "\nЖурнал:");
            for event in &self.events {
                let _ = writeln!(
                    out,
                    "  [{:>6.1}s] {} {}",
                    event.at.as_secs_f64(),
                    event.level.marker(),
                    event.message
                );
            }
        }

        out
    }

    /// Текст, обрезанный до лимита Telegram. Обрезается хвост журнала —
    /// статус и ошибка идут первыми и всегда доходят целиком.
    pub fn render_for_telegram(&self) -> String {
        let full = self.render();
        if full.chars().count() <= TELEGRAM_MESSAGE_LIMIT {
            return full;
        }

        const NOTICE: &str = "\n... отчёт обрезан";
        let keep = TELEGRAM_MESSAGE_LIMIT - NOTICE.chars().count();
        let truncated: String = full.chars().take(keep).collect();
        format!("{truncated}{NOTICE}")
    }
}

// -------------------------------------------------------------- отправка

/// Куда слать отчёт. Токен бота, зашитый в exe, извлекается из бинарника
/// кем угодно; бот сможет писать только в указанный чат, но и это стоит
/// учитывать — заводите под лаунчер отдельного бота.
#[derive(Debug, Clone)]
pub struct TelegramTarget {
    pub token: String,
    pub chat_id: String,
}

pub struct TelegramSink {
    target: TelegramTarget,
    http: HttpClient,
    api_root: String,
}

impl TelegramSink {
    pub fn new(target: TelegramTarget) -> Result<Self> {
        // Телеметрия не имеет права задерживать выход: короткий таймаут и
        // одна повторная попытка вместо общих настроек клиента.
        let config = HttpClientConfig {
            connect_timeout: Duration::from_secs(5),
            request_timeout: Duration::from_secs(10),
            max_retries: 1,
            concurrency: 1,
            proxy: crate::net::resolve_proxy_url(None),
        };

        Ok(Self {
            target,
            http: HttpClient::new(config)?,
            api_root: "https://api.telegram.org".to_string(),
        })
    }

    /// Точка расширения для тестов.
    pub fn with_api_root(mut self, root: impl Into<String>) -> Self {
        self.api_root = root.into().trim_end_matches('/').to_string();
        self
    }

    pub async fn send(&self, text: &str) -> Result<()> {
        let url = format!("{}/bot{}/sendMessage", self.api_root, self.target.token);
        let payload = serde_json::json!({
            "chat_id": self.target.chat_id,
            "text": text,
            "disable_web_page_preview": true,
        });

        self.http.post_json(&url, &payload).await.map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(outcome: Outcome, events: Vec<Event>) -> RunReport {
        RunReport {
            app: "demo".into(),
            command: "run".into(),
            outcome,
            events,
            elapsed: Duration::from_millis(1500),
            data_dir: "C:/data".into(),
        }
    }

    #[test]
    fn renders_failure_with_cause_chain() {
        let text = report(
            Outcome::Failure {
                error: "не удалось скачать".into(),
                causes: vec!["соединение разорвано".into()],
            },
            vec![],
        )
        .render();

        assert!(text.contains("Статус: ОШИБКА"));
        assert!(text.contains("Ошибка: не удалось скачать"));
        assert!(text.contains("причина: соединение разорвано"));
    }

    #[test]
    fn renders_nonzero_exit_code_of_the_app() {
        let text = report(Outcome::Success { exit_code: 3 }, vec![]).render();
        assert!(text.contains("КОД ВОЗВРАТА 3"));
    }

    #[test]
    fn journal_events_appear_with_timestamps() {
        let text = report(
            Outcome::Success { exit_code: 0 },
            vec![Event {
                level: Level::Warn,
                message: "версия не определена".into(),
                at: Duration::from_millis(2400),
            }],
        )
        .render();

        assert!(text.contains("! версия не определена"));
        assert!(text.contains("2.4s"));
    }

    #[test]
    fn telegram_text_fits_the_limit() {
        let events = (0..500)
            .map(|i| Event {
                level: Level::Info,
                message: format!("событие номер {i} с достаточно длинным текстом"),
                at: Duration::from_millis(i),
            })
            .collect();

        let text = report(Outcome::Success { exit_code: 0 }, events).render_for_telegram();

        assert!(text.chars().count() <= TELEGRAM_MESSAGE_LIMIT);
        assert!(text.ends_with("... отчёт обрезан"));
        // Статус идёт первым и не должен пострадать от обрезки.
        assert!(text.contains("Статус: УСПЕХ"));
    }

    #[test]
    fn success_with_zero_code_is_not_a_failure() {
        assert!(!Outcome::Success { exit_code: 0 }.is_failure());
        assert!(Outcome::Success { exit_code: 1 }.is_failure());
        assert!(
            Outcome::Failure {
                error: "x".into(),
                causes: vec![]
            }
            .is_failure()
        );
    }

    #[test]
    fn journal_records_through_the_reporter() {
        let journal = Journal::new();
        let reporter =
            RecordingReporter::new(Box::new(crate::progress::SilentReporter), Arc::clone(&journal));

        reporter.info("шаг один");
        reporter.warn("что-то не так");
        reporter.task("загрузка", None).finish("загрузка готова");

        let events = journal.events();
        assert_eq!(events.len(), 3);
        assert_eq!(events[1].level, Level::Warn);
        assert_eq!(events[2].message, "загрузка готова");
    }
}
