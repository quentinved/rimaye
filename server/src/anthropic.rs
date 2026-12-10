//! Anthropic's Messages API (api.anthropic.com): the language model behind the confidence reading of an
//! itinerary, the search sentences the patterns miss, and the assistant. It needs a key (ANTHROPIC_API_KEY,
//! from platform.claude.com); without one those three are left out. Every answer is paid per token, so each
//! comes back with what it cost and the API keeps a day's budget (`api::DAILY_BUDGET`). What is sent leaves
//! for Anthropic's servers: the page says so where a person types.
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::time::Duration;

pub const API: &str = "https://api.anthropic.com";
const VERSION: &str = "2026-10-21";
/// Lets a request the first model declines be answered by the one Anthropic names for it.
const FALLBACK: &str = "server-side-fallback-2026-07-01";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Model {
    /// Judgement: the confidence reading.
    Opus,
    /// A conversation with tools: the assistant.
    Sonnet,
    /// Reading a sentence into filters.
    Haiku,
}

impl Model {
    pub const fn id(self) -> &'static str {
        match self {
            Self::Opus => "claude-opus-5-5",
            Self::Sonnet => "claude-sonnet-5-5",
            Self::Haiku => "claude-haiku-5-5",
        }
    }

    /// Millionths of a dollar per thousand tokens, in and out (platform.claude.com/docs/en/about-claude/pricing,
    /// read 2026-12-10).
    const fn price(self) -> (i64, i64) {
        match self {
            Self::Opus => (4_000, 20_000),
            Self::Sonnet => (2_000, 10_000),
            Self::Haiku => (100, 500),
        }
    }

    /// Haiku has no model to fall back on: the API refuses the parameter there.
    const fn falls_back(self) -> bool {
        !matches!(self, Self::Haiku)
    }
}

/// The tokens one call read and wrote.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Usage {
    pub input: i64,
    pub output: i64,
}

impl Usage {
    /// Tokens read from the prompt cache count at the full price: the budget errs on the careful side.
    fn of(answer: &Value) -> Self {
        let n = |k: &str| answer.pointer(&format!("/usage/{k}")).and_then(Value::as_i64).unwrap_or(0);
        Self {
            input: n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens"),
            output: n("output_tokens"),
        }
    }

    /// What the call cost, in millionths of a dollar.
    pub const fn micros(self, model: Model) -> i64 {
        let (input, output) = model.price();
        (self.input * input + self.output * output) / 1000
    }
}

/// One question to the model: who it is (`system`), what it is told (`messages`), and how hard it thinks.
pub struct Ask<'a> {
    pub model: Model,
    pub effort: &'static str,
    /// The most it may write, thinking included: the ceiling on what one call can cost.
    pub max_tokens: u32,
    pub system: &'a str,
    pub messages: &'a [Value],
}

pub struct Client {
    http: reqwest::Client,
    api: String,
    key: String,
}

impl Client {
    pub fn new(api: &str, key: String) -> Result<Self> {
        // Under the 60 s the API's own routes give a model's answer.
        let http = reqwest::Client::builder().timeout(Duration::from_secs(50)).build()?;
        Ok(Self { http, api: api.trim_end_matches('/').to_string(), key })
    }

    /// An answer that follows `schema`, as JSON.
    pub async fn json(&self, ask: &Ask<'_>, schema: &Value) -> (Usage, Result<Value>) {
        let mut body = body(ask);
        body["output_config"]["format"] = json!({ "type": "json_schema", "schema": schema });
        let (usage, answer) = self.send(ask.model, &body).await;
        let parsed = answer.and_then(|a| {
            let text = texts(&a);
            serde_json::from_str(&text).with_context(|| format!("the model's answer is no JSON: {text:.200}"))
        });
        (usage, parsed)
    }

    /// One turn of a conversation that knows `tools`: the answer's content blocks, and whether it waits for
    /// the tools' results. Without `may_call` the model must answer with what it has.
    pub async fn turn(&self, ask: &Ask<'_>, tools: &Value, may_call: bool) -> (Usage, Result<(Value, bool)>) {
        let mut body = body(ask);
        body["tools"] = tools.clone();
        if !may_call {
            body["tool_choice"] = json!({ "type": "none" });
        }
        let (usage, answer) = self.send(ask.model, &body).await;
        let turn = answer.map(|mut a| {
            let calls = a["stop_reason"] == "tool_use";
            (a["content"].take(), calls)
        });
        (usage, turn)
    }

