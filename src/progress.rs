//! Прогресс установки (консоль или тихий режим).

use std::sync::atomic::{AtomicU64, Ordering};

use indicatif::{ProgressBar, ProgressStyle};

pub trait Task: Send + Sync {
    fn inc(&self, delta: u64);
    fn set_total(&self, total: u64);
    fn finish(&self, message: &str);
}

pub trait ProgressReporter: Send + Sync {
    fn task(&self, label: &str, total: Option<u64>) -> Box<dyn Task>;
    fn counter(&self, label: &str, total: u64) -> Box<dyn Task> {
        self.task(label, Some(total))
    }
    fn info(&self, message: &str);
    fn warn(&self, message: &str);
}

pub struct SilentReporter;

impl ProgressReporter for SilentReporter {
    fn task(&self, _label: &str, _total: Option<u64>) -> Box<dyn Task> {
        Box::new(SilentTask)
    }

    fn info(&self, _message: &str) {}

    fn warn(&self, _message: &str) {}
}

struct SilentTask;

impl Task for SilentTask {
    fn inc(&self, _delta: u64) {}
    fn set_total(&self, _total: u64) {}
    fn finish(&self, _message: &str) {}
}

pub struct ConsoleReporter {
    quiet: bool,
}

impl ConsoleReporter {
    pub fn new() -> Self {
        Self { quiet: false }
    }
}

impl ProgressReporter for ConsoleReporter {
    fn task(&self, label: &str, total: Option<u64>) -> Box<dyn Task> {
        Box::new(BarTask::new(label, total, self.quiet))
    }

    fn counter(&self, label: &str, total: u64) -> Box<dyn Task> {
        if self.quiet {
            return Box::new(SilentTask);
        }
        Box::new(CounterTask {
            label: label.to_string(),
            total,
            done: AtomicU64::new(0),
        })
    }

    fn info(&self, message: &str) {
        if !self.quiet {
            eprintln!("  · {message}");
        }
    }

    fn warn(&self, message: &str) {
        eprintln!("  ! {message}");
    }
}

struct BarTask {
    bar: Option<ProgressBar>,
}

impl BarTask {
    fn new(label: &str, total: Option<u64>, quiet: bool) -> Self {
        if quiet {
            return Self { bar: None };
        }
        let bar = ProgressBar::new(total.unwrap_or(0));
        let style = ProgressStyle::with_template("{msg} [{bar:30}] {bytes}/{total_bytes}")
            .unwrap_or_else(|_| ProgressStyle::default_bar());
        bar.set_style(style);
        bar.set_message(label.to_string());
        Self { bar: Some(bar) }
    }
}

impl Task for BarTask {
    fn inc(&self, delta: u64) {
        if let Some(bar) = &self.bar {
            bar.inc(delta);
        }
    }

    fn set_total(&self, total: u64) {
        if let Some(bar) = &self.bar {
            bar.set_length(total);
        }
    }

    fn finish(&self, message: &str) {
        if let Some(bar) = &self.bar {
            bar.finish_with_message(message.to_string());
        }
    }
}

struct CounterTask {
    label: String,
    total: u64,
    done: AtomicU64,
}

impl Task for CounterTask {
    fn inc(&self, _delta: u64) {
        let n = self.done.fetch_add(1, Ordering::Relaxed) + 1;
        eprintln!("  · {} ({n}/{})", self.label, self.total);
    }

    fn set_total(&self, _total: u64) {}

    fn finish(&self, message: &str) {
        eprintln!("  · {message}");
    }
}