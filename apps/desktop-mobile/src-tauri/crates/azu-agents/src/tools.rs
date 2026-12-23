//! The tool catalog (`tools.json`, also read by the TypeScript tests) and the edge check of
//! arguments against each tool's input schema. Only the schema keywords the catalog uses are
//! implemented; an unknown keyword type fails closed.

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// What a connection may do. Ordered: each level includes the ones before it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Read,
    Edit,
    Full,
}

impl Level {
    pub fn label(self) -> &'static str {
        match self {
            Level::Read => "Read only",
            Level::Edit => "Read and add/edit",
            Level::Full => "Everything, including moving to Trash",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub level: Level,
    pub name: String,
    pub title: String,
    pub description: String,
    pub input_schema: Value,
    pub annotations: Value,
}

pub fn catalog() -> &'static [Tool] {
    static CATALOG: OnceLock<Vec<Tool>> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("tools.json")).expect("tools.json is checked by tests")
    })
}

pub fn find(name: &str) -> Option<&'static Tool> {
    catalog().iter().find(|t| t.name == name)
}

pub fn validate(tool: &Tool, args: &Value) -> Result<(), String> {
    check(&tool.input_schema, args, "arguments")
}

fn type_matches(name: &str, v: &Value) -> bool {
    match name {
        "string" => v.is_string(),
        "integer" => v.is_i64() || v.is_u64(),
        "boolean" => v.is_boolean(),
        "object" => v.is_object(),
        "array" => v.is_array(),
        "null" => v.is_null(),
        _ => false,
    }
}

fn check(schema: &Value, v: &Value, at: &str) -> Result<(), String> {
    let type_ok = match schema.get("type") {
        Some(Value::String(t)) => type_matches(t, v),
        Some(Value::Array(ts)) => ts
            .iter()
            .filter_map(Value::as_str)
            .any(|t| type_matches(t, v)),
        _ => false,
    };
    if !type_ok {
        return Err(format!("{at} has the wrong type"));
    }
    if v.is_null() {
        return Ok(());
    }
    if let Some(allowed) = schema.get("enum").and_then(Value::as_array)
        && !allowed.contains(v)
    {
        let list: Vec<&str> = allowed.iter().filter_map(Value::as_str).collect();
        return Err(format!("{at} must be one of {}", list.join(", ")));
    }
    match v {
        Value::String(s) => check_string(schema, s, at),
        Value::Number(n) => {
            let n = n.as_f64().unwrap_or(f64::NAN);
            let min = schema.get("minimum").and_then(Value::as_f64);
            let max = schema.get("maximum").and_then(Value::as_f64);
            if min.is_some_and(|m| n < m) || max.is_some_and(|m| n > m) {
                return Err(format!("{at} is out of range"));
            }
            Ok(())
        }
        Value::Array(items) => {
            let len = items.len() as u64;
            if schema
                .get("minItems")
                .and_then(Value::as_u64)
                .is_some_and(|m| len < m)
                || schema
                    .get("maxItems")
                    .and_then(Value::as_u64)
                    .is_some_and(|m| len > m)
            {
                return Err(format!("{at} has the wrong number of items"));
            }
            let item = schema.get("items").unwrap_or(&Value::Null);
            items
                .iter()
                .enumerate()
                .try_for_each(|(i, x)| check(item, x, &format!("{at}[{i}]")))
        }
        Value::Object(map) => check_object(schema, map, at),
        _ => Ok(()),
    }
}

fn check_object(schema: &Value, map: &Map<String, Value>, at: &str) -> Result<(), String> {
    let empty = Map::new();
    let props = schema
        .get("properties")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    for key in schema
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if !map.contains_key(key) {
            return Err(format!("{at}.{key} is required"));
        }
    }
    for (key, value) in map {
        let Some(s) = props.get(key) else {
            return Err(format!("{at} has an unknown field \"{key}\""));
        };
        check(s, value, &format!("{at}.{key}"))?;
    }
    Ok(())
}

fn check_string(schema: &Value, s: &str, at: &str) -> Result<(), String> {
    let len = s.chars().count() as u64;
    if schema
        .get("minLength")
        .and_then(Value::as_u64)
        .is_some_and(|m| len < m)
    {
        return Err(format!("{at} is too short"));
    }
    if schema
        .get("maxLength")
        .and_then(Value::as_u64)
        .is_some_and(|m| len > m)
    {
        return Err(format!("{at} is too long"));
    }
    let shaped = |pattern: &str| {
        s.len() == pattern.len()
            && s.bytes().zip(pattern.bytes()).all(|(c, p)| match p {
                b'd' => c.is_ascii_digit(),
                b'x' => c.is_ascii_digit() || (b'a'..=b'f').contains(&c),
                _ => c == p,
            })
    };
    // Shape only: core decides whether a date or time exists.
    let ok = match schema.get("format").and_then(Value::as_str) {
        None => true,
        Some("date") => shaped("dddd-dd-dd"),
        Some("time") => shaped("dd:dd"),
        Some("uuid") => shaped("xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"),
        Some(_) => false,
    };
    if ok {
        Ok(())
    } else {
        Err(format!("{at} is not in the expected format"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn catalog_is_well_formed_and_annotated() {
        let tools = catalog();
        assert!(tools.len() >= 30);
        let mut names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), tools.len(), "names are unique");
        for t in tools {
            assert_eq!(t.input_schema["additionalProperties"], false, "{}", t.name);
            let read_only = t.annotations["readOnlyHint"] == json!(true);
            assert_eq!(read_only, t.level == Level::Read, "{}", t.name);
            // Removing anything is its own level and is marked destructive.
            if t.level == Level::Full {
                assert_eq!(t.annotations["destructiveHint"], true, "{}", t.name);
            }
            let removes = t.name.starts_with("trash_") || t.name.starts_with("remove_");
            assert_eq!(removes, t.level == Level::Full, "{}", t.name);
        }
    }

    #[test]
    fn no_tool_reaches_secrets_or_settings() {
        for t in catalog() {
            for word in [
                "password", "recovery", "sync", "backup", "profile", "account", "setting", "agent",
            ] {
                assert!(!t.name.contains(word), "{}", t.name);
            }
        }
    }

    #[test]
    fn arguments_are_checked_strictly() {
        let create = find("create_task").unwrap();
        assert!(
            validate(
                create,
                &json!({ "title": "Buy milk", "date": "2026-12-24" })
            )
            .is_ok()
        );
        for bad in [
            json!({}),
            json!({ "title": 3 }),
            json!({ "title": "" }),
            json!({ "title": "x".repeat(301) }),
            json!({ "title": "x", "sql": "drop" }),
            json!({ "title": "x", "date": "tomorrow" }),
            json!({ "title": "x", "project_id": "../../etc" }),
            json!({ "title": "x", "repeat_days": ["funday"] }),
            json!({ "title": "x", "reminders": [{ "type": "at_start", "extra": 1 }] }),
            json!([1]),
        ] {
            assert!(validate(create, &bad).is_err(), "{bad}");
        }
        // null is accepted only where the schema says so.
        let update = find("update_task").unwrap();
        let id = "01890000-0000-7000-8000-000000000000";
        assert!(validate(update, &json!({ "task_id": id, "date": null })).is_ok());
        assert!(validate(update, &json!({ "task_id": id, "title": null })).is_err());
    }
}