    /// The usage comes back even when the answer is refused or cut: it was paid for.
    async fn send(&self, model: Model, body: &Value) -> (Usage, Result<Value>) {
        let mut request = self
            .http
            .post(format!("{}/v1/messages", self.api))
            .header("x-api-key", &self.key)
            .header("anthropic-version", VERSION);
        if model.falls_back() {
            request = request.header("anthropic-beta", FALLBACK);
        }
        let answer: Result<Value> = async {
            let r = request.json(body).send().await?;
            let status = r.status();
            let v: Value = r.json().await.context("bad JSON")?;
            if !status.is_success() {
                bail!(
                    "{status}: {}",
                    v.pointer("/error/message").and_then(Value::as_str).unwrap_or("no reason")
                );
            }
            Ok(v)
        }
        .await;
        match answer {
            Ok(v) => (Usage::of(&v), finished(v)),
            Err(e) => (Usage::default(), Err(e)),
        }
    }
}

fn body(ask: &Ask<'_>) -> Value {
    let mut body = json!({
        "model": ask.model.id(),
        "max_tokens": ask.max_tokens,
        "system": ask.system,
        "messages": ask.messages,
        "output_config": { "effort": ask.effort },
    });
    if ask.model.falls_back() {
        body["fallbacks"] = "default".into();
    }
    body
}

/// The answer, unless the model declined or ran out of room: neither is an answer to show.
fn finished(answer: Value) -> Result<Value> {
    match answer["stop_reason"].as_str() {
        Some("end_turn" | "tool_use" | "stop_sequence") => Ok(answer),
        Some("refusal") => bail!("the model declined to answer"),
        Some("max_tokens") => bail!("the model's answer was cut short"),
        other => bail!("the model stopped for {other:?}"),
    }
}

/// The text of an answer, its thinking and tool calls left out.
pub fn texts(answer: &Value) -> String {
    let blocks = answer["content"].as_array().or_else(|| answer.as_array());
    blocks.into_iter().flatten().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(model: Model) -> Ask<'static> {
        Ask { model, effort: "low", max_tokens: 100, system: "", messages: &[] }
    }

    #[test]
    fn a_call_is_priced_from_the_tokens_it_read_and_wrote() {
        let answer = json!({ "usage": { "input_tokens": 3000, "cache_read_input_tokens": 1000, "output_tokens": 500 } });
        let usage = Usage::of(&answer);
        assert_eq!(usage, Usage { input: 4000, output: 500 });
        assert_eq!(usage.micros(Model::Opus), 26_000); // $0.016 read + $0.010 written
        assert_eq!(usage.micros(Model::Haiku), 650);
        assert_eq!(Usage::of(&json!({})).micros(Model::Sonnet), 0);
    }

    #[test]
    fn only_the_models_that_have_one_ask_for_a_fallback() {
        assert_eq!(body(&ask(Model::Opus))["fallbacks"], "default");
        assert_eq!(body(&ask(Model::Sonnet))["fallbacks"], "default");
        assert!(body(&ask(Model::Haiku)).get("fallbacks").is_none());
    }

    #[test]
    fn an_answer_declined_or_cut_short_is_an_error() {
        assert!(finished(json!({ "stop_reason": "end_turn" })).is_ok());
        assert!(finished(json!({ "stop_reason": "tool_use" })).is_ok());
        assert!(finished(json!({ "stop_reason": "refusal" })).is_err());
        assert!(finished(json!({ "stop_reason": "max_tokens" })).is_err());
        assert!(finished(json!({})).is_err());
    }

    #[test]
    fn the_text_of_an_answer_leaves_its_thinking_out() {
        let answer = json!({ "content": [
            { "type": "thinking", "thinking": "" },
            { "type": "text", "text": "{\"a\":" },
            { "type": "text", "text": "1}" },
        ] });
        assert_eq!(texts(&answer), "{\"a\":1}");
    }
}
